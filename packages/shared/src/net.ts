// Online play: what travels between the host (who runs the match) and guests (who send
// their buttons and watch the host's match). Everything is compact arrays of numbers so a
// whole snapshot fits in a few KB, and every value from the network is checked before use.

import type {
  ChargeKind,
  MatchPhase,
  PlayerCommand,
  PlayerState,
  RestartKind,
  SimEvent,
  SimSnapshot,
  TeamId,
} from './index';
import { emptyCommand } from './index';

/** Bumped when the wire format changes: different versions don't play together. */
export const NET_VERSION = 3;
/** The host sends a snapshot every this many ticks (30 per second). */
export const SNAPSHOT_EVERY = 2;
/** Events stay in snapshots this long so a dropped message doesn't lose a goal. */
export const EVENT_KEEP_TICKS = 75;
/** Most people in one online match, host included: 3 v 3, or 4 together against the AI. */
export const MAX_HUMANS = 6;
export const maxPlayers = (mode: GameMode): number => (mode === 'coop' ? 4 : MAX_HUMANS);
export const MAX_PER_SIDE = 3;
/** Presence states over 4 KiB are refused, so the host trims old events to stay below this. */
export const STATE_BUDGET = 3900;
/** Quick chat: fixed phrases only, so there's nothing to moderate. */
export const PHRASES = ['Nice goal!', 'Great save!', 'Pass it!', 'Well played', 'Unlucky', 'Again?'];

export type GameMode = 'versus' | 'coop';

const PHASES: MatchPhase[] = ['play', 'setPiece', 'goal', 'noGoal', 'out', 'foul', 'break', 'fullTime'];
const RESTARTS: RestartKind[] = ['pushBack', 'freeHit', 'sixteen', 'longCorner', 'shortCorner', 'stroke', 'shootout'];
const KINDS: ChargeKind[] = [null, 'pass', 'shoot', 'lift'];

const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const int = (v: unknown, lo: number, hi: number, fallback = lo) => clamp(Math.round(num(v, fallback)), lo, hi);
const team = (v: unknown): TeamId => (num(v) === 1 ? 1 : 0);

// ------------------------------------------------------------------ commands

/** [moveX*100, moveZ*100, buttons] */
export function encodeCommand(c: PlayerCommand): number[] {
  const bits =
    (c.sprint ? 1 : 0) | (c.pass ? 2 : 0) | (c.shoot ? 4 : 0) | (c.lift ? 8 : 0) | (c.skill ? 16 : 0);
  return [Math.round(c.moveX * 100), Math.round(c.moveZ * 100), bits];
}

export function decodeCommand(v: unknown): PlayerCommand {
  const c = emptyCommand();
  if (!Array.isArray(v)) return c;
  let mx = clamp(num(v[0]) / 100, -1, 1);
  let mz = clamp(num(v[1]) / 100, -1, 1);
  const m = Math.hypot(mx, mz);
  if (m > 1) {
    mx /= m;
    mz /= m;
  }
  c.moveX = mx;
  c.moveZ = mz;
  const bits = int(v[2], 0, 31);
  c.sprint = (bits & 1) !== 0;
  c.pass = (bits & 2) !== 0;
  c.shoot = (bits & 4) !== 0;
  c.lift = (bits & 8) !== 0;
  c.skill = (bits & 16) !== 0;
  return c;
}

// ----------------------------------------------------------------- snapshots

const HEAD = 28;
const PER_PLAYER = 12;

