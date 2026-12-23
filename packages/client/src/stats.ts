// Match numbers, worked out from what everyone sees (so hosts and guests both get them).

import type { SimEvent, SimSnapshot, TeamId } from '@dragflick/shared';
import { inCircle } from '@dragflick/sim';

type Pair = [number, number];
const pair = (): Pair => [0, 0];
export interface Goal { team: TeamId; player: number; minute: number }

export class MatchStats {
  possession = pair();
  shots = pair();
  onTarget = pair();
  entries = pair();
  corners = pair();
  tackles = pair();
  cards = pair();
  goals: Goal[] = [];
  private points = new Map<number, number>();
  private lastTick = -1;
  private lastTeam: TeamId = 0;
  private inside: TeamId | null = null;
  private shooter: Pair = [-1, -1];

  reset(): void {
    Object.assign(this, new MatchStats());
  }

  private credit(player: number, n: number): void {
    this.points.set(player, (this.points.get(player) ?? 0) + n);
  }

  /** Call with every new picture of the match. */
  watch(s: SimSnapshot): void {
    const ticks = this.lastTick < 0 ? 0 : Math.max(0, Math.min(30, s.tick - this.lastTick));
    this.lastTick = s.tick;
    if (s.phase !== 'play' || s.shootout) {
      if (s.phase !== 'setPiece') this.inside = null;
      return;
    }
    if (s.possessor >= 0) this.lastTeam = s.players[s.possessor].team;
    this.possession[this.lastTeam] += ticks;
    const now = ([0, 1] as TeamId[]).find((t) => t === this.lastTeam && inCircle(t, s.ball.x, s.ball.z)) ?? null;
    if (now !== null && now !== this.inside) this.entries[now]++;
    if (now !== null || (!inCircle(0, s.ball.x, s.ball.z) && !inCircle(1, s.ball.x, s.ball.z))) this.inside = now;
  }

  event(e: SimEvent, s: SimSnapshot): void {
    const teamOf = (id: number): TeamId => s.players[id]?.team ?? 0;
    if (e.type === 'setPiece' && e.kind === 'shortCorner') this.corners[e.team]++;
    if (e.type === 'card') this.cards[teamOf(e.player)]++;
    if (e.type === 'tackle' && e.won) {
      this.tackles[teamOf(e.player)]++;
      this.credit(e.player, 0.5);
    }
    if (s.shootout) return;
    if (e.type === 'strike') {
      const t = teamOf(e.player);
      this.shooter[t] = e.player;
      if (e.kind === 'shot' || (e.kind === 'flick' && e.speed > 12)) this.shots[t]++;
    } else if (e.type === 'save') {
      const t = (1 - teamOf(e.player)) as TeamId;
      this.onTarget[t]++;
      this.credit(e.player, 1);
    } else if (e.type === 'goal') {
      this.onTarget[e.team]++;
      const player = this.shooter[e.team];
      this.goals.push({ team: e.team, player, minute: Math.min(60, Math.floor((s.quarter - 1) * 15 + (1 - s.clock / s.quarterSeconds) * 15) + 1) });
      if (player >= 0) this.credit(player, 3);
    }
  }

  share(): Pair {
    const total = this.possession[0] + this.possession[1];
    const home = total ? Math.round((this.possession[0] / total) * 100) : 50;
    return [home, 100 - home];
  }

  rows(): [string, number, number][] {
    // Deflections can beat the keeper without a counted shot.
    const shots: Pair = [Math.max(this.shots[0], this.onTarget[0]), Math.max(this.shots[1], this.onTarget[1])];
    return [
      ['Possession %', ...this.share()],
      ['Shots', ...shots],
      ['On target', ...this.onTarget],
      ['Circle entries', ...this.entries],
      ['Short corners', ...this.corners],
      ['Tackles won', ...this.tackles],
      ['Cards', ...this.cards],
    ];
  }

  /** The player who did most, or -1. */
  best(): number {
    let id = -1;
    let most = 0;
    for (const [p, n] of this.points) if (n > most) [id, most] = [p, n];
    return id;
  }
}
