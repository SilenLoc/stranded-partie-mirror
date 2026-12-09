// The Partie shell: entry code → name → dashboard → game.
// Routes: `#/` dashboard, `#/play/<game>/<room>` in a game (shareable links).

import "./style.css";
import { GAMES, findGame } from "./games";
import type { GameModule } from "./games/types";
import { Partie, type RoomSummary } from "./net";

const app = document.getElementById("app")!;

const store = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(`partie.${k}`);
    } catch {
      return null;
    }
  },
  set(k: string, v: string | null): void {
    try {
      if (v === null) localStorage.removeItem(`partie.${k}`);
      else localStorage.setItem(`partie.${k}`, v);
    } catch {
      // storage unavailable: values live for this page only
    }
  },
};

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

let uid = store.get("uid");
if (!uid) {
  uid = randomId();
  store.set("uid", uid);
}
let token = store.get("token");
let name = store.get("name");
let adminToken = store.get("admin");
let net: Partie | null = null;
let cleanup: (() => void) | null = null;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string | null | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (v !== undefined && v !== false) el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids) if (kid) el.append(kid);
  return el;
}

/** Replace the page. `view` picks the stylesheet half: the wabi-sabi shell or a game's own look. */
function swap(view: "shell" | "game", ...nodes: Node[]): void {
  cleanup?.();
  cleanup = null;
  document.body.dataset.view = view;
  app.replaceChildren(...nodes);
}

function toast(text: string): void {
  const t = h("div", { class: "toast" }, text);
  document.body.append(t);
  setTimeout(() => t.classList.add("show"), 10);
  setTimeout(() => t.remove(), 3500);
}

function brand(): HTMLElement {
  return h("div", { class: "brand" }, "partie");
}

/** Login and name screens: a quiet card set off-centre. */
function gate(form: HTMLElement): HTMLElement {
  return h("main", { class: "shell gate-page" }, form);
}

// Card art: a tea-stained field crossed by a gold kintsugi seam, with one fine branch off it.
const GAME_ART = `<svg viewBox="0 0 400 140" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
  <g class="seam" fill="none" stroke="var(--gold)" stroke-linejoin="round" stroke-linecap="round">
    <path d="M-4 97 L52 91 L83 99 L131 92 L170 104 L214 96 L251 101 L297 89 L338 95 L404 86" stroke-width="1.6"/>
    <path d="M170 104 L184 118 L179 131 L192 146" stroke-width="1"/>
  </g>
</svg>`;

// ---- entry code -----------------------------------------------------------

function loginView(): void {
  const input = h("input", { type: "password", placeholder: "Entry code", autocomplete: "current-password", required: true });
  const err = h("p", { class: "error" });
  const button = h("button", { type: "submit" }, "Enter");
  const form = h(
    "form",
    {
      class: "card gate",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        button.disabled = true;
        err.textContent = "";
        try {
          const res = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: input.value }) });
          if (!res.ok) {
            err.textContent = res.status === 429 ? "Too many attempts. Wait a few minutes." : "That code is not right.";
            return;
          }
          token = (await res.json()).token as string;
          store.set("token", token);
          route();
        } catch {
          err.textContent = "Could not reach the server.";
        } finally {
          button.disabled = false;
        }
      },
    },
    brand(),
    h("p", { class: "muted" }, "Enter the code you were given to join the party."),
    input,
    button,
    err,
  );
  swap("shell", gate(form));
  input.focus();
}

// ---- name ------------------------------------------------------------------

function nameView(): void {
  const input = h("input", { placeholder: "Your name", maxlength: 24, required: true, value: name ?? "" });
  const form = h(
    "form",
    {
      class: "card gate",
      onsubmit: (e: Event) => {
        e.preventDefault();
        const v = input.value.trim();
        if (!v) return;
        name = v;
        store.set("name", v);
        net?.setName(v);
        route();
      },
    },
    brand(),
    h("p", { class: "muted" }, "What should the others call you? Your name is only stored in this browser."),
    input,
    h("button", { type: "submit" }, "Continue"),
  );
  swap("shell", gate(form));
  input.focus();
  input.select();
}

// ---- connection ------------------------------------------------------------

