/// <reference types="vite/client" />
// The match soundtrack: effects placed on the pitch, a crowd that follows the play, and music.
// The sounds are rendered by tools/render-sounds.py and packed into the build.

const FILES = import.meta.glob<string>('./sounds/*.mp3', { eager: true, query: '?inline', import: 'default' });

/** Loops carry this much wrapped audio at each end (see render-sounds.py). */
const PAD = 0.15;
const LOOPS: Record<string, number> = { bed: 12, tense: 8, 'chant-home': (16 * 60) / 112, 'chant-away': (16 * 60) / 128, music: (64 * 60) / 126 };

export type Bus = 'effects' | 'crowd' | 'music';
export interface SoundSettings { effects: number; crowd: number; music: number }
const STORE = 'dragflick.sound.v1';

/** What the crowd needs to know each frame. */
export interface CrowdMood {
  /** 0 = nothing on, 1 = ball at the goalmouth. */
  danger: number;
  /** Normal play going on (chants only start then). */
  playing: boolean;
  /** Leading team, whose fans sing more. */
  leader: 0 | 1 | null;
  paused: boolean;
  /** Music level wanted now, 0..1. */
  music: number;
  /** -1 when watching from the far side. */
  flip: number;
}

interface PlayOpts { gap?: number; gain?: number; rate?: number; pan?: number; bus?: Bus; delay?: number }

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

export class Sfx {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private readonly bus = {} as Record<Bus, GainNode>;
  private crowdDuck!: GainNode;
  private musicDuck!: GainNode;
  private muffle!: BiquadFilterNode;
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly loops = new Map<string, GainNode>();
  private readonly lastVariant = new Map<string, number>();
  private readonly lastPlayed = new Map<string, number>();
  readonly volume: SoundSettings = { effects: 0.9, crowd: 0.7, music: 0.6 };
  muted = false;
  /** Where the next effects happen, relative to the view: -1 left .. 1 right, and how far off. */
  private pan = 0;
  private near = 1;
  /** Replays play their effects slowed down. */
  slow = 1;
  private flip = 1;
  private chantTeam: 0 | 1 | null = null;
  private chantLeft = 0;
  private nextChant = 14;
  private tension = 0;
  private paused = false;

