// Pale Horde's message formats on top of the relay. The first payload byte is the type.
//
// Live only: player STATE (20 Hz), SHOT, HIT, the host's world SNAP (12 Hz),
// KILL, ATTACK, BUY, BOUGHT, DOWN and MORTAR.
// Persisted (room history): CHAT and WIPE (the end of a run, for the record board).

import { Reader, Writer } from "../../bin";

export const enum Msg {
  State = 1,
  Shot = 2,
  Hit = 3,
  Snap = 4,
  Kill = 5,
  Attack = 6,
  Buy = 7,
  Bought = 8,
  Chat = 9,
  Wipe = 10,
  Down = 11,
  Mortar = 12,
}

export const enum PFlag {
  Alive = 1,
  Firing = 2,
  Reloading = 4,
}

export const enum Phase {
  Break = 0,
  Wave = 1,
  Over = 2,
}

export interface StateMsg {
  t: number;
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
}

export interface ShotMsg {
  weapon: number;
  t0: number;
  ox: number;
  oy: number;
  oz: number;
  /** One direction and travelled length per pellet. */
  dirs: { x: number; y: number; z: number; len: number }[];
}

export interface HitMsg {
  zid: number;
  weapon: number;
  damage: number;
  head: boolean;
  x: number;
  y: number;
  z: number;
}

export interface ZSnap {
  id: number;
  kind: number;
  x: number;
  z: number;
  yaw: number;
  hp: number;
  attacking: boolean;
}

export interface SnapMsg {
  t: number;
  run: number;
  phase: Phase;
  wave: number;
  phaseEnd: number;
  pool: number;
  left: number;
  upgrades: number[];
  zombies: ZSnap[];
}

export interface KillMsg {
  zid: number;
  killer: number;
  reward: number;
  head: boolean;
  weapon: number;
  x: number;
  z: number;
}

export interface AttackMsg {
  zid: number;
  target: number;
  damage: number;
}

export interface BuyMsg {
  item: number;
  uid: string;
  name: string;
}

export interface BoughtMsg {
  item: number;
  buyer: number;
  cost: number;
  pool: number;
  level: number;
  name: string;
  uid: string;
}

export interface ChatMsg {
  uid: string;
  name: string;
  text: string;
}

export interface WipeMsg {
  wave: number;
  kills: number;
  names: string;
}

export interface DownMsg {
  uid: string;
  name: string;
}

export interface MortarMsg {
  x: number;
  z: number;
  t: number;
  owner: number;
}

export type Decoded =
  | { type: Msg.State; m: StateMsg }
  | { type: Msg.Shot; m: ShotMsg }
  | { type: Msg.Hit; m: HitMsg }
  | { type: Msg.Snap; m: SnapMsg }
  | { type: Msg.Kill; m: KillMsg }
  | { type: Msg.Attack; m: AttackMsg }
  | { type: Msg.Buy; m: BuyMsg }
  | { type: Msg.Bought; m: BoughtMsg }
  | { type: Msg.Chat; m: ChatMsg }
  | { type: Msg.Wipe; m: WipeMsg }
  | { type: Msg.Down; m: DownMsg }
  | { type: Msg.Mortar; m: MortarMsg };

const TAU = Math.PI * 2;
const q16 = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v * 40)));

export function encodeState(s: StateMsg): Uint8Array {
  return new Writer(48).u8(Msg.State).f64(s.t).f32(s.x).f32(s.y).f32(s.z).f32(s.yaw).f32(s.pitch)
    .u16(Math.max(0, Math.ceil(s.hp))).u16(s.maxHp).u8(s.weapon).u8(s.flags).u16(s.kills).bytes();
}

export function encodeShot(s: ShotMsg): Uint8Array {
  const w = new Writer(32 + s.dirs.length * 16).u8(Msg.Shot).u8(s.weapon).f64(s.t0).f32(s.ox).f32(s.oy).f32(s.oz).u8(s.dirs.length);
  for (const d of s.dirs) w.f32(d.x).f32(d.y).f32(d.z).f32(d.len);
  return w.bytes();
}

export function encodeHit(h: HitMsg): Uint8Array {
  return new Writer(20).u8(Msg.Hit).u16(h.zid).u8(h.weapon).u16(Math.min(65535, Math.round(h.damage))).u8(h.head ? 1 : 0).f32(h.x).f32(h.y).f32(h.z).bytes();
}

export function encodeSnap(s: SnapMsg): Uint8Array {
  const w = new Writer(40 + s.zombies.length * 10)
    .u8(Msg.Snap).f64(s.t).u16(s.run).u8(s.phase).u16(s.wave).f64(s.phaseEnd).u32(Math.max(0, Math.floor(s.pool))).u16(s.left)
    .u8(s.upgrades.length);
  s.upgrades.forEach((u) => w.u8(u));
  w.u16(s.zombies.length);
  for (const z of s.zombies) {
    const yaw = Math.round((((z.yaw % TAU) + TAU) % TAU) / TAU * 256) & 255;
    w.u16(z.id).u8(z.kind).u16(q16(z.x) & 0xffff).u16(q16(z.z) & 0xffff).u8(yaw).u8(Math.round(Math.max(0, Math.min(1, z.hp)) * 255)).u8(z.attacking ? 1 : 0);
  }
  return w.bytes();
}

