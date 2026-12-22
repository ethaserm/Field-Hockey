// Synthesised sound effects (no audio files yet; real recordings come in Phase 9).
// Everything is built from oscillators and filtered noise with Web Audio.

type Ctx = AudioContext;

export class Sfx {
  private ctx: Ctx | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  muted = false;

  constructor() {
    try {
      this.muted = localStorage.getItem('dragflick.muted') === '1';
    } catch {
      /* storage unavailable */
    }
    // Browsers only allow audio after a user gesture.
    const unlock = () => {
      this.ensure();
      void this.ctx?.resume();
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) void this.ctx?.suspend();
      else void this.ctx?.resume();
    });
  }

  setMuted(m: boolean): void {
    this.muted = m;
    try {
      localStorage.setItem('dragflick.muted', m ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
    if (this.master) this.master.gain.value = m ? 0 : 0.9;
  }

  private ensure(): Ctx | null {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.9;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);
    const len = ctx.sampleRate;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return ctx;
  }

  private ready(): Ctx | null {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.master) return null;
    return ctx;
  }

  private noise(ctx: Ctx, t: number, dur: number, type: BiquadFilterType, freq: number, q: number, gain: number, attack = 0.002): void {
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master!);
    src.start(t, Math.random() * 0.5, dur + 0.05);
  }

  private tone(ctx: Ctx, t: number, dur: number, type: OscillatorType, f0: number, f1: number, gain: number): void {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master!);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** Stick on ball. Harder strikes are louder and deeper. */
  strike(kind: 'push' | 'hit' | 'shot' | 'lift' | 'chip' | 'flick', speed: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const p = Math.min(1, speed / 35);
    if (kind === 'push' || kind === 'chip' || kind === 'flick') {
      this.noise(ctx, t, 0.06, 'bandpass', 2400, 1.5, 0.35);
      this.tone(ctx, t, 0.05, 'triangle', 900, 500, 0.25);
    } else {
      this.noise(ctx, t, 0.09 + p * 0.05, 'bandpass', 1800 - p * 600, 1.2, 0.5 + p * 0.5);
      this.tone(ctx, t, 0.08, 'square', 420 - p * 120, 120, 0.12 + p * 0.2);
      this.tone(ctx, t, 0.06, 'triangle', 1500, 700, 0.25);
    }
  }

  trap(): void {
    const ctx = this.ready();
    if (!ctx) return;
    this.noise(ctx, ctx.currentTime, 0.04, 'bandpass', 1500, 2, 0.18);
  }

  drag(): void {
    const ctx = this.ready();
    if (!ctx) return;
    this.noise(ctx, ctx.currentTime, 0.05, 'highpass', 3000, 0.7, 0.12);
  }

  /** The backboard "thwack": the signature sound of a hockey goal. */
  backboard(speed: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const p = Math.min(1, speed / 30);
    this.noise(ctx, t, 0.25, 'lowpass', 900, 0.8, 0.6 + p * 0.6);
    this.tone(ctx, t, 0.3, 'sine', 160, 70, 0.6 + p * 0.4);
    this.tone(ctx, t, 0.12, 'square', 240, 110, 0.15);
  }

  post(speed: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const p = Math.min(1, speed / 30);
    this.tone(ctx, t, 0.6, 'sine', 1320, 1300, 0.25 + p * 0.25);
    this.tone(ctx, t, 0.4, 'sine', 2750, 2700, 0.12 + p * 0.1);
    this.noise(ctx, t, 0.03, 'highpass', 4000, 0.7, 0.3);
  }

  board(speed: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const p = Math.min(1, speed / 25);
    this.noise(ctx, ctx.currentTime, 0.15, 'lowpass', 500, 1, 0.3 + p * 0.4);
  }

  net(): void {
    const ctx = this.ready();
    if (!ctx) return;
    this.noise(ctx, ctx.currentTime, 0.2, 'bandpass', 700, 0.6, 0.25, 0.02);
  }

  thud(speed: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    this.tone(ctx, ctx.currentTime, 0.08, 'sine', 200, 90, Math.min(0.4, speed / 25));
  }

  whistle(long = false): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const dur = long ? 0.9 : 0.35;
    for (const f of [2900, 3150]) {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 28;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 90;
      lfo.connect(lfoGain).connect(o.frequency);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.09, t + 0.02);
      g.gain.setValueAtTime(0.09, t + dur - 0.05);
      g.gain.linearRampToValueAtTime(0, t + dur);
      o.connect(g).connect(this.master!);
      o.start(t);
      lfo.start(t);
      o.stop(t + dur + 0.05);
      lfo.stop(t + dur + 0.05);
    }
  }

  /** Crowd roar that swells and fades. */
  roar(strength = 1): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 900;
    f.Q.value = 0.5;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.45 * strength, t + 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.2);
    src.connect(f).connect(g).connect(this.master!);
    src.start(t);
    src.stop(t + 3.3);
  }

  groan(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    this.noise(ctx, t, 1.2, 'lowpass', 450, 0.7, 0.3, 0.15);
  }
}
