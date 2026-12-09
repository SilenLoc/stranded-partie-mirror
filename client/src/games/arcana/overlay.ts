// The screen-space HUD drawn on a 2D canvas: spell bar, health/mana/xp bars,
// minimap, banner, death screen and vignette. Shared by the 2D and 3D renderers.

import { MAX_LEVEL, OBSTACLES, SPELLS, SPELL_ORDER, WORLD_H, WORLD_W, xpToNext } from "./data";
import type { Game } from "./game";
import { Flag } from "./wire";

const TAU = Math.PI * 2;
const glows = new Map<string, HTMLCanvasElement>();

/** A cached soft radial glow sprite (white core fading into `color`). */
export function glow(color: string): HTMLCanvasElement {
  let c = glows.get(color);
  if (c) return c;
  c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  // Canvas normalises any opaque colour (hsl, names) to #rrggbb, so alpha can be appended.
  g.fillStyle = color;
  const hex = g.fillStyle;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.18, hex);
  grad.addColorStop(0.45, hex + "55");
  grad.addColorStop(1, hex + "00");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  glows.set(color, c);
  return c;
}

export function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.roundRect(x, y, w, h, Math.min(r, h / 2, w / 2));
}

export class Overlay {
  private banner = { text: "", t: -1e9 };
  private time = 0;

  constructor(private game: Game) {}

  announce(text: string): void {
    this.banner = { text, t: this.time };
  }

  /** Draw in CSS pixels; the caller sets the device-pixel transform. */
  draw(g: CanvasRenderingContext2D, w: number, h: number, now: number, dt: number): void {
    this.time += dt;
    this.drawVignette(g, w, h);
    this.drawHud(g, w, h, now);
  }

