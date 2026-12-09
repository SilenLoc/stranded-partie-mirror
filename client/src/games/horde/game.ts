// Pale Horde game logic. Everything runs on the clients; the relay only forwards.
//
// Authority model:
// * Each client owns its own survivor: movement, health, weapons, ammo.
// * The room's host runs the horde (see sim.ts) and owns the shared money pool.
//   Its world snapshots go out at 12 Hz; the others interpolate them.
// * A shooter hit-tests its own rounds against the zombies it sees and reports
//   HITs. The host applies them, decides kills and pays the pool.
// * Spending goes through the host: BUY asks, BOUGHT confirms to everyone.
// * Zombie swings are decided by the host and applied by the victim's client.
// * Chat and the end of each run (WIPE) are persisted in the room history.

import type { GameContext } from "../types";
import { Audio, type Sfx } from "./audio";
import {
  BOUND_R, EYE, GRAVITY, Item, JUMP, Kind, PLAYER_R, SPRINT, SUPPLIES, UPGRADES, WALK, WEAPONS, ZOMBIES, colorFor,
  damageMul, handsMul, hitSpheres, insideObstacle, itemName, maxHp, money, rayObstacles, resolve, type Weapon,
} from "./data";
import { Hud } from "./hud";
import { Director, type Target } from "./sim";
import { View } from "./view";
import {
  Msg, PFlag, Phase, decode, encodeBuy, encodeChat, encodeDown, encodeHit, encodeShot, encodeState,
  type BoughtMsg, type SnapMsg, type StateMsg, type ZSnap,
} from "./wire";

const SEND_INTERVAL = 1000 / 20;
const INTERP_DELAY = 110;
const ZOMBIE_DELAY = 150;

export interface ZView {
  id: number;
  kind: number;
  x: number;
  z: number;
  yaw: number;
  hp: number;
  attacking: boolean;
  /** Smoothed swing pose, 0..1. */
  attack: number;
  /** Walk cycle, radians. */
  phase: number;
  seen: number;
  /** When it died (0 = alive). */
  dying: number;
  flash: number;
}

export interface Survivor {
  id: number;
  name: string;
  uid: string;
  color: string;
  buf: StateMsg[];
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  hp: number;
  maxHp: number;
  weapon: number;
  flags: number;
  kills: number;
  phase: number;
  muzzle: number;
}

export interface Me {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  vy: number;
  yaw: number;
  pitch: number;
  hp: number;
  alive: boolean;
  grounded: boolean;
  kills: number;
  lastHurt: number;
  downAt: number;
  bob: number;
  speed: number;
}

export interface Gun {
  id: number;
  owned: Set<number>;
  ammo: number[];
  next: number;
  reloadStart: number;
  reloadEnd: number;
  swapEnd: number;
  /** Minigun spin-up held so far (ms). */
  spin: number;
  kick: number;
  flash: number;
  latch: boolean;
  last: number;
}

export interface Grenade {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  t: number;
  mine: boolean;
  weapon: number;
}

export interface Shell {
  x: number;
  z: number;
  t: number;
  whistled: boolean;
}

export interface World {
  run: number;
  phase: Phase;
  wave: number;
  phaseEnd: number;
  pool: number;
  left: number;
  upgrades: number[];
}

export interface RunRecord {
  wave: number;
  kills: number;
  names: string;
  at: number;
}

export class Game {
  readonly ctx: GameContext;
  readonly net: GameContext["net"];
  readonly audio = new Audio();
  readonly color: string;
  readonly view: View;
  readonly hud: Hud;
  me: Me;
  gun: Gun;
  world: World = { run: 0, phase: Phase.Break, wave: 0, phaseEnd: 0, pool: 0, left: 0, upgrades: [0, 0, 0, 0] };
  /** Smoothed pool for the counter. */
  shownPool = 0;
  zviews = new Map<number, ZView>();
  survivors = new Map<number, Survivor>();
  grenades: Grenade[] = [];
  shells: Shell[] = [];
  /** Money each player shredded from the pool this run, by uid. */
  spent = new Map<string, { name: string; amount: number }>();
  records: RunRecord[] = [];
  director: Director | null = null;
  synced = false;
  shake = 0;
  hurt = 0;
  /** Last confirmed hit: time, headshot, kill. */
  hitMark = { t: 0, head: false, kill: false };
  shredAt = 0;

  // Input
  keys = new Set<string>();
  trigger = false;
  locked = false;
  typing = false;
  shopOpen = false;
  sens = 0.0022;

  private snaps: (SnapMsg & { map: Map<number, ZSnap> })[] = [];
  private lastSnap: SnapMsg | null = null;
  private recentlyDead = new Map<number, number>();
  private lastSend = 0;
  private lastFrame = 0;
  private raf = 0;
  private stopped = false;
  private unsubs: (() => void)[] = [];
  private groanAt = 0;
  private bgTimer = 0;
  private lastBg = 0;

  constructor(ctx: GameContext) {
    this.ctx = ctx;
    this.net = ctx.net;
    this.color = colorFor(ctx.uid);
    try {
      const s = Number(localStorage.getItem("horde.sens"));
      if (s > 0) this.sens = s;
    } catch {
      // ignore
    }
    this.me = {
      x: 0, y: 0, z: 3, vx: 0, vz: 0, vy: 0, yaw: Math.random() * Math.PI * 2, pitch: 0, hp: 100, alive: true, grounded: true,
      kills: 0, lastHurt: 0, downAt: 0, bob: 0, speed: 0,
    };
    this.gun = {
      id: 0, owned: new Set([0]), ammo: WEAPONS.map((w) => w.mag), next: 0, reloadStart: 0, reloadEnd: 0, swapEnd: 0,
      spin: 0, kick: 0, flash: 0, latch: false, last: 0,
    };
    this.view = new View(this, ctx.root);
    this.hud = new Hud(this, ctx.root);
    this.spawnMe();
    this.listen();
    this.bindInput();
    this.raf = requestAnimationFrame(this.frame);
    // A hidden tab gets no animation frames, but the host must keep the horde going for everyone.
    this.bgTimer = window.setInterval(() => this.backgroundTick(), 200);
  }

