// Arcana's message formats on top of the relay. The first payload byte is the type.
//
// Ephemeral (live only): STATE (30 Hz), CAST, HIT.
// Persisted (room history, replayed to late joiners): DEATH, PROGRESS, CHAT.
// Persisted events carry uids and names because peer ids do not survive reconnects.

import { Reader, Writer } from "../../bin";

export const enum Msg {
  State = 1,
  Cast = 2,
  Hit = 3,
  Death = 4,
  Progress = 5,
  Chat = 6,
}

export const enum Flag {
  Alive = 1,
  Shielded = 2,
  Slowed = 4,
}

export interface StateMsg {
  t: number;
  x: number;
  y: number;
  aim: number;
  hp: number;
  maxHp: number;
  level: number;
  flags: number;
  kills: number;
  deaths: number;
}

export interface CastMsg {
  spell: number;
  seq: number;
  t0: number;
  x: number;
  y: number;
  angle: number;
  tx: number;
  ty: number;
  damage: number;
  speedMul: number;
}

export interface HitMsg {
  owner: number;
  seq: number;
  damage: number;
  spell: number;
  x: number;
  y: number;
}

export interface DeathMsg {
  killer: number;
  spell: number;
  victimLevel: number;
  x: number;
  y: number;
  killerUid: string;
  killerName: string;
  victimUid: string;
  victimName: string;
}

export interface ProgressMsg {
  uid: string;
  name: string;
  level: number;
  xp: number;
  perks: number[];
}

export interface ChatMsg {
  uid: string;
  name: string;
  text: string;
}

export type Decoded =
  | { type: Msg.State; m: StateMsg }
  | { type: Msg.Cast; m: CastMsg }
  | { type: Msg.Hit; m: HitMsg }
  | { type: Msg.Death; m: DeathMsg }
  | { type: Msg.Progress; m: ProgressMsg }
  | { type: Msg.Chat; m: ChatMsg };

export function encodeState(s: StateMsg): Uint8Array {
  return new Writer(40).u8(Msg.State).f64(s.t).f32(s.x).f32(s.y).f32(s.aim).u16(s.hp).u16(s.maxHp).u8(s.level).u8(s.flags).u16(s.kills).u16(s.deaths).bytes();
}

export function encodeCast(c: CastMsg): Uint8Array {
  return new Writer(48).u8(Msg.Cast).u8(c.spell).u16(c.seq).f64(c.t0).f32(c.x).f32(c.y).f32(c.angle).f32(c.tx).f32(c.ty).u16(c.damage).f32(c.speedMul).bytes();
}

export function encodeHit(h: HitMsg): Uint8Array {
  return new Writer(20).u8(Msg.Hit).u16(h.owner).u16(h.seq).u16(h.damage).u8(h.spell).f32(h.x).f32(h.y).bytes();
}

export function encodeDeath(d: DeathMsg): Uint8Array {
  return new Writer(96).u8(Msg.Death).u16(d.killer).u8(d.spell).u8(d.victimLevel).f32(d.x).f32(d.y).str(d.killerUid).str(d.killerName).str(d.victimUid).str(d.victimName).bytes();
}

export function encodeProgress(p: ProgressMsg): Uint8Array {
  const w = new Writer(64).u8(Msg.Progress).str(p.uid).str(p.name).u8(p.level).u32(p.xp).u8(p.perks.length);
  p.perks.forEach((k) => w.u8(k));
  return w.bytes();
}

export function encodeChat(c: ChatMsg): Uint8Array {
  return new Writer(64).u8(Msg.Chat).str(c.uid).str(c.name).str(c.text).bytes();
}

export function decode(data: Uint8Array): Decoded | null {
  try {
    const r = new Reader(data);
    switch (r.u8()) {
      case Msg.State:
        return { type: Msg.State, m: { t: r.f64(), x: r.f32(), y: r.f32(), aim: r.f32(), hp: r.u16(), maxHp: r.u16(), level: r.u8(), flags: r.u8(), kills: r.u16(), deaths: r.u16() } };
      case Msg.Cast:
        return { type: Msg.Cast, m: { spell: r.u8(), seq: r.u16(), t0: r.f64(), x: r.f32(), y: r.f32(), angle: r.f32(), tx: r.f32(), ty: r.f32(), damage: r.u16(), speedMul: r.f32() } };
      case Msg.Hit:
        return { type: Msg.Hit, m: { owner: r.u16(), seq: r.u16(), damage: r.u16(), spell: r.u8(), x: r.f32(), y: r.f32() } };
      case Msg.Death:
        return { type: Msg.Death, m: { killer: r.u16(), spell: r.u8(), victimLevel: r.u8(), x: r.f32(), y: r.f32(), killerUid: r.str(), killerName: r.str(), victimUid: r.str(), victimName: r.str() } };
      case Msg.Progress: {
        const uid = r.str();
        const name = r.str();
        const level = r.u8();
        const xp = r.u32();
        const n = r.u8();
        const perks = Array.from({ length: n }, () => r.u8());
        return { type: Msg.Progress, m: { uid, name, level, xp, perks } };
      }
      case Msg.Chat:
        return { type: Msg.Chat, m: { uid: r.str(), name: r.str(), text: r.str() } };
    }
  } catch {
    // Malformed payload: ignore.
  }
  return null;
}