  private drawVignette(g: CanvasRenderingContext2D, w: number, h: number): void {
    const grad = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, "rgba(0,0,0,0.55)");
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    if (this.game.hurtFlash > 0) {
      g.fillStyle = `rgba(200,20,30,${this.game.hurtFlash * 0.25})`;
      g.fillRect(0, 0, w, h);
    }
  }

  private drawHud(g: CanvasRenderingContext2D, w: number, h: number, now: number): void {
    const game = this.game;
    const me = game.me;
    const st = game.st;
    const cx = w / 2;
    const bottom = h - 18;

    // Spell bar.
    const size = 52;
    const gap = 8;
    const total = SPELL_ORDER.length * size + (SPELL_ORDER.length - 1) * gap;
    let x = cx - total / 2;
    const y = bottom - size;
    for (const id of SPELL_ORDER) {
      const s = SPELLS[id];
      const locked = me.level < s.unlock;
      const cd = game.cooldownLeft(id, now);
      const noMana = me.mana < s.mana;
      g.fillStyle = "rgba(14,11,24,0.85)";
      roundRect(g, x, y, size, size, 10);
      g.fill();
      g.strokeStyle = locked ? "rgba(255,255,255,0.12)" : s.glow;
      g.lineWidth = 2;
      g.stroke();
      if (!locked) {
        g.globalCompositeOperation = "lighter";
        g.globalAlpha = noMana ? 0.35 : 1;
        g.drawImage(glow(s.glow), x + 6, y + 4, size - 12, size - 12);
        g.globalAlpha = 1;
        g.globalCompositeOperation = "source-over";
      }
      if (cd > 0) {
        const frac = cd / (s.cooldown * st.cooldownMul);
        g.fillStyle = "rgba(0,0,0,0.6)";
        g.save();
        roundRect(g, x, y, size, size, 10);
        g.clip();
        g.beginPath();
        g.moveTo(x + size / 2, y + size / 2);
        g.arc(x + size / 2, y + size / 2, size * 0.72, -Math.PI / 2, -Math.PI / 2 + frac * TAU);
        g.closePath();
        g.fill();
        g.restore();
      }
      g.textAlign = "center";
      g.font = "700 11px ui-rounded, system-ui, sans-serif";
      g.fillStyle = locked ? "rgba(255,255,255,0.35)" : "#fff";
      g.fillText(locked ? `Lv ${s.unlock}` : s.key, x + size / 2, y + size - 7);
      if (cd > 0) {
        g.font = "700 14px ui-rounded, system-ui, sans-serif";
        g.fillText((cd / 1000).toFixed(1), x + size / 2, y + size / 2 + 2);
      }
      x += size + gap;
    }

    // Health, mana, experience.
    const bw = Math.max(total, 300);
    const bx = cx - bw / 2;
    const bar = (yy: number, bh: number, frac: number, color: string, label: string) => {
      g.fillStyle = "rgba(10,8,18,0.85)";
      roundRect(g, bx, yy, bw, bh, bh / 2);
      g.fill();
      g.fillStyle = color;
      roundRect(g, bx, yy, Math.max(bh, bw * Math.max(0, Math.min(1, frac))), bh, bh / 2);
      if (frac > 0) g.fill();
      if (label) {
        g.fillStyle = "#fff";
        g.font = "700 11px ui-rounded, system-ui, sans-serif";
        g.textAlign = "center";
        g.fillText(label, cx, yy + bh - 3);
      }
    };
    bar(y - 44, 16, me.hp / st.maxHp, "#d8434f", `${Math.ceil(Math.max(0, me.hp))} / ${st.maxHp}`);
    bar(y - 24, 12, me.mana / st.maxMana, "#4d7cff", "");
    const need = xpToNext(me.level);
    bar(y - 8, 5, me.level >= MAX_LEVEL ? 1 : me.xp / need, "#f2c14e", "");
    g.font = "800 13px ui-rounded, system-ui, sans-serif";
    g.textAlign = "right";
    g.fillStyle = "#f2c14e";
    g.fillText(`LV ${me.level}`, bx - 10, y - 31);

    // Minimap.
    const mmw = 180;
    const mmh = (mmw * WORLD_H) / WORLD_W;
    const mx = w - mmw - 16;
    const my = h - mmh - 16;
    const s = mmw / WORLD_W;
    g.fillStyle = "rgba(10,8,18,0.75)";
    roundRect(g, mx - 4, my - 4, mmw + 8, mmh + 8, 8);
    g.fill();
    g.fillStyle = "rgba(120,100,170,0.45)";
    for (const o of OBSTACLES) {
      if (o.kind === "circle") {
        g.beginPath();
        g.arc(mx + o.x * s, my + o.y * s, Math.max(1.5, o.r * s), 0, TAU);
        g.fill();
      } else g.fillRect(mx + o.x * s, my + o.y * s, Math.max(1.5, o.w * s), Math.max(1.5, o.h * s));
    }
    for (const r of game.remotes.values()) {
      if (!(r.flags & Flag.Alive)) continue;
      g.fillStyle = r.color;
      g.beginPath();
      g.arc(mx + r.x * s, my + r.y * s, 3, 0, TAU);
      g.fill();
    }
    if (me.alive) {
      g.fillStyle = "#fff";
      g.beginPath();
      g.arc(mx + me.x * s, my + me.y * s, 3.5, 0, TAU);
      g.fill();
    }

    // Banner.
    const age = this.time - this.banner.t;
    if (age < 2.6) {
      g.globalAlpha = Math.min(1, (2.6 - age) * 2) * Math.min(1, age * 6);
      g.textAlign = "center";
      g.font = "800 26px ui-rounded, system-ui, sans-serif";
      g.fillStyle = "rgba(0,0,0,0.6)";
      g.fillText(this.banner.text, cx + 2, h * 0.28 + 2);
      g.fillStyle = "#ffe48a";
      g.fillText(this.banner.text, cx, h * 0.28);
      g.globalAlpha = 1;
    }

    // Death screen.
    if (!me.alive) {
      g.fillStyle = "rgba(20,0,10,0.45)";
      g.fillRect(0, 0, w, h);
      g.textAlign = "center";
      g.fillStyle = "#ff8a8a";
      g.font = "800 34px ui-rounded, system-ui, sans-serif";
      g.fillText(me.killedBy ? `Slain by ${me.killedBy}` : "You perished", cx, h / 2 - 10);
      g.fillStyle = "#fff";
      g.font = "600 16px ui-rounded, system-ui, sans-serif";
      g.fillText(`Rising again in ${Math.max(0, (me.respawnAt - now) / 1000).toFixed(1)}s`, cx, h / 2 + 22);
    }

    if (!game.synced) {
      g.textAlign = "center";
      g.fillStyle = "#fff";
      g.font = "600 16px ui-rounded, system-ui, sans-serif";
      g.fillText(game.net.status === "online" ? "Catching up on the room history…" : "Reconnecting…", cx, 60);
    }
  }
}