  destroy(): void {
    this.stopped = true;
    cancelAnimationFrame(this.raf);
    clearInterval(this.bgTimer);
    this.unsubs.forEach((u) => u());
    if (document.pointerLockElement) document.exitPointerLock();
    this.view.destroy();
    this.hud.destroy();
  }

  get isHost(): boolean {
    return this.director !== null;
  }

  get weapon(): Weapon {
    return WEAPONS[this.gun.id];
  }

  get maxHp(): number {
    return maxHp(this.world.upgrades[1]);
  }

  // ---- networking ---------------------------------------------------------------

  private listen(): void {
    const net = this.net;
    this.unsubs.push(
      net.on("joined", () => {
        this.synced = false;
        this.director = null;
        this.survivors.clear();
        this.zviews.clear();
        this.snaps = [];
        this.lastSnap = null;
        this.records = [];
      }),
      net.on("synced", () => {
        this.synced = true;
        this.checkHost();
        this.sendState(net.now());
      }),
      net.on("host", () => this.checkHost()),
      net.on("peer_left", ({ id }) => {
        this.survivors.delete(id);
      }),
      net.on("event", (e) => this.handle(e.from, e.data, e.replay, e.at)),
    );
  }

  /** Become the director when the relay names us host. */
  private checkHost(): void {
    if (!this.synced) return;
    const host = this.net.host === this.net.id;
    if (host && !this.director) {
      this.director = new Director({
        now: () => this.net.now(),
        targets: () => this.targets(),
        broadcast: (data, persist, self = true) => this.broadcast(data, persist ?? false, self),
      });
      if (this.lastSnap) this.director.adopt(this.lastSnap);
      this.snaps = [];
    } else if (!host && this.director) {
      this.director = null;
    }
  }

  private targets(): Target[] {
    const list: Target[] = [{ id: this.net.id, x: this.me.x, z: this.me.z, alive: this.me.alive, name: this.ctx.name }];
    for (const s of this.survivors.values()) {
      if (!this.net.peers.has(s.id)) continue;
      list.push({ id: s.id, x: s.x, z: s.z, alive: (s.flags & PFlag.Alive) !== 0, name: s.name });
    }
    return list;
  }

  /** Send to the others and, when `self`, handle it here right away. */
  broadcast(data: Uint8Array, persist: boolean, self: boolean): void {
    this.net.send(data, persist ? { persist: true } : {});
    if (self) this.handle(this.net.id, data, false);
  }

  private handle(from: number, data: Uint8Array, replay: boolean, at?: number): void {
    const msg = decode(data);
    if (!msg) return;
    const now = this.net.now();
    switch (msg.type) {
      case Msg.State:
        this.onState(from, msg.m);
        break;
      case Msg.Shot:
        if (!replay && from !== this.net.id) this.onRemoteShot(from, msg.m);
        break;
      case Msg.Hit: {
        if (replay) break;
        const h = msg.m;
        if (this.director && from !== this.net.id) this.director.hit(h.zid, h.damage, h.head, from, h.weapon);
        const z = this.zviews.get(h.zid);
        if (z) z.flash = 1;
        if (from !== this.net.id) this.view.splash(h.x, h.y, h.z, 6);
        break;
      }
      case Msg.Snap:
        if (!replay && !this.director) this.onSnap(msg.m);
        break;
      case Msg.Kill: {
        if (replay) break;
        const k = msg.m;
        const z = this.zviews.get(k.zid);
        this.recentlyDead.set(k.zid, now);
        if (z && !z.dying) {
          z.dying = now;
          z.hp = 0;
          this.view.burstInk(z.x, z.z, ZOMBIES[z.kind]?.size ?? 1);
        }
        this.view.decal(k.x, k.z, 1, 0.9 + Math.random() * 0.8);
        if (k.killer === this.net.id) {
          this.me.kills++;
          this.hitMark = { t: now, head: k.head, kill: true };
          this.audio.play("kill", 0.8);
          this.view.floater(k.x, 2.2, k.z, `+${money(k.reward)}`, "#cfe8a0", true);
          if (z?.kind === 2) this.hud.feed(`You felled a <b>brute</b> · <span class="hz-cash">+${money(k.reward)}</span>`);
        } else if (z?.kind === 2) {
          const who = this.nameOf(k.killer);
          this.hud.feed(`<b>${esc(who)}</b> felled a <b>brute</b> · <span class="hz-cash">+${money(k.reward)}</span>`);
        }
        break;
      }
      case Msg.Attack: {
        if (replay) break;
        const a = msg.m;
        const z = this.zviews.get(a.zid);
        if (z) this.audio.play("swipe", this.volumeAt(z.x, z.z) * 0.8);
        if (a.target === this.net.id) this.takeHit(a.damage, now);
        break;
      }
      case Msg.Buy:
        if (!replay && this.director) this.director.buy(msg.m, from);
        break;
      case Msg.Bought:
        if (!replay) this.onBought(msg.m, now);
        break;
      case Msg.Chat:
        this.hud.chat(msg.m.name, msg.m.text, colorFor(msg.m.uid), replay, at);
        break;
      case Msg.Wipe: {
        const w = msg.m;
        this.records.push({ ...w, at: at ?? Date.now() });
        if (!replay) this.hud.feed(`The horde took the camp at <b>wave ${w.wave}</b>, after ${w.kills} kills`);
        break;
      }
      case Msg.Down:
        if (!replay && msg.m.uid !== this.ctx.uid) {
          this.hud.feed(`<b style="color:${colorFor(msg.m.uid)}">${esc(msg.m.name)}</b> is down`);
          this.audio.play("down", 0.5);
        }
        break;
      case Msg.Mortar:
        if (!replay) this.shells.push({ x: msg.m.x, z: msg.m.z, t: msg.m.t, whistled: false });
        break;
    }
  }

  private nameOf(id: number): string {
    if (id === this.net.id) return this.ctx.name;
    return this.net.peers.get(id)?.name ?? this.survivors.get(id)?.name ?? "someone";
  }

