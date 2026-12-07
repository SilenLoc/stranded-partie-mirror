// Synthesised sound effects: no audio files, just WebAudio oscillators and noise.

export type Sfx = "fire" | "frost" | "blink" | "nova" | "meteor" | "boom" | "hit" | "hurt" | "level" | "death" | "deny" | "kill";

export class Audio {
  private ctx: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private master: GainNode | null = null;
  muted: boolean;

  constructor() {
    let muted = false;
    try {
      muted = localStorage.getItem("arcana.muted") === "1";
    } catch {
      // storage unavailable
    }
    this.muted = muted;
  }

  /** Must be called from a user gesture. */
  unlock(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.35;
    this.master.connect(ctx.destination);
    const len = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  }

  toggle(): void {
    this.muted = !this.muted;
    try {
      localStorage.setItem("arcana.muted", this.muted ? "1" : "0");
    } catch {
      // ignore
    }
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.35;
  }

  private tone(type: OscillatorType, f0: number, f1: number, dur: number, vol: number, delay = 0): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.master!);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  private hiss(freq: number, q: number, dur: number, vol: number, type: BiquadFilterType = "bandpass"): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(g).connect(this.master!);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  }

  play(sfx: Sfx, volume = 1): void {
    if (!this.ctx || this.muted || volume <= 0.02) return;
    const v = Math.min(1, volume);
    switch (sfx) {
      case "fire":
        this.hiss(1800, 0.8, 0.16, 0.5 * v);
        this.tone("sawtooth", 420, 140, 0.12, 0.08 * v);
        break;
      case "frost":
        this.tone("sine", 1800, 900, 0.22, 0.12 * v);
        this.hiss(5000, 2, 0.2, 0.25 * v, "highpass");
        break;
      case "blink":
        this.tone("sine", 300, 1400, 0.18, 0.14 * v);
        break;
      case "nova":
        this.tone("triangle", 220, 880, 0.35, 0.16 * v);
        this.hiss(1200, 1, 0.35, 0.3 * v);
        break;
      case "meteor":
        this.tone("sawtooth", 900, 120, 0.9, 0.06 * v);
        break;
      case "boom":
        this.hiss(300, 0.6, 0.7, 0.9 * v, "lowpass");
        this.tone("sine", 120, 35, 0.6, 0.5 * v);
        break;
      case "hit":
        this.tone("square", 900, 600, 0.06, 0.08 * v);
        break;
      case "hurt":
        this.tone("sine", 180, 60, 0.18, 0.4 * v);
        this.hiss(800, 1, 0.12, 0.4 * v);
        break;
      case "kill":
        [523, 659, 784].forEach((f, i) => this.tone("triangle", f, f, 0.18, 0.15 * v, i * 0.06));
        break;
      case "level":
        [523, 659, 784, 1046].forEach((f, i) => this.tone("triangle", f, f * 1.01, 0.3, 0.16 * v, i * 0.09));
        break;
      case "death":
        this.tone("sawtooth", 300, 40, 0.8, 0.15 * v);
        break;
      case "deny":
        this.tone("square", 140, 110, 0.08, 0.05 * v);
        break;
    }
  }
}
