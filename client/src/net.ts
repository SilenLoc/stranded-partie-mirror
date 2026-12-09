// Partie client SDK: one WebSocket to the relay, clock sync, rooms, events.
// Games only see this API; the relay itself never interprets game payloads.

export interface PeerInfo {
  id: number;
  name: string;
  uid: string;
}

export interface RoomSummary {
  game: string;
  room: string;
  players: number;
  max: number | null;
  seq: number;
  last_active: number;
  /** You created this room, so you may delete it. */
  mine: boolean;
}

/** A game event delivered by the relay. */
export interface GameEvent {
  /** Sender's peer id (stale for replayed events; embed identities you need). */
  from: number;
  /** The opaque payload exactly as sent. */
  data: Uint8Array;
  /** Sequence number, only for persisted events. */
  seq?: number;
  /** Server receive time (Unix ms), only for persisted events. */
  at?: number;
  /** True while catching up on history after a join. */
  replay: boolean;
}

export interface JoinInfo {
  game: string;
  room: string;
  host: number;
  peers: PeerInfo[];
  state: Record<string, unknown>;
  seq: number;
}

export interface SendOptions {
  /**
   * Keep the event in the room history (late joiners replay it). Use it only
   * for lasting outcomes (kills, progress, chat), never for positions, inputs
   * or other per-tick updates that the next live update replaces.
   */
  persist?: boolean;
  /** Also deliver to yourself (useful with persist to learn the seq). */
  echo?: boolean;
  /** Deliver only to this peer. */
  to?: number;
}

export type Status = "connecting" | "online" | "reconnecting" | "unauthorized";

type Events = {
  status: Status;
  event: GameEvent;
  joined: JoinInfo;
  synced: { seq: number; replayed: number };
  peer_joined: PeerInfo;
  peer_left: { id: number; peer?: PeerInfo };
  host: number;
  set: { k: string; v: unknown; from: number };
  room: RoomSummary;
  /** A room was deleted by its creator or an admin (you are no longer in it). */
  deleted: { game: string; room: string };
  /** Admin mode turned on or off. Off right after `setAdmin(token)` means the token is not valid. */
  admin: boolean;
  error: { code: string; msg: string };
};

type Handler<T> = (value: T) => void;

const ROUTE_OTHERS = 0;
const ROUTE_ALL = 1;
const ROUTE_DIRECT = 2;
const FLAG_PERSIST = 4;

export class Partie {
  id = 0;
  host = 0;
  status: Status = "connecting";
  peers = new Map<number, PeerInfo>();
  state: Record<string, unknown> = {};
  room: { game: string; room: string; max?: number } | null = null;
  /** Best measured round-trip time in ms. */
  rtt = 0;
  /** Newest persisted sequence seen in the current room. */
  lastSeq = 0;
  /** Admin mode: this connection may delete any room. */
  admin = false;

  private ws: WebSocket | null = null;
  private handlers = new Map<keyof Events, Set<Handler<never>>>();
  private offset = 0;
  private samples: { rtt: number; offset: number }[] = [];
  private pingTimer = 0;
  private retry = 0;
  private replaying = false;
  private pendingJoin: { resolve: (j: JoinInfo) => void; reject: (e: Error) => void } | null = null;
  private joinInfo: JoinInfo | null = null;
  private pendingRooms: ((r: RoomSummary[]) => void)[] = [];
  private lobbyOn = false;
  private closed = false;
  private adminToken: string | null = null;

  constructor(
    private token: string,
    private name: string,
    private uid: string,
  ) {}

  on<K extends keyof Events>(event: K, fn: Handler<Events[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) this.handlers.set(event, (set = new Set()));
    set.add(fn as Handler<never>);
    return () => set.delete(fn as Handler<never>);
  }

  private emit<K extends keyof Events>(event: K, value: Events[K]): void {
    this.handlers.get(event)?.forEach((fn) => (fn as Handler<Events[K]>)(value));
  }

  private setStatus(s: Status): void {
    if (this.status === s) return;
    this.status = s;
    this.emit("status", s);
  }

