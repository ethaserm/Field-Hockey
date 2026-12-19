// The game simulation. Pure TypeScript: no rendering, no DOM.
// It runs on fixed ticks (60 Hz) and is driven only by PlayerCommands, so the same
// code runs in the browser (single player), on the server (online) and in tests.

import RAPIER from '@dimforge/rapier3d-compat';
import {
  BALL,
  DT,
  HALF_LENGTH,
  HALF_WIDTH,
  PITCH,
  PLAYER,
  attackDir,
  emptyCommand,
  type ChargeKind,
  type MatchPhase,
  type PlayerCommand,
  type PlayerState,
  type SimEvent,
  type SimSnapshot,
  type TeamId,
} from '@dragflick/shared';
import { TUNING } from './tuning';

export { TUNING, DEFAULT_TUNING, type Tuning } from './tuning';

let rapierReady: Promise<void> | null = null;
/** Loads the physics engine (WASM). Safe to call many times. */
export function initPhysics(): Promise<void> {
  rapierReady ??= RAPIER.init();
  return rapierReady;
}

/** Small deterministic random generator (same seed = same match). */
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

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const G = 9.81;

/** Is (x, z) inside the shooting circle that `team` attacks? */
export function inCircle(team: TeamId, x: number, z: number): boolean {
  const gx = attackDir(team) * HALF_LENGTH;
  const dx = (gx - x) * attackDir(team); // distance in front of the goal line
  if (dx < 0) return false;
  const dz = Math.max(0, Math.abs(z) - PITCH.goalWidth / 2);
  return Math.hypot(dx, dz) <= PITCH.circleRadius;
}

// Collision groups: high 16 bits = memberships, low 16 bits = filter.
const GROUP_BALL = 0x0001;
const GROUP_PLAYER = 0x0002;
const PLAYER_GROUPS = (GROUP_PLAYER << 16) | 0xffff;
/** The player carrying the ball doesn't physically bump it (the stick steers it instead). */
const CARRIER_GROUPS = (GROUP_PLAYER << 16) | (0xffff & ~GROUP_BALL);

interface Player {
  state: PlayerState;
  home: { x: number; z: number; facing: number };
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  prev: PlayerCommand;
  /** No trapping before this tick (just struck or lost the ball). */
  noTrapUntil: number;
  dragCooldown: number;
  /** A released action waiting briefly for the ball to arrive (first-time strike). */
  pending: { kind: Exclude<ChargeKind, null>; charge: number; aimX: number; aimZ: number; ticks: number } | null;
}

/** Starting positions for one team defending the -x goal, as fractions of the half. */
const FORMATION: Array<[number, number]> = [
  [-0.97, 0], // GK
  [-0.62, -0.45], [-0.68, -0.15], [-0.68, 0.15], [-0.62, 0.45], // defence
  [-0.36, -0.3], [-0.4, 0], [-0.36, 0.3], // midfield
  [-0.12, -0.55], [-0.1, 0], [-0.12, 0.55], // attack
];

export interface SimOptions {
  /** Players per team (1..11). Default 11. */
  playersPerTeam?: number;
  /** Teams whose players can trap and carry the ball. Default both. */
  possessTeams?: TeamId[];
  seed?: number;
}

type Surface = Extract<SimEvent, { type: 'bounce' }>['surface'];

export class Sim {
  tick = 0;
  readonly players: Player[] = [];
  possessor = -1;
  score: [number, number] = [0, 0];
  phase: MatchPhase = 'play';

  private phaseTimer = 0;
  private restartAt: { x: number; z: number; resetPlayers: boolean } = { x: 0, z: 0, resetPlayers: false };
  private lastTouch: { team: TeamId; inCircle: boolean } | null = null;
  private events: SimEvent[] = [];
  private readonly rng: () => number;
  private readonly possessTeams: Set<TeamId>;
  private readonly world: RAPIER.World;
  private readonly ball: RAPIER.RigidBody;
  private readonly ballCollider: RAPIER.Collider;
  private readonly eventQueue: RAPIER.EventQueue;
  private readonly surfaces = new Map<number, Surface>();