  private onState(from: number, s: StateMsg): void {
    let r = this.survivors.get(from);
    if (!r) {
      const peer = this.net.peers.get(from);
      if (!peer) return;
      r = {
        id: from, name: peer.name, uid: peer.uid, color: colorFor(peer.uid), buf: [], x: s.x, y: s.y, z: s.z, yaw: s.yaw,
        pitch: s.pitch, hp: s.hp, maxHp: s.maxHp, weapon: s.weapon, flags: s.flags, kills: s.kills, phase: 0, muzzle: 0,
      };
      this.survivors.set(from, r);
    }
    const last = r.buf[r.buf.length - 1];
    if (last && s.t <= last.t) return;
    r.buf.push(s);
    if (r.buf.length > 30) r.buf.splice(0, r.buf.length - 30);
    r.hp = s.hp;
    r.maxHp = s.maxHp;
    r.weapon = s.weapon;
    r.flags = s.flags;
    r.kills = s.kills;
  }

  private onSnap(s: SnapMsg): void {
    const last = this.snaps[this.snaps.length - 1];
    if (last && s.t <= last.t) return;
    this.snaps.push({ ...s, map: new Map(s.zombies.map((z) => [z.id, z])) });
    if (this.snaps.length > 12) this.snaps.shift();
    this.lastSnap = s;
    this.applyWorld(s.run, s.phase, s.wave, s.phaseEnd, s.pool, s.left, s.upgrades);
  }

  /** Take in the world state (from a snapshot or our own director) and react to changes. */
  private applyWorld(run: number, phase: Phase, wave: number, phaseEnd: number, pool: number, left: number, upgrades: number[]): void {
    const w = this.world;
    const first = w.run === 0;
    if (!first && run !== w.run) {
      // A new stand: back to the pistol, everyone up.
      this.gun.owned = new Set([0]);
      this.gun.ammo = WEAPONS.map((x) => x.mag);
      this.gun.id = 0;
      this.gun.reloadEnd = 0;
      this.spent.clear();
      this.me.kills = 0;
      this.spawnMe();
      this.hud.announce("A new stand begins", "Gather at the shredder. Spend the pool together.");
    } else if (!first && phase !== w.phase) {
      if (phase === Phase.Wave) {
        this.hud.announce(`Wave ${wave}`, "They are coming out of the fog");
        this.audio.play("wave");
      } else if (phase === Phase.Break && w.phase === Phase.Wave) {
        this.hud.announce(`Wave ${w.wave} held`, "The pool gets a bonus. Shop with B.");
        this.audio.play("clear");
        if (!this.me.alive) this.spawnMe();
      } else if (phase === Phase.Over) {
        this.hud.announce("The camp has fallen", `You held out until wave ${wave}`);
        this.audio.play("down");
      }
    }
    if (first) this.shownPool = pool;
    // A player who joins while everyone is down or between waves stands up.
    if (first && !this.me.alive && phase !== Phase.Wave) this.spawnMe();
    const vigorBefore = w.upgrades[1];
    Object.assign(w, { run, phase, wave, phaseEnd, pool, left, upgrades: [...upgrades] });
    if (upgrades[1] > vigorBefore && this.me.alive) this.me.hp = Math.min(this.maxHp, this.me.hp + 25 * (upgrades[1] - vigorBefore));
  }

  private onBought(b: BoughtMsg, now: number): void {
    this.world.pool = b.pool;
    const s = this.spent.get(b.uid) ?? { name: b.name, amount: 0 };
    s.name = b.name;
    s.amount += b.cost;
    this.spent.set(b.uid, s);
    this.shredAt = now;
    this.view.shred(b.cost);
    this.audio.play("shred", 0.7);
    const up = UPGRADES.find((u) => u.id === b.item);
    if (up) this.world.upgrades[up.slot] = Math.max(this.world.upgrades[up.slot], b.level);
    const mine = b.uid === this.ctx.uid;
    const what = up ? `${up.name} ${roman(b.level)}` : itemName(b.item);
    this.hud.feed(`<b style="color:${colorFor(b.uid)}">${mine ? "You" : esc(b.name)}</b> shredded <span class="hz-cash">${money(b.cost)}</span> for <b>${esc(what)}</b>`);
    if (b.item < WEAPONS.length && mine) {
      this.gun.owned.add(b.item);
      this.gun.ammo[b.item] = WEAPONS[b.item].mag;
      this.equip(b.item, now);
    }
    if (b.item === Item.Revive) {
      if (!this.me.alive) this.spawnMe();
      this.me.hp = this.maxHp;
      this.audio.play("revive");
    }
    if (b.item === Item.Vigor) this.me.hp = Math.min(this.maxHp, this.me.hp + 25);
  }

  /** Ask the host to spend from the pool. */
  buy(item: number): void {
    if (!this.synced) return;
    const price = this.priceOf(item);
    if (price === null || price > this.world.pool) {
      this.audio.play("deny");
      return;
    }
    if (item < WEAPONS.length && this.gun.owned.has(item)) return;
    const msg = { item, uid: this.ctx.uid, name: this.ctx.name };
    if (this.director) this.director.buy(msg, this.net.id);
    else this.net.send(encodeBuy(msg), { to: this.net.host });
  }

  /** Current price of a shop item, or null when it cannot be bought now. */
  priceOf(item: number): number | null {
    if (item < WEAPONS.length) return WEAPONS[item].price;
    const up = UPGRADES.find((u) => u.id === item);
    if (up) return this.world.upgrades[up.slot] >= up.max ? null : up.price(this.world.upgrades[up.slot]);
    const sup = SUPPLIES.find((s) => s.id === item);
    if (sup) return sup.price(Math.max(1, this.world.wave));
    return null;
  }

  sendChat(text: string): void {
    const clean = text.trim().slice(0, 200);
    if (!clean) return;
    this.net.send(encodeChat({ uid: this.ctx.uid, name: this.ctx.name, text: clean }), { persist: true, echo: true });
  }

