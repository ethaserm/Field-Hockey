// AI v1: one brain per team. It produces the same PlayerCommands a human does,
// so the AI can't cheat the physics and works the same online.
//
// Team level: a formation "shape" that slides with the ball, pushed up when
// attacking and dropped back when defending. Player level: the ball carrier
// picks between shooting, passing and dribbling; one player presses the
// carrier (or chases a loose ball), the rest mark or hold shape; the keeper
// guards the angle.

import { HALF_LENGTH, HALF_WIDTH, PITCH, attackDir, emptyCommand, type PlayerCommand, type TeamId } from '@dragflick/shared';
import { inCircle, type Player, type Sim } from './index';
import { TUNING } from './tuning';

export type Difficulty = 'easy' | 'normal' | 'hard';

interface Level {
  /** Ticks between on-ball decisions (reaction time). */
  think: number;
  /** Chance per tick of attempting a tackle when in reach. */
  tackleRate: number;
  /** Pass and shot aim error (radians). */
  aimNoise: number;
  /** Movement effort (1 = full speed). */
  effort: number;
  /** How far from goal they'll shoot from (m). */
  shotRange: number;
}

const LEVELS: Record<Difficulty, Level> = {
  easy: { think: 20, tackleRate: 0.015, aimNoise: 0.16, effort: 0.82, shotRange: 12.5 },
  normal: { think: 11, tackleRate: 0.035, aimNoise: 0.08, effort: 0.93, shotRange: 14 },
  hard: { think: 5, tackleRate: 0.07, aimNoise: 0.035, effort: 1, shotRange: 15 },
};

/** How good a club is, each 60 (weak) to 90 (strong); 75 plays exactly at the chosen difficulty. */
export interface Rating { attack: number; defence: number; pace: number }
const STEPS: Difficulty[] = ['easy', 'normal', 'hard'];

/** The chosen difficulty, nudged up or down (by at most half a step) for a stronger or weaker club. */
export function levelFor(difficulty: Difficulty, r: Rating): Level {
  const base = STEPS.indexOf(difficulty);
  const at = (rating: number, key: keyof Level) => {
    const t = Math.max(-0.25, Math.min(2.25, base + ((rating - 75) / 15) * 0.5));
    const i = Math.min(1, Math.max(0, Math.floor(t)));
    return LEVELS[STEPS[i]][key] + (LEVELS[STEPS[i + 1]][key] - LEVELS[STEPS[i]][key]) * (t - i);
  };
  return {
    think: Math.max(4, Math.round(at(r.attack, 'think'))),
    tackleRate: at(r.defence, 'tackleRate'),
    aimNoise: Math.max(0.02, at(r.attack, 'aimNoise')),
    effort: Math.min(1, at(r.pace, 'effort')),
    shotRange: at(r.attack, 'shotRange'),
  };
}

type Button = 'pass' | 'shoot' | 'lift' | 'skill' | 'knock';

interface Memory {
  /** Button being held, and for how many more ticks. */
  hold: Button | null;
  holdTicks: number;
  aimX: number;
  aimZ: number;
  /** Released a button last tick (a button needs a release between presses). */
  released: boolean;
  nextThink: number;
  moveX: number;
  moveZ: number;
  sprint: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How open the lane a->b is: the closest an opponent gets to it, with a wider margin
 *  needed further along (they have more time to close it). */
function laneGap(px: number, pz: number, ax: number, az: number, bx: number, bz: number, perMetre: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz) || 1e-6;
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / (len * len), 0, 1);
  const along = t * len;
  const off = Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
  // Right next to the ball: the stick needs ~1.4 m of room to get it past them.
  if (along < 2) return off - 0.5;
  return off - along * perMetre;
}

export class TeamAI {
  private readonly rng: () => number;
  private readonly mem = new Map<number, Memory>();
  rating: Rating = { attack: 75, defence: 75, pace: 75 };
  /** Decision counts, for tuning and the debug overlay. */
  readonly stats = { shoot: 0, pass: 0, dribble: 0, skill: 0, noOption: 0 };

  constructor(
    readonly team: TeamId,
    public difficulty: Difficulty = 'normal',
    seed = 777,
  ) {
    this.rng = mulberry32(seed + team * 1013);
  }