export function encodeSnapshot(s: SimSnapshot): number[] {
  const sp = s.setPiece;
  const b = s.ball;
  const out: number[] = [
    s.tick,
    s.possessor,
    s.score[0],
    s.score[1],
    PHASES.indexOf(s.phase),
    s.quarter,
    Math.round(s.clock * 100),
    s.quarterSeconds,
    sp ? RESTARTS.indexOf(sp.kind) : -1,
    sp ? sp.team : 0,
    sp ? Math.round(sp.x * 100) : 0,
    sp ? Math.round(sp.z * 100) : 0,
    sp ? sp.taker : -1,
    Math.round(b.x * 1000),
    Math.round(b.y * 1000),
    Math.round(b.z * 1000),
    Math.round(b.vx * 100),
    Math.round(b.vy * 100),
    Math.round(b.vz * 100),
    s.players.length,
    s.corner ? 1 : 0,
    s.shootout ? 1 : 0,
    s.shootout?.team ?? 0,
    s.shootout?.goals[0] ?? 0,
    s.shootout?.goals[1] ?? 0,
    s.shootout?.taken[0] ?? 0,
    s.shootout?.taken[1] ?? 0,
    Math.round((s.shootout?.time ?? 0) * 100),
  ];
  for (const p of s.players) {
    out.push(
      Math.round(p.x * 100),
      Math.round(p.z * 100),
      Math.round(p.facing * 1000),
      Math.round(p.vx * 100),
      Math.round(p.vz * 100),
      Math.round(p.charge * 100),
      KINDS.indexOf(p.chargeKind) * 2 + (p.ballSide > 0 ? 1 : 0),
      Math.round(Math.min(p.sinceStrike, 99) * 100),
      Math.round(p.stamina * 100),
      p.team,
      p.card,
      Math.ceil(Math.min(p.off, 9999)),
    );
  }
  return out;
}

/** Null if the array isn't a snapshot (wrong shape or a different version of the game). */
export function decodeSnapshot(v: unknown): SimSnapshot | null {
  if (!Array.isArray(v) || v.length < HEAD) return null;
  const n = int(v[19], 0, 22);
  if (v.length !== HEAD + n * PER_PLAYER) return null;
  const spKind = int(v[8], -1, RESTARTS.length - 1, -1);
  const players: PlayerState[] = [];
  for (let i = 0; i < n; i++) {
    const o = HEAD + i * PER_PLAYER;
    const kb = int(v[o + 6], 0, 7);
    players.push({
      id: i,
      team: team(v[o + 9]),
      x: clamp(num(v[o]) / 100, -60, 60),
      z: clamp(num(v[o + 1]) / 100, -40, 40),
      facing: num(v[o + 2]) / 1000,
      vx: clamp(num(v[o + 3]) / 100, -20, 20),
      vz: clamp(num(v[o + 4]) / 100, -20, 20),
      charge: clamp(num(v[o + 5]) / 100, 0, 1),
      chargeKind: KINDS[kb >> 1] ?? null,
      ballSide: kb & 1 ? 1 : -1,
      sinceStrike: clamp(num(v[o + 7]) / 100, 0, 99),
      stamina: clamp(num(v[o + 8]) / 100, 0, 1),
      card: int(v[o + 10], 0, 3),
      off: int(v[o + 11], 0, 9999),
    });
  }
  return {
    tick: int(v[0], 0, 1e9),
    players,
    possessor: int(v[1], -1, n - 1, -1),
    score: [int(v[2], 0, 99), int(v[3], 0, 99)],
    phase: PHASES[int(v[4], 0, PHASES.length - 1)],
    quarter: int(v[5], 1, 4, 1),
    clock: clamp(num(v[6]) / 100, 0, 3600),
    quarterSeconds: int(v[7], 1, 3600, 180),
    setPiece:
      spKind < 0
        ? null
        : {
            kind: RESTARTS[spKind],
            team: team(v[9]),
            x: clamp(num(v[10]) / 100, -60, 60),
            z: clamp(num(v[11]) / 100, -40, 40),
            taker: int(v[12], -1, n - 1, -1),
          },
    corner: num(v[20]) === 1,
    shootout:
      num(v[21]) === 1
        ? {
            team: team(v[22]),
            goals: [int(v[23], 0, 99), int(v[24], 0, 99)],
            taken: [int(v[25], 0, 99), int(v[26], 0, 99)],
            time: clamp(num(v[27]) / 100, 0, 60),
          }
        : null,
    ball: {
      x: clamp(num(v[13]) / 1000, -60, 60),
      y: clamp(num(v[14]) / 1000, -1, 30),
      z: clamp(num(v[15]) / 1000, -40, 40),
      vx: clamp(num(v[16]) / 100, -80, 80),
      vy: clamp(num(v[17]) / 100, -80, 80),
      vz: clamp(num(v[18]) / 100, -80, 80),
    },
  };
}

