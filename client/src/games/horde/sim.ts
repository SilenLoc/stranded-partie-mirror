// The host's director. The relay has no game logic, so the room's host (the
// longest-connected player) runs the horde: waves, spawning, movement, attacks
// and the shared money pool. It broadcasts the world as SNAP messages; the
// others interpolate those. When the host leaves, the next host adopts the
// world from its last snapshot and carries on.

import {
  ATTACK_CD, ATTACK_WINDUP, BREAK_S, FAR_DIST, FAR_SPEED, FIRST_BREAK_S, Item, OVER_S, PLAYER_R, REACH,
  SPAWN_R0, SPAWN_R1, START_POOL, SUPPLIES, UPGRADES, WEAPONS, ZKind, ZOMBIES, bountyMul, maxAlive, pickKind,
  resolve, waveBonus, waveSize,
} from "./data";
import {
  Phase, encodeAttack, encodeBought, encodeKill, encodeMortar, encodeSnap, encodeWipe, type BuyMsg, type SnapMsg,
} from "./wire";

export interface Zombie {
  id: number;
  kind: ZKind;
  x: number;
  z: number;
  yaw: number;
  hp: number;
  maxHp: number;
  /** When the current swing lands (0 = not swinging). */
  swingAt: number;
  /** Next time it may start a swing. */
  readyAt: number;
  lastSwing: number;
  target: number;
  /** A small per-zombie wobble so the horde does not march in lockstep. */
  wobble: number;
}

export interface Target {
  id: number;
  x: number;
  z: number;
  alive: boolean;
  name: string;
}

export interface HostIO {
  now(): number;
  /** Every player in the room, alive or down. */
  targets(): Target[];
  /** Event to everyone, by default including ourselves. */
  broadcast(data: Uint8Array, persist?: boolean, self?: boolean): void;
}

const SNAP_MS = 80;
const MORTAR_DAMAGE = 420;
const MORTAR_R = 6.5;

export class Director {
  run = 1;
  phase = Phase.Break;
  wave = 0;
  phaseEnd = 0;
  pool = START_POOL;
  upgrades = [0, 0, 0, 0];
  zombies: Zombie[] = [];
  toSpawn = 0;
  runKills = 0;
  private spawnedThisWave = 0;
  private nextSpawn = 0;
  private nextId = 1;
  private lastSnap = 0;
  private mortars: { x: number; z: number; t: number; owner: number }[] = [];

  constructor(private io: HostIO) {
    this.phaseEnd = io.now() + FIRST_BREAK_S * 1000;
  }

  /** Take over from the previous host's last snapshot. */
  adopt(s: SnapMsg): void {
    this.run = s.run;
    this.phase = s.phase;
    this.wave = s.wave;
    this.phaseEnd = Math.max(s.phaseEnd, this.io.now() + 3000);
    this.pool = s.pool;
    this.upgrades = [0, 1, 2, 3].map((i) => s.upgrades[i] ?? 0);
    const now = this.io.now();
    this.zombies = s.zombies.map((z) => {
      const max = ZOMBIES[z.kind]?.hp(Math.max(1, s.wave)) ?? 100;
      return {
        id: z.id, kind: z.kind as ZKind, x: z.x, z: z.z, yaw: z.yaw, hp: Math.max(1, z.hp * max), maxHp: max,
        swingAt: 0, readyAt: now + 500, lastSwing: 0, target: 0, wobble: Math.random() * 6.28,
      };
    });
    this.toSpawn = Math.max(0, s.left - s.zombies.length);
    this.nextId = (Math.max(0, ...s.zombies.map((z) => z.id)) + 1) & 0xffff || 1;
  }

  zombie(id: number): Zombie | undefined {
    return this.zombies.find((z) => z.id === id);
  }

  // ---- input from the players ----------------------------------------------------

  /** A player's shot landed (their client did the hit test). */
  hit(zid: number, damage: number, head: boolean, from: number, weapon: number): void {
    const z = this.zombie(zid);
    if (!z || z.hp <= 0) return;
    z.hp -= damage;
    if (z.hp <= 0) this.kill(z, from, head, weapon);
  }

  private kill(z: Zombie, killer: number, head: boolean, weapon: number): void {
    z.hp = 0;
    this.zombies.splice(this.zombies.indexOf(z), 1);
    const reward = Math.round(ZOMBIES[z.kind].reward * bountyMul(this.upgrades[3]) * (head ? 1.25 : 1));
    this.pool += reward;
    this.runKills++;
    this.io.broadcast(encodeKill({ zid: z.id, killer, reward, head, weapon, x: z.x, z: z.z }));
  }

