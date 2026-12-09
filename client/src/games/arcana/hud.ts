// HTML overlay for Arcana: top bar, scoreboard, hall of fame, kill feed, chat, perk cards.

import { esc, type Game } from "./game";

export class Hud {
  private el: HTMLElement;
  private board: HTMLElement;
  private fame: HTMLElement;
  private feedEl: HTMLElement;
  private chatLog: HTMLElement;
  private chatInput: HTMLInputElement;
  private perks: HTMLElement;
  private help: HTMLElement;
  private info: HTMLElement;
  private lastSlow = 0;
  private perkKey = "";

  constructor(
    private game: Game,
    root: HTMLElement,
  ) {
    this.el = document.createElement("div");
    this.el.className = "arcana-hud";
    this.el.innerHTML = `
      <div class="hud-top">
        <button class="hud-leave" title="Back to the lobby">← Lobby</button>
        <div class="hud-info"></div>
        <button class="hud-help-btn" title="Controls (H)">?</button>
      </div>
      <div class="hud-right">
        <div class="hud-panel hud-board"></div>
        <div class="hud-panel hud-fame"></div>
      </div>
      <div class="hud-feed"></div>
      <div class="hud-chat">
        <div class="hud-chat-log"></div>
        <input class="hud-chat-input" maxlength="200" placeholder="Say something… (Enter to send, Esc to cancel)" />
      </div>
      <div class="hud-perks"></div>
      <div class="hud-help hud-panel">
        <h3>Controls</h3>
        <dl>
          <dt>WASD</dt><dd>Move</dd>
          <dt>Left mouse</dt><dd>Firebolt</dd>
          <dt>Right mouse</dt><dd>Frost Lance (level 2)</dd>
          <dt>Space / Shift</dt><dd>Blink (level 3)</dd>
          <dt>Q</dt><dd>Arcane Nova (level 4)</dd>
          <dt>E</dt><dd>Meteor (level 6)</dd>
          <dt>1 2 3</dt><dd>Choose a perk on level up</dd>
          <dt>Enter</dt><dd>Chat</dd>
          <dt>M</dt><dd>Mute</dd>
        </dl>
        <p>Hits and kills grant experience. Every level makes you stronger and lets you pick a perk.</p>
      </div>`;
    root.appendChild(this.el);
    const q = <T extends HTMLElement>(s: string) => this.el.querySelector(s) as T;
    this.board = q(".hud-board");
    this.fame = q(".hud-fame");
    this.feedEl = q(".hud-feed");
    this.chatLog = q(".hud-chat-log");
    this.chatInput = q<HTMLInputElement>(".hud-chat-input");
    this.perks = q(".hud-perks");
    this.help = q(".hud-help");
    this.info = q(".hud-info");
    q(".hud-leave").addEventListener("click", () => game.ctx.exit());
    q(".hud-help-btn").addEventListener("click", () => this.toggleHelp());
    let seenHelp = false;
    try {
      seenHelp = localStorage.getItem("arcana.help") === "1";
      localStorage.setItem("arcana.help", "1");
    } catch {
      // ignore
    }
    this.help.classList.toggle("open", !seenHelp);
    this.chatInput.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        game.sendChat(this.chatInput.value);
        this.closeChat();
      } else if (e.key === "Escape") this.closeChat();
    });
    this.chatInput.addEventListener("blur", () => this.closeChat());
    this.perks.addEventListener("click", (e) => {
      const card = (e.target as HTMLElement).closest<HTMLElement>("[data-perk]");
      if (card) game.pickPerk(Number(card.dataset.perk));
    });
  }

  destroy(): void {
    this.el.remove();
  }

  toggleHelp(): void {
    this.help.classList.toggle("open");
  }

  hideHelp(): void {
    this.help.classList.remove("open");
  }

  openChat(): void {
    this.game.typing = true;
    this.game.keys.clear();
    this.el.classList.add("chatting");
    this.chatInput.value = "";
    this.chatInput.focus();
  }

  private closeChat(): void {
    this.game.typing = false;
    this.el.classList.remove("chatting");
    this.chatInput.blur();
  }

  feed(html: string): void {
    const item = document.createElement("div");
    item.className = "hud-feed-item";
    item.innerHTML = html;
    this.feedEl.prepend(item);
    while (this.feedEl.children.length > 6) this.feedEl.lastElementChild!.remove();
    setTimeout(() => item.classList.add("fade"), 6000);
    setTimeout(() => item.remove(), 7000);
  }

  chat(name: string, text: string, color: string, old: boolean, at?: number): void {
    const line = document.createElement("div");
    line.className = old ? "hud-chat-line old" : "hud-chat-line";
    const time = at ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    line.innerHTML = `<span class="t">${time}</span> <b style="color:${color}">${esc(name)}</b> ${esc(text)}`;
    this.chatLog.appendChild(line);
    while (this.chatLog.children.length > 60) this.chatLog.firstElementChild!.remove();
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
  }

  update(now: number): void {
    const game = this.game;
    // Perk cards change rarely; rebuild only when the offer changes.
    const key = game.pendingPerks > 0 ? game.perkOffer.map((p) => p.id).join(",") + `:${game.pendingPerks}` : "";
    if (key !== this.perkKey) {
      this.perkKey = key;
      this.perks.innerHTML = key
        ? `<div class="hud-perks-title">Choose a perk${game.pendingPerks > 1 ? ` (${game.pendingPerks} left)` : ""}</div>` +
          game.perkOffer
            .map((p, i) => `<button class="perk" data-perk="${i}"><span class="k">${i + 1}</span><span class="g">${p.glyph}</span><b>${p.name}</b><small>${p.text}</small></button>`)
            .join("")
        : "";
    }
    if (now - this.lastSlow < 250) return;
    this.lastSlow = now;
    const net = game.net;
    const me = game.me;
    this.info.innerHTML = `<b>${esc(game.title)}</b> · ${esc(game.ctx.room)} · ${net.peers.size} wizard${net.peers.size === 1 ? "" : "s"} · <span class="${net.rtt > 120 ? "bad" : ""}">${Math.round(net.rtt)} ms</span>`;
    const rows = [
      { name: game.ctx.name, level: me.level, kills: me.kills, deaths: me.deaths, color: game.color, self: true },
      ...[...game.remotes.values()].map((r) => ({ name: r.name, level: r.level, kills: r.kills, deaths: r.deaths, color: r.color, self: false })),
    ].sort((a, b) => b.kills - a.kills || b.level - a.level);
    this.board.innerHTML =
      `<h4>In the arena</h4><table>` +
      rows
        .map((r) => `<tr class="${r.self ? "self" : ""}"><td><i style="background:${r.color}"></i>${esc(r.name)}</td><td>Lv ${r.level}</td><td>${r.kills}/${r.deaths}</td></tr>`)
        .join("") +
      `</table>`;
    const top = [...game.fame.values()].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths).slice(0, 5);
    this.fame.innerHTML = top.length
      ? `<h4>Hall of fame</h4><table>${top.map((f) => `<tr><td>${esc(f.name)}</td><td>${f.kills} kill${f.kills === 1 ? "" : "s"}</td></tr>`).join("")}</table>`
      : `<h4>Hall of fame</h4><p class="muted">No duels fought here yet.</p>`;
  }
}