  /** Server time in Unix milliseconds, synchronised across all clients. */
  now(): number {
    return performance.now() + this.offset;
  }

  connect(): void {
    this.closed = false;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(this.token)}`);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onmessage = (e) => (typeof e.data === "string" ? this.onText(e.data) : this.onBinary(new Uint8Array(e.data)));
    ws.onclose = (e) => this.onClose(e);
  }

  close(): void {
    this.closed = true;
    clearInterval(this.pingTimer);
    this.ws?.close();
  }

  private async onClose(e: CloseEvent): Promise<void> {
    clearInterval(this.pingTimer);
    this.ws = null;
    if (this.closed) return;
    // The upgrade is refused with 401 when the token is stale; the browser hides that, so ask.
    if (e.code === 1006 || e.code === 1002) {
      const res = await fetch("/api/session", { headers: { authorization: `Bearer ${this.token}` } }).catch(() => null);
      if (res?.status === 401) {
        this.setStatus("unauthorized");
        return;
      }
    }
    this.setStatus("reconnecting");
    const delay = Math.min(5000, 250 * 2 ** this.retry++) * (0.7 + Math.random() * 0.6);
    setTimeout(() => this.connect(), delay);
  }

  private raw(msg: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private ping(): void {
    this.raw({ t: "ping", c: performance.now() });
  }

  private onText(text: string): void {
    const msg = JSON.parse(text);
    switch (msg.t) {
      case "welcome": {
        this.id = msg.id;
        this.retry = 0;
        this.offset = msg.now - performance.now();
        this.samples = [];
        this.raw({ t: "hello", name: this.name, uid: this.uid });
        this.setStatus("online");
        let burst = 0;
        this.ping();
        this.pingTimer = window.setInterval(() => {
          this.ping();
          if (++burst === 6) {
            clearInterval(this.pingTimer);
            this.pingTimer = window.setInterval(() => this.ping(), 2000);
          }
        }, 120);
        if (this.adminToken) this.raw({ t: "admin", token: this.adminToken });
        if (this.lobbyOn) this.raw({ t: "lobby", on: true });
        if (this.room) {
          // Reconnected: rejoin and only replay what we missed.
          this.raw({ t: "join", ...this.room, since: this.lastSeq });
        }
        break;
      }
      case "pong": {
        const now = performance.now();
        const rtt = now - msg.c;
        this.samples.push({ rtt, offset: msg.s - (msg.c + rtt / 2) });
        if (this.samples.length > 12) this.samples.shift();
        const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
        this.rtt = best.rtt;
        this.offset = best.offset;
        break;
      }
      case "joined": {
        this.host = msg.host;
        this.state = msg.state;
        this.peers = new Map(msg.peers.map((p: PeerInfo) => [p.id, p]));
        this.replaying = true;
        this.joinInfo = msg;
        this.emit("joined", msg);
        break;
      }
      case "synced": {
        this.replaying = false;
        this.lastSeq = Math.max(this.lastSeq, msg.seq);
        this.emit("synced", msg);
        if (this.pendingJoin && this.joinInfo) this.pendingJoin.resolve(this.joinInfo);
        this.pendingJoin = null;
        break;
      }
      case "peer_joined":
        this.peers.set(msg.peer.id, msg.peer);
        this.emit("peer_joined", msg.peer);
        break;
      case "peer_left": {
        const peer = this.peers.get(msg.id);
        this.peers.delete(msg.id);
        this.emit("peer_left", { id: msg.id, peer });
        break;
      }
      case "host":
        this.host = msg.id;
        this.emit("host", msg.id);
        break;
      case "set":
        if (msg.v === null) delete this.state[msg.k];
        else this.state[msg.k] = msg.v;
        this.emit("set", msg);
        break;
      case "rooms":
        this.pendingRooms.shift()?.(msg.rooms);
        break;
      case "room":
        this.emit("room", msg.room);
        break;
      case "deleted":
        if (this.room?.game === msg.game && this.room?.room === msg.room) {
          this.pendingJoin?.reject(new Error("deleted"));
          this.pendingJoin = null;
          this.room = null;
          this.peers.clear();
        }
        this.emit("deleted", { game: msg.game, room: msg.room });
        break;
      case "admin":
        // A late answer to a token that was since dropped changes nothing.
        if (!this.adminToken && msg.on) break;
        this.admin = msg.on;
        this.emit("admin", msg.on);
        break;
      case "error":
        if (this.pendingJoin && ["room_full", "bad_room", "no_hello", "storage"].includes(msg.code)) {
          this.pendingJoin.reject(new Error(msg.msg));
          this.pendingJoin = null;
          this.room = null;
        }
        this.emit("error", msg);
        break;
    }
  }

  private onBinary(b: Uint8Array): void {
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const kind = b[0];
    if (kind === 0) {
      this.emit("event", { from: view.getUint16(1, true), data: b.subarray(3), replay: false });
    } else if (kind === 1) {
      const seq = Number(view.getBigUint64(3, true));
      this.lastSeq = Math.max(this.lastSeq, seq);
      this.emit("event", { from: view.getUint16(1, true), seq, at: view.getFloat64(11, true), data: b.subarray(19), replay: this.replaying });
    } else if (kind === 2) {
      const count = view.getUint32(1, true);
      let at = 5;
      for (let i = 0; i < count; i++) {
        const from = view.getUint16(at, true);
        const seq = Number(view.getBigUint64(at + 2, true));
        const time = view.getFloat64(at + 10, true);
        const len = view.getUint32(at + 18, true);
        this.lastSeq = Math.max(this.lastSeq, seq);
        this.emit("event", { from, seq, at: time, data: b.subarray(at + 22, at + 22 + len), replay: true });
        at += 22 + len;
      }
    }
  }

  /** Join a room; resolves once the history has been replayed. */
  join(game: string, room: string, max?: number): Promise<JoinInfo> {
    this.pendingJoin?.reject(new Error("superseded"));
    this.room = { game, room, ...(max ? { max } : {}) };
    this.lastSeq = 0;
    return new Promise((resolve, reject) => {
      this.pendingJoin = { resolve, reject };
      this.raw({ t: "join", game, room, ...(max ? { max } : {}) });
    });
  }

  leave(): void {
    this.room = null;
    this.peers.clear();
    this.raw({ t: "leave" });
  }

  /** Send an opaque event to the room. */
  send(payload: Uint8Array, opts: SendOptions = {}): void {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.room) return;
    let frame: Uint8Array;
    if (opts.to !== undefined) {
      frame = new Uint8Array(payload.length + 3);
      frame[0] = ROUTE_DIRECT;
      frame[1] = opts.to & 0xff;
      frame[2] = opts.to >> 8;
      frame.set(payload, 3);
    } else {
      frame = new Uint8Array(payload.length + 1);
      frame[0] = (opts.echo ? ROUTE_ALL : ROUTE_OTHERS) | (opts.persist ? FLAG_PERSIST : 0);
      frame.set(payload, 1);
    }
    this.ws.send(frame);
  }

  /** Set a shared room-state key (`null` deletes it). */
  setState(k: string, v: unknown): void {
    this.raw({ t: "set", k, v });
  }

  rooms(game?: string): Promise<RoomSummary[]> {
    return new Promise((resolve) => {
      if (this.ws?.readyState !== WebSocket.OPEN) return resolve([]);
      this.pendingRooms.push(resolve);
      this.raw({ t: "rooms", ...(game ? { game } : {}) });
    });
  }

  /** Enter admin mode with an admin token (from `POST /api/admin`), or leave it with `null`. Kept across reconnects. */
  setAdmin(token: string | null): void {
    this.adminToken = token;
    this.raw({ t: "admin", token });
    if (!token && this.admin) {
      this.admin = false;
      this.emit("admin", false);
    }
  }

  /** Delete a room you created (or any room in admin mode), with its history and state. Players inside are sent out. */
  deleteRoom(game: string, room: string): void {
    this.raw({ t: "delete", game, room });
  }

  lobby(on: boolean): void {
    this.lobbyOn = on;
    this.raw({ t: "lobby", on });
  }

  setName(name: string): void {
    this.name = name;
    this.raw({ t: "hello", name, uid: this.uid });
  }
}
