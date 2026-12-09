// Pale Horde's rules as data: weapons, zombie kinds, team upgrades, the map.
// World units are metres. The ground is the XZ plane, Y is up, the camp sits
// on the origin and the horde walks in from the fog beyond the standing stones.

export const EYE = 1.62;
export const PLAYER_R = 0.42;
export const WALK = 5.4;
export const SPRINT = 8.2;
export const GRAVITY = 18;
export const JUMP = 6.2;
export const MAX_HP = 100;
/** Players may not leave this circle (the ring of standing stones). */
export const BOUND_R = 46;
/** The horde rises out of the fog between these radii. */
export const SPAWN_R0 = 96;
export const SPAWN_R1 = 118;
export const START_POOL = 500;
/** Seconds between waves (the shopping break). */
export const BREAK_S = 22;
export const FIRST_BREAK_S = 28;
export const OVER_S = 10;

// ---- weapons -------------------------------------------------------------------

export const enum Kind {
  Hitscan = 0,
  Grenade = 1,
  Flame = 2,
}

export interface Part {
  /** Centre in gun space: x right, y up, z backward (the barrel points to -z). */
  p: [number, number, number];
  s: [number, number, number];
  c: string;
  e?: number;
}

export interface Weapon {
  id: number;
  name: string;
  /** What it is, in plain words. */
  kind: string;
  blurb: string;
  price: number;
  damage: number;
  /** Milliseconds between shots. */
  interval: number;
  auto: boolean;
  mag: number;
  reload: number;
  pellets: number;
  spread: number;
  range: number;
  /** Zombies a round passes through. */
  pierce: number;
  fire: Kind;
  recoil: number;
  /** Tracer colour. */
  tracer: string;
  tracerWidth: number;
  /** Walking speed multiplier while held. */
  move: number;
  /** Minigun: ms of holding the trigger before it fires. */
  spin?: number;
  /** Grenade blast radius. */
  blast?: number;
  sound: "pistol" | "smg" | "shotgun" | "rifle" | "flame" | "sniper" | "launcher" | "minigun" | "rail";
  model: Part[];
  /** Muzzle position in gun space. */
  muzzle: [number, number, number];
}

const brass = "#c9a45c";
const walnut = "#6b4128";
const iron = "#3a3d45";
const ink = "#22232b";
const bone = "#e8dcc0";

