// Which player a human controls, and when control jumps to someone else. It works on
// snapshots only, so the host runs it for every human (local and online) and guests use
// the same rules to pick who to ask for.

import type { PlayerCommand, SimEvent, SimSnapshot, TeamId } from '@dragflick/shared';
import { TUNING } from '@dragflick/sim';

export const PER_TEAM = 11;
export const isKeeperId = (id: number) => id % PER_TEAM === 0;
/** The centre forward, next to the ball at a push-back. */
export const PUSH_BACK_TAKER = [9, 20];

/** Outfield player of `team` nearest the ball, skipping `exclude`. */
export function nearestToBall(s: SimSnapshot, team: TeamId, exclude: readonly number[] = []): number {
  let best = -1;
  let bestD = Infinity;
  for (const p of s.players) {
    if (p.team !== team || p.off > 0 || isKeeperId(p.id) || exclude.includes(p.id)) continue;
    const d = Math.hypot(p.x - s.ball.x, p.z - s.ball.z);
    if (d < bestD) {
      bestD = d;
      best = p.id;
    }
  }
  return best;
}

/** The teammate a pass aimed along (aimX, aimZ) would go to (same rule as the sim). */
export function passTargetFor(s: SimSnapshot, from: number, aimX: number, aimZ: number, minDist: number, maxDist: number): number {
  if (TUNING.assist <= 0.01) return -1;
  const cone = ((15 + 35 * TUNING.assist) * Math.PI) / 180;
  const p = s.players[from];
  let best = -1;
  let bestScore = Infinity;
  for (const o of s.players) {
    if (o.id === from || o.team !== p.team || o.off > 0) continue;
    const dx = o.x - p.x;
    const dz = o.z - p.z;
    const d = Math.hypot(dx, dz);
    if (d < minDist || d > maxDist) continue;
    const ang = Math.acos(Math.max(-1, Math.min(1, (dx * aimX + dz * aimZ) / d)));
    if (ang > cone) continue;
    const score = ang * 57 + d * 0.15;
    if (score < bestScore) {
      bestScore = score;
      best = o.id;
    }
  }
  return best;
}

/** One attacker against the keeper: nobody to switch to. */
const oneOnOne = (s: SimSnapshot) => s.shootout !== null || s.setPiece?.kind === 'stroke';

export class Switcher {
  controlled: number;
  /** After a pass or a set piece, ignore the stick until it's let go (it's still aiming). */
  moveLock = false;
  /** Auto-switch when the other team wins the ball and you're far away. */
  auto = true;

  constructor(
    public team: TeamId,
    /** Players the other humans on this team control right now. */
    public others: () => number[] = () => [],
    /** First human of the team: takes its set pieces. */
    public primary: () => boolean = () => true,
  ) {
    this.controlled = PUSH_BACK_TAKER[team];
  }

  reset(): void {
    this.controlled = this.primary() ? PUSH_BACK_TAKER[this.team] : PUSH_BACK_TAKER[this.team] - 2;
    this.moveLock = false;
  }

  /** Teammate most in direction (dx, dz) from the controlled player, or -1. */
  toward(s: SimSnapshot, dx: number, dz: number): number {
    if (oneOnOne(s)) return -1;
    const me = s.players[this.controlled];
    const others = this.others();
    const m = Math.hypot(dx, dz) || 1;
    let best = -1;
    let bestScore = Infinity;
    for (const p of s.players) {
      if (p.team !== this.team || p.id === this.controlled || p.off > 0 || isKeeperId(p.id) || others.includes(p.id)) continue;
      const ox = p.x - me.x;
      const oz = p.z - me.z;
      const d = Math.hypot(ox, oz) || 1;
      const ang = Math.acos(Math.max(-1, Math.min(1, (ox * dx + oz * dz) / (d * m))));
      if (ang > Math.PI / 3) continue;
      const score = ang * 20 + d * 0.3;
      if (score < bestScore) {
        bestScore = score;
        best = p.id;
      }
    }
    return best;
  }

  /** The teammate nearest the ball (not me, not another human's). */
  nearest(s: SimSnapshot): number {
    if (oneOnOne(s)) return -1;
    return nearestToBall(s, this.team, [this.controlled, ...this.others()]);
  }

  /** Is `id` free to take: on my team, outfield, nobody else's. */
  canTake(id: number): boolean {
    return id >= 0 && id < PER_TEAM * 2 && (id < PER_TEAM ? 0 : 1) === this.team && !isKeeperId(id) && !this.others().includes(id);
  }

  private take(id: number, lock = false): void {
    if (!this.canTake(id)) return;
    this.controlled = id;
    if (lock) this.moveLock = true;
  }

  private autoSwitch(s: SimSnapshot): void {
    if (!this.auto) return;
    const me = s.players[this.controlled];
    if (Math.hypot(me.x - s.ball.x, me.z - s.ball.z) < 10) return;
    const next = nearestToBall(s, this.team, this.others());
    if (next >= 0) this.controlled = next;
  }

  /** With other humans on the team, the ball goes to whoever is nearest to it. */
  private closestHuman(s: SimSnapshot, id: number): boolean {
    const p = s.players[id];
    const d = (q: number) => Math.hypot(s.players[q].x - p.x, s.players[q].z - p.z);
    const mine = d(this.controlled);
    return this.others().every((o) => o === id ? false : d(o) >= mine);
  }

  /** Follow the play: passes, traps, tackles and set pieces move control. */
  onEvent(e: SimEvent, s: SimSnapshot): void {
    if (s.shootout && e.type !== 'setPiece') return;
    switch (e.type) {
      case 'strike':
        if (e.target >= 0 && e.player === this.controlled && s.players[e.target]?.team === this.team) this.take(e.target, true);
        break;
      case 'trap':
      case 'tackle':
        if (e.type === 'tackle' && !e.won) break;
        if (s.players[e.player]?.team === this.team) {
          if (this.closestHuman(s, e.player)) this.take(e.player);
        } else this.autoSwitch(s);
        break;
      case 'setPiece':
        if (e.team === this.team) {
          if (this.primary()) this.take(e.taker, true);
        } else if ((e.kind === 'stroke' || e.kind === 'shootout') && this.primary()) {
          // Strokes and one-on-ones: you're the keeper.
          this.controlled = this.team * PER_TEAM;
          break;
        }
        this.leaveKeeper(s);
        break;
    }
  }

  /** Back to an outfield player after a stroke, or when yours is sent off. */
  private leaveKeeper(s: SimSnapshot): void {
    const p = s.players[this.controlled];
    if (!isKeeperId(this.controlled) && !(p && p.off > 0)) return;
    const next = nearestToBall(s, this.team, this.others());
    if (next >= 0) this.controlled = next;
  }

  /** Apply the stick lock to a command (call once per tick). */
  filter(cmd: PlayerCommand, s: SimSnapshot): PlayerCommand {
    if (s.players[this.controlled]?.off > 0) this.leaveKeeper(s);
    if (!this.moveLock) return cmd;
    if (Math.hypot(cmd.moveX, cmd.moveZ) < 0.3 || s.possessor === this.controlled) {
      this.moveLock = false;
      return cmd;
    }
    return { ...cmd, moveX: 0, moveZ: 0 };
  }
}