// -------------------------------------------------------------------- events

type FieldKind = 'p' | 'n' | 'b' | 't' | 's' | 'r' | 'k' | 'f';
// p = player id, n = number, b = boolean, t = team, s = short text, r = restart kind,
// k = strike kind, f = bounce surface
const STRIKES = ['push', 'hit', 'shot', 'lift', 'chip', 'flick'] as const;
const SURFACES = ['backboard', 'post', 'board', 'net', 'player', 'ground'] as const;
const EVENT_FIELDS: Record<SimEvent['type'], [string, FieldKind][]> = {
  strike: [['player', 'p'], ['kind', 'k'], ['speed', 'n'], ['target', 'p']],
  trap: [['player', 'p']],
  drag: [['player', 'p']],
  knock: [['player', 'p']],
  tackle: [['player', 'p'], ['won', 'b']],
  save: [['player', 'p'], ['speed', 'n']],
  bounce: [['surface', 'f'], ['speed', 'n']],
  goal: [['team', 't']],
  foul: [['player', 'p'], ['reason', 's'], ['award', 'r'], ['awardTeam', 't']],
  advantage: [['team', 't']],
  card: [['player', 'p'], ['card', 'n']],
  noGoal: [['team', 't'], ['reason', 's'], ['award', 'r'], ['awardTeam', 't']],
  out: [['award', 'r'], ['awardTeam', 't']],
  setPiece: [['kind', 'r'], ['team', 't'], ['taker', 'p']],
  restart: [],
  quarterEnd: [['quarter', 'n']],
  fullTime: [['s0', 'n'], ['s1', 'n'], ['p0', 'n'], ['p1', 'n']],
};
const EVENT_TYPES = Object.keys(EVENT_FIELDS) as SimEvent['type'][];

/** An event the host saw, numbered so guests play each one once. */
export interface NetEvent {
  seq: number;
  tick: number;
  event: SimEvent;
}

export function encodeEvent(e: NetEvent): (number | string)[] {
  const ev = e.event as unknown as Record<string, unknown>;
  const flat: Record<string, unknown> =
    e.event.type === 'fullTime' ? { s0: e.event.score[0], s1: e.event.score[1], p0: e.event.shootout?.[0] ?? -1, p1: e.event.shootout?.[1] ?? -1 } : ev;
  const out: (number | string)[] = [e.seq, e.tick, EVENT_TYPES.indexOf(e.event.type)];
  for (const [name, kind] of EVENT_FIELDS[e.event.type]) {
    const v = flat[name];
    if (kind === 's') out.push(String(v ?? '').slice(0, 60));
    else if (kind === 'b') out.push(v ? 1 : 0);
    else if (kind === 'r') out.push(RESTARTS.indexOf(v as RestartKind));
    else if (kind === 'k') out.push(STRIKES.indexOf(v as (typeof STRIKES)[number]));
    else if (kind === 'f') out.push(SURFACES.indexOf(v as (typeof SURFACES)[number]));
    else if (kind === 'n') out.push(Math.round(num(v) * 10) / 10);
    else out.push(num(v));
  }
  return out;
}

export function decodeEvent(v: unknown, players = 22): NetEvent | null {
  if (!Array.isArray(v) || v.length < 3) return null;
  const type = EVENT_TYPES[int(v[2], -1, EVENT_TYPES.length - 1, -1)];
  if (!type) return null;
  const fields = EVENT_FIELDS[type];
  if (v.length !== 3 + fields.length) return null;
  const o: Record<string, unknown> = { type };
  fields.forEach(([name, kind], i) => {
    const x = v[3 + i];
    if (kind === 's') o[name] = typeof x === 'string' ? x.slice(0, 60) : '';
    else if (kind === 'b') o[name] = num(x) === 1;
    else if (kind === 't') o[name] = team(x);
    else if (kind === 'r') o[name] = RESTARTS[int(x, 0, RESTARTS.length - 1)];
    else if (kind === 'k') o[name] = STRIKES[int(x, 0, STRIKES.length - 1)];
    else if (kind === 'f') o[name] = SURFACES[int(x, 0, SURFACES.length - 1)];
    else if (kind === 'p') o[name] = int(x, -1, players - 1, -1);
    else o[name] = clamp(num(x), -1e6, 1e6);
  });
  if (type === 'fullTime') {
    o.score = [int(o.s0, 0, 99), int(o.s1, 0, 99)];
    o.shootout = num(o.p0, -1) < 0 ? null : [int(o.p0, 0, 99), int(o.p1, 0, 99)];
    delete o.s0;
    delete o.s1;
    delete o.p0;
    delete o.p1;
  }
  return { seq: int(v[0], 0, 1e9), tick: int(v[1], 0, 1e9), event: o as unknown as SimEvent };
}