export const WEAPONS: Weapon[] = [
  {
    id: 0, name: "Thimble", kind: "Pistol", blurb: "Free, faithful, never runs dry.",
    price: 0, damage: 24, interval: 230, auto: false, mag: 12, reload: 1100, pellets: 1, spread: 0.004, range: 140,
    pierce: 1, fire: Kind.Hitscan, recoil: 0.025, tracer: "#ffe2a8", tracerWidth: 0.025, move: 1, sound: "pistol",
    model: [
      { p: [0, 0, 0], s: [0.05, 0.08, 0.22], c: iron },
      { p: [0, -0.07, 0.07], s: [0.045, 0.14, 0.06], c: walnut },
      { p: [0, 0.05, -0.05], s: [0.03, 0.02, 0.16], c: brass },
    ],
    muzzle: [0, 0.01, -0.13],
  },
  {
    id: 1, name: "Hornet", kind: "SMG", blurb: "A buzzing stream of small rounds.",
    price: 750, damage: 15, interval: 68, auto: true, mag: 36, reload: 1500, pellets: 1, spread: 0.028, range: 110,
    pierce: 1, fire: Kind.Hitscan, recoil: 0.014, tracer: "#ffd27a", tracerWidth: 0.02, move: 1, sound: "smg",
    model: [
      { p: [0, 0, 0], s: [0.06, 0.09, 0.34], c: "#2f4a52" },
      { p: [0, 0, -0.24], s: [0.03, 0.03, 0.16], c: iron },
      { p: [0, -0.12, -0.04], s: [0.035, 0.16, 0.05], c: ink },
      { p: [0, -0.07, 0.14], s: [0.04, 0.12, 0.05], c: walnut },
      { p: [0, 0.06, 0], s: [0.02, 0.03, 0.12], c: brass },
    ],
    muzzle: [0, 0, -0.33],
  },
  {
    id: 2, name: "Thunderclap", kind: "Shotgun", blurb: "Eight pellets. Up close, nothing stands.",
    price: 1100, damage: 17, interval: 720, auto: false, mag: 6, reload: 2300, pellets: 8, spread: 0.085, range: 45,
    pierce: 1, fire: Kind.Hitscan, recoil: 0.09, tracer: "#ffc98a", tracerWidth: 0.018, move: 0.97, sound: "shotgun",
    model: [
      { p: [0, 0, 0], s: [0.07, 0.09, 0.3], c: walnut },
      { p: [0, 0.02, -0.33], s: [0.05, 0.05, 0.4], c: iron },
      { p: [0, -0.04, -0.28], s: [0.055, 0.04, 0.22], c: "#8a5a35" },
      { p: [0, -0.06, 0.22], s: [0.06, 0.12, 0.2], c: walnut },
      { p: [0, 0.05, -0.52], s: [0.015, 0.015, 0.015], c: brass },
    ],
    muzzle: [0, 0.02, -0.54],
  },
  {
    id: 3, name: "Longwind", kind: "Rifle", blurb: "Accurate, automatic, hits hard.",
    price: 1800, damage: 32, interval: 102, auto: true, mag: 30, reload: 1900, pellets: 1, spread: 0.011, range: 170,
    pierce: 2, fire: Kind.Hitscan, recoil: 0.022, tracer: "#fff0b8", tracerWidth: 0.026, move: 0.95, sound: "rifle",
    model: [
      { p: [0, 0, 0], s: [0.065, 0.1, 0.42], c: "#5a6450" },
      { p: [0, 0.01, -0.34], s: [0.03, 0.03, 0.3], c: iron },
      { p: [0, -0.13, -0.06], s: [0.04, 0.17, 0.07], c: ink },
      { p: [0, -0.04, 0.3], s: [0.055, 0.12, 0.22], c: "#4a3a2a" },
      { p: [0, 0.08, -0.02], s: [0.035, 0.04, 0.14], c: ink },
    ],
    muzzle: [0, 0.01, -0.5],
  },
  {
    id: 4, name: "Kiln", kind: "Flamethrower", blurb: "A short river of fire that burns through crowds.",
    price: 2400, damage: 7, interval: 55, auto: true, mag: 140, reload: 2600, pellets: 5, spread: 0.13, range: 11,
    pierce: 4, fire: Kind.Flame, recoil: 0.004, tracer: "#ff8a3d", tracerWidth: 0, move: 0.92, sound: "flame",
    model: [
      { p: [0, 0, 0], s: [0.08, 0.1, 0.36], c: "#7a3b2a" },
      { p: [0, 0.01, -0.3], s: [0.045, 0.045, 0.26], c: brass },
      { p: [0, -0.12, 0.02], s: [0.1, 0.12, 0.12], c: "#a8472f" },
      { p: [0, 0.01, -0.44], s: [0.02, 0.02, 0.02], c: "#ff9a4a", e: 1 },
    ],
    muzzle: [0, 0.01, -0.46],
  },
  {
    id: 5, name: "Heron", kind: "Marksman", blurb: "One slow, heavy round that pierces a whole line.",
    price: 2800, damage: 170, interval: 760, auto: false, mag: 5, reload: 2400, pellets: 1, spread: 0, range: 240,
    pierce: 5, fire: Kind.Hitscan, recoil: 0.11, tracer: "#f4f1e0", tracerWidth: 0.04, move: 0.93, sound: "sniper",
    model: [
      { p: [0, 0, 0], s: [0.06, 0.09, 0.5], c: walnut },
      { p: [0, 0.01, -0.45], s: [0.03, 0.03, 0.42], c: iron },
      { p: [0, 0.1, -0.03], s: [0.05, 0.05, 0.26], c: ink },
      { p: [0, 0.1, -0.17], s: [0.06, 0.06, 0.02], c: "#8fd3ff", e: 0.6 },
      { p: [0, -0.05, 0.32], s: [0.055, 0.13, 0.2], c: walnut },
    ],
    muzzle: [0, 0.01, -0.67],
  },
  {
    id: 6, name: "Bloom", kind: "Grenade launcher", blurb: "Lobs shells that blossom into fire.",
    price: 3400, damage: 160, interval: 640, auto: false, mag: 6, reload: 2800, pellets: 1, spread: 0, range: 0,
    pierce: 1, fire: Kind.Grenade, recoil: 0.07, tracer: "#ff9a3d", tracerWidth: 0, move: 0.94, sound: "launcher", blast: 5.5,
    model: [
      { p: [0, 0, 0], s: [0.1, 0.11, 0.26], c: "#6a5a3a" },
      { p: [0, 0.02, -0.22], s: [0.1, 0.1, 0.24], c: iron },
      { p: [0, 0.02, -0.34], s: [0.075, 0.075, 0.02], c: brass },
      { p: [0, -0.1, 0.1], s: [0.05, 0.14, 0.06], c: walnut },
    ],
    muzzle: [0, 0.02, -0.36],
  },
  {
    id: 7, name: "Hailstorm", kind: "Minigun", blurb: "Spins up, then never stops. You walk slower.",
    price: 4800, damage: 19, interval: 42, auto: true, mag: 220, reload: 4200, pellets: 1, spread: 0.04, range: 130,
    pierce: 1, fire: Kind.Hitscan, recoil: 0.006, tracer: "#ffcf6b", tracerWidth: 0.022, move: 0.72, sound: "minigun", spin: 450,
    model: [
      { p: [0, -0.02, 0.02], s: [0.16, 0.15, 0.3], c: "#4a4f3a" },
      { p: [0.035, 0.015, -0.3], s: [0.025, 0.025, 0.4], c: iron },
      { p: [-0.035, 0.015, -0.3], s: [0.025, 0.025, 0.4], c: iron },
      { p: [0, -0.04, -0.3], s: [0.025, 0.025, 0.4], c: iron },
      { p: [0, -0.02, -0.46], s: [0.12, 0.12, 0.03], c: brass },
      { p: [0, 0.1, 0.05], s: [0.04, 0.05, 0.16], c: ink },
    ],
    muzzle: [0, -0.01, -0.5],
  },
  {
    id: 8, name: "Needle", kind: "Railgun", blurb: "A line of light through everything in its way.",
    price: 7200, damage: 520, interval: 1250, auto: false, mag: 4, reload: 3000, pellets: 1, spread: 0, range: 260,
    pierce: 99, fire: Kind.Hitscan, recoil: 0.14, tracer: "#7ef0ff", tracerWidth: 0.09, move: 0.9, sound: "rail",
    model: [
      { p: [0, 0, 0.02], s: [0.08, 0.1, 0.46], c: bone },
      { p: [0, 0.035, -0.38], s: [0.02, 0.02, 0.42], c: "#2b3a4a" },
      { p: [0, -0.035, -0.38], s: [0.02, 0.02, 0.42], c: "#2b3a4a" },
      { p: [0, 0, -0.28], s: [0.012, 0.03, 0.34], c: "#7ef0ff", e: 1 },
      { p: [0, -0.1, 0.12], s: [0.05, 0.12, 0.07], c: ink },
      { p: [0.06, 0.02, 0.0], s: [0.02, 0.06, 0.2], c: "#7ef0ff", e: 0.8 },
    ],
    muzzle: [0, 0, -0.6],
  },
];