  private sendState(now: number): void {
    this.lastSend = now;
    const m = this.me;
    let flags = 0;
    if (m.alive) flags |= PFlag.Alive;
    if (this.trigger && this.canShoot()) flags |= PFlag.Firing;
    if (this.gun.reloadEnd > now) flags |= PFlag.Reloading;
    this.net.send(encodeState({
      t: now, x: m.x, y: m.y, z: m.z, yaw: m.yaw, pitch: m.pitch, hp: m.hp, maxHp: this.maxHp, weapon: this.gun.id, flags, kills: m.kills,
    }));
  }

  // ---- the local survivor ---------------------------------------------------------

  private spawnMe(): void {
    const a = Math.random() * Math.PI * 2;
    const r = 2.6 + Math.random() * 2.5;
    Object.assign(this.me, { x: Math.cos(a) * r, z: Math.sin(a) * r, y: 0, vy: 0, vx: 0, vz: 0, alive: true, hp: this.maxHp, downAt: 0 });
    resolve(this.me, PLAYER_R);
    // Face outward, toward the fog.
    this.me.yaw = Math.atan2(this.me.x, -this.me.z);
    this.me.pitch = 0;
  }

  private takeHit(damage: number, now: number): void {
    const m = this.me;
    if (!m.alive) return;
    m.hp -= damage;
    m.lastHurt = now;
    this.hurt = Math.min(1, this.hurt + 0.45 + damage / 60);
    this.shake = Math.min(1, this.shake + 0.35 + damage / 50);
    this.audio.play("hurt");
    if (m.hp <= 0) {
      m.hp = 0;
      m.alive = false;
      m.downAt = now;
      this.trigger = false;
      this.net.send(encodeDown({ uid: this.ctx.uid, name: this.ctx.name }));
      this.hud.announce("You are down", "You stand up again when the wave is held, or when the team buys a Second wind");
      this.audio.play("down");
      this.sendState(now);
    }
  }

