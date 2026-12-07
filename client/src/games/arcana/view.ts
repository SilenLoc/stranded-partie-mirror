// Canvas renderer for Arcana: arena, wizards, spells, particles, in-canvas HUD.

import { OBSTACLES, PLAYER_R, SPELLS, SPELL_ORDER, SpellId, WORLD_H, WORLD_W, xpToNext, MAX_LEVEL } from "./data";
import type { Game, Projectile } from "./game";
import { Flag } from "./wire";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
}

interface Ring {
  x: number;
  y: number;
  r: number;
  color: string;
  t: number;
}

interface Floater {
  x: number;
  y: number;
  text: string;
  color: string;
  t: number;
}

const MAX_PARTICLES = 2200;
const TAU = Math.PI * 2;

export class View {
  readonly canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private zoom = 1;
  private cam = { x: WORLD_W / 2, y: WORLD_H / 2 };
  private particles: Particle[] = [];
  private rings: Ring[] = [];
  private floaters: Floater[] = [];
  private glows = new Map<string, HTMLCanvasElement>();
  private floor: CanvasPattern | null = null;
  private banner = { text: "", t: -1e9 };
  private time = 0;
  private ro: ResizeObserver;

  constructor(
    private game: Game,
    root: HTMLElement,
  ) {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "arcana-canvas";
    root.appendChild(this.canvas);
    this.g = this.canvas.getContext("2d", { alpha: false })!;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(root);
    this.resize();
    this.floor = this.makeFloor();
    this.cam.x = game.me.x;
    this.cam.y = game.me.y;
  }

  destroy(): void {
    this.ro.disconnect();
    this.canvas.remove();
  }

  private resize(): void {
    const r = this.canvas.parentElement!.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = r.width;
    this.h = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.zoom = Math.max(0.55, Math.min(1.2, Math.min(this.w / 1350, this.h / 850)));
  }

  toWorld(sx: number, sy: number): { x: number; y: number } {
    return { x: (sx - this.w / 2) / this.zoom + this.cam.x, y: (sy - this.h / 2) / this.zoom + this.cam.y };
  }

  // ---- effects ------------------------------------------------------------