// ---- team upgrades and supplies (bought from the shared pool) ----------------------

export const enum Item {
  /** 0..8 are weapons. */
  Damage = 20,
  Vigor = 21,
  Hands = 22,
  Bounty = 23,
  Revive = 30,
  Mortar = 31,
}

export interface Upgrade {
  id: Item;
  slot: number;
  name: string;
  blurb: string;
  max: number;
  price(level: number): number;
}

export const UPGRADES: Upgrade[] = [
  { id: Item.Damage, slot: 0, name: "Hollow points", blurb: "+20% damage for everyone", max: 5, price: (l) => Math.round(900 * 1.75 ** l / 50) * 50 },
  { id: Item.Vigor, slot: 1, name: "Thick skin", blurb: "+25 max health for everyone", max: 4, price: (l) => Math.round(800 * 1.8 ** l / 50) * 50 },
  { id: Item.Hands, slot: 2, name: "Quick hands", blurb: "Reload and swap 15% faster", max: 3, price: (l) => Math.round(700 * 1.9 ** l / 50) * 50 },
  { id: Item.Bounty, slot: 3, name: "Bounty", blurb: "+25% money for every kill", max: 4, price: (l) => Math.round(1000 * 2 ** l / 50) * 50 },
];

export interface Supply {
  id: Item;
  name: string;
  blurb: string;
  price(wave: number): number;
}