function ensureNet(): Partie {
  if (net) return net;
  net = new Partie(token!, name!, uid!);
  net.on("status", (s) => {
    document.body.dataset.status = s;
    if (s === "unauthorized") {
      net?.close();
      net = null;
      token = null;
      store.set("token", null);
      toast("The entry code changed. Please enter the new one.");
      route();
    }
  });
  net.on("error", (e) => toast(e.msg));
  net.on("admin", (on) => {
    // Refused while we still hold a token: the admin code was changed.
    if (on || !adminToken) return;
    adminToken = null;
    store.set("admin", null);
    toast("The admin code changed. Unlock admin mode again with the new one.");
  });
  net.setAdmin(adminToken);
  net.connect();
  return net;
}

function whenOnline(n: Partie): Promise<void> {
  if (n.status === "online") return Promise.resolve();
  return new Promise((resolve) => {
    const off = n.on("status", (s) => {
      if (s === "online") {
        off();
        resolve();
      }
    });
  });
}

// ---- dashboard -------------------------------------------------------------

function ago(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** Swap the admin code for an admin token and turn admin mode on. Returns an error to show, or null. */
async function unlockAdmin(n: Partie, code: string): Promise<string | null> {
  try {
    const res = await fetch("/api/admin", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ code }),
    });
    if (res.status === 404) return "Admin mode is not enabled on this server.";
    if (res.status === 429) return "Too many attempts. Wait a few minutes.";
    if (!res.ok) return "That admin code is not right.";
    adminToken = (await res.json()).token as string;
    store.set("admin", adminToken);
    n.setAdmin(adminToken);
    return null;
  } catch {
    return "Could not reach the server.";
  }
}

function lockAdmin(n: Partie): void {
  adminToken = null;
  store.set("admin", null);
  n.setAdmin(null);
}