  /** Someone asked to spend from the shared pool. */
  buy(b: BuyMsg, buyer: number): void {
    const now = this.io.now();
    let cost = 0;
    let level = 0;
    if (b.item < WEAPONS.length) {
      cost = WEAPONS[b.item].price;
    } else {
      const up = UPGRADES.find((u) => u.id === b.item);
      const sup = SUPPLIES.find((s) => s.id === b.item);
      if (up) {
        if (this.upgrades[up.slot] >= up.max) return;
        cost = up.price(this.upgrades[up.slot]);
        level = this.upgrades[up.slot] + 1;
      } else if (sup) {
        cost = sup.price(Math.max(1, this.wave));
        if (sup.id === Item.Mortar && !this.zombies.length) return;
      } else return;
    }
    if (cost > this.pool || this.phase === Phase.Over) return;
    this.pool -= cost;
    const up = UPGRADES.find((u) => u.id === b.item);
    if (up) this.upgrades[up.slot] = level;
    if (b.item === Item.Mortar) this.callMortar(buyer, now);
    this.io.broadcast(encodeBought({ item: b.item, buyer, cost, pool: this.pool, level, name: b.name, uid: b.uid }));
    this.snapshot(now);
  }

  private callMortar(owner: number, now: number): void {
    // Aim at the zombies closest to the camp first.
    const sorted = [...this.zombies].sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
    for (let i = 0; i < 12; i++) {
      const z = sorted[i % Math.max(1, sorted.length)];
      const x = (z?.x ?? 0) + (Math.random() - 0.5) * 5;
      const zz = (z?.z ?? 0) + (Math.random() - 0.5) * 5;
      const m = { x, z: zz, t: now + 1400 + i * 240, owner };
      this.mortars.push(m);
      this.io.broadcast(encodeMortar(m));
    }
  }

  // ---- the simulation ------------------------------------------------------------

  tick(now: number, dt: number): void {
    const targets = this.io.targets();
    const players = Math.max(1, targets.length);
    const alive = targets.filter((t) => t.alive);

    switch (this.phase) {
      case Phase.Break:
        if (now >= this.phaseEnd) this.startWave(now, players);
        break;
      case Phase.Wave:
        if (targets.length && !alive.length) {
          this.wipe(now, targets);
          break;
        }
        this.spawn(now, players);
        if (this.toSpawn <= 0 && !this.zombies.length) {
          this.pool += waveBonus(this.wave);
          this.phase = Phase.Break;
          this.phaseEnd = now + BREAK_S * 1000;
        }
        break;
      case Phase.Over:
        if (now >= this.phaseEnd) this.reset(now);
        break;
    }

    this.move(now, dt, alive);

    for (let i = this.mortars.length - 1; i >= 0; i--) {
      const m = this.mortars[i];
      if (now < m.t) continue;
      this.mortars.splice(i, 1);
      for (const z of [...this.zombies]) {
        const d = Math.hypot(z.x - m.x, z.z - m.z);
        if (d < MORTAR_R) this.hit(z.id, MORTAR_DAMAGE * (1 - (0.6 * d) / MORTAR_R), false, m.owner, 255);
      }
    }

    if (now - this.lastSnap >= SNAP_MS) this.snapshot(now);
  }

  private startWave(now: number, players: number): void {
    this.wave++;
    this.phase = Phase.Wave;
    this.toSpawn = waveSize(this.wave, players);
    this.spawnedThisWave = 0;
    this.nextSpawn = now;
  }

  private spawn(now: number, players: number): void {
    if (this.toSpawn <= 0 || now < this.nextSpawn || this.zombies.length >= maxAlive(players)) return;
    // Zombies come in small packs from one direction out of the fog.
    const pack = Math.min(this.toSpawn, 2 + Math.floor(Math.random() * (2 + this.wave / 3)));
    const a = Math.random() * Math.PI * 2;
    for (let i = 0; i < pack; i++) {
      const kind = pickKind(this.wave, this.spawnedThisWave++, Math.random());
      const def = ZOMBIES[kind];
      const r = SPAWN_R0 + Math.random() * (SPAWN_R1 - SPAWN_R0);
      const aa = a + (Math.random() - 0.5) * 0.25;
      const z: Zombie = {
        id: this.nextId, kind, x: Math.cos(aa) * r, z: Math.sin(aa) * r, yaw: 0, hp: def.hp(this.wave), maxHp: def.hp(this.wave),
        swingAt: 0, readyAt: now, lastSwing: 0, target: 0, wobble: Math.random() * 6.28,
      };
      this.nextId = (this.nextId + 1) & 0xffff || 1;
      resolve(z, def.r);
      this.zombies.push(z);
      this.toSpawn--;
    }
    this.nextSpawn = now + Math.max(350, 1500 - this.wave * 60) * (0.6 + Math.random() * 0.8);
  }