  constructor() {
    try {
      this.muted = localStorage.getItem('dragflick.muted') === '1';
      Object.assign(this.volume, JSON.parse(localStorage.getItem(STORE) ?? '{}'));
    } catch {
      /* storage unavailable */
    }
    // Browsers only allow audio after a user gesture.
    const unlock = () => {
      this.ensure();
      if (this.ctx?.state !== 'running') void this.ctx?.resume();
    };
    for (const type of ['pointerdown', 'pointerup', 'keydown']) window.addEventListener(type, unlock);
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
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 1, this.ctx.currentTime, 0.03);
  }

  setVolume(bus: Bus, v: number): void {
    this.volume[bus] = v;
    try {
      localStorage.setItem(STORE, JSON.stringify(this.volume));
    } catch {
      /* storage unavailable */
    }
    if (this.ctx) this.bus[bus].gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.03);
  }

  private ensure(): void {
    if (this.ctx) return;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    const gain = (v: number, to: AudioNode) => {
      const g = ctx.createGain();
      g.gain.value = v;
      g.connect(to);
      return g;
    };
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -9;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.18;
    limiter.connect(ctx.destination);
    this.master = gain(this.muted ? 0 : 1, limiter);
    for (const b of ['effects', 'crowd', 'music'] as const) this.bus[b] = gain(this.volume[b] ** 2, this.master);
    // Crowd: ducked by whistles, and muffled behind the menus.
    this.muffle = ctx.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = 18000;
    this.muffle.connect(this.bus.crowd);
    this.crowdDuck = gain(1, this.muffle);
    this.musicDuck = gain(1, this.bus.music);
    // The crowd and music for the opening sweep first, then the small sounds, then the rest.
    const rank = (p: string) => (/\/(bed|music)\./.test(p) ? 0 : FILES[p].length);
    const order = Object.keys(FILES).sort((a, b) => rank(a) - rank(b));
    void (async () => {
      for (const path of order) {
        const name = path.slice(path.lastIndexOf('/') + 1, -4);
        try {
          const raw = atob(FILES[path].slice(FILES[path].indexOf(',') + 1));
          const bytes = new Uint8Array(raw.length);
          for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
          // Callback form: older Safari has no promise version.
          const buf = await new Promise<AudioBuffer>((ok, no) => void ctx.decodeAudioData(bytes.buffer, ok, no)?.catch?.(no));
          this.buffers.set(name, buf);
          if (LOOPS[name]) this.startLoop(name, buf);
        } catch {
          console.warn(`sound "${name}" could not be decoded`);
        }
      }
    })();
  }

  /** Loops run all the time at zero volume and are faded up when wanted. */
  private startLoop(name: string, buf: AudioBuffer): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = PAD;
    src.loopEnd = PAD + LOOPS[name];
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(g).connect(name === 'music' ? this.musicDuck : this.crowdDuck);
    src.start(0, PAD);
    this.loops.set(name, g);
  }

  private level(name: string, v: number, time: number): void {
    const g = this.loops.get(name);
    if (g) g.gain.setTargetAtTime(v, this.ctx!.currentTime, time);
  }

  /** Dip the crowd or music under something important, then let it back up. */
  private duck(node: GainNode, to: number, hold: number, back = 0.5): void {
    const t = this.ctx!.currentTime;
    node.gain.cancelScheduledValues(t);
    node.gain.setTargetAtTime(to, t, 0.03);
    node.gain.setTargetAtTime(1, t + hold, back);
  }

  /** Play a sound; `variants` picks one of name1..nameN, never the same twice running. */
  private play(name: string, o: PlayOpts = {}, variants = 0): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    let file = name;
    if (variants) {
      const last = this.lastVariant.get(name) ?? 0;
      const v = ((last + Math.floor(Math.random() * (variants - 1))) % variants) + 1;
      this.lastVariant.set(name, v);
      file = name + v;
    }
    const buf = this.buffers.get(file);
    if (!buf) return;
    // The same sound twice at once is just a louder, phasey one.
    const now = ctx.currentTime;
    if (now - (this.lastPlayed.get(name) ?? -9) < (o.gap ?? 0.035)) return;
    this.lastPlayed.set(name, now);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const bus = o.bus ?? 'effects';
    src.playbackRate.value = (o.rate ?? 1) * (bus === 'effects' ? this.slow : 1);
    const g = ctx.createGain();
    g.gain.value = (o.gain ?? 1) * (bus === 'effects' ? this.near : 1);
    src.connect(g);
    let out: AudioNode = g;
    const pan = o.pan ?? (bus === 'effects' ? this.pan : 0);
    if (ctx.createStereoPanner && pan) {
      const p = ctx.createStereoPanner();
      p.pan.value = clamp(pan, -0.8, 0.8);
      out = g.connect(p);
    }
    out.connect(bus === 'crowd' ? this.crowdDuck : bus === 'music' ? this.musicDuck : this.bus.effects);
    src.start(now + (o.delay ?? 0));
  }

  /** Effects from here on come from `dx` metres right of the middle of the view, `dist` metres from the camera. */
  place(dx: number, dist: number): void {
    this.pan = clamp(dx / 26, -0.75, 0.75);
    this.near = clamp(27 / Math.max(dist, 8), 0.55, 1.25);
  }

  // ---- effects

  /** Stick on ball: pushes are soft and scrapey, hits crack, full shots boom. */
  strike(kind: 'push' | 'hit' | 'shot' | 'lift' | 'chip' | 'flick', speed: number): void {
    const p = clamp(speed / 32, 0, 1);
    const wobble = 0.96 + Math.random() * 0.08;
    if (kind === 'push' || kind === 'chip' || kind === 'flick' || kind === 'lift') this.play('push', { gain: 0.45 + p * 0.7, rate: wobble }, 2);
    else if (kind === 'shot' && speed > 20) this.play('shot', { gain: 0.6 + p * 0.45, rate: wobble }, 2);
    else this.play('hit', { gain: 0.3 + p * 0.6, rate: wobble * (1.1 - p * 0.14) }, 3);
  }

  trap(): void {
    this.play('trap', { gain: 0.6, rate: 0.93 + Math.random() * 0.14 });
  }

  /** Little taps as the ball is dribbled. */
  dribble(): void {
    this.play('tick', { gain: 0.16 + Math.random() * 0.1, rate: 0.9 + Math.random() * 0.25 }, 3);
  }

  drag(): void {
    this.play('push', { gain: 0.35, rate: 1.25 }, 2);
  }

  clash(): void {
    this.play('clash', { gain: 0.55, gap: 0.5, rate: 0.92 + Math.random() * 0.16 });
  }

  /** The backboard "thwack": the signature sound of a hockey goal. */
  backboard(speed: number): void {
    const p = clamp(speed / 26, 0, 1);
    this.play('backboard', { gain: 0.45 + p * 0.75, rate: 1.06 - p * 0.1 });
    if (this.ctx && speed > 8) this.duck(this.crowdDuck, 0.45, 0.12, 0.15);
  }

  post(speed: number): void {
    this.play('post', { gain: 0.35 + clamp(speed / 30, 0, 1) * 0.6, rate: 0.97 + Math.random() * 0.06 });
  }

  board(speed: number): void {
    this.play('board', { gain: 0.25 + clamp(speed / 25, 0, 1) * 0.6, rate: 0.92 + Math.random() * 0.16 });
  }

  net(): void {
    this.play('net', { gain: 0.8, gap: 0.6 });
  }

  /** Ball into the keeper's pads. */
  pads(speed: number): void {
    this.play('pads', { gain: 0.5 + clamp(speed / 28, 0, 1) * 0.5, rate: 0.95 + Math.random() * 0.1 });
  }

  thud(speed: number): void {
    this.play('turf', { gain: clamp(speed / 14, 0.15, 0.8), rate: 0.9 + Math.random() * 0.2 });
  }

  whistle(kind: 'short' | 'long' | 'end' = 'short'): void {
    this.play(kind === 'short' ? 'whistle' : `whistle-${kind}`, { gain: 0.5, pan: this.pan * 0.5, rate: 0.985 + Math.random() * 0.03 });
    if (this.ctx) this.duck(this.crowdDuck, 0.5, kind === 'end' ? 1.6 : kind === 'long' ? 0.7 : 0.25);
  }

  // ---- crowd

  /** Which side a team's fans sit, as heard from this camera. */
  private side(team: 0 | 1): number {
    return (team === 0 ? -0.35 : 0.35) * this.flip;
  }

  /** A goal, or a win. */
  roar(team: 0 | 1, strength = 1): void {
    this.play('roar', { bus: 'crowd', gain: 1.5 * strength, rate: 0.98 + Math.random() * 0.05, pan: this.side(team) * 0.6 });
    // Then their fans start singing.
    this.chantTeam = null;
    this.level('chant-home', 0, 0.2);
    this.level('chant-away', 0, 0.2);
    this.nextChant = 5;
    this.wantChant = team;
  }
  private wantChant: 0 | 1 | null = null;

  /** Near miss, save, post. */
  ooh(strength = 1): void {
    this.play('ooh', { bus: 'crowd', gain: 1.1 * strength, rate: 0.96 + Math.random() * 0.08 });
  }

  aww(): void {
    this.play('aww', { bus: 'crowd', gain: 1, rate: 0.96 + Math.random() * 0.08 });
  }

  applause(strength = 1, delay = 0): void {
    this.play('applause', { bus: 'crowd', gain: 0.9 * strength, rate: 0.95 + Math.random() * 0.1, delay });
  }

  /** Once a frame: crowd level, chants and music. */
  update(dt: number, m: CrowdMood): void {
    this.flip = m.flip;
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    this.level('music', m.music, m.music > 0 ? 0.25 : 0.6);
    if (m.paused !== this.paused) {
      this.paused = m.paused;
      this.muffle.frequency.setTargetAtTime(m.paused ? 500 : 18000, ctx.currentTime, 0.15);
    }
    // The noise builds quickly and dies away slowly.
    const rate = m.danger > this.tension ? 1.6 : 0.5;
    this.tension += (m.danger - this.tension) * (1 - Math.exp(-dt * rate));
    this.level('bed', 0.5 + this.tension * 0.25, 0.2);
    this.level('tense', this.tension * 0.8, 0.2);
    if (m.paused) return;
    if (this.chantTeam !== null) {
      this.chantLeft -= dt;
      if (this.chantLeft <= 0 || this.tension > 0.7) {
        this.chantTeam = null;
        this.nextChant = 16 + Math.random() * 22;
      }
    } else if (m.playing && this.tension < 0.45 && (this.nextChant -= dt) <= 0) {
      this.chantTeam = this.wantChant ?? (Math.random() < (m.leader === null ? 0.5 : m.leader === 0 ? 0.7 : 0.3) ? 0 : 1);
      this.wantChant = null;
      this.chantLeft = 15 + Math.random() * 10;
    }
    this.level('chant-home', this.chantTeam === 0 ? 0.34 : 0, 0.9);
    this.level('chant-away', this.chantTeam === 1 ? 0.34 : 0, 0.9);
  }

  /** For tests: what's loaded and playing. */
  get status() {
    const levels: Record<string, number> = {};
    this.loops.forEach((g, k) => (levels[k] = +g.gain.value.toFixed(2)));
    return { state: this.ctx?.state ?? 'locked', loaded: this.buffers.size, of: Object.keys(FILES).length, levels, tension: this.tension };
  }

  /** Tap for tests. */
  get output(): { ctx: AudioContext; node: AudioNode } | null {
    return this.ctx ? { ctx: this.ctx, node: this.master } : null;
  }
}

/** Volume sliders in the settings panel. */
export function initSoundSettings(sfx: Sfx): void {
  for (const bus of ['effects', 'crowd', 'music'] as const) {
    const el = document.getElementById(`v-${bus}`) as HTMLInputElement;
    const out = document.getElementById(`o-${bus}`)!;
    const show = () => (out.textContent = `${Math.round(sfx.volume[bus] * 100)}%`);
    el.value = String(sfx.volume[bus]);
    show();
    el.addEventListener('input', () => {
      sfx.setVolume(bus, Number(el.value));
      show();
    });
    // Something to judge the level by.
    el.addEventListener('change', () => {
      if (bus === 'effects') sfx.strike('hit', 22);
      else if (bus === 'crowd') sfx.applause(0.8);
    });
  }
}