  /** Forget held buttons (call after a reset). */
  reset(): void {
    this.mem.clear();
  }

  /** Write a command for every player of this team except `skip` (the human-controlled ones). */
  update(sim: Sim, out: Map<number, PlayerCommand>, skip: number | readonly number[] = -1): void {
    const humans = (typeof skip === 'number' ? [skip] : skip).filter((id) => id >= 0);
    const isHuman = (id: number) => humans.includes(id);
    const lv = levelFor(this.difficulty, this.rating);
    const ball = sim.ballState();
    const dir = attackDir(this.team);
    const mine = sim.players.filter((p) => p.state.team === this.team && p.state.off <= 0);
    const theirs = sim.players.filter((p) => p.state.team !== this.team && p.state.off <= 0);
    const carrier = sim.possessor >= 0 ? sim.players[sim.possessor] : null;
    const weHaveIt = carrier !== null && carrier.state.team === this.team;
    const theyHaveIt = carrier !== null && !weHaveIt;
    const live = sim.phase === 'play' || sim.phase === 'setPiece';
    const sp = sim.setPiece;
    const ourSetPiece = sp !== null && sp.team === this.team;

    // Who goes to the ball: the outfield player who can get there first.
    let chaser = -1;
    if (live && !weHaveIt && !(sp && !ourSetPiece)) {
      let bestT = Infinity;
      for (const p of mine) {
        if (sim.isKeeper(p.state.id) || isHuman(p.state.id)) continue;
        const t = Math.hypot(p.state.x - ball.x, p.state.z - ball.z);
        if (t < bestT) {
          bestT = t;
          chaser = p.state.id;
        }
      }
      // A pass to one of ours: the receiver goes to meet it.
      if (sim.passTarget >= 0 && sim.players[sim.passTarget].state.team === this.team && !isHuman(sim.passTarget)) {
        chaser = sim.passTarget;
      }
      // If the human is clearly closer, the AI covers instead of doubling up.
      for (const hid of humans) {
        if (chaser < 0) break;
        const h = sim.players[hid].state;
        if (h.team !== this.team) continue;
        const hd = Math.hypot(h.x - ball.x, h.z - ball.z);
        if (hd + 2 < bestT && theyHaveIt) chaser = -1;
      }
    }

    // Defenders mark the nearest free opponent to their shape spot.
    const marks = new Map<number, Player>();
    if (live && theyHaveIt) {
      const taken = new Set<number>([carrier!.state.id]);
      for (const p of mine) {
        if (sim.isKeeper(p.state.id) || p.state.id === chaser || isHuman(p.state.id)) continue;
        const spot = this.shapeSpot(p, ball.x, ball.z, 'defend');
        let best: Player | null = null;
        let bestD = 13;
        for (const o of theirs) {
          if (taken.has(o.state.id) || sim.isKeeper(o.state.id)) continue;
          const d = Math.hypot(o.state.x - spot.x, o.state.z - spot.z);
          if (d < bestD) {
            bestD = d;
            best = o;
          }
        }
        if (best) {
          taken.add(best.state.id);
          marks.set(p.state.id, best);
        }
      }
    }

    for (const p of mine) {
      const id = p.state.id;
      if (isHuman(id)) continue;
      const m = this.memory(id);
      if (sim.possessor !== id && m.hold) m.hold = null; // lost the ball mid-action
      const mustRelease = m.released;
      m.released = false;
      let cmd: PlayerCommand;
      if (sim.phase === 'goal' && sim.scorer >= 0 && !sim.isKeeper(id)) {
        cmd = this.afterGoal(sim, p, ball);
      } else if (!live) {
        cmd = this.moveTo(p, this.shapeSpot(p, ball.x, ball.z, 'neutral'), false, 1);
      } else if (sim.isKeeper(id) && sim.possessor !== id) {
        cmd = this.keeper(sim, p, ball, lv);
      } else if (sim.possessor === id) {
        cmd = this.onBall(sim, p, m, lv, mine, theirs);
      } else if (sp && !ourSetPiece) {
        cmd = this.moveTo(p, this.shapeSpot(p, ball.x, ball.z, 'defend'), false, lv.effort);
      } else if (id === chaser) {
        cmd = theyHaveIt ? this.press(sim, p, m, lv, carrier!) : id === sim.passTarget ? (sim.corner && !sim.corner.out ? this.stopCorner(p, ball) : this.receive(p, ball)) : this.chase(p, ball);
      } else if (theyHaveIt) {
        const mark = marks.get(id);
        const spot = this.shapeSpot(p, ball.x, ball.z, 'defend');
        if (mark) {
          // Goal-side of your man, pulled towards your shape spot.
          const gx = -dir * HALF_LENGTH;
          const ux = gx - mark.state.x;
          const uz = -mark.state.z;
          const ul = Math.hypot(ux, uz) || 1;
          spot.x = 0.55 * spot.x + 0.45 * (mark.state.x + (ux / ul) * 2.5);
          spot.z = 0.55 * spot.z + 0.45 * (mark.state.z + (uz / ul) * 2.5);
        }
        cmd = this.moveTo(p, spot, Math.hypot(spot.x - p.state.x, spot.z - p.state.z) > 7, lv.effort);
      } else {
        cmd = this.support(sim, p, ball, weHaveIt, lv);
      }
      // A button can't be pressed twice in a row without a release in between.
      if (mustRelease) cmd.pass = cmd.shoot = cmd.lift = cmd.skill = cmd.knock = false;
      out.set(id, cmd);
    }
  }