  burst(x: number, y: number, color: string, n: number, speed: number): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU;
      const s = speed * (0.25 + Math.random() * 0.75);
      this.spawn(x, y, Math.cos(a) * s, Math.sin(a) * s, 0.35 + Math.random() * 0.45, 2 + Math.random() * 3, color);
    }
  }

  ring(x: number, y: number, color: string, r: number): void {
    this.rings.push({ x, y, r, color, t: this.time });
  }

  floater(x: number, y: number, text: string, color: string): void {
    this.floaters.push({ x: x + (Math.random() - 0.5) * 16, y, text, color, t: this.time });
  }

  announce(text: string): void {
    this.banner = { text, t: this.time };
  }

  trail(p: Projectile): void {
    const def = SPELLS[p.spell];
    this.spawn(p.x, p.y, -p.dx * 40 + (Math.random() - 0.5) * 30, -p.dy * 40 + (Math.random() - 0.5) * 30, 0.25 + Math.random() * 0.2, p.r * 0.6, def.glow);
  }

  private spawn(x: number, y: number, vx: number, vy: number, life: number, size: number, color: string): void {
    if (this.particles.length >= MAX_PARTICLES) return;
    this.particles.push({ x, y, vx, vy, life, max: life, size, color });
  }

  private glow(color: string): HTMLCanvasElement {
    let c = this.glows.get(color);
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
    this.glows.set(color, c);
    return c;
  }

  private makeFloor(): CanvasPattern | null {
    const size = 160;
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const g = c.getContext("2d")!;
    g.fillStyle = "#15131f";
    g.fillRect(0, 0, size, size);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let ty = 0; ty < 2; ty++) {
      for (let tx = 0; tx < 2; tx++) {
        const l = 9 + rnd() * 4;
        g.fillStyle = `hsl(255 14% ${l}%)`;
        g.fillRect(tx * 80 + 2, ty * 80 + 2, 76, 76);
        g.strokeStyle = "rgba(255,255,255,0.025)";
        g.beginPath();
        g.moveTo(tx * 80 + 10 + rnd() * 50, ty * 80 + 4);
        g.lineTo(tx * 80 + 10 + rnd() * 50, ty * 80 + 76);
        g.stroke();
      }
    }
    return this.g.createPattern(c, "repeat");
  }

  // ---- frame --------------------------------------------------------------

  draw(now: number, dt: number): void {
    this.time += dt;
    const game = this.game;
    const me = game.me;
    const g = this.g;

    // Camera eases toward the player, nudged toward the cursor.
    const mw = game.mouseWorld();
    const tx = me.x + (mw.x - me.x) * 0.12;
    const ty = me.y + (mw.y - me.y) * 0.12;
    const k = 1 - Math.pow(0.0005, dt);
    this.cam.x += (tx - this.cam.x) * k;
    this.cam.y += (ty - this.cam.y) * k;
    const sx = (Math.random() - 0.5) * game.shake;
    const sy = (Math.random() - 0.5) * game.shake;

    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.fillStyle = "#07060c";
    g.fillRect(0, 0, this.w, this.h);

    g.setTransform(this.dpr * this.zoom, 0, 0, this.dpr * this.zoom, this.dpr * (this.w / 2 - this.cam.x * this.zoom + sx), this.dpr * (this.h / 2 - this.cam.y * this.zoom + sy));

    // Floor and arena edge.
    if (this.floor) {
      g.fillStyle = this.floor;
      g.fillRect(0, 0, WORLD_W, WORLD_H);
    }
    g.strokeStyle = "#3a2d5c";
    g.lineWidth = 6;
    g.strokeRect(-3, -3, WORLD_W + 6, WORLD_H + 6);
    this.drawRunes();

    // Meteor telegraphs under everything else.
    for (const m of game.meteors) {
      if (m.done) continue;
      const p = Math.min(1, Math.max(0, (now - m.t0) / (m.impact - m.t0)));
      g.fillStyle = `rgba(255,80,30,${0.08 + p * 0.15})`;
      g.beginPath();
      g.arc(m.x, m.y, m.r, 0, TAU);
      g.fill();
      g.strokeStyle = `rgba(255,140,60,${0.4 + p * 0.5})`;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(m.x, m.y, m.r * p, 0, TAU);
      g.stroke();
      // The falling rock.
      const fall = (1 - p) * 420;
      g.globalCompositeOperation = "lighter";
      g.drawImage(this.glow("#ff5a1a"), m.x - 40 + fall * 0.4, m.y - 40 - fall, 80, 80);
      g.globalCompositeOperation = "source-over";
    }

    this.drawObstacles();

    // Wizards.
    for (const r of game.remotes.values()) {
      if (!(r.flags & Flag.Alive)) continue;
      this.drawWizard(r.x, r.y, r.aim, r.color, r.name, r.level, r.hp, r.maxHp, !!(r.flags & Flag.Shielded), !!(r.flags & Flag.Slowed), r.flash, false);
    }
    if (me.alive) {
      this.drawWizard(me.x, me.y, me.aim, game.color, game.ctx.name, me.level, me.hp, game.st.maxHp, now < me.shieldUntil, now < me.slowUntil, game.hurtFlash, true);
    }

    // Additive light: projectiles and particles.
    g.globalCompositeOperation = "lighter";
    for (const p of game.projectiles) {
      const def = SPELLS[p.spell];
      const s = p.r * 6;
      g.drawImage(this.glow(def.glow), p.x - s / 2, p.y - s / 2, s, s);
      if (p.spell === SpellId.Frost) {
        g.strokeStyle = def.color;
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(p.x - p.dx * 18, p.y - p.dy * 18);
        g.lineTo(p.x + p.dx * 6, p.y + p.dy * 6);
        g.stroke();
      }
    }
    const parts = this.particles;
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life -= dt;
      if (p.life <= 0) {
        parts[i] = parts[parts.length - 1];
        parts.pop();
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 1 - 3 * dt;
      p.vy *= 1 - 3 * dt;
      const a = p.life / p.max;
      const s = p.size * (1 + (1 - a) * 1.5) * 3;
      g.globalAlpha = a;
      g.drawImage(this.glow(p.color), p.x - s / 2, p.y - s / 2, s, s);
    }
    g.globalAlpha = 1;
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      const age = (this.time - r.t) / 0.5;
      if (age >= 1) {
        this.rings.splice(i, 1);
        continue;
      }
      g.strokeStyle = r.color;
      g.globalAlpha = 1 - age;
      g.lineWidth = 4 * (1 - age) + 1;
      g.beginPath();
      g.arc(r.x, r.y, r.r * (0.3 + age * 0.7), 0, TAU);
      g.stroke();
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";

    // Damage numbers.
    g.textAlign = "center";
    g.font = "700 16px ui-rounded, system-ui, sans-serif";
    for (let i = this.floaters.length - 1; i >= 0; i--) {
      const f = this.floaters[i];
      const age = this.time - f.t;
      if (age > 0.9) {
        this.floaters.splice(i, 1);
        continue;
      }
      g.globalAlpha = 1 - age / 0.9;
      g.fillStyle = "#000";
      g.fillText(f.text, f.x + 1, f.y - age * 40 + 1);
      g.fillStyle = f.color;
      g.fillText(f.text, f.x, f.y - age * 40);
    }
    g.globalAlpha = 1;

    // Aim reticle.
    if (me.alive) {
      g.strokeStyle = "rgba(255,255,255,0.35)";
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(mw.x, mw.y, 9, 0, TAU);
      g.moveTo(mw.x - 14, mw.y);
      g.lineTo(mw.x - 5, mw.y);
      g.moveTo(mw.x + 5, mw.y);
      g.lineTo(mw.x + 14, mw.y);
      g.stroke();
    }

    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawVignette();
    this.drawHud(now);
  }

  private drawRunes(): void {
    const g = this.g;
    const cx = WORLD_W / 2;
    const cy = WORLD_H / 2;
    g.strokeStyle = "rgba(150,110,255,0.12)";
    g.lineWidth = 3;
    for (const r of [180, 330, 520]) {
      g.beginPath();
      g.arc(cx, cy, r, 0, TAU);
      g.stroke();
    }
    g.save();
    g.translate(cx, cy);
    g.rotate(this.time * 0.05);
    g.strokeStyle = "rgba(170,130,255,0.10)";
    g.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      const b = ((i + 2) / 6) * TAU;
      g.moveTo(Math.cos(a) * 330, Math.sin(a) * 330);
      g.lineTo(Math.cos(b) * 330, Math.sin(b) * 330);
    }
    g.stroke();
    g.restore();
  }

  private drawObstacles(): void {
    const g = this.g;
    for (const o of OBSTACLES) {
      if (o.kind === "circle") {
        g.fillStyle = "rgba(0,0,0,0.35)";
        g.beginPath();
        g.ellipse(o.x + 8, o.y + 10, o.r, o.r * 0.9, 0, 0, TAU);
        g.fill();
        const grad = g.createRadialGradient(o.x - o.r * 0.35, o.y - o.r * 0.4, o.r * 0.1, o.x, o.y, o.r);
        grad.addColorStop(0, "#5b5470");
        grad.addColorStop(1, "#2a2638");
        g.fillStyle = grad;
        g.beginPath();
        g.arc(o.x, o.y, o.r, 0, TAU);
        g.fill();
        g.strokeStyle = "rgba(180,150,255,0.25)";
        g.lineWidth = 2;
        g.stroke();
      } else {
        g.fillStyle = "rgba(0,0,0,0.35)";
        g.fillRect(o.x + 8, o.y + 10, o.w, o.h);
        const grad = g.createLinearGradient(o.x, o.y, o.x, o.y + o.h);
        grad.addColorStop(0, "#4d4762");
        grad.addColorStop(1, "#2a2638");
        g.fillStyle = grad;
        g.fillRect(o.x, o.y, o.w, o.h);
        g.strokeStyle = "rgba(180,150,255,0.22)";
        g.lineWidth = 2;
        g.strokeRect(o.x, o.y, o.w, o.h);
      }
    }
  }

  private drawWizard(x: number, y: number, aim: number, color: string, name: string, level: number, hp: number, maxHp: number, shielded: boolean, slowed: boolean, flash: number, self: boolean): void {
    const g = this.g;
    g.fillStyle = "rgba(0,0,0,0.4)";
    g.beginPath();
    g.ellipse(x + 4, y + 8, PLAYER_R, PLAYER_R * 0.7, 0, 0, TAU);
    g.fill();

    // Staff with a glowing tip.
    const sx = x + Math.cos(aim) * (PLAYER_R + 10);
    const sy = y + Math.sin(aim) * (PLAYER_R + 10);
    g.strokeStyle = "#8a6b43";
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(x + Math.cos(aim) * 6, y + Math.sin(aim) * 6);
    g.lineTo(sx, sy);
    g.stroke();
    g.globalCompositeOperation = "lighter";
    g.drawImage(this.glow(color), sx - 14, sy - 14, 28, 28);
    g.globalCompositeOperation = "source-over";

    // Robe and hood.
    g.fillStyle = color;
    g.beginPath();
    g.arc(x, y, PLAYER_R, 0, TAU);
    g.fill();
    g.fillStyle = "rgba(0,0,0,0.35)";
    g.beginPath();
    g.arc(x - Math.cos(aim) * 4, y - Math.sin(aim) * 4, PLAYER_R * 0.62, 0, TAU);
    g.fill();
    g.strokeStyle = self ? "#fff" : "rgba(255,255,255,0.5)";
    g.lineWidth = self ? 2.5 : 1.5;
    g.beginPath();
    g.arc(x, y, PLAYER_R, 0, TAU);
    g.stroke();
    if (flash > 0) {
      g.fillStyle = `rgba(255,255,255,${flash * 0.7})`;
      g.beginPath();
      g.arc(x, y, PLAYER_R, 0, TAU);
      g.fill();
    }
    if (slowed) {
      g.strokeStyle = "rgba(120,220,255,0.8)";
      g.lineWidth = 3;
      g.beginPath();
      g.arc(x, y, PLAYER_R + 4, 0, TAU);
      g.stroke();
    }
    if (shielded) {
      g.strokeStyle = `rgba(255,240,180,${0.5 + 0.3 * Math.sin(this.time * 12)})`;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, y, PLAYER_R + 8, 0, TAU);
      g.stroke();
    }

    // Name, level and health.
    const bw = 46;
    const by = y - PLAYER_R - 14;
    g.fillStyle = "rgba(0,0,0,0.6)";
    g.fillRect(x - bw / 2 - 1, by - 1, bw + 2, 6);
    const frac = Math.max(0, Math.min(1, hp / Math.max(1, maxHp)));
    g.fillStyle = frac > 0.5 ? "#5ee07a" : frac > 0.25 ? "#f0c541" : "#f0524f";
    g.fillRect(x - bw / 2, by, bw * frac, 4);
    g.font = "600 12px ui-rounded, system-ui, sans-serif";
    g.textAlign = "center";
    g.fillStyle = "rgba(0,0,0,0.7)";
    g.fillText(`${name} · ${level}`, x + 1, by - 5);
    g.fillStyle = self ? "#fff" : "#e8e2ff";
    g.fillText(`${name} · ${level}`, x, by - 6);
  }

  private drawVignette(): void {
    const g = this.g;
    const grad = g.createRadialGradient(this.w / 2, this.h / 2, Math.min(this.w, this.h) * 0.35, this.w / 2, this.h / 2, Math.max(this.w, this.h) * 0.75);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, "rgba(0,0,0,0.55)");
    g.fillStyle = grad;
    g.fillRect(0, 0, this.w, this.h);
    if (this.game.hurtFlash > 0) {
      g.fillStyle = `rgba(200,20,30,${this.game.hurtFlash * 0.25})`;
      g.fillRect(0, 0, this.w, this.h);
    }
  }

  private drawHud(now: number): void {
    const g = this.g;
    const game = this.game;
    const me = game.me;
    const st = game.st;
    const cx = this.w / 2;
    const bottom = this.h - 18;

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
        g.drawImage(this.glow(s.glow), x + 6, y + 4, size - 12, size - 12);
        g.globalAlpha = 1;
        g.globalCompositeOperation = "source-over";
      }
      if (cd > 0) {
        const frac = cd / (s.cooldown * st.cooldownMul);
        g.fillStyle = "rgba(0,0,0,0.6)";
        g.beginPath();
        g.moveTo(x + size / 2, y + size / 2);
        g.arc(x + size / 2, y + size / 2, size * 0.72, -Math.PI / 2, -Math.PI / 2 + frac * TAU);
        g.closePath();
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
    const bar = (yy: number, h: number, frac: number, color: string, label: string) => {
      g.fillStyle = "rgba(10,8,18,0.85)";
      roundRect(g, bx, yy, bw, h, h / 2);
      g.fill();
      g.fillStyle = color;
      roundRect(g, bx, yy, Math.max(h, bw * Math.max(0, Math.min(1, frac))), h, h / 2);
      if (frac > 0) g.fill();
      if (label) {
        g.fillStyle = "#fff";
        g.font = "700 11px ui-rounded, system-ui, sans-serif";
        g.textAlign = "center";
        g.fillText(label, cx, yy + h - 3);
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
    const mx = this.w - mmw - 16;
    const my = this.h - mmh - 16;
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
      g.fillText(this.banner.text, cx + 2, this.h * 0.28 + 2);
      g.fillStyle = "#ffe48a";
      g.fillText(this.banner.text, cx, this.h * 0.28);
      g.globalAlpha = 1;
    }

    // Death screen.
    if (!me.alive) {
      g.fillStyle = "rgba(20,0,10,0.45)";
      g.fillRect(0, 0, this.w, this.h);
      g.textAlign = "center";
      g.fillStyle = "#ff8a8a";
      g.font = "800 34px ui-rounded, system-ui, sans-serif";
      g.fillText(me.killedBy ? `Slain by ${me.killedBy}` : "You perished", cx, this.h / 2 - 10);
      g.fillStyle = "#fff";
      g.font = "600 16px ui-rounded, system-ui, sans-serif";
      g.fillText(`Rising again in ${Math.max(0, (me.respawnAt - now) / 1000).toFixed(1)}s`, cx, this.h / 2 + 22);
    }

    if (!game.synced) {
      g.textAlign = "center";
      g.fillStyle = "#fff";
      g.font = "600 16px ui-rounded, system-ui, sans-serif";
      g.fillText(game.net.status === "online" ? "Catching up on the room history…" : "Reconnecting…", cx, 60);
    }
  }
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.roundRect(x, y, w, h, Math.min(r, h / 2, w / 2));
}