  forward(): [number, number, number] {
    const { yaw, pitch } = this.me;
    return [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  }

  eye(): [number, number, number] {
    const m = this.me;
    const h = m.alive ? EYE : 0.35;
    return [m.x, m.y + h + (m.alive ? Math.sin(m.bob * 2) * 0.035 * Math.min(1, m.speed / WALK) : 0), m.z];
  }

  canShoot(): boolean {
    return this.me.alive && this.locked && !this.shopOpen && !this.typing;
  }

  equip(id: number, now: number): void {
    if (!this.gun.owned.has(id) || id === this.gun.id) return;
    this.gun.last = this.gun.id;
    this.gun.id = id;
    this.gun.reloadEnd = 0;
    this.gun.spin = 0;
    this.gun.swapEnd = now + 380 * handsMul(this.world.upgrades[2]);
    this.audio.play("swap");
  }

  cycle(dir: number, now: number): void {
    const owned = [...this.gun.owned].sort((a, b) => a - b);
    const i = owned.indexOf(this.gun.id);
    this.equip(owned[(i + dir + owned.length) % owned.length], now);
  }

  reload(now: number): void {
    const g = this.gun;
    const w = this.weapon;
    if (g.reloadEnd > now || g.ammo[g.id] >= w.mag || !this.me.alive) return;
    g.reloadStart = now;
    g.reloadEnd = now + w.reload * handsMul(this.world.upgrades[2]);
    g.spin = 0;
    this.audio.play("reload", 0.8);
  }

  private updateMe(dt: number, now: number): void {
    const m = this.me;
    const g = this.gun;
    if (g.reloadEnd && now >= g.reloadEnd) {
      g.reloadEnd = 0;
      g.ammo[g.id] = this.weapon.mag;
    }
    if (!m.alive) {
      m.speed = 0;
      return;
    }
    let fx = 0;
    let fz = 0;
    if (!this.typing && !this.shopOpen) {
      if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) fz += 1;
      if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) fz -= 1;
      if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) fx -= 1;
      if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) fx += 1;
    }
    const sprint = this.keys.has("ShiftLeft") && fz > 0 && !this.trigger;
    let speed = (sprint ? SPRINT : WALK) * this.weapon.move;
    if (this.weapon.spin && g.spin > 0) speed *= 0.75;
    const len = Math.hypot(fx, fz) || 1;
    const sx = Math.sin(m.yaw);
    const cz = -Math.cos(m.yaw);
    // Forward is (sin yaw, -cos yaw); right is (cos yaw, sin yaw).
    const wx = ((fz * sx + fx * Math.cos(m.yaw)) / len) * speed;
    const wz = ((fz * cz + fx * Math.sin(m.yaw)) / len) * speed;
    const accel = m.grounded ? 14 : 3;
    m.vx += (wx - m.vx) * Math.min(1, accel * dt);
    m.vz += (wz - m.vz) * Math.min(1, accel * dt);
    m.x += m.vx * dt;
    m.z += m.vz * dt;
    if (this.keys.has("Space") && m.grounded && !this.typing && !this.shopOpen) {
      m.vy = JUMP;
      m.grounded = false;
    }
    m.vy -= GRAVITY * dt;
    m.y += m.vy * dt;
    if (m.y <= 0) {
      m.y = 0;
      m.vy = 0;
      m.grounded = true;
    }
    // Zombies are solid.
    for (const z of this.zviews.values()) {
      if (z.dying) continue;
      const r = PLAYER_R + (ZOMBIES[z.kind]?.r ?? 0.45);
      const dx = m.x - z.x;
      const dz = m.z - z.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < r * r) {
        const d = Math.sqrt(d2) || 0.01;
        m.x = z.x + (dx / d) * r;
        m.z = z.z + (dz / d) * r;
      }
    }
    resolve(m, PLAYER_R);
    const d = Math.hypot(m.x, m.z);
    if (d > BOUND_R) {
      m.x *= BOUND_R / d;
      m.z *= BOUND_R / d;
    }
    m.speed = Math.hypot(m.vx, m.vz);
    if (m.grounded) m.bob += m.speed * dt * 1.35;
    if (now - m.lastHurt > 5000) m.hp = Math.min(this.maxHp, m.hp + 7 * dt);
    m.hp = Math.min(m.hp, this.maxHp);

    // The trigger.
    const w = this.weapon;
    const held = this.trigger && this.canShoot();
    if (w.spin) {
      if (held && g.reloadEnd <= now && g.swapEnd <= now) {
        if (g.spin === 0) this.audio.play("spin", 0.8);
        g.spin += dt * 1000;
      } else g.spin = Math.max(0, g.spin - dt * 1500);
    }
    if (!this.trigger) g.latch = false;
    if (!held || g.reloadEnd > now || g.swapEnd > now) return;
    if (w.spin && g.spin < w.spin) return;
    if (!w.auto && g.latch) return;
    if (g.next < now - w.interval) g.next = now - w.interval;
    let shots = 0;
    while (g.next <= now && shots < 4) {
      if (g.ammo[g.id] <= 0) {
        this.audio.play("empty");
        g.latch = true;
        this.reload(now);
        return;
      }
      g.ammo[g.id]--;
      g.next += w.interval;
      g.latch = true;
      this.shoot(w, now);
      shots++;
      if (!w.auto) break;
    }
    if (g.ammo[g.id] <= 0) this.reload(now);
  }

  /** Fire one round (or one load of pellets) of `w`. */
  private shoot(w: Weapon, now: number): void {
    const m = this.me;
    const g = this.gun;
    const eye = this.eye();
    const f = this.forward();
    const moving = m.speed > 1 ? 1.6 : 1;
    const air = m.grounded ? 1 : 2.2;
    const spread = w.spread * moving * air;
    const mul = damageMul(this.world.upgrades[0]);
    const muzzle = this.view.muzzle();
    const dirs: { x: number; y: number; z: number; len: number }[] = [];
    const hits = new Map<number, { damage: number; head: boolean; x: number; y: number; z: number }>();

    for (let p = 0; p < w.pellets; p++) {
      const d = jitter(f, spread);
      if (w.fire === Kind.Grenade) {
        dirs.push({ ...d, len: 0 });
        this.grenades.push({ x: eye[0] + d.x * 0.7, y: eye[1] + d.y * 0.7 - 0.1, z: eye[2] + d.z * 0.7, vx: d.x * 30, vy: d.y * 30 + 1.5, vz: d.z * 30, t: now, mine: true, weapon: w.id });
        continue;
      }
      const wall = rayObstacles(eye[0], eye[1], eye[2], d.x, d.y, d.z, w.range);
      const struck = this.rayZombies(eye, d, wall);
      let len = wall;
      let pierced = 0;
      for (const s of struck) {
        const falloff = s.t > w.range * 0.5 ? 1 - 0.5 * ((s.t - w.range * 0.5) / (w.range * 0.5)) : 1;
        const head = s.head && w.fire !== Kind.Flame;
        const dmg = w.damage * mul * (head ? 2 : 1) * falloff;
        const prev = hits.get(s.z.id);
        if (prev) {
          prev.damage += dmg;
          prev.head ||= head;
        } else hits.set(s.z.id, { damage: dmg, head, x: eye[0] + d.x * s.t, y: eye[1] + d.y * s.t, z: eye[2] + d.z * s.t });
        if (++pierced >= w.pierce) {
          len = s.t;
          break;
        }
      }
      dirs.push({ ...d, len });
      if (w.fire === Kind.Flame) continue;
      this.view.tracer(muzzle, [eye[0] + d.x * len, eye[1] + d.y * len, eye[2] + d.z * len], w);
      if (len === wall && wall < w.range) this.view.dust(eye[0] + d.x * wall, eye[1] + d.y * wall, eye[2] + d.z * wall);
    }
    if (w.fire === Kind.Flame) this.view.flame(muzzle, f, w.range, true);

    this.net.send(encodeShot({ weapon: w.id, t0: now, ox: eye[0], oy: eye[1], oz: eye[2], dirs }));
    let anyHead = false;
    for (const [zid, h] of hits) {
      const hit = { zid, weapon: w.id, damage: Math.round(h.damage), head: h.head, x: h.x, y: h.y, z: h.z };
      this.net.send(encodeHit(hit));
      if (this.director) this.director.hit(zid, hit.damage, hit.head, this.net.id, w.id);
      const z = this.zviews.get(zid);
      if (z) z.flash = 1;
      this.view.splash(h.x, h.y, h.z, w.fire === Kind.Flame ? 2 : 8);
      if (w.fire !== Kind.Flame || Math.random() < 0.25) this.view.floater(h.x, h.y + 0.3, h.z, `${hit.damage}`, h.head ? "#ffd36b" : "#f4ead8", false);
      anyHead ||= h.head;
    }
    if (hits.size) {
      if (now - this.hitMark.t > 60 || !this.hitMark.kill) this.hitMark = { t: now, head: anyHead, kill: false };
      this.audio.play(anyHead ? "head" : "hit", w.fire === Kind.Flame ? 0.3 : 0.9);
    }
    g.kick = Math.min(1.4, g.kick + 0.4 + w.recoil * 6);
    g.flash = 1;
    m.pitch = Math.min(1.45, m.pitch + w.recoil * (0.6 + Math.random() * 0.4));
    m.yaw += (Math.random() - 0.5) * w.recoil * 0.5;
    this.shake = Math.min(1, this.shake + w.recoil * 1.5);
    this.audio.play(w.sound as Sfx, 0.9);
  }

  /** Zombies along a ray, nearest first, up to distance `max`. */
  rayZombies(o: [number, number, number], d: { x: number; y: number; z: number }, max: number): { z: ZView; t: number; head: boolean }[] {
    const out: { z: ZView; t: number; head: boolean }[] = [];
    for (const z of this.zviews.values()) {
      if (z.dying) continue;
      const def = ZOMBIES[z.kind];
      if (!def) continue;
      // Cheap reject: distance from the ray to the zombie's middle.
      const cx = z.x - o[0];
      const cy = def.size - o[1];
      const cz = z.z - o[2];
      const along = cx * d.x + cy * d.y + cz * d.z;
      if (along < 0 || along > max + 3) continue;
      const px = cx - d.x * along;
      const py = cy - d.y * along;
      const pz = cz - d.z * along;
      if (px * px + py * py + pz * pz > 4 * def.size * def.size) continue;
      let best = Infinity;
      let head = false;
      for (const s of hitSpheres(z.kind, z.x, z.z, z.yaw)) {
        const t = raySphere(o, d, s.x, s.y + this.riseOffset(z), s.z, s.r * 1.08);
        if (t < best) {
          best = t;
          head = s.head;
        }
      }
      if (best < max) out.push({ z, t: best, head });
    }
    return out.sort((a, b) => a.t - b.t);
  }

  /** Zombies climb out of the earth when they appear. */
  riseOffset(z: ZView): number {
    const age = this.net.now() - z.seen;
    if (age >= 1300) return 0;
    return -1.9 * (ZOMBIES[z.kind]?.size ?? 1) * (1 - age / 1300) ** 2;
  }

  private onRemoteShot(from: number, s: { weapon: number; t0: number; ox: number; oy: number; oz: number; dirs: { x: number; y: number; z: number; len: number }[] }): void {
    const w = WEAPONS[s.weapon];
    if (!w) return;
    const r = this.survivors.get(from);
    if (r) r.muzzle = 1;
    const vol = this.volumeAt(s.ox, s.oz);
    this.audio.play(w.sound as Sfx, vol * 0.7);
    if (!s.dirs.length) return;
    const d0 = s.dirs[0];
    // Tracers start at the remote gun, a little right of and below the eye.
    const rx = -d0.z;
    const rz = d0.x;
    const rl = Math.hypot(rx, rz) || 1;
    const start: [number, number, number] = [s.ox + (rx / rl) * 0.25 + d0.x * 0.6, s.oy - 0.25 + d0.y * 0.6, s.oz + (rz / rl) * 0.25 + d0.z * 0.6];
    this.view.light(start[0], start[1], start[2], w.tracer, 6, 70);
    if (w.fire === Kind.Flame) {
      this.view.flame(start, [d0.x, d0.y, d0.z], w.range, false);
      return;
    }
    if (w.fire === Kind.Grenade) {
      for (const d of s.dirs) {
        this.grenades.push({ x: s.ox + d.x * 0.7, y: s.oy + d.y * 0.7 - 0.1, z: s.oz + d.z * 0.7, vx: d.x * 30, vy: d.y * 30 + 1.5, vz: d.z * 30, t: s.t0, mine: false, weapon: w.id });
      }
      return;
    }
    for (const d of s.dirs) this.view.tracer(start, [s.ox + d.x * d.len, s.oy + d.y * d.len, s.oz + d.z * d.len], w);
  }

  private updateGrenades(dt: number, now: number): void {
    for (let i = this.grenades.length - 1; i >= 0; i--) {
      const g = this.grenades[i];
      let boom = now - g.t > 5000;
      const steps = 3;
      for (let s = 0; s < steps && !boom; s++) {
        const h = dt / steps;
        g.vy -= 12 * h;
        g.x += g.vx * h;
        g.y += g.vy * h;
        g.z += g.vz * h;
        if (g.y <= 0.05 || insideObstacle(g.x, g.y, g.z)) boom = true;
        else {
          for (const z of this.zviews.values()) {
            if (z.dying) continue;
            const def = ZOMBIES[z.kind];
            const dx = g.x - z.x;
            const dz = g.z - z.z;
            if (dx * dx + dz * dz < (def.r + 0.25) ** 2 && g.y < 2 * def.size) {
              boom = true;
              break;
            }
          }
        }
      }
      this.view.smoke(g.x, g.y, g.z);
      if (!boom) continue;
      this.grenades.splice(i, 1);
      this.explode(g.x, Math.max(0.1, g.y), g.z, this.volumeAt(g.x, g.z));
      if (!g.mine) continue;
      const w = WEAPONS[g.weapon];
      const blast = w.blast ?? 5;
      const mul = damageMul(this.world.upgrades[0]);
      let any = false;
      for (const z of this.zviews.values()) {
        if (z.dying) continue;
        const d = Math.hypot(z.x - g.x, z.z - g.z);
        if (d > blast + ZOMBIES[z.kind].r) continue;
        const dmg = Math.round(w.damage * mul * (1 - (0.6 * Math.min(d, blast)) / blast));
        const hit = { zid: z.id, weapon: w.id, damage: dmg, head: false, x: z.x, y: 1, z: z.z };
        this.net.send(encodeHit(hit));
        if (this.director) this.director.hit(z.id, dmg, false, this.net.id, w.id);
        z.flash = 1;
        this.view.floater(z.x, 2, z.z, `${dmg}`, "#ffb36b", false);
        any = true;
      }
      if (any) {
        this.hitMark = { t: now, head: false, kill: false };
        this.audio.play("hit");
      }
    }
  }

  explode(x: number, y: number, z: number, vol: number): void {
    this.view.explosion(x, y, z);
    this.audio.play("boom", vol);
    const d = Math.hypot(x - this.me.x, z - this.me.z);
    this.shake = Math.min(1, this.shake + Math.max(0, 1 - d / 30) * 0.8);
  }

  private updateShells(now: number): void {
    for (let i = this.shells.length - 1; i >= 0; i--) {
      const s = this.shells[i];
      if (!s.whistled && now > s.t - 1100) {
        s.whistled = true;
        this.audio.play("whistle", Math.max(0.3, this.volumeAt(s.x, s.z)));
      }
      if (now >= s.t) {
        this.shells.splice(i, 1);
        this.explode(s.x, 0.2, s.z, this.volumeAt(s.x, s.z));
        this.view.decal(s.x, s.z, 2, 3.2);
      }
    }
  }

  // ---- zombies as seen here -----------------------------------------------------------

  private syncFromDirector(now: number): void {
    const d = this.director!;
    const live = new Set<number>();
    for (const z of d.zombies) {
      live.add(z.id);
      this.upsertZombie(z.id, z.kind, z.x, z.z, z.yaw, z.hp / z.maxHp, z.swingAt > 0 || now - z.lastSwing < 250, now);
    }
    this.pruneZombies(live, now);
    this.applyWorld(d.run, d.phase, d.wave, d.phaseEnd, d.pool, d.toSpawn + d.zombies.length, d.upgrades);
  }

  private interpolate(now: number): void {
    const snaps = this.snaps;
    if (!snaps.length) return;
    const t = now - ZOMBIE_DELAY;
    let i = snaps.length - 1;
    while (i > 0 && snaps[i].t > t) i--;
    const a = snaps[i];
    const b = snaps[Math.min(i + 1, snaps.length - 1)];
    const k = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 1;
    const live = new Set<number>();
    for (const zb of b.zombies) {
      const za = a.map.get(zb.id) ?? zb;
      live.add(zb.id);
      let dy = zb.yaw - za.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.upsertZombie(zb.id, zb.kind, za.x + (zb.x - za.x) * k, za.z + (zb.z - za.z) * k, za.yaw + dy * k, zb.hp, zb.attacking, now);
    }
    // Zombies still alive in the older snapshot also stay until the newer one is reached.
    if (a !== b) for (const za of a.zombies) live.add(za.id);
    this.pruneZombies(live, now);
  }

  private upsertZombie(id: number, kind: number, x: number, z: number, yaw: number, hp: number, attacking: boolean, now: number): void {
    let v = this.zviews.get(id);
    if (!v) {
      if (this.recentlyDead.has(id)) return;
      v = { id, kind, x, z, yaw, hp, attacking, attack: 0, phase: Math.random() * 6, seen: now, dying: 0, flash: 0 };
      // Only the ones that walk out of the fog climb out of the earth.
      if (Math.hypot(x, z) < 80) v.seen = now - 5000;
      this.zviews.set(id, v);
    }
    if (v.dying) return;
    const moved = Math.hypot(x - v.x, z - v.z);
    v.phase += moved * (kind === 1 ? 2.3 : 1.9) / (ZOMBIES[kind]?.size ?? 1);
    v.x = x;
    v.z = z;
    v.yaw = yaw;
    v.hp = hp;
    v.kind = kind;
    v.attacking = attacking;
  }

  private pruneZombies(live: Set<number>, now: number): void {
    for (const [id, v] of this.zviews) {
      if (v.dying) {
        if (now - v.dying > 2600) this.zviews.delete(id);
      } else if (!live.has(id)) this.zviews.delete(id);
    }
    for (const [id, t] of this.recentlyDead) if (now - t > 4000) this.recentlyDead.delete(id);
  }

  private updateSurvivors(now: number, dt: number): void {
    const t = now - INTERP_DELAY;
    for (const r of this.survivors.values()) {
      r.muzzle = Math.max(0, r.muzzle - dt * 12);
      const b = r.buf;
      if (!b.length) continue;
      let i = b.length - 1;
      while (i > 0 && b[i - 1].t > t) i--;
      let s: StateMsg;
      const px = r.x;
      const pz = r.z;
      if (t >= b[b.length - 1].t || i === 0) {
        s = t >= b[b.length - 1].t ? b[b.length - 1] : b[0];
        Object.assign(r, { x: s.x, y: s.y, z: s.z, yaw: s.yaw, pitch: s.pitch });
      } else {
        const s0 = b[i - 1];
        const s1 = b[i];
        const k = (t - s0.t) / (s1.t - s0.t);
        let dy = s1.yaw - s0.yaw;
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        const jump = Math.hypot(s1.x - s0.x, s1.z - s0.z) > 8;
        r.x = jump ? s1.x : s0.x + (s1.x - s0.x) * k;
        r.y = s0.y + (s1.y - s0.y) * k;
        r.z = jump ? s1.z : s0.z + (s1.z - s0.z) * k;
        r.yaw = s0.yaw + dy * k;
        r.pitch = s0.pitch + (s1.pitch - s0.pitch) * k;
      }
      r.phase += Math.hypot(r.x - px, r.z - pz) * 1.7;
      while (b.length > 2 && b[1].t < t - 500) b.shift();
    }
  }

  volumeAt(x: number, z: number): number {
    const d = Math.hypot(x - this.me.x, z - this.me.z);
    return Math.max(0, 1 - d / 90);
  }

  // ---- frame ------------------------------------------------------------------------

  private frame = (ts: number): void => {
    if (this.stopped) return;
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.05, this.lastFrame ? (ts - this.lastFrame) / 1000 : 0.016);
    this.lastFrame = ts;
    const now = this.net.now();
    if (this.director) {
      this.director.tick(now, dt);
      this.syncFromDirector(now);
    } else this.interpolate(now);
    this.updateMe(dt, now);
    this.updateSurvivors(now, dt);
    this.updateGrenades(dt, now);
    this.updateShells(now);
    for (const z of this.zviews.values()) {
      z.flash = Math.max(0, z.flash - dt * 7);
      z.attack += ((z.attacking ? 1 : 0) - z.attack) * Math.min(1, dt * 10);
    }
    if (now > this.groanAt) {
      this.groanAt = now + 900 + Math.random() * 2200;
      let near: ZView | null = null;
      let best = 30;
      for (const z of this.zviews.values()) {
        const d = Math.hypot(z.x - this.me.x, z.z - this.me.z);
        if (!z.dying && d < best && Math.random() < 0.5) {
          best = d;
          near = z;
        }
      }
      if (near) this.audio.play("groan", 0.25 + 0.75 * (1 - best / 30));
    }
    if (this.synced && now - this.lastSend >= SEND_INTERVAL) this.sendState(now);
    this.shownPool += (this.world.pool - this.shownPool) * Math.min(1, dt * 8);
    if (Math.abs(this.world.pool - this.shownPool) < 1) this.shownPool = this.world.pool;
    this.gun.kick *= Math.pow(0.0008, dt);
    this.gun.flash = Math.max(0, this.gun.flash - dt * 14);
    this.shake *= Math.pow(0.02, dt);
    this.hurt = Math.max(0, this.hurt - dt * 1.4);
    this.view.draw(now, dt);
    this.hud.update(now);
  };

  private backgroundTick(): void {
    const now = this.net.now();
    if (!document.hidden) {
      this.lastBg = now;
      return;
    }
    if (!this.director) return;
    let left = Math.min(2, (now - (this.lastBg || now)) / 1000);
    this.lastBg = now;
    while (left > 0) {
      const dt = Math.min(0.05, left);
      left -= dt;
      this.director.tick(now, dt);
    }
    this.syncFromDirector(now);
    if (now - this.lastSend >= SEND_INTERVAL) this.sendState(now);
  }

  // ---- input ----------------------------------------------------------------------

  requestLock(): void {
    const c = this.view.canvas;
    try {
      const p = c.requestPointerLock() as unknown;
      if (p instanceof Promise) p.catch(() => undefined);
    } catch {
      // Not allowed right now (no user gesture).
    }
  }

  toggleShop(open = !this.shopOpen): void {
    this.shopOpen = open;
    this.trigger = false;
    this.hud.showShop(open);
    if (open && document.pointerLockElement) document.exitPointerLock();
    if (!open) this.requestLock();
  }

  setSens(v: number): void {
    this.sens = v;
    try {
      localStorage.setItem("horde.sens", String(v));
    } catch {
      // ignore
    }
  }

  private bindInput(): void {
    const canvas = this.view.canvas;
    const onKey = (e: KeyboardEvent, down: boolean) => {
      if (this.typing || e.target instanceof HTMLInputElement) return;
      if (!down) {
        this.keys.delete(e.code);
        return;
      }
      this.audio.unlock();
      if (e.code === "Enter") {
        e.preventDefault();
        this.trigger = false;
        this.hud.openChat();
        return;
      }
      if (e.code === "Tab") e.preventDefault();
      if (e.repeat) return;
      const now = this.net.now();
      if (e.code === "KeyB" || e.code === "Tab") this.toggleShop();
      else if (e.code === "Escape" && this.shopOpen) this.toggleShop(false);
      else if (e.code === "KeyR") this.reload(now);
      else if (e.code === "KeyQ") this.equip(this.gun.last, now);
      else if (e.code === "KeyM") this.audio.toggle();
      else if (e.code === "KeyH") this.hud.toggleHelp();
      else if (/^Digit[1-9]$/.test(e.code)) {
        this.equip(Number(e.code.slice(5)) - 1, now);
      }
      if (e.code === "Space") e.preventDefault();
      this.keys.add(e.code);
    };
    const kd = (e: KeyboardEvent) => onKey(e, true);
    const ku = (e: KeyboardEvent) => onKey(e, false);
    const mm = (e: MouseEvent) => {
      if (!this.locked || !this.me.alive) return;
      this.me.yaw += e.movementX * this.sens;
      this.me.pitch = Math.max(-1.45, Math.min(1.45, this.me.pitch - e.movementY * this.sens));
    };
    const md = (e: MouseEvent) => {
      this.audio.unlock();
      if (!this.locked) {
        if (!this.shopOpen && !this.typing) this.requestLock();
        return;
      }
      if (e.button === 0) this.trigger = true;
      if (e.button === 2) this.reload(this.net.now());
    };
    const mu = (e: MouseEvent) => {
      if (e.button === 0) this.trigger = false;
    };
    const wheel = (e: WheelEvent) => {
      if (!this.locked) return;
      this.cycle(e.deltaY > 0 ? 1 : -1, this.net.now());
    };
    const lockChange = () => {
      this.locked = document.pointerLockElement === canvas;
      if (!this.locked) {
        this.trigger = false;
        this.keys.clear();
      }
    };
    const blur = () => {
      this.keys.clear();
      this.trigger = false;
    };
    const ctxMenu = (e: Event) => e.preventDefault();
    window.addEventListener("keydown", kd);
    window.addEventListener("keyup", ku);
    window.addEventListener("mousemove", mm);
    canvas.addEventListener("mousedown", md);
    window.addEventListener("mouseup", mu);
    canvas.addEventListener("wheel", wheel, { passive: true });
    document.addEventListener("pointerlockchange", lockChange);
    window.addEventListener("blur", blur);
    canvas.addEventListener("contextmenu", ctxMenu);
    this.unsubs.push(() => {
      window.removeEventListener("keydown", kd);
      window.removeEventListener("keyup", ku);
      window.removeEventListener("mousemove", mm);
      canvas.removeEventListener("mousedown", md);
      window.removeEventListener("mouseup", mu);
      canvas.removeEventListener("wheel", wheel);
      document.removeEventListener("pointerlockchange", lockChange);
      window.removeEventListener("blur", blur);
      canvas.removeEventListener("contextmenu", ctxMenu);
    });
  }
}