  private move(now: number, dt: number, alive: Target[]): void {
    const speedScale = Math.min(1.35, 1 + 0.025 * (this.wave - 1));
    const zs = this.zombies;
    for (const z of zs) {
      const def = ZOMBIES[z.kind];
      // Chase the nearest living player, or wander to the camp.
      let tx = 0;
      let tz = 0;
      let best = Infinity;
      let target: Target | null = null;
      for (const t of alive) {
        const d = Math.hypot(t.x - z.x, t.z - z.z);
        if (d < best) {
          best = d;
          target = t;
        }
      }
      if (target) {
        tx = target.x;
        tz = target.z;
        z.target = target.id;
      } else {
        best = Math.hypot(z.x, z.z);
        z.target = 0;
      }
      const dx = tx - z.x;
      const dz = tz - z.z;
      const reach = REACH + def.r * 0.6 + PLAYER_R;

      if (z.swingAt) {
        if (now >= z.swingAt) {
          z.swingAt = 0;
          z.lastSwing = now;
          z.readyAt = now + ATTACK_CD;
          if (target && best < reach * 1.35) {
            this.io.broadcast(encodeAttack({ zid: z.id, target: target.id, damage: Math.min(255, Math.round(def.damage * (1 + 0.04 * (this.wave - 1)))) }));
          }
        }
        continue;
      }
      if (target && best < reach && now >= z.readyAt) {
        z.swingAt = now + ATTACK_WINDUP;
        z.yaw = Math.atan2(dx, -dz);
        continue;
      }
      if (best > (target ? reach * 0.8 : 3)) {
        const far = best > FAR_DIST ? FAR_SPEED : 1;
        const sp = def.speed * speedScale * far * dt;
        // Weave a little so packs spread out on the way in.
        const weave = Math.sin(now / 900 + z.wobble) * (best > 12 ? 0.45 : 0.1);
        const dirA = Math.atan2(dx, -dz) + weave;
        z.x += Math.sin(dirA) * sp;
        z.z -= Math.cos(dirA) * sp;
        let da = dirA - z.yaw;
        da = Math.atan2(Math.sin(da), Math.cos(da));
        z.yaw += da * Math.min(1, dt * 6);
      }
    }
    // Keep them from overlapping each other.
    for (let i = 0; i < zs.length; i++) {
      const a = zs[i];
      const ra = ZOMBIES[a.kind].r;
      for (let j = i + 1; j < zs.length; j++) {
        const b = zs[j];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const min = ra + ZOMBIES[b.kind].r;
        if (Math.abs(dx) > min || Math.abs(dz) > min) continue;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2) || 0.01;
        const push = (min - d) / 2;
        const nx = dx / d;
        const nz = dz / d;
        a.x -= nx * push;
        a.z -= nz * push;
        b.x += nx * push;
        b.z += nz * push;
      }
    }
    for (const z of zs) if (Math.hypot(z.x, z.z) < 60) resolve(z, ZOMBIES[z.kind].r);
  }

  private wipe(now: number, targets: Target[]): void {
    this.phase = Phase.Over;
    this.phaseEnd = now + OVER_S * 1000;
    const names = targets.map((t) => t.name).join(", ").slice(0, 200);
    this.io.broadcast(encodeWipe({ wave: this.wave, kills: this.runKills, names }), true);
  }

  private reset(now: number): void {
    this.run = (this.run + 1) & 0xffff || 1;
    this.wave = 0;
    this.pool = START_POOL;
    this.upgrades = [0, 0, 0, 0];
    this.zombies = [];
    this.mortars = [];
    this.toSpawn = 0;
    this.runKills = 0;
    this.phase = Phase.Break;
    this.phaseEnd = now + FIRST_BREAK_S * 1000;
  }

  snapshot(now: number): void {
    this.lastSnap = now;
    this.io.broadcast(encodeSnap(this.snap(now)), false, false);
  }

  snap(now: number): SnapMsg {
    return {
      t: now, run: this.run, phase: this.phase, wave: this.wave, phaseEnd: this.phaseEnd, pool: this.pool,
      left: this.toSpawn + this.zombies.length, upgrades: this.upgrades,
      zombies: this.zombies.map((z) => ({
        id: z.id, kind: z.kind, x: z.x, z: z.z, yaw: z.yaw, hp: z.hp / z.maxHp, attacking: z.swingAt > 0 || now - z.lastSwing < 250,
      })),
    };
  }
}
