// Arcana rules: spells, perks, leveling, the arena layout.

export const WORLD_W = 2400;
export const WORLD_H = 1600;
export const PLAYER_R = 18;
export const BASE_SPEED = 250;
export const RESPAWN_MS = 3000;
export const SPAWN_SHIELD_MS = 1500;
export const MAX_LEVEL = 20;

export const enum SpellId {
  Firebolt = 1,
  Frost = 2,
  Blink = 3,
  Nova = 4,
  Meteor = 5,
}

export interface Spell {
  id: SpellId;
  name: string;
  key: string;
  unlock: number;
  mana: number;
  cooldown: number; // ms
  damage: number;
  speed: number; // px/s
  radius: number;
  life: number; // ms
  color: string;
  glow: string;
  blurb: string;
}

export const SPELLS: Record<SpellId, Spell> = {
  [SpellId.Firebolt]: { id: SpellId.Firebolt, name: "Firebolt", key: "LMB", unlock: 1, mana: 0, cooldown: 320, damage: 14, speed: 720, radius: 7, life: 1100, color: "#ffb347", glow: "#ff6a1a", blurb: "Quick bolt of flame." },
  [SpellId.Frost]: { id: SpellId.Frost, name: "Frost Lance", key: "RMB", unlock: 2, mana: 18, cooldown: 1100, damage: 18, speed: 940, radius: 6, life: 950, color: "#c9f3ff", glow: "#3fc8ff", blurb: "Piercing cold. Slows the target." },
  [SpellId.Blink]: { id: SpellId.Blink, name: "Blink", key: "Space", unlock: 3, mana: 20, cooldown: 3500, damage: 0, speed: 0, radius: 0, life: 0, color: "#f3e6ff", glow: "#b77bff", blurb: "Teleport toward the cursor." },
  [SpellId.Nova]: { id: SpellId.Nova, name: "Arcane Nova", key: "Q", unlock: 4, mana: 35, cooldown: 5000, damage: 9, speed: 520, radius: 6, life: 700, color: "#f0d2ff", glow: "#a54dff", blurb: "Ring of 14 arcane shards." },
  [SpellId.Meteor]: { id: SpellId.Meteor, name: "Meteor", key: "E", unlock: 6, mana: 50, cooldown: 8000, damage: 46, speed: 0, radius: 85, life: 900, color: "#ffd27a", glow: "#ff3d1a", blurb: "Calls a meteor down on the cursor." },
};

export const SPELL_ORDER: SpellId[] = [SpellId.Firebolt, SpellId.Frost, SpellId.Blink, SpellId.Nova, SpellId.Meteor];
export const NOVA_SHARDS = 14;
export const BLINK_RANGE = 210;
export const METEOR_RANGE = 540;
export const FROST_SLOW_MS = 1600;

export const enum PerkId {
  Power = 1,
  Vitality,
  Wisdom,
  Swiftness,
  Haste,
  Velocity,
  Siphon,
}

export interface Perk {
  id: PerkId;
  name: string;
  text: string;
  glyph: string;
}

export const PERKS: Perk[] = [
  { id: PerkId.Power, name: "Ember Heart", text: "+12% spell damage", glyph: "✦" },
  { id: PerkId.Vitality, name: "Stone Skin", text: "+25 max health", glyph: "⬢" },
  { id: PerkId.Wisdom, name: "Wellspring", text: "+20 max mana, +30% mana regen", glyph: "◈" },
  { id: PerkId.Swiftness, name: "Quickstep", text: "+7% movement speed", glyph: "➶" },
  { id: PerkId.Haste, name: "Haste", text: "-8% spell cooldowns", glyph: "⧗" },
  { id: PerkId.Velocity, name: "Velocity", text: "+12% projectile speed", glyph: "➹" },
  { id: PerkId.Siphon, name: "Siphon", text: "Heal 12% of damage dealt", glyph: "♥" },
];

export function xpToNext(level: number): number {
  return 80 + level * 45;
}

export interface Stats {
  maxHp: number;
  maxMana: number;
  manaRegen: number;
  speed: number;
  damageMul: number;
  cooldownMul: number;
  projSpeedMul: number;
  siphon: number;
}

export function stats(level: number, perks: number[]): Stats {
  const n = (id: PerkId) => perks.filter((p) => p === id).length;
  return {
    maxHp: 100 + (level - 1) * 10 + n(PerkId.Vitality) * 25,
    maxMana: 100 + n(PerkId.Wisdom) * 20,
    manaRegen: 15 * (1 + 0.3 * n(PerkId.Wisdom)),
    speed: BASE_SPEED * (1 + 0.07 * n(PerkId.Swiftness)),
    damageMul: 1 + 0.04 * (level - 1) + 0.12 * n(PerkId.Power),
    cooldownMul: Math.pow(0.92, n(PerkId.Haste)),
    projSpeedMul: 1 + 0.12 * n(PerkId.Velocity),
    siphon: 0.12 * n(PerkId.Siphon),
  };
}

// ---- Arena ---------------------------------------------------------------