  /** The scorer wheels away to the corner and team-mates pile in; the others trudge back. */
  private afterGoal(sim: Sim, p: Player, ball: { x: number; z: number }): PlayerCommand {
    const scorer = sim.players[sim.scorer].state;
    if (scorer.team !== this.team) return this.moveTo(p, this.shapeSpot(p, 0, ball.z, 'neutral'), false, 0.3);
    if (p.state.id === sim.scorer) {
      const side = Math.sign(p.state.z) || 1;
      return this.moveTo(p, { x: attackDir(this.team) * (HALF_LENGTH - 9), z: side * 15 }, false, 0.9);
    }
    const a = p.state.id * 2.4;
    return this.moveTo(p, { x: scorer.x + Math.cos(a) * 1.5, z: scorer.z + Math.sin(a) * 1.5 }, true, 1, 0.3);
  }

  // ------------------------------------------------------------ team shape

  /** Where this player should stand, given the ball and the team's situation. */
  private shapeSpot(p: Player, bx: number, bz: number, mode: 'attack' | 'defend' | 'neutral'): { x: number; z: number } {
    const dir = attackDir(this.team);
    const depth = p.home.x * dir; // negative = own half
    const ballDepth = clamp(bx * dir, -HALF_LENGTH * 0.6, HALF_LENGTH * 0.6);
    const attack = mode === 'attack';
    const push = attack ? 16 : mode === 'defend' ? -4 : 3;
    const follow = attack ? 0.7 : 0.55;
    const tx = clamp(depth * 0.75 + ballDepth * follow + push, -HALF_LENGTH + 4, HALF_LENGTH - 7);
    // Spread wide when we have the ball, stay compact around it when we don't.
    const width = attack ? 1.3 : 0.95;
    const tz = clamp(p.home.z * width + bz * (attack ? 0.15 : 0.3), -HALF_WIDTH + 2, HALF_WIDTH - 2);
    return { x: tx * dir, z: tz };
  }

  /** Off the ball while we have it (or it's loose): hold shape, make runs, give the carrier space. */
  private support(sim: Sim, p: Player, ball: { x: number; z: number }, weHaveIt: boolean, lv: Level): PlayerCommand {
    const dir = attackDir(this.team);
    const spot = this.shapeSpot(p, ball.x, ball.z, weHaveIt ? 'attack' : 'neutral');
    const idx = p.state.id % 11;
    if (weHaveIt && idx >= 8) {
      // Forwards keep making runs into the space ahead of the ball.
      const t = sim.tick / 60;
      const runDepth = ball.x * dir + 9 + 6 * Math.sin(t * 0.6 + idx * 1.7);
      spot.x = clamp(Math.max(spot.x * dir, runDepth), -HALF_LENGTH + 4, HALF_LENGTH - 5) * dir;
      spot.z = clamp(spot.z + 4 * Math.sin(t * 0.45 + idx), -HALF_WIDTH + 2, HALF_WIDTH - 2);
    }
    if (weHaveIt && sim.possessor >= 0) {
      // Don't crowd the carrier.
      const c = sim.players[sim.possessor].state;
      const dx = spot.x - c.x;
      const dz = spot.z - c.z;
      const d = Math.hypot(dx, dz);
      if (d < 7) {
        const k = (7 - d) / (d || 1);
        spot.x += dx * k;
        spot.z += dz * k;
      }
    }
    const far = Math.hypot(spot.x - p.state.x, spot.z - p.state.z) > 9;
    return this.moveTo(p, spot, far, lv.effort);
  }