export const SUPPLIES: Supply[] = [
  { id: Item.Revive, name: "Second wind", blurb: "Bring back everyone who is down and heal the whole team", price: (w) => 600 + 150 * w },
  { id: Item.Mortar, name: "Mortar strike", blurb: "Twelve shells rain onto the horde", price: (w) => 1200 + 100 * w },
];

export const damageMul = (lv: number) => 1 + 0.2 * lv;
export const maxHp = (lv: number) => MAX_HP + 25 * lv;
export const handsMul = (lv: number) => 0.85 ** lv;
export const bountyMul = (lv: number) => 1 + 0.25 * lv;

export function itemName(id: number): string {
  if (id < WEAPONS.length) return WEAPONS[id].name;
  return UPGRADES.find((u) => u.id === id)?.name ?? SUPPLIES.find((s) => s.id === id)?.name ?? "something";
}

// ---- zombies ----------------------------------------------------------------------

export const enum ZKind {
  Shambler = 0,
  Runner = 1,
  Brute = 2,
}

export interface ZombieDef {
  name: string;
  hp(wave: number): number;
  speed: number;
  damage: number;
  reward: number;
  /** Body scale: 1 is a person. */
  size: number;
  /** Collision radius. */
  r: number;
  /** Forward lean of the torso, radians. */
  lean: number;
  skin: string[];
  cloth: string[];
  eyes: string;
}

export const ZOMBIES: ZombieDef[] = [
  {
    name: "shambler", hp: (w) => 70 + 14 * (w - 1), speed: 2.3, damage: 12, reward: 40, size: 1, r: 0.45, lean: 0.22,
    skin: ["#d8d0bb", "#b9c2a4", "#c7b9a8", "#a8b59c"], cloth: ["#7c4434", "#394866", "#8a7440", "#4b5a4a", "#5e3d5a"], eyes: "#ff9248",
  },
  {
    name: "runner", hp: (w) => 45 + 8 * (w - 1), speed: 5.2, damage: 8, reward: 60, size: 0.9, r: 0.4, lean: 0.55,
    skin: ["#c9d4cf", "#b4c4c6"], cloth: ["#2d3f4c", "#3c2f45"], eyes: "#7ef0ff",
  },
  {
    name: "brute", hp: (w) => 520 + 90 * (w - 1), speed: 1.8, damage: 32, reward: 320, size: 1.65, r: 0.8, lean: 0.3,
    skin: ["#a99a8a", "#9aa18a"], cloth: ["#5a2a24", "#3a3424"], eyes: "#ff3b3b",
  },
];

/** Far from any player the horde lopes across the field faster than it fights. */
export const FAR_SPEED = 2.1;
export const FAR_DIST = 34;
export const REACH = 1.05;
export const ATTACK_WINDUP = 420;
export const ATTACK_CD = 1150;