  /** Use Sim.create(): the physics engine has to load first. */
  private constructor(opts: SimOptions) {
    this.rng = mulberry32(opts.seed ?? 12345);
    this.possessTeams = new Set(opts.possessTeams ?? [0, 1]);
    this.world = new RAPIER.World({ x: 0, y: -G, z: 0 });
    this.world.timestep = DT;
    this.eventQueue = new RAPIER.EventQueue(true);

    this.buildStatic();

    const ballDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(0, BALL.radius, 0)
      .setLinearDamping(TUNING.ballDamping)
      .setAngularDamping(0.05)
      .setCcdEnabled(true);
    this.ball = this.world.createRigidBody(ballDesc);
    this.ballCollider = this.world.createCollider(
      RAPIER.ColliderDesc.ball(BALL.radius)
        .setMass(BALL.mass)
        .setRestitution(0.35)
        // No physics friction: turf drag is modelled in step() (Rapier's friction on a tiny,
        // fast-spinning sphere stalls it at ~1.5 m/s).
        .setFriction(0)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setCollisionGroups((GROUP_BALL << 16) | 0xffff)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
      this.ball,
    );

    const perTeam = clamp(opts.playersPerTeam ?? 11, 1, 11);
    let id = 0;
    for (const team of [0, 1] as TeamId[]) {
      for (let i = 0; i < perTeam; i++) {
        const [fx, fz] = FORMATION[i];
        const sign = team === 0 ? 1 : -1;
        // The push-back taker stands next to the ball.
        const isTaker = team === 0 && i === 9;
        const x = isTaker ? -1.1 : fx * HALF_LENGTH * sign;
        const z = isTaker ? -0.3 : fz * HALF_WIDTH * sign;
        this.players.push(this.makePlayer(id++, team, x, z, team === 0 ? 0 : Math.PI));
      }
    }
  }

  static async create(opts: SimOptions = {}): Promise<Sim> {
    await initPhysics();
    return new Sim(opts);
  }