  // ------------------------------------------------------------ defending

  private chase(p: Player, ball: { x: number; z: number; vx: number; vz: number }): PlayerCommand {
    const d = Math.hypot(ball.x - p.state.x, ball.z - p.state.z);
    const t = clamp(d / 8, 0, 1.2);
    const target = { x: ball.x + ball.vx * t * 0.8, z: ball.z + ball.vz * t * 0.8 };
    return this.moveTo(p, target, d > 3, 1, 0.1);
  }

  /** Stopper at a short corner: wait outside the circle, only shuffling across to the ball's line. */
  private stopCorner(p: Player, ball: { x: number; z: number; vx: number; vz: number }): PlayerCommand {
    const dx = p.state.x - ball.x;
    const t = Math.abs(ball.vx) > 1 ? clamp(dx / ball.vx, 0, 2) : 0;
    const z = p.state.z + clamp(ball.z + ball.vz * t - p.state.z, -1.5, 1.5);
    return this.moveTo(p, { x: p.state.x, z }, false, 0.6, 0.35);
  }

  /** Meet a pass: step onto the ball's path rather than waiting for it. */
  private receive(p: Player, ball: { x: number; z: number; vx: number; vz: number }): PlayerCommand {
    const sp = Math.hypot(ball.vx, ball.vz);
    if (sp < 2) return this.chase(p, ball);
    const ux = ball.vx / sp;
    const uz = ball.vz / sp;
    const along = Math.max(0, (p.state.x - ball.x) * ux + (p.state.z - ball.z) * uz);
    const target = { x: ball.x + ux * along * 0.85, z: ball.z + uz * along * 0.85 };
    return this.moveTo(p, target, false, 1, 0.3);
  }

  private press(sim: Sim, p: Player, m: Memory, lv: Level, carrier: Player): PlayerCommand {
    const dir = attackDir(this.team);
    const ball = sim.ballState();
    // Approach from the goal side so the stick meets the ball.
    const gx = -dir * HALF_LENGTH;
    const ux = gx - ball.x;
    const uz = -ball.z;
    const ul = Math.hypot(ux, uz) || 1;
    const target = { x: ball.x + (ux / ul) * 0.9 + carrier.state.vx * 0.15, z: ball.z + (uz / ul) * 0.9 + carrier.state.vz * 0.15 };
    const d = Math.hypot(ball.x - p.state.x, ball.z - p.state.z);
    const cmd = this.moveTo(p, target, d > 4, lv.effort, 0.05);
    // Coming from behind is a foul waiting to happen: mostly shadow until goal-side.
    const cs = carrier.state;
    const front = (p.state.x - cs.x) * Math.cos(cs.facing) - (p.state.z - cs.z) * Math.sin(cs.facing);
    const rate = lv.tackleRate * (front < 0 ? 0.12 : 1);
    if (sim.canTackle(p) && this.rng() < rate) {
      cmd.pass = true;
      m.released = true; // let go next tick
      return cmd;
    }
    return cmd;
  }

  private strokeGuess = 0;