export interface Circle {
  kind: "circle";
  x: number;
  y: number;
  r: number;
}
export interface Rect {
  kind: "rect";
  x: number;
  y: number;
  w: number;
  h: number;
}
export type Obstacle = Circle | Rect;

function mirrored(): Obstacle[] {
  const cx = WORLD_W / 2;
  const cy = WORLD_H / 2;
  const out: Obstacle[] = [{ kind: "circle", x: cx, y: cy, r: 80 }];
  // One quadrant, mirrored four ways around the centre altar.
  const quadrant: Obstacle[] = [
    { kind: "circle", x: cx - 260, y: cy - 220, r: 38 },
    { kind: "circle", x: cx - 640, y: cy - 420, r: 52 },
    { kind: "circle", x: cx - 980, y: cy - 160, r: 34 },
    { kind: "circle", x: cx - 470, y: cy - 640, r: 30 },
    { kind: "rect", x: cx - 760, y: cy - 90, w: 240, h: 34 },
    { kind: "rect", x: cx - 300, y: cy - 560, w: 34, h: 210 },
    { kind: "rect", x: cx - 1060, y: cy - 600, w: 170, h: 34 },
  ];
  for (const o of quadrant) {
    for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      if (o.kind === "circle") out.push({ kind: "circle", x: cx + (o.x - cx) * sx, y: cy + (o.y - cy) * sy, r: o.r });
      else {
        const x = sx === 1 ? o.x : 2 * cx - o.x - o.w;
        const y = sy === 1 ? o.y : 2 * cy - o.y - o.h;
        out.push({ kind: "rect", x, y, w: o.w, h: o.h });
      }
    }
  }
  return out;
}

export const OBSTACLES: Obstacle[] = mirrored();

export const SPAWNS: [number, number][] = [
  [160, 160], [WORLD_W - 160, 160], [160, WORLD_H - 160], [WORLD_W - 160, WORLD_H - 160],
  [WORLD_W / 2, 140], [WORLD_W / 2, WORLD_H - 140], [140, WORLD_H / 2], [WORLD_W - 140, WORLD_H / 2],
  [WORLD_W / 2 - 520, WORLD_H / 2], [WORLD_W / 2 + 520, WORLD_H / 2],
];

/** Push a circle out of all obstacles and keep it in the arena. */
export function resolveCircle(p: { x: number; y: number }, r: number): void {
  for (const o of OBSTACLES) {
    if (o.kind === "circle") {
      const dx = p.x - o.x;
      const dy = p.y - o.y;
      const min = o.r + r;
      const d2 = dx * dx + dy * dy;
      if (d2 < min * min) {
        const d = Math.sqrt(d2) || 1;
        p.x = o.x + (dx / d) * min;
        p.y = o.y + (dy / d) * min;
      }
    } else {
      const nx = Math.max(o.x, Math.min(p.x, o.x + o.w));
      const ny = Math.max(o.y, Math.min(p.y, o.y + o.h));
      const dx = p.x - nx;
      const dy = p.y - ny;
      const d2 = dx * dx + dy * dy;
      if (d2 < r * r) {
        if (d2 > 0) {
          const d = Math.sqrt(d2);
          p.x = nx + (dx / d) * r;
          p.y = ny + (dy / d) * r;
        } else {
          // Centre inside the rect: leave through the nearest side.
          const left = p.x - o.x, right = o.x + o.w - p.x, top = p.y - o.y, bottom = o.y + o.h - p.y;
          const m = Math.min(left, right, top, bottom);
          if (m === left) p.x = o.x - r;
          else if (m === right) p.x = o.x + o.w + r;
          else if (m === top) p.y = o.y - r;
          else p.y = o.y + o.h + r;
        }
      }
    }
  }
  p.x = Math.max(r, Math.min(WORLD_W - r, p.x));
  p.y = Math.max(r, Math.min(WORLD_H - r, p.y));
}

/** Whether a point (with radius r) touches an obstacle or leaves the arena. */
export function blocked(x: number, y: number, r: number): boolean {
  if (x < 0 || y < 0 || x > WORLD_W || y > WORLD_H) return true;
  for (const o of OBSTACLES) {
    if (o.kind === "circle") {
      const dx = x - o.x;
      const dy = y - o.y;
      if (dx * dx + dy * dy < (o.r + r) * (o.r + r)) return true;
    } else if (x > o.x - r && x < o.x + o.w + r && y > o.y - r && y < o.y + o.h + r) {
      return true;
    }
  }
  return false;
}

/** Squared distance from point (px,py) to segment (ax,ay)-(bx,by). */
export function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2)) : 0;
  const dx = ax + vx * t - px;
  const dy = ay + vy * t - py;
  return dx * dx + dy * dy;
}

export function colorFor(uid: string): string {
  let h = 2166136261;
  for (let i = 0; i < uid.length; i++) h = Math.imul(h ^ uid.charCodeAt(i), 16777619);
  const hue = (h >>> 0) % 360;
  return `hsl(${hue} 80% 62%)`;
}