/** Fill `box` with a QR code that signs a phone in with the current session (admins only). */
async function showJoinQr(box: HTMLElement): Promise<void> {
  box.replaceChildren(h("p", { class: "muted" }, "Making the code…"));
  try {
    const res = await fetch(`/api/join-qr?base=${encodeURIComponent(location.origin)}`, {
      headers: { authorization: `Bearer ${token}`, "x-admin-token": adminToken ?? "" },
    });
    if (!res.ok) throw new Error(String(res.status));
    const svg = await res.text();
    box.replaceChildren(
      h("img", { class: "join-qr-img", alt: "QR code to join the party", src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` }),
      h("p", { class: "muted" }, "Scanning this joins without the entry code. Changing the entry code makes it stop working."),
    );
  } catch {
    box.replaceChildren(h("p", { class: "error" }, "Could not make the code. Try leaving and unlocking admin mode again."));
  }
}

function dashboard(): void {
  const n = ensureNet();
  const rooms = new Map<string, RoomSummary>();
  const lists = new Map<string, HTMLElement>();
  const status = h("span", { class: "status" });
  const updateStatus = () => {
    status.textContent = n.status === "online" ? `online · ${Math.round(n.rtt)} ms` : n.status;
    status.dataset.s = n.status;
  };
  updateStatus();

  const renderRooms = (game: GameModule) => {
    const list = lists.get(game.id);
    if (!list) return;
    const mine = [...rooms.values()]
      .filter((r) => r.game === game.id)
      .sort((a, b) => b.players - a.players || b.last_active - a.last_active)
      .slice(0, 8);
    list.replaceChildren(
      ...(mine.length
        ? mine.map((r) => {
            const max = r.max ?? game.maxPlayers;
            const full = r.players >= max;
            return h(
              "li",
              { class: r.players ? "live" : "" },
              h("span", { class: "room-name" }, r.room),
              h("span", { class: "room-meta" }, r.players ? `${r.players}/${max} playing` : `quiet · ${ago(r.last_active)}`),
              h("a", { class: full ? "btn small disabled" : "btn small", href: full ? undefined : `#/play/${game.id}/${encodeURIComponent(r.room)}` }, full ? "Full" : "Join"),
              (r.mine || n.admin) &&
                h(
                  "button",
                  {
                    class: "small danger",
                    title: r.mine ? "Delete this room" : "Delete this room (admin)",
                    onclick: () => {
                      const who = r.players ? ` The ${r.players} player${r.players > 1 ? "s" : ""} in it will be sent out.` : "";
                      const as = r.mine ? "" : " You did not create it; you are deleting it as admin.";
                      if (confirm(`Delete "${r.room}" and its history?${who}${as}`)) n.deleteRoom(game.id, r.room);
                    },
                  },
                  "Delete",
                ),
            );
          })
        : [h("li", { class: "empty" }, "No rooms yet. Start one!")]),
    );
  };

  const art = () => {
    const el = h("div", { class: "game-art" });
    el.innerHTML = GAME_ART;
    return el;
  };

  const cards = GAMES.map((game) => {
    const list = h("ul", { class: "rooms" });
    lists.set(game.id, list);
    const roomInput = h("input", { placeholder: "New room name", maxlength: 32, pattern: "[A-Za-z0-9 _\\-]+" });
    const busiest = () => [...rooms.values()].filter((r) => r.game === game.id && r.players < (r.max ?? game.maxPlayers)).sort((a, b) => b.players - a.players)[0];
    return h(
      "article",
      { class: "card game-card" },
      art(),
      h("h2", {}, game.title),
      h("p", { class: "tagline" }, game.tagline),
      h("p", { class: "muted" }, game.description),
      h("div", { class: "chips" }, ...game.controls.map(([k, v]) => h("span", { class: "chip" }, h("kbd", {}, k), ` ${v}`))),
      h(
        "div",
        { class: "actions" },
        h("button", { onclick: () => (location.hash = `#/play/${game.id}/${encodeURIComponent(busiest()?.room ?? "main")}`) }, "Quick play"),
      ),
      h("h3", {}, "Rooms"),
      list,
      h(
        "form",
        {
          class: "new-room",
          onsubmit: (e: Event) => {
            e.preventDefault();
            const v = roomInput.value.trim();
            if (!/^[A-Za-z0-9 _-]{1,32}$/.test(v)) return toast("Room names use letters, digits, spaces, - and _.");
            location.hash = `#/play/${game.id}/${encodeURIComponent(v)}`;
          },
        },
        roomInput,
        h("button", { type: "submit", class: "secondary" }, "Create"),
      ),
    );
  });

  const nameBtn = h("button", { class: "link", onclick: () => nameView() }, "change");
  const adminBadge = h("span", { class: "admin-badge", title: "Admin mode: you can delete any room" }, "admin");
  const adminSlot = h("div", { class: "admin" });
  let unlocking = false;
  const joinBox = h("div", { class: "join-qr", hidden: true });
  const toggleJoinQr = () => {
    joinBox.hidden = !joinBox.hidden;
    if (!joinBox.hidden) void showJoinQr(joinBox);
  };
  const renderAdmin = () => {
    adminBadge.hidden = !n.admin;
    if (n.admin) {
      unlocking = false;
      adminSlot.replaceChildren(
        h("span", {}, "Admin mode is on. "),
        h("button", { class: "link", onclick: toggleJoinQr }, "join QR"),
        " ",
        h("button", { class: "link", onclick: () => lockAdmin(n) }, "Leave admin mode"),
        joinBox,
      );
    } else if (unlocking) {
      const input = h("input", { type: "password", placeholder: "Admin code", autocomplete: "off", required: true });
      const err = h("span", { class: "error" });
      const submit = h("button", { type: "submit", class: "secondary small" }, "Unlock");
      adminSlot.replaceChildren(
        h(
          "form",
          {
            class: "admin-form",
            onsubmit: async (e: Event) => {
              e.preventDefault();
              submit.disabled = true;
              err.textContent = (await unlockAdmin(n, input.value)) ?? "";
              submit.disabled = false;
            },
          },
          input,
          submit,
          h("button", { type: "button", class: "link", onclick: () => ((unlocking = false), renderAdmin()) }, "cancel"),
          err,
        ),
      );
      input.focus();
    } else {
      adminSlot.replaceChildren(h("button", { class: "link", onclick: () => ((unlocking = true), renderAdmin()) }, "admin"));
    }
  };
  renderAdmin();
  swap(
    "shell",
    h(
      "div",
      { class: "shell dash" },
      h("header", {}, brand(), h("div", { class: "who" }, h("span", {}, "Playing as "), h("b", {}, name!), " ", nameBtn, adminBadge), status),
      h("main", { class: "games" }, h("h1", {}, "Choose a game"), h("div", { class: "grid" }, ...cards)),
      h("footer", { class: "muted" }, h("span", {}, "partie · a tiny real-time game shell"), adminSlot),
    ),
  );

  const refresh = async () => {
    await whenOnline(n);
    n.lobby(true);
    for (const r of await n.rooms()) rooms.set(`${r.game}/${r.room}`, r);
    GAMES.forEach(renderRooms);
  };
  void refresh();
  const offs = [
    n.on("room", (r) => {
      rooms.set(`${r.game}/${r.room}`, r);
      const g = findGame(r.game);
      if (g) renderRooms(g);
    }),
    n.on("deleted", (d) => {
      if (!rooms.delete(`${d.game}/${d.room}`)) return;
      const g = findGame(d.game);
      if (g) renderRooms(g);
    }),
    n.on("status", (s) => {
      updateStatus();
      if (s === "online") void refresh();
    }),
    n.on("admin", () => {
      renderAdmin();
      GAMES.forEach(renderRooms);
    }),
  ];
  const timer = setInterval(updateStatus, 1000);
  GAMES.forEach(renderRooms);
  cleanup = () => {
    offs.forEach((o) => o());
    clearInterval(timer);
    n.lobby(false);
  };
}