  private keeper(sim: Sim, p: Player, ball: { x: number; y: number; z: number; vx: number; vz: number }, lv: Level): PlayerCommand {
    const dir = attackDir(this.team);
    const gx = -dir * HALF_LENGTH;
    const vx = ball.x - gx;
    const vz = ball.z;
    const d = Math.hypot(vx, vz) || 1;
    const half = PITCH.goalWidth / 2;

    // Ball loose and close in our circle: come and claim it.
    // Penalty stroke: too quick to read, so guess a side and go.
    if (sim.stroke) {
      if (sim.stroke.age < 0.02) this.strokeGuess = this.rng() < 0.12 ? 0 : this.rng() < 0.5 ? -1 : 1;
      return this.moveTo(p, { x: p.state.x, z: this.strokeGuess * 1.5 }, true, 1, 0.05);
    }
    // One-on-one: rush out to close the angle, and go for the ball when it's close.
    if (sim.shootout && sim.possessor >= 0) {
      const cmd = this.moveTo(p, { x: gx + (vx / d) * Math.min(6.5, d * 0.45), z: (vz / d) * Math.min(6.5, d * 0.45) }, true, lv.effort, 0.1);
      if (sim.canTackle(p) && this.rng() < lv.tackleRate) {
        cmd.pass = true;
        this.memory(p.state.id).released = true;
      }
      return cmd;
    }

    const loose = sim.possessor < 0;
    const inOurCircle = inCircle(this.team === 0 ? 1 : 0, ball.x, ball.z);
    if (loose && inOurCircle && Math.hypot(ball.x - p.state.x, ball.z - p.state.z) < 6 && Math.hypot(ball.vx, ball.vz) < 10) {
      return this.chase(p, ball);
    }

    // A shot coming in: move across to where it will cross our line.
    const towardUs = -dir * ball.vx;
    if (loose && towardUs > 8) {
      const t = Math.abs((p.state.x - ball.x) / ball.vx);
      const zAt = ball.z + ball.vz * t;
      if (Math.abs(zAt) < half + 1.5) {
        return this.moveTo(p, { x: p.state.x, z: clamp(zAt, -half - 0.5, half + 0.5) }, true, 1, 0.05);
      }
    }

    // Otherwise: on the line from goal centre to the ball, coming out as it gets closer.
    const out = 1 + clamp(1 - d / 35, 0, 1) * 2.2;
    const tx = gx + (vx / d) * out;
    const tz = clamp((vz / d) * out, -half - 0.3, half + 0.3);
    return this.moveTo(p, { x: tx, z: tz }, false, Math.max(lv.effort, 0.9), 0.15);
  }

  // ------------------------------------------------------------ on the ball