// ------------------------------------------------------------ interpolation

/** Guests show the host's match a little in the past, sliding smoothly between snapshots. */
export class SnapshotBuffer {
  private snaps: SimSnapshot[] = [];
  /** The tick being shown (fractional). */
  renderTick = -1;
  /** How far behind the newest snapshot to show, in ticks; grows with jitter. */
  delay = 6;
  private jitter = 0;
  private lastArrival = -1;
  private lastArrivalTick = -1;

  get latest(): SimSnapshot | null {
    return this.snaps[this.snaps.length - 1] ?? null;
  }

  /** Add a snapshot that arrived at `now` (ms). Old or repeated ones are ignored. */
  push(s: SimSnapshot, now: number): boolean {
    const last = this.latest;
    if (last && s.tick <= last.tick) return false;
    if (this.lastArrival >= 0) {
      const gapTicks = s.tick - this.lastArrivalTick;
      const gapMs = now - this.lastArrival;
      const err = Math.abs(gapMs / (1000 / 60) - gapTicks);
      this.jitter += (Math.min(err, 30) - this.jitter) * 0.1;
      this.delay = clamp(4 + this.jitter * 2, 5, 24);
    }
    this.lastArrival = now;
    this.lastArrivalTick = s.tick;
    this.snaps.push(s);
    while (this.snaps.length > 64) this.snaps.shift();
    return true;
  }

  clear(): void {
    this.snaps = [];
    this.renderTick = -1;
    this.lastArrival = -1;
  }

  /** Move the shown time on by `dt` seconds and return the two snapshots around it. */
  advance(dt: number): { a: SimSnapshot; b: SimSnapshot; t: number } | null {
    const last = this.latest;
    if (!last) return null;
    const target = last.tick - this.delay;
    if (this.renderTick < 0 || Math.abs(this.renderTick - target) > 40) this.renderTick = target;
    else {
      this.renderTick += dt * 60;
      // Drift gently back towards the target so we neither run dry nor fall behind.
      this.renderTick += (target - this.renderTick) * Math.min(1, dt * 2);
    }
    const snaps = this.snaps;
    if (snaps.length === 1 || this.renderTick <= snaps[0].tick) return { a: snaps[0], b: snaps[0], t: 0 };
    for (let i = snaps.length - 1; i > 0; i--) {
      const a = snaps[i - 1];
      const b = snaps[i];
      if (this.renderTick >= a.tick) {
        if (this.renderTick >= b.tick) return { a: b, b, t: 0 };
        return { a, b, t: (this.renderTick - a.tick) / (b.tick - a.tick) };
      }
    }
    return { a: snaps[0], b: snaps[0], t: 0 };
  }
}

// ------------------------------------------------------------------ lobby

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function makeCode(rand: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < 4; i++) s += CODE_CHARS[Math.floor(rand() * CODE_CHARS.length)];
  return s;
}

/** Tidy a typed code; null if it can't be one. */
export function cleanCode(raw: string): string | null {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.length === 4 && [...s].every((c) => CODE_CHARS.includes(c)) ? s : null;
}

/** Player names are typed by other people: short plain text only. */
export function cleanName(raw: unknown, fallback = 'Player'): string {
  if (typeof raw !== 'string') return fallback;
  const s = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').trim().slice(0, 16);
  return s || fallback;
}