/** A direction near `f`, spread by up to `s` radians. */
function jitter(f: [number, number, number], s: number): { x: number; y: number; z: number } {
  if (!s) return { x: f[0], y: f[1], z: f[2] };
  // Two axes perpendicular to f.
  let ux = -f[2];
  let uz = f[0];
  const ul = Math.hypot(ux, uz) || 1;
  ux /= ul;
  uz /= ul;
  const vx = f[1] * uz;
  const vy = f[2] * ux - f[0] * uz;
  const vz = -f[1] * ux;
  const a = Math.random() * Math.PI * 2;
  const r = Math.sqrt(Math.random()) * s;
  const x = f[0] + (ux * Math.cos(a) + vx * Math.sin(a)) * r;
  const y = f[1] + vy * Math.sin(a) * r;
  const z = f[2] + (uz * Math.cos(a) + vz * Math.sin(a)) * r;
  const l = Math.hypot(x, y, z);
  return { x: x / l, y: y / l, z: z / l };
}

function raySphere(o: [number, number, number], d: { x: number; y: number; z: number }, cx: number, cy: number, cz: number, r: number): number {
  const ox = o[0] - cx;
  const oy = o[1] - cy;
  const oz = o[2] - cz;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const c = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - c;
  if (disc < 0) return Infinity;
  const t = -b - Math.sqrt(disc);
  return t >= 0 ? t : Infinity;
}

function roman(n: number): string {
  return ["", "I", "II", "III", "IV", "V", "VI"][n] ?? String(n);
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