  private onBall(sim: Sim, p: Player, m: Memory, lv: Level, mine: Player[], theirs: Player[]): PlayerCommand {
    const s = p.state;
    const cmd = emptyCommand();

    // Finishing a held button: keep holding, then let go.
    if (m.hold) {
      cmd.moveX = m.aimX;
      cmd.moveZ = m.aimZ;
      if (m.holdTicks-- > 0) {
        cmd[m.hold] = true;
      } else {
        m.hold = null;
        m.released = true;
      }
      return cmd;
    }

    // At a set piece, take a moment to look up first.
    const sp = sim.setPiece;
    if (sp && sp.taker === s.id && sim.setPieceAge < 0.7) return cmd;
    if (sp?.kind === 'shootout') return cmd;
    if (sp?.kind === 'shortCorner' || sp?.kind === 'stroke') {
      if (sp.taker !== s.id || sim.setPieceAge < 1.6) return cmd;
      if (sp.kind === 'stroke') {
        const ticks = Math.round((0.3 + this.rng() * 0.5 + lv.aimNoise * this.rng()) * TUNING.chargeTime * 60);
        return this.startHold(m, 'shoot', ticks, 0.6 * attackDir(this.team), this.rng() < 0.5 ? -0.8 : 0.8);
      }
      // Inject to the top of the circle (the way the taker is facing).
      return this.startHold(m, 'pass', 2, Math.cos(s.facing), -Math.sin(s.facing));
    }

    if (sim.tick < m.nextThink) {
      cmd.moveX = m.moveX;
      cmd.moveZ = m.moveZ;
      cmd.sprint = m.sprint;
      return cmd;
    }
    m.nextThink = sim.tick + lv.think + Math.floor(this.rng() * 4);

    const dir = attackDir(this.team);
    const ball = sim.ballState();
    const gx = dir * HALF_LENGTH;
    const toGoal = Math.hypot(gx - ball.x, ball.z);
    let pressure = Infinity;
    for (const o of theirs) pressure = Math.min(pressure, Math.hypot(o.state.x - s.x, o.state.z - s.z));

    // Short corner: slip it to a team-mate now and then, otherwise step in and drag-flick.
    if (sim.corner?.team === this.team && !sp) {
      if (!sim.corner.out) {
        // Trapped short of the line: take it out first.
        cmd.moveX = -dir * 0.6;
        return cmd;
      }
      if (inCircle(this.team, ball.x, ball.z)) {
        this.stats.shoot++;
        const drag = this.rng() < 0.65;
        const charge = drag ? 0.35 + this.rng() * 0.5 : 0.5 + this.rng() * 0.25;
        return this.startHold(m, drag ? 'lift' : 'shoot', Math.round(charge * TUNING.chargeTime * 60), dir * 0.6, this.rng() < 0.5 ? -0.8 : 0.8);
      }
      const slip = mine.find((t) => {
        const dz = Math.abs(t.state.z - ball.z);
        return t !== p && dz > 3 && dz < 7 && Math.abs(t.state.x - ball.x) < 4;
      });
      if (slip && this.rng() < 0.25) {
        const dx = slip.state.x - ball.x;
        const dz = slip.state.z - ball.z;
        const sd = Math.hypot(dx, dz) || 1;
        return this.startHold(m, 'pass', 2, dx / sd, dz / sd);
      }
      m.moveX = dir;
      m.moveZ = -ball.z * 0.03;
      m.sprint = false;
      m.nextThink = sim.tick + 2;
      cmd.moveX = m.moveX;
      cmd.moveZ = m.moveZ;
      return cmd;
    }

    // 1. Shoot: inside the circle and close enough.
    if (inCircle(this.team, ball.x, ball.z) && toGoal < (sim.shootout ? Math.max(14, lv.shotRange) : lv.shotRange) && !sp) {
      const keeper = theirs.find((o) => sim.isKeeper(o.state.id));
      const side = keeper ? (keeper.state.z > ball.z * 0.3 ? -1 : 1) : this.rng() < 0.5 ? -1 : 1;
      const ax = dir;
      const az = side * 0.75;
      const charge = 0.45 + this.rng() * 0.4;
      this.stats.shoot++;
      return this.startHold(m, 'shoot', Math.round((charge * TUNING.chargeTime) / (1 / 60)), ax, az);
    }

    // 2. Pass: score every open teammate.
    let best: Player | null = null;
    let bestScore = -Infinity;
    for (const t of sim.shootout ? [] : mine) {
      if (t === p) continue;
      const ts = t.state;
      const d = Math.hypot(ts.x - ball.x, ts.z - ball.z);
      if (d < 5 || d > 42) continue;
      if (sim.isKeeper(ts.id) && !sp) continue;
      let lane = Infinity;
      let space = Infinity;
      for (const o of theirs) {
        // Long passes are hit hard, so defenders have less time to close the lane.
        lane = Math.min(lane, laneGap(o.state.x, o.state.z, ball.x, ball.z, ts.x, ts.z, d < 18 ? 0.15 : 0.08));
        space = Math.min(space, Math.hypot(o.state.x - ts.x, o.state.z - ts.z));
      }
      if (lane < 0.9) continue;
      const progress = (ts.x - ball.x) * dir;
      let score = progress * (progress > 0 ? 0.9 : 1) + Math.min(space, 8) * 0.6 + Math.min(lane, 5) * 0.5 - d * 0.05;
      if (inCircle(this.team, ts.x, ts.z)) score += 5;
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }

    // 3. Dribble: how much room is there ahead?
    const aheadX = ball.x + dir * 6;
    const aheadZ = ball.z * 0.85;
    let room = Infinity;
    let threat: Player | null = null;
    for (const o of theirs) {
      const d = Math.hypot(o.state.x - aheadX, o.state.z - aheadZ);
      if (d < room) {
        room = d;
        threat = o;
      }
    }
    let dribbleScore = Math.min(room, 10) * 0.9 + 2;
    if (pressure > 4) dribbleScore += 3;
    if (pressure < 2.5) dribbleScore -= 4;
    if ((ball.x - gx) * -dir < PITCH.line23 + 4) dribbleScore += 3; // drive at the circle
    if (sp) dribbleScore -= 20; // set pieces: pass it

    if (best && bestScore + (this.rng() - 0.5) * 3 > dribbleScore) {
      const ts = best.state;
      const d = Math.hypot(ts.x - ball.x, ts.z - ball.z);
      const err = (this.rng() * 2 - 1) * lv.aimNoise;
      const ax = (ts.x - ball.x) / d;
      const az = (ts.z - ball.z) / d;
      const c = Math.cos(err);
      const sn = Math.sin(err);
      const rx = ax * c - az * sn;
      const rz = ax * sn + az * c;
      // Push for short passes, a charged hit for long ones.
      const ticks = d < 18 ? 2 : Math.round(((0.35 + clamp((d - 18) / 25, 0, 1) * 0.45) * TUNING.chargeTime) * 60);
      this.stats.pass++;
      return this.startHold(m, 'pass', ticks, rx, rz);
    }

    // Dribble towards goal, steering round the nearest opponent in front.
    let mx = dir;
    let mz = -ball.z / (HALF_WIDTH * 1.5);
    // Closed down with nothing on: turn away from the presser to buy time and space.
    let presser: Player | null = null;
    for (const o of theirs) {
      if (Math.hypot(o.state.x - s.x, o.state.z - s.z) <= pressure + 1e-6) presser = o;
    }
    if (presser && pressure < 2.6) {
      const ax = s.x - presser.state.x;
      const az = s.z - presser.state.z;
      const al = Math.hypot(ax, az) || 1;
      mx = (ax / al) * 0.6 + dir * 0.6;
      mz = (az / al) * 0.6;
      if (this.rng() < 0.25) {
        m.moveX = mx;
        m.moveZ = mz;
        this.stats.skill++;
        return this.startHold(m, 'skill', 1, mx, mz);
      }
    }
    else if (threat && room < 6) {
      const side = threat.state.z > s.z ? -1 : 1;
      mz += side * (room < 4 ? 1.4 : 0.9);
      if (room < 2.2 && this.rng() < 0.3) {
        m.moveX = mx;
        m.moveZ = mz;
        this.stats.skill++;
        return this.startHold(m, 'skill', 1, mx, mz);
      }
    }
    this.stats.dribble++;
    if (!best) this.stats.noOption++;
    // Stay away from the sidelines.
    if (Math.abs(s.z) > HALF_WIDTH - 4) mz -= Math.sign(s.z) * 0.8;
    const ml = Math.hypot(mx, mz) || 1;
    m.moveX = (mx / ml) * lv.effort;
    m.moveZ = (mz / ml) * lv.effort;
    m.sprint = room > 8 && toGoal > 18 && s.stamina > 0.2;
    // Lots of grass ahead: knock it on and run onto it.
    if (room > 12 && pressure > 6 && toGoal > 22 && this.rng() < 0.2) {
      return this.startHold(m, 'knock', 1, m.moveX, m.moveZ);
    }
    cmd.moveX = m.moveX;
    cmd.moveZ = m.moveZ;
    cmd.sprint = m.sprint;
    return cmd;
  }

