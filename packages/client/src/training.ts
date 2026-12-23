// Training: short skill games built on the real match. Each one sets up a situation, watches
// how it ends, scores it, and sets up the next go.

import { HALF_LENGTH, HALF_WIDTH, type SimEvent, type SimSnapshot } from '@dragflick/shared';
import type { Sim } from '@dragflick/sim';

export type DrillId = 'corners' | 'strokes' | 'oneOnOne' | 'keeper' | 'slalom' | 'free';
export interface Drill {
  id: DrillId;
  name: string;
  about: string;
  /** Goes per round (0: no rounds). */
  tries: number;
  /** Score needed for one, two and three stars (seconds, for the slalom: lower is better). */
  stars: [number, number, number];
}

export const DRILLS: Drill[] = [
  { id: 'corners', name: 'Short corners', about: 'PASS to push out, then shoot or drag flick. 5 goes', tries: 5, stars: [1, 2, 4] },
  { id: 'strokes', name: 'Penalty strokes', about: 'You against the keeper from the spot. 5 goes', tries: 5, stars: [2, 3, 5] },
  { id: 'oneOnOne', name: 'One on one', about: 'Eight seconds to beat the keeper. 5 goes', tries: 5, stars: [1, 3, 4] },
  { id: 'keeper', name: 'In goal', about: 'Save their penalty strokes. 5 goes', tries: 5, stars: [1, 2, 3] },
  { id: 'slalom', name: 'Slalom', about: 'Dribble through all 8 gates as fast as you can', tries: 1, stars: [32, 24, 19] },
  { id: 'free', name: 'Free practice', about: 'No opponents except their keeper, and no clock', tries: 0, stars: [0, 0, 0] },
];
export const GATES: { x: number; z: number }[] = Array.from({ length: 8 }, (_, i) => ({ x: -14 + i * 7, z: i % 2 ? -5 : 5 }));
export const GATE_HALF = 1.5;
const RUNNER = 9;
const STORE = 'dragflick.training.v1';

export const starsFor = (d: Drill, score: number) => d.stars.filter((s) => (d.id === 'slalom' ? score <= s : score >= s)).length;
export const scoreText = (d: Drill, score: number) => (d.id === 'slalom' ? `${score.toFixed(1)} s` : `${score} / ${d.tries}`);

export function bests(): Partial<Record<DrillId, number>> {
  try {
    const b = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(DRILLS.filter((d) => Number.isFinite(b?.[d.id])).map((d) => [d.id, b[d.id]]));
  } catch {
    return {};
  }
}
/** Keep a score if it's the best so far. Returns true for a new best. */
export function keepBest(d: Drill, score: number): boolean {
  const all = bests();
  const old = all[d.id];
  if (old !== undefined && (d.id === 'slalom' ? score >= old : score <= old)) return false;
  all[d.id] = score;
  try {
    localStorage.setItem(STORE, JSON.stringify(all));
  } catch {
    /* storage unavailable */
  }
  return true;
}

export class Training {
  score = 0;
  attempt = 0;
  /** Slalom: next gate to go through, and the time so far. */
  gate = 0;
  time = 0;
  private wait = 0;
  private age = 0;
  private lastBall = { x: 0, z: 0 };

  constructor(
    readonly drill: Drill,
    private readonly sim: Sim,
    private readonly hooks: {
      /** A new go has been set up. */
      placed: () => void;
      result: (good: boolean, text: string) => void;
      gate: (n: number) => void;
      finished: (score: number) => void;
    },
  ) {}

  /** Set up a go. */
  next(): void {
    const { sim, drill } = this;
    this.wait = 0;
    this.age = 0;
    sim.shootouts = false;
    sim.resetMatch(180);
    sim.drainEvents();
    if (drill.id === 'corners') sim.startRestart('shortCorner', 0);
    else if (drill.id === 'strokes') sim.startRestart('stroke', 0);
    else if (drill.id === 'keeper') sim.startRestart('stroke', 1);
    else if (drill.id === 'oneOnOne') sim.startRestart('shootout', 0);
    else if (drill.id === 'slalom') {
      const from = GATES[this.gate - 1] ?? { x: -24, z: 0 };
      const to = GATES[this.gate] ?? GATES[7];
      sim.openPlay([RUNNER], RUNNER, from.x, from.z, Math.atan2(from.z - to.z, to.x - from.x));
    } else sim.openPlay([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], RUNNER, 8, 0);
    const b = sim.ballState();
    this.lastBall = { x: b.x, z: b.z };
    this.hooks.placed();
  }

  private end(good: boolean, text: string, counts = true): void {
    if (this.wait > 0) return;
    this.wait = 1.9;
    if (counts) {
      this.attempt++;
      if (good) this.score++;
    }
    this.hooks.result(good, text);
  }

  event(e: SimEvent): void {
    if (this.wait > 0) return;
    const { id } = this.drill;
    if (id === 'free' && e.type === 'goal') this.score++;
    if (id === 'slalom' || id === 'free') return;
    if (id === 'keeper') {
      if (e.type === 'goal') this.end(false, 'They scored');
      else if (e.type === 'noGoal') this.end(true, 'Kept out!');
      return;
    }
    if (e.type === 'goal') this.end(e.team === 0, 'Goal!');
    else if (e.type === 'noGoal' && e.team === 0) this.end(false, e.reason);
    else if (e.type === 'out') this.end(false, 'Out of play');
    else if (e.type === 'foul') {
      // Fouled in the circle: have that one again.
      if (e.awardTeam === 0) this.end(false, 'Foul on you: go again', false);
      else this.end(false, e.reason);
    }
  }

  /** After every tick of the match. */
  tick(s: SimSnapshot, dt: number): void {
    const { sim, drill } = this;
    sim.clock = sim.quarterSeconds; // no clock in training
    this.age += dt;
    if (this.wait > 0) {
      if ((this.wait -= dt) > 0) return;
      if (drill.tries && this.attempt >= drill.tries) this.hooks.finished(this.score);
      else this.next();
      return;
    }
    if (drill.id === 'corners') {
      const lost = s.possessor >= 11 && Math.abs(s.ball.x) < HALF_LENGTH - 18;
      if (s.phase === 'play' && (lost || this.age > 25)) this.end(false, lost ? 'They cleared it' : 'Too slow');
    } else if (drill.id === 'slalom') {
      this.slalom(s, dt);
    } else if (drill.id === 'free' && s.phase !== 'play' && s.phase !== 'goal' && s.phase !== 'setPiece') {
      // Ball gone: back to the middle.
      if (this.age > 1) this.wait = 0.8;
    } else if (drill.id === 'free' && s.phase === 'setPiece') this.next();
  }

  private slalom(s: SimSnapshot, dt: number): void {
    const { x, z } = s.ball;
    const last = this.lastBall;
    if (s.phase !== 'play' || Math.abs(z) > HALF_WIDTH - 0.5) return this.next(); // lost it: back to the last gate
    if (this.time > 0 || Math.hypot(s.players[RUNNER].vx, s.players[RUNNER].vz) > 0.5) this.time += dt;
    const g = GATES[this.gate];
    if ((last.x - g.x) * (x - g.x) <= 0 && last.x !== x) {
      const at = last.z + ((z - last.z) * (g.x - last.x)) / (x - last.x);
      if (Math.abs(at - g.z) < GATE_HALF) {
        this.hooks.gate(this.gate);
        if (++this.gate >= GATES.length) {
          this.hooks.finished(Math.round(this.time * 10) / 10);
          return;
        }
      }
    }
    this.lastBall = { x, z };
  }
}