/** How many zombies a wave sends, given the number of players. */
export function waveSize(wave: number, players: number): number {
  return Math.round((7 + 4 * wave + 0.25 * wave * wave) * (0.65 + 0.35 * Math.max(1, players)));
}

/** Most zombies on the field at once. */
export function maxAlive(players: number): number {
  return Math.min(70, 26 + 8 * Math.max(1, players));
}

export function pickKind(wave: number, n: number, rnd: number): ZKind {
  if (wave >= 4 && n % Math.max(6, 14 - wave) === 5) return ZKind.Brute;
  if (wave >= 2 && rnd < Math.min(0.45, 0.12 + 0.05 * wave)) return ZKind.Runner;
  return ZKind.Shambler;
}

export const waveBonus = (wave: number) => 200 + 60 * wave;

// ---- the map ---------------------------------------------------------------------

export interface Obstacle {
  x: number;
  z: number;
  r: number;
  /** Height: shots above it pass over. */
  h: number;
}

export interface Prop {
  kind: "tree" | "rock" | "stone" | "lantern" | "sandbag" | "crate" | "tuft" | "post";
  x: number;
  z: number;
  rot: number;
  s: number;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const LANTERNS: [number, number][] = [];
for (let i = 0; i < 6; i++) {
  const a = (i / 6) * Math.PI * 2 + 0.3;
  LANTERNS.push([Math.cos(a) * 10.5, Math.sin(a) * 10.5]);
}

/** The camp and the field around it. Every client builds the same map from the same seed. */
function buildMap(): { props: Prop[]; obstacles: Obstacle[] } {
  const rnd = mulberry32(0x5eed);
  const props: Prop[] = [];
  const obstacles: Obstacle[] = [];
  const free = (x: number, z: number, r: number) => obstacles.every((o) => Math.hypot(o.x - x, o.z - z) > o.r + r);

  // The shredder in the middle of the camp.
  obstacles.push({ x: 0, z: 0, r: 1.5, h: 2.4 });
  // A broken ring of sandbags with four gaps.
  for (let i = 0; i < 16; i++) {
    if (i % 4 === 0) continue;
    const a = (i / 16) * Math.PI * 2;
    const x = Math.cos(a) * 7;
    const z = Math.sin(a) * 7;
    props.push({ kind: "sandbag", x, z, rot: -a, s: 1 });
    obstacles.push({ x, z, r: 0.95, h: 0.9 });
  }
  for (const [x, z] of LANTERNS) {
    props.push({ kind: "lantern", x, z, rot: 0, s: 1 });
    obstacles.push({ x, z, r: 0.2, h: 2.6 });
  }
  const crates: [number, number, number][] = [[3.2, -3.6, 0.3], [-3.8, 3.1, 1.1], [4.2, 3.4, 0.7], [-3.4, -4.1, 2.2]];
  for (const [x, z, rot] of crates) {
    props.push({ kind: "crate", x, z, rot, s: 1 });
    obstacles.push({ x, z, r: 0.75, h: 1 });
  }
  // Standing stones mark the edge of the field you may walk.
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2 + rnd() * 0.08;
    const x = Math.cos(a) * (BOUND_R + 2);
    const z = Math.sin(a) * (BOUND_R + 2);
    const s = 0.8 + rnd() * 0.7;
    props.push({ kind: "stone", x, z, rot: rnd() * Math.PI, s });
    obstacles.push({ x, z, r: 0.75 * s, h: 3 * s });
  }
  // Dead trees and rocks scattered across the field and out into the fog.
  for (let tries = 0, n = 0; n < 70 && tries < 2000; tries++) {
    const a = rnd() * Math.PI * 2;
    const d = 15 + rnd() ** 0.8 * 150;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    if (!free(x, z, 3)) continue;
    const s = 0.8 + rnd() * 0.8;
    const tree = rnd() < 0.55;
    props.push({ kind: tree ? "tree" : "rock", x, z, rot: rnd() * Math.PI * 2, s });
    obstacles.push({ x, z, r: tree ? 0.35 * s : 1.1 * s, h: tree ? 7 * s : 1.3 * s });
    n++;
  }
  for (let i = 0; i < 24; i++) {
    const a = rnd() * Math.PI * 2;
    const d = 12 + rnd() * 30;
    const x = Math.cos(a) * d;
    const z = Math.sin(a) * d;
    if (!free(x, z, 0.6)) continue;
    props.push({ kind: "post", x, z, rot: rnd() * 0.6 - 0.3, s: 0.8 + rnd() * 0.5 });
    obstacles.push({ x, z, r: 0.18, h: 1.4 });
  }
  for (let i = 0; i < 520; i++) {
    const a = rnd() * Math.PI * 2;
    const d = 3 + rnd() ** 0.7 * 170;
    props.push({ kind: "tuft", x: Math.cos(a) * d, z: Math.sin(a) * d, rot: rnd() * Math.PI, s: 0.6 + rnd() * 0.9 });
  }
  return { props, obstacles };
}