  // ------------------------------------------------------------ helpers

  private startHold(m: Memory, button: Button, ticks: number, ax: number, az: number): PlayerCommand {
    m.hold = button;
    m.holdTicks = Math.max(0, ticks - 1);
    m.aimX = ax;
    m.aimZ = az;
    const cmd = emptyCommand();
    cmd.moveX = ax;
    cmd.moveZ = az;
    cmd[button] = true;
    return cmd;
  }

  private moveTo(p: Player, t: { x: number; z: number }, sprint: boolean, effort: number, arrive = 0.6): PlayerCommand {
    const cmd = emptyCommand();
    const dx = t.x - p.state.x;
    const dz = t.z - p.state.z;
    const d = Math.hypot(dx, dz);
    if (d < arrive) return cmd;
    const mag = clamp(d / 2.5, 0, 1) * effort;
    cmd.moveX = (dx / d) * mag;
    cmd.moveZ = (dz / d) * mag;
    cmd.sprint = sprint;
    return cmd;
  }

  private memory(id: number): Memory {
    let m = this.mem.get(id);
    if (!m) {
      m = { hold: null, holdTicks: 0, aimX: 0, aimZ: 0, released: false, nextThink: 0, moveX: 0, moveZ: 0, sprint: false };
      this.mem.set(id, m);
    }
    return m;
  }
}