export function encodeKill(k: KillMsg): Uint8Array {
  return new Writer(20).u8(Msg.Kill).u16(k.zid).u16(k.killer).u16(k.reward).u8(k.head ? 1 : 0).u8(k.weapon).f32(k.x).f32(k.z).bytes();
}

export function encodeAttack(a: AttackMsg): Uint8Array {
  return new Writer(8).u8(Msg.Attack).u16(a.zid).u16(a.target).u8(a.damage).bytes();
}

export function encodeBuy(b: BuyMsg): Uint8Array {
  return new Writer(48).u8(Msg.Buy).u8(b.item).str(b.uid).str(b.name).bytes();
}

export function encodeBought(b: BoughtMsg): Uint8Array {
  return new Writer(64).u8(Msg.Bought).u8(b.item).u16(b.buyer).u32(b.cost).u32(Math.max(0, Math.floor(b.pool))).u8(b.level).str(b.name).str(b.uid).bytes();
}

export function encodeChat(c: ChatMsg): Uint8Array {
  return new Writer(64).u8(Msg.Chat).str(c.uid).str(c.name).str(c.text).bytes();
}

export function encodeWipe(w: WipeMsg): Uint8Array {
  return new Writer(64).u8(Msg.Wipe).u16(w.wave).u32(w.kills).str(w.names).bytes();
}

export function encodeDown(d: DownMsg): Uint8Array {
  return new Writer(48).u8(Msg.Down).str(d.uid).str(d.name).bytes();
}

export function encodeMortar(m: MortarMsg): Uint8Array {
  return new Writer(24).u8(Msg.Mortar).f32(m.x).f32(m.z).f64(m.t).u16(m.owner).bytes();
}

const s16 = (v: number) => (v > 32767 ? v - 65536 : v) / 40;

export function decode(data: Uint8Array): Decoded | null {
  try {
    const r = new Reader(data);
    switch (r.u8()) {
      case Msg.State:
        return { type: Msg.State, m: { t: r.f64(), x: r.f32(), y: r.f32(), z: r.f32(), yaw: r.f32(), pitch: r.f32(), hp: r.u16(), maxHp: r.u16(), weapon: r.u8(), flags: r.u8(), kills: r.u16() } };
      case Msg.Shot: {
        const weapon = r.u8();
        const t0 = r.f64();
        const ox = r.f32(), oy = r.f32(), oz = r.f32();
        const n = Math.min(16, r.u8());
        const dirs = Array.from({ length: n }, () => ({ x: r.f32(), y: r.f32(), z: r.f32(), len: r.f32() }));
        return { type: Msg.Shot, m: { weapon, t0, ox, oy, oz, dirs } };
      }
      case Msg.Hit:
        return { type: Msg.Hit, m: { zid: r.u16(), weapon: r.u8(), damage: r.u16(), head: r.u8() === 1, x: r.f32(), y: r.f32(), z: r.f32() } };
      case Msg.Snap: {
        const t = r.f64();
        const run = r.u16();
        const phase = r.u8() as Phase;
        const wave = r.u16();
        const phaseEnd = r.f64();
        const pool = r.u32();
        const left = r.u16();
        const nu = r.u8();
        const upgrades = Array.from({ length: nu }, () => r.u8());
        const n = r.u16();
        const zombies: ZSnap[] = [];
        for (let i = 0; i < n; i++) {
          const id = r.u16();
          const kind = r.u8();
          const x = s16(r.u16());
          const z = s16(r.u16());
          const yaw = (r.u8() / 256) * TAU;
          const hp = r.u8() / 255;
          const attacking = (r.u8() & 1) === 1;
          zombies.push({ id, kind, x, z, yaw, hp, attacking });
        }
        return { type: Msg.Snap, m: { t, run, phase, wave, phaseEnd, pool, left, upgrades, zombies } };
      }
      case Msg.Kill:
        return { type: Msg.Kill, m: { zid: r.u16(), killer: r.u16(), reward: r.u16(), head: r.u8() === 1, weapon: r.u8(), x: r.f32(), z: r.f32() } };
      case Msg.Attack:
        return { type: Msg.Attack, m: { zid: r.u16(), target: r.u16(), damage: r.u8() } };
      case Msg.Buy:
        return { type: Msg.Buy, m: { item: r.u8(), uid: r.str(), name: r.str() } };
      case Msg.Bought:
        return { type: Msg.Bought, m: { item: r.u8(), buyer: r.u16(), cost: r.u32(), pool: r.u32(), level: r.u8(), name: r.str(), uid: r.str() } };
      case Msg.Chat:
        return { type: Msg.Chat, m: { uid: r.str(), name: r.str(), text: r.str() } };
      case Msg.Wipe:
        return { type: Msg.Wipe, m: { wave: r.u16(), kills: r.u32(), names: r.str() } };
      case Msg.Down:
        return { type: Msg.Down, m: { uid: r.str(), name: r.str() } };
      case Msg.Mortar:
        return { type: Msg.Mortar, m: { x: r.f32(), z: r.f32(), t: r.f64(), owner: r.u16() } };
    }
  } catch {
    // Malformed payload: ignore.
  }
  return null;
}
