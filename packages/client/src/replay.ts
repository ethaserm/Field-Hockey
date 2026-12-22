// Goal replays: keeps the last few seconds of the match and plays them back in slow motion.
// Works the same for guests online, who record what they were sent.

import type { SimEvent, SimSnapshot } from '@dragflick/shared';

const KEEP = 60 * 8;
const BEFORE = 150;
const AFTER = 36;

export interface ReplayView { a: SimSnapshot; b: SimSnapshot; t: number; dt: number; events: SimEvent[]; angle: 'track' | 'goal'; cut: boolean }

export class Replay {
  private frames: SimSnapshot[] = [];
  private events: { tick: number; e: SimEvent }[] = [];
  private goalTick = -1;
  private at = 0;
  private end = 0;
  private i = 0;
  private lastAngle = '';
  active = false;
  /** Which end the goal went in at. */
  goalSide = 1;

  record(s: SimSnapshot): void {
    const last = this.frames[this.frames.length - 1];
    if (last && s.tick <= last.tick) {
      if (s.tick === last.tick) return;
      this.clear(); // a new match
    }
    // Players jump into place at a set piece: never replay across that.
    if (last && s.phase === 'setPiece' && last.phase !== 'setPiece') this.clear();
    this.frames.push(s);
    if (this.frames.length > KEEP) this.frames.splice(0, 60);
  }

  note(e: SimEvent, tick: number): void {
    this.events.push({ tick, e });
    if (this.events.length > 200) this.events.splice(0, 50);
    if (e.type === 'goal') this.goalTick = tick;
  }

  clear(): void {
    this.frames = [];
    this.events = [];
    this.goalTick = -1;
    this.active = false;
  }

  /** Start showing the last goal. False if there isn't enough recorded. */
  start(): boolean {
    if (this.goalTick < 0 || this.frames.length < 4) return false;
    this.at = Math.max(this.frames[0].tick, this.goalTick - BEFORE);
    this.end = Math.min(this.frames[this.frames.length - 1].tick, this.goalTick + AFTER);
    if (this.end - this.at < 30) return false;
    this.goalSide = Math.sign((this.frames.find((f) => f.tick >= this.goalTick) ?? this.frames[this.frames.length - 1]).ball.x) || 1;
    this.i = 0;
    this.lastAngle = '';
    this.active = true;
    return true;
  }

  stop(): void {
    this.active = false;
  }

  /** Move on by real time `dt`; null when it's over. */
  advance(dt: number): ReplayView | null {
    const rel = this.at - this.goalTick;
    // Slow motion as the ball goes in.
    const speed = rel < -34 ? 0.75 : rel < 14 ? 0.3 : 0.6;
    const from = this.at;
    this.at += dt * 60 * speed;
    if (this.at >= this.end) {
      this.active = false;
      return null;
    }
    while (this.i < this.frames.length - 2 && this.frames[this.i + 1].tick <= this.at) this.i++;
    const a = this.frames[this.i];
    const b = this.frames[this.i + 1];
    const angle = rel < -34 ? 'track' : 'goal';
    const cut = angle !== this.lastAngle;
    this.lastAngle = angle;
    return {
      a, b, angle, cut,
      t: Math.max(0, Math.min(1, (this.at - a.tick) / (b.tick - a.tick || 1))),
      dt: dt * speed,
      events: this.events.filter((o) => o.tick > from && o.tick <= this.at).map((o) => o.e),
    };
  }
}