export const MAP = buildMap();

/** Push a circle out of the obstacles. */
export function resolve(p: { x: number; z: number }, r: number): void {
  for (const o of MAP.obstacles) {
    const dx = p.x - o.x;
    const dz = p.z - o.z;
    const min = o.r + r;
    const d2 = dx * dx + dz * dz;
    if (d2 >= min * min) continue;
    const d = Math.sqrt(d2) || 1e-4;
    p.x = o.x + (dx / d) * min;
    p.z = o.z + (dz / d) * min;
  }
}

/** Whether a point is inside an obstacle (grenades stop there). */
export function insideObstacle(x: number, y: number, z: number): boolean {
  for (const o of MAP.obstacles) {
    if (y < o.h && (x - o.x) ** 2 + (z - o.z) ** 2 < o.r * o.r) return true;
  }
  return false;
}

/** Distance along a ray (origin o, unit dir d) to the first obstacle it hits, or Infinity. */
export function rayObstacles(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number): number {
  let best = max;
  const a = dx * dx + dz * dz;
  if (a < 1e-8) return best;
  for (const o of MAP.obstacles) {
    const fx = ox - o.x;
    const fz = oz - o.z;
    const b = fx * dx + fz * dz;
    const c = fx * fx + fz * fz - o.r * o.r;
    const disc = b * b - a * c;
    if (disc < 0) continue;
    const t = (-b - Math.sqrt(disc)) / a;
    if (t < 0 || t >= best) continue;
    const y = oy + dy * t;
    if (y < 0 || y > o.h) continue;
    best = t;
  }
  // The ground.
  if (dy < -1e-4) {
    const t = -oy / dy;
    if (t < best) best = t;
  }
  return best;
}

export function colorFor(uid: string): string {
  let h = 0;
  for (let i = 0; i < uid.length; i++) h = (h * 31 + uid.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360}, 62%, 64%)`;
}

export function money(n: number): string {
  return `$${Math.floor(n).toLocaleString("en-US")}`;
}

/** Hit spheres of a zombie standing at (x, z) facing `yaw`: hips, chest and head. */
export function hitSpheres(kind: ZKind, x: number, z: number, yaw: number): { x: number; y: number; z: number; r: number; head: boolean }[] {
  const d = ZOMBIES[kind];
  const s = d.size;
  const fx = Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const hip = 0.95 * s;
  const at = (len: number) => ({ y: hip + Math.cos(d.lean) * len * s, f: Math.sin(d.lean) * len * s });
  const chest = at(0.38);
  const head = at(0.82);
  return [
    { x, y: hip - 0.15 * s, z, r: 0.3 * s, head: false },
    { x: x + fx * chest.f, y: chest.y, z: z + fz * chest.f, r: 0.36 * s, head: false },
    { x: x + fx * head.f, y: head.y, z: z + fz * head.f, r: 0.2 * s, head: true },
  ];
}