// ---- game ------------------------------------------------------------------

function play(game: GameModule, room: string): void {
  const n = ensureNet();
  const root = h("div", { class: "game-root" });
  swap("game", root);
  const dispose = game.mount({
    net: n,
    root,
    name: name!,
    uid: uid!,
    room,
    exit: () => {
      location.hash = "#/";
    },
  });
  let left = false;
  const offDeleted = n.on("deleted", (d) => {
    if (d.game !== game.id || d.room !== room) return;
    toast("This room was deleted.");
    location.hash = "#/";
  });
  cleanup = () => {
    left = true;
    offDeleted();
    dispose();
    n.leave();
  };
  void whenOnline(n).then(() => {
    if (left) return;
    n.join(game.id, room, game.maxPlayers).catch((err: Error) => {
      // "deleted" is reported by the `deleted` handler above.
      if (left || err.message === "superseded" || err.message === "deleted") return;
      toast(err.message);
      location.hash = "#/";
    });
  });
}

// ---- router ------------------------------------------------------------------

function route(): void {
  if (!token) return loginView();
  if (!name) return nameView();
  const m = location.hash.match(/^#\/play\/([a-z0-9-]+)\/(.+)$/);
  if (m) {
    const game = findGame(m[1]);
    const room = decodeURIComponent(m[2]);
    if (game && /^[A-Za-z0-9 _-]{1,32}$/.test(room)) return play(game, room);
    location.hash = "#/";
    return;
  }
  dashboard();
}

/** A `#join=<token>` link (the admin's join QR) signs this browser in without the entry code. */
async function takeJoinLink(): Promise<void> {
  const m = location.hash.match(/^#join=([0-9a-f]{64})$/);
  if (!m) return;
  history.replaceState(null, "", location.pathname + location.search);
  const res = await fetch("/api/session", { headers: { authorization: `Bearer ${m[1]}` } }).catch(() => null);
  if (res?.status === 204) {
    token = m[1];
    store.set("token", token);
  } else {
    toast("That join link is no longer valid.");
  }
}

// Validate a stored token before showing anything that needs it.
async function start(): Promise<void> {
  await takeJoinLink();
  if (token) {
    const res = await fetch("/api/session", { headers: { authorization: `Bearer ${token}` } }).catch(() => null);
    if (res && res.status === 401) {
      token = null;
      store.set("token", null);
    }
  }
  route();
}

// A join link opened while the page is already up has to be taken before routing.
window.addEventListener("hashchange", () => {
  if (location.hash.startsWith("#join=")) void start();
  else route();
});
void start();