  private makePlayer(id: number, team: TeamId, x: number, z: number, facing: number): Player {
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(x, PLAYER.height / 2, z),
    );
    const halfHeight = PLAYER.height / 2 - PLAYER.radius;
    const collider = this.world.createCollider(
      RAPIER.ColliderDesc.capsule(halfHeight, PLAYER.radius).setFriction(0.2).setCollisionGroups(PLAYER_GROUPS),
      body,
    );
    this.surfaces.set(collider.handle, 'player');
    return {
      state: { id, team, x, z, vx: 0, vz: 0, facing, charge: 0, chargeKind: null, ballSide: 1, sinceStrike: 99 },
      home: { x, z, facing },
      body,
      collider,
      prev: emptyCommand(),
      noTrapUntil: 0,
      dragCooldown: 0,
      pending: null,
    };
  }

  /** Ground, run-off boundary boards and both goals. */
  private buildStatic(): void {
    const fixed = (desc: RAPIER.ColliderDesc, surface?: Surface) => {
      const c = this.world.createCollider(desc);
      if (surface) this.surfaces.set(c.handle, surface);
      return c;
    };
    const totalHalfL = HALF_LENGTH + PITCH.runoffEnds;
    const totalHalfW = HALF_WIDTH + PITCH.runoffSides;

    // Ground: a thick slab whose top face sits at y = 0.
    fixed(RAPIER.ColliderDesc.cuboid(totalHalfL + 5, 0.5, totalHalfW + 5).setTranslation(0, -0.5, 0).setFriction(0.7));

    // Low boards at the edge of the run-off keep the ball in the arena.
    const boardH = 0.4;
    fixed(RAPIER.ColliderDesc.cuboid(totalHalfL, boardH, 0.1).setTranslation(0, boardH, totalHalfW), 'board');
    fixed(RAPIER.ColliderDesc.cuboid(totalHalfL, boardH, 0.1).setTranslation(0, boardH, -totalHalfW), 'board');
    fixed(RAPIER.ColliderDesc.cuboid(0.1, boardH, totalHalfW).setTranslation(totalHalfL, boardH, 0), 'board');
    fixed(RAPIER.ColliderDesc.cuboid(0.1, boardH, totalHalfW).setTranslation(-totalHalfL, boardH, 0), 'board');

    for (const side of [1, -1]) {
      const lineX = side * HALF_LENGTH;
      const backX = side * (HALF_LENGTH + PITCH.goalDepth);
      const midX = (lineX + backX) / 2;
      const halfGoalW = PITCH.goalWidth / 2;
      const postR = 0.05;
      // Posts and crossbar.
      for (const z of [halfGoalW + postR, -halfGoalW - postR]) {
        fixed(RAPIER.ColliderDesc.cylinder(PITCH.goalHeight / 2, postR).setTranslation(lineX, PITCH.goalHeight / 2, z).setRestitution(0.5), 'post');
      }
      fixed(RAPIER.ColliderDesc.cuboid(postR, postR, halfGoalW + postR * 2).setTranslation(lineX, PITCH.goalHeight + postR, 0), 'post');
      // Backboard (the famous "thwack") and side boards.
      fixed(RAPIER.ColliderDesc.cuboid(0.025, PITCH.backboardHeight / 2, halfGoalW).setTranslation(backX, PITCH.backboardHeight / 2, 0).setRestitution(0.15), 'backboard');
      for (const z of [halfGoalW + postR, -halfGoalW - postR]) {
        fixed(RAPIER.ColliderDesc.cuboid(PITCH.goalDepth / 2, PITCH.backboardHeight / 2, 0.025).setTranslation(midX, PITCH.backboardHeight / 2, z).setRestitution(0.15), 'backboard');
      }
      // Net: soft walls behind and above (stop the ball, almost no bounce).
      const net = (d: RAPIER.ColliderDesc) => fixed(d.setRestitution(0.02).setFriction(1), 'net');
      net(RAPIER.ColliderDesc.cuboid(0.02, PITCH.goalHeight / 2, halfGoalW).setTranslation(backX + side * 0.03, PITCH.goalHeight / 2, 0));
      net(RAPIER.ColliderDesc.cuboid(PITCH.goalDepth / 2, 0.02, halfGoalW).setTranslation(midX, PITCH.goalHeight, 0));
      for (const z of [halfGoalW + 0.08, -halfGoalW - 0.08]) {
        net(RAPIER.ColliderDesc.cuboid(PITCH.goalDepth / 2, PITCH.goalHeight / 2, 0.02).setTranslation(midX, PITCH.goalHeight / 2, z));
      }
    }
  }

  // ---------------------------------------------------------------- helpers

  private facingVec(s: PlayerState): { fx: number; fz: number; rx: number; rz: number } {
    const fx = Math.cos(s.facing);
    const fz = -Math.sin(s.facing);
    // Right-hand side when facing (fx, fz) with y up.
    return { fx, fz, rx: -fz, rz: fx };
  }

  /** Where the stick wants the ball to be for this player. */
  stickPoint(p: Player): { x: number; z: number } {
    const s = p.state;
    const { fx, fz, rx, rz } = this.facingVec(s);
    const speed = Math.hypot(s.vx, s.vz);
    const ahead = TUNING.dribbleDistance + speed * TUNING.dribbleLead;
    const side = TUNING.dribbleSide * s.ballSide;
    return { x: s.x + fx * ahead + rx * side, z: s.z + fz * ahead + rz * side };
  }

  private setPossessor(id: number): void {
    if (this.possessor === id) return;
    if (this.possessor >= 0) this.players[this.possessor].collider.setCollisionGroups(PLAYER_GROUPS);
    this.possessor = id;
    if (id >= 0) {
      this.players[id].collider.setCollisionGroups(CARRIER_GROUPS);
      this.events.push({ type: 'trap', player: id });
    }
  }

  /** The best teammate to pass to in the aim direction, or -1. */
  findPassTarget(p: Player, aimX: number, aimZ: number, minDist: number, maxDist: number): number {
    const cone = ((15 + 35 * TUNING.assist) * Math.PI) / 180;
    if (TUNING.assist <= 0.01) return -1;
    let best = -1;
    let bestScore = Infinity;
    for (const o of this.players) {
      if (o === p || o.state.team !== p.state.team) continue;
      const dx = o.state.x - p.state.x;
      const dz = o.state.z - p.state.z;
      const d = Math.hypot(dx, dz);
      if (d < minDist || d > maxDist) continue;
      const ang = Math.acos(clamp((dx * aimX + dz * aimZ) / d, -1, 1));
      if (ang > cone) continue;
      const score = ang * 57 + d * 0.15;
      if (score < bestScore) {
        bestScore = score;
        best = o.state.id;
      }
    }
    return best;
  }

  /** Teammate of `team` nearest the ball (for "switch player"). */
  nearestToBall(team: TeamId, exclude = -1): number {
    const b = this.ball.translation();
    let best = -1;
    let bestD = Infinity;
    for (const p of this.players) {
      if (p.state.team !== team || p.state.id === exclude) continue;
      const d = Math.hypot(p.state.x - b.x, p.state.z - b.z);
      if (d < bestD) {
        bestD = d;
        best = p.state.id;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- tick

  /** Advance one fixed tick. `commands` maps player id to that player's command. */
  step(commands: ReadonlyMap<number, PlayerCommand>): void {
    this.ball.setLinearDamping(TUNING.ballDamping);
    const live = this.phase === 'play';

    for (const p of this.players) {
      const cmd = commands.get(p.state.id) ?? emptyCommand();
      this.stepPlayer(p, cmd, live);
      p.prev = { ...cmd };
    }

    if (live) {
      this.updatePossession();
    }

    this.applyTurfDrag();

    const preV = this.ball.linvel();
    const preSpeed = Math.hypot(preV.x, preV.y, preV.z);
    this.world.step(this.eventQueue);
    this.drainCollisions(preSpeed, preV.y);

    if (live) this.checkBallOut();
    else this.updatePhaseTimer();

    this.tick++;
  }

  private stepPlayer(p: Player, cmd: PlayerCommand, live: boolean): void {
    const s = p.state;
    const carrying = this.possessor === s.id;
    s.sinceStrike += DT;

    // Movement: accelerate towards the desired velocity, capped by jog or sprint speed.
    let mx = cmd.moveX;
    let mz = cmd.moveZ;
    const mag = Math.hypot(mx, mz);
    if (mag > 1) {
      mx /= mag;
      mz /= mag;
    }
    let maxSpeed = cmd.sprint ? PLAYER.sprintSpeed : PLAYER.jogSpeed;
    if (carrying) maxSpeed *= TUNING.dribbleSpeed;
    if (s.chargeKind) maxSpeed *= 0.6; // set your feet to strike
    const tvx = mx * maxSpeed;
    const tvz = mz * maxSpeed;
    const dvx = tvx - s.vx;
    const dvz = tvz - s.vz;
    const dv = Math.hypot(dvx, dvz);
    const rate = (mag > 0.05 ? PLAYER.accel : PLAYER.decel) * DT;
    if (dv <= rate) {
      s.vx = tvx;
      s.vz = tvz;
    } else {
      s.vx += (dvx / dv) * rate;
      s.vz += (dvz / dv) * rate;
    }
    s.x += s.vx * DT;
    s.z += s.vz * DT;

    const limX = HALF_LENGTH + PITCH.runoffEnds - PLAYER.radius;
    const limZ = HALF_WIDTH + PITCH.runoffSides - PLAYER.radius;
    s.x = clamp(s.x, -limX, limX);
    s.z = clamp(s.z, -limZ, limZ);

    // Turn to face the direction of travel (or the stick direction when standing still).
    const speed = Math.hypot(s.vx, s.vz);
    let targetFacing: number | null = null;
    if (speed > 0.4) targetFacing = Math.atan2(-s.vz, s.vx);
    else if (mag > 0.3) targetFacing = Math.atan2(-mz, mx);
    if (targetFacing !== null) {
      const diff = Math.atan2(Math.sin(targetFacing - s.facing), Math.cos(targetFacing - s.facing));
      const turn = (carrying ? TUNING.dribbleTurnRate : TUNING.turnRate) * DT;
      s.facing += clamp(diff, -turn, turn);
    }

    p.body.setNextKinematicTranslation({ x: s.x, y: PLAYER.height / 2, z: s.z });

    if (p.dragCooldown > 0) p.dragCooldown -= DT;
    if (!live) {
      s.charge = 0;
      s.chargeKind = null;
      p.pending = null;
      return;
    }

    // Skill (tap): drag the ball across to the other side of the stick.
    if (cmd.skill && !p.prev.skill && carrying && p.dragCooldown <= 0) {
      s.ballSide = s.ballSide === 1 ? -1 : 1;
      p.dragCooldown = 0.15;
      this.events.push({ type: 'drag', player: s.id });
    }

    // Action buttons: press starts charging, release strikes.
    const kinds: Array<Exclude<ChargeKind, null>> = ['shoot', 'pass', 'lift'];
    for (const kind of kinds) {
      const held = cmd[kind];
      const was = p.prev[kind];
      if (held && !was && s.chargeKind === null) {
        s.chargeKind = kind;
        s.charge = 0;
      }
      if (s.chargeKind === kind) {
        if (held) {
          s.charge = Math.min(1, s.charge + DT / TUNING.chargeTime);
        } else {
          const aim = this.aimOf(s, mx, mz, mag);
          p.pending = { kind, charge: s.charge, aimX: aim.x, aimZ: aim.z, ticks: 14 };
          s.chargeKind = null;
          s.charge = 0;
        }
      }
    }

    if (p.pending) {
      if (this.canStrike(p)) {
        this.strike(p, p.pending.kind, p.pending.charge, p.pending.aimX, p.pending.aimZ);
        p.pending = null;
      } else if (--p.pending.ticks <= 0) {
        p.pending = null;
      }
    }
  }

  private aimOf(s: PlayerState, mx: number, mz: number, mag: number): { x: number; z: number } {
    const m = Math.hypot(mx, mz);
    if (mag > 0.2 && m > 0) return { x: mx / m, z: mz / m };
    return { x: Math.cos(s.facing), z: -Math.sin(s.facing) };
  }

  /** Is the ball on this player's stick (carried, or loose within reach)? */
  private canStrike(p: Player): boolean {
    if (this.possessor === p.state.id) return true;
    if (this.tick < p.noTrapUntil) return false;
    const b = this.ball.translation();
    if (b.y > 0.7) return false;
    const sp = this.stickPoint(p);
    return Math.hypot(b.x - sp.x, b.z - sp.z) < 1.1;
  }

  private strike(p: Player, kind: Exclude<ChargeKind, null>, charge: number, aimX: number, aimZ: number): void {
    const s = p.state;
    const b = this.ball.translation();
    let dirX = aimX;
    let dirZ = aimZ;
    let speed = 0;
    let vy = 0;
    let target = -1;
    let eventKind: Extract<SimEvent, { type: 'strike' }>['kind'] = 'push';

    const aimAt = (tx: number, tz: number) => {
      const dx = tx - b.x;
      const dz = tz - b.z;
      const d = Math.hypot(dx, dz) || 1;
      dirX = dx / d;
      dirZ = dz / d;
      return d;
    };
    // Aim at the receiver's stick, leading a moving receiver.
    const leadTarget = (id: number, ballSpeed: number) => {
      const t = this.players[id].state;
      const sp = this.stickPoint(this.players[id]);
      const d0 = Math.hypot(sp.x - b.x, sp.z - b.z);
      const time = d0 / Math.max(ballSpeed, 1);
      return aimAt(sp.x + t.vx * time, sp.z + t.vz * time);
    };

    if (kind === 'pass') {
      target = this.findPassTarget(p, aimX, aimZ, 3, 50);
      if (charge < 0.3) {
        eventKind = 'push';
        if (target >= 0) {
          const t = this.players[target].state;
          const d = Math.hypot(t.x - b.x, t.z - b.z);
          speed = clamp(TUNING.pushArrival + d * TUNING.pushPerMetre, TUNING.pushMin, TUNING.pushMax);
          leadTarget(target, speed);
        } else {
          speed = lerp(TUNING.pushMin, TUNING.pushMax, 0.45);
        }
      } else {
        eventKind = 'hit';
        speed = lerp(TUNING.hitPassMin, TUNING.hitPassMax, charge);
        if (target >= 0) {
          // Fast but still trappable when it arrives (speed drops ~damping per metre).
          const t = this.players[target].state;
          const d = Math.hypot(t.x - b.x, t.z - b.z);
          speed = Math.min(speed, TUNING.trapSpeed * 0.8 + d * TUNING.ballDamping);
          leadTarget(target, speed);
        }
      }
    } else if (kind === 'shoot') {
      eventKind = 'shot';
      const dir = attackDir(s.team);
      const gx = dir * HALF_LENGTH;
      // Stick up/down picks the near or far post; no stick = aim across the keeper.
      const aimZ2 = Math.abs(aimZ) > 0.25 ? clamp(aimZ * 1.3, -1, 1) * 1.55 : -Math.sign(b.z || 1) * 1.1;
      aimAt(gx, aimZ2);
      speed = lerp(TUNING.shotMin, TUNING.shotMax, charge);
      vy = TUNING.shotLift * charge * charge;
      let spreadDeg = TUNING.shotSpread + (s.ballSide < 0 ? 2.5 : 0);
      if (charge > 0.85) spreadDeg += (TUNING.overpowerSpread * (charge - 0.85)) / 0.15;
      const err = ((this.rng() * 2 - 1) * spreadDeg * Math.PI) / 180;
      const c = Math.cos(err);
      const sn = Math.sin(err);
      [dirX, dirZ] = [dirX * c - dirZ * sn, dirX * sn + dirZ * c];
      vy += (this.rng() * 2 - 1) * spreadDeg * 0.08;
      vy = Math.max(0, vy);
    } else {
      if (charge < 0.25) {
        eventKind = 'chip';
        speed = TUNING.chipSpeed;
        vy = TUNING.chipLift;
      } else {
        eventKind = 'lift';
        target = this.findPassTarget(p, aimX, aimZ, 12, 60);
        let range: number;
        if (target >= 0) {
          const t = this.players[target].state;
          range = Math.hypot(t.x - b.x, t.z - b.z);
          const v0 = Math.sqrt(range * G);
          leadTarget(target, v0 * Math.SQRT1_2);
        } else {
          range = lerp(TUNING.liftMinRange, TUNING.liftMaxRange, charge);
        }
        // 45 degree launch, with a little extra to make up for air drag.
        const v = Math.sqrt(range * G) * 1.08;
        speed = v * Math.SQRT1_2;
        vy = v * Math.SQRT1_2;
      }
    }

    this.ball.setLinvel({ x: dirX * speed, y: vy, z: dirZ * speed }, true);
    this.ball.setAngvel({ x: 0, y: 0, z: 0 }, true);
    // Lift the ball a touch so a raised strike doesn't scrape the turf on the first tick.
    if (vy > 0) this.ball.setTranslation({ x: b.x, y: Math.max(b.y, BALL.radius + 0.01), z: b.z }, true);

    this.lastTouch = { team: s.team, inCircle: inCircle(s.team, b.x, b.z) };
    if (this.possessor === s.id) this.setPossessor(-1);
    p.noTrapUntil = this.tick + 18;
    s.sinceStrike = 0;
    this.events.push({ type: 'strike', player: s.id, kind: eventKind, speed: Math.hypot(speed, vy), target });
  }

  private updatePossession(): void {
    const b = this.ball.translation();
    const v = this.ball.linvel();

    if (this.possessor >= 0) {
      const p = this.players[this.possessor];
      const sp = this.stickPoint(p);
      const ex = sp.x - b.x;
      const ez = sp.z - b.z;
      if (b.y > 0.45 || Math.hypot(ex, ez) > TUNING.loseDistance) {
        p.noTrapUntil = this.tick + 12;
        this.setPossessor(-1);
      } else {
        // The stick steers the ball towards the dribble point.
        let cx = ex * TUNING.controlSpring;
        let cz = ez * TUNING.controlSpring;
        const c = Math.hypot(cx, cz);
        if (c > TUNING.controlMaxCorrection) {
          cx *= TUNING.controlMaxCorrection / c;
          cz *= TUNING.controlMaxCorrection / c;
        }
        const nvx = p.state.vx + cx;
        const nvz = p.state.vz + cz;
        this.ball.setLinvel({ x: nvx, y: Math.min(v.y, 0), z: nvz }, true);
        this.lastTouch = { team: p.state.team, inCircle: inCircle(p.state.team, b.x, b.z) };
        return;
      }
    }

    // Loose ball: the closest eligible stick traps it.
    if (b.y > 0.35) return;
    let best = -1;
    let bestD = TUNING.controlRadius;
    for (const p of this.players) {
      if (!this.possessTeams.has(p.state.team) || this.tick < p.noTrapUntil) continue;
      const rel = Math.hypot(v.x - p.state.vx, v.z - p.state.vz);
      if (rel > TUNING.trapSpeed) continue;
      const sp = this.stickPoint(p);
      // Near the stick, or arriving at the body (the player gathers it).
      const dStick = Math.hypot(b.x - sp.x, b.z - sp.z);
      const dBody = Math.max(0, Math.hypot(b.x - p.state.x, b.z - p.state.z) - PLAYER.radius - 0.2);
      const d = Math.min(dStick, dBody);
      if (d < bestD) {
        bestD = d;
        best = p.state.id;
      }
    }
    if (best >= 0) {
      const p = this.players[best];
      // Receive on whichever side the ball arrives.
      const { rx, rz } = this.facingVec(p.state);
      p.state.ballSide = (b.x - p.state.x) * rx + (b.z - p.state.z) * rz >= 0 ? 1 : -1;
      this.setPossessor(best);
    }
  }

  /** Rolling resistance on the turf: a small constant slow-down on top of linear damping. */
  private applyTurfDrag(): void {
    const b = this.ball.translation();
    if (b.y > BALL.radius + 0.02 || this.possessor >= 0) return;
    const v = this.ball.linvel();
    const sp = Math.hypot(v.x, v.z);
    if (sp < 1e-4) return;
    const nsp = Math.max(0, sp - TUNING.rollResistance * DT);
    this.ball.setLinvel({ x: (v.x * nsp) / sp, y: v.y, z: (v.z * nsp) / sp }, true);
  }

  private drainCollisions(preSpeed: number, preVy: number): void {
    const ballHandle = this.ballCollider.handle;
    this.eventQueue.drainCollisionEvents((h1, h2, started) => {
      if (!started) return;
      const other = h1 === ballHandle ? h2 : h2 === ballHandle ? h1 : -1;
      if (other < 0) return;
      const surface = this.surfaces.get(other);
      if (surface && preSpeed > 1.5) this.events.push({ type: 'bounce', surface, speed: preSpeed });
    });
    // Bounces on the turf (raised balls landing).
    const vy = this.ball.linvel().y;
    if (preVy < -2 && vy > preVy + 1.5) this.events.push({ type: 'bounce', surface: 'ground', speed: -preVy });
  }

  private checkBallOut(): void {
    const b = this.ball.translation();
    const r = BALL.radius;
    const overBackline = Math.abs(b.x) > HALF_LENGTH + r;
    const overSideline = Math.abs(b.z) > HALF_WIDTH + r;
    if (!overBackline && !overSideline) return;

    if (overBackline && Math.abs(b.z) < PITCH.goalWidth / 2 && b.y < PITCH.goalHeight) {
      const team: TeamId = b.x > 0 ? 0 : 1;
      const t = this.lastTouch;
      if (t && t.team === team && t.inCircle) {
        this.score[team]++;
        this.events.push({ type: 'goal', team });
        this.enterPhase('goal', 3, { x: 0, z: 0, resetPlayers: true });
      } else {
        const reason = !t || t.team !== team ? 'Last touched by the defence' : 'Shot from outside the circle';
        this.events.push({ type: 'noGoal', team, reason });
        this.enterPhase('noGoal', 2.2, { x: Math.sign(b.x) * (HALF_LENGTH - 14.63), z: clamp(b.z, -10, 10), resetPlayers: false });
      }
      return;
    }

    this.events.push({ type: 'out' });
    const x = overBackline ? Math.sign(b.x) * (HALF_LENGTH - 14.63) : clamp(b.x, -HALF_LENGTH + 1, HALF_LENGTH - 1);
    const z = overSideline ? Math.sign(b.z) * (HALF_WIDTH - 0.5) : clamp(b.z, -HALF_WIDTH + 1, HALF_WIDTH - 1);
    this.enterPhase('out', 1.2, { x, z, resetPlayers: false });
  }

  private enterPhase(phase: MatchPhase, seconds: number, restart: { x: number; z: number; resetPlayers: boolean }): void {
    this.phase = phase;
    this.phaseTimer = seconds;
    this.restartAt = restart;
    this.setPossessor(-1);
  }

  private updatePhaseTimer(): void {
    this.phaseTimer -= DT;
    if (this.phaseTimer > 0) return;
    if (this.restartAt.resetPlayers) {
      for (const p of this.players) {
        Object.assign(p.state, { x: p.home.x, z: p.home.z, vx: 0, vz: 0, facing: p.home.facing, ballSide: 1 });
        p.body.setTranslation({ x: p.home.x, y: PLAYER.height / 2, z: p.home.z }, true);
      }
    }
    this.resetBall(this.restartAt.x, this.restartAt.z);
    this.lastTouch = null;
    this.phase = 'play';
    this.events.push({ type: 'restart' });
  }

  /** Put a player somewhere (set pieces, tests). */
  placePlayer(id: number, x: number, z: number, facing = this.players[id].state.facing): void {
    const p = this.players[id];
    Object.assign(p.state, { x, z, vx: 0, vz: 0, facing });
    p.body.setTranslation({ x, y: PLAYER.height / 2, z }, true);
  }

  /** Place the ball (e.g. for a restart). */
  resetBall(x = 0, z = 0): void {
    this.setPossessor(-1);
    this.ball.setTranslation({ x, y: BALL.radius, z }, true);
    this.ball.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.ball.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  /** Events since the last call (strikes, bounces, goals...). */
  drainEvents(): SimEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  snapshot(): SimSnapshot {
    const t = this.ball.translation();
    const v = this.ball.linvel();
    return {
      tick: this.tick,
      players: this.players.map((p) => ({ ...p.state })),
      ball: { x: t.x, y: t.y, z: t.z, vx: v.x, vy: v.y, vz: v.z },
      possessor: this.possessor,
      score: [this.score[0], this.score[1]],
      phase: this.phase,
    };
  }

  /** Free the physics world (Rapier objects live in WASM memory). */
  dispose(): void {
    this.eventQueue.free();
    this.world.free();
  }
}
