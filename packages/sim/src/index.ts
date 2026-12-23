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
  type BallState,
  type ChargeKind,
  type MatchPhase,
  type PlayerCommand,
  type PlayerState,
  type RestartKind,
  type SetPiece,
  type Shootout,
  type SimEvent,
  type SimSnapshot,
  type TeamId,
} from '@dragflick/shared';
import { TUNING } from './tuning';

export { TUNING, DEFAULT_TUNING, type Tuning } from './tuning';
export { TeamAI, type Difficulty } from './ai';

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

export interface Player {
  state: PlayerState;
  home: { x: number; z: number; facing: number };
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  prev: PlayerCommand;
  /** No trapping before this tick (just struck or lost the ball). */
  noTrapUntil: number;
  dragCooldown: number;
  /** No tackling before this tick. */
  tackleUntil: number;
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
  /** Real seconds per quarter. Default 180 (shown as a scaled 15:00 clock). */
  quarterSeconds?: number;
  /** Settle a drawn match with a shootout. Default no. */
  shootouts?: boolean;
}

/** Distance opponents must give at a free hit. */
export const FIVE_METRES = 5;
/** Which team pushes back to start each quarter (they swap at half-time). */
const QUARTER_PUSHBACK: TeamId[] = [0, 1, 1, 0];
const DEAD_BALL_SECONDS = { noGoal: 2.2, out: 1.4, foul: 1.9, break: 3.5 };
/** Seconds each attacker gets in a shootout. */
const SHOOTOUT_SECONDS = 8;
const SHOOTOUT_ROUNDS = 5;
/** Shirt order for shootout attempts and strokes (index within the team). */
const PENALTY_ORDER = [9, 8, 10, 7, 6, 5, 3, 2, 4, 1];
/** Set pieces where everybody stands still until the ball is played. */
const isFixed = (k: RestartKind) => k === 'shortCorner' || k === 'stroke' || k === 'shootout';
/** Attackers choose the side; take it from the far side of their own camera, clear of the touch buttons. */
const cornerZ = (t: TeamId) => (t === 0 ? -1 : 1) * (PITCH.goalWidth / 2 + 10);
const other = (t: TeamId): TeamId => (t === 0 ? 1 : 0);
/** A team that can't control the ball yet (no AI until phase 3) takes its set pieces automatically. */
const AUTO_TAKE_SECONDS = 1.1;

type Surface = Extract<SimEvent, { type: 'bounce' }>['surface'];

/**
 * Move a player by one tick: running, stamina and turning. Separate from the rest so online
 * guests can run it for their own player without waiting for the host.
 */
export function locomote(s: PlayerState, cmd: PlayerCommand, carrying: boolean, frozen: boolean): void {
  // Movement: accelerate towards the desired velocity, capped by jog or sprint speed.
  let mx = cmd.moveX;
  let mz = cmd.moveZ;
  const mag = Math.hypot(mx, mz);
  if (mag > 1) {
    mx /= mag;
    mz /= mag;
  }
  // Sprinting costs stamina; a tired player can barely sprint.
  const moving = Math.hypot(cmd.moveX, cmd.moveZ) > 0.3;
  const sprinting = cmd.sprint && moving && !frozen;
  if (sprinting) s.stamina = Math.max(0, s.stamina - TUNING.staminaDrain * DT);
  else s.stamina = Math.min(1, s.stamina + TUNING.staminaRegen * DT * (moving ? 1 : 1.6));
  const fresh = clamp(s.stamina / 0.3, 0, 1);
  let maxSpeed = sprinting ? PLAYER.jogSpeed + (PLAYER.sprintSpeed - PLAYER.jogSpeed) * (0.25 + 0.75 * fresh) : PLAYER.jogSpeed;
  if (carrying) maxSpeed *= TUNING.dribbleSpeed;
  if (s.chargeKind) maxSpeed *= 0.6; // set your feet to strike
  const tvx = frozen ? 0 : mx * maxSpeed;
  const tvz = frozen ? 0 : mz * maxSpeed;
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
  if (frozen) targetFacing = null;
  else if (speed > 0.4) targetFacing = Math.atan2(-s.vz, s.vx);
  else if (mag > 0.3) targetFacing = Math.atan2(-mz, mx);
  if (targetFacing !== null) {
    const diff = Math.atan2(Math.sin(targetFacing - s.facing), Math.cos(targetFacing - s.facing));
    const turn = (carrying ? TUNING.dribbleTurnRate : TUNING.turnRate) * DT;
    s.facing += clamp(diff, -turn, turn);
  }
}

export class Sim {
  tick = 0;
  readonly players: Player[] = [];
  possessor = -1;
  /** Intended receiver of the pass in flight, or -1. */
  passTarget = -1;
  score: [number, number] = [0, 0];
  phase: MatchPhase = 'play';
  quarter = 1;
  clock: number;
  quarterSeconds: number;
  setPiece: SetPiece | null = null;
  /** A short corner being played: has the ball left the circle, and shots so far. */
  corner: { team: TeamId; out: boolean; shots: number; age: number } | null = null;
  /** A penalty stroke in flight. */
  stroke: { team: TeamId; age: number } | null = null;
  shootout: Shootout | null = null;
  /** Seconds of celebration after a goal (longer online, so everyone can watch the replay). */
  goalSeconds = 4.2;
  /** Who scored the goal being celebrated (-1: nobody, or an own goal). */
  scorer = -1;
  /** Play a shootout if the match ends level. */
  shootouts: boolean;

  /** A foul the umpire is holding back while the fouled team keeps the ball. */
  private advantage: { until: number; team: TeamId; whistle: () => void } | null = null;
  private lastStrike: { player: number; team: TeamId; kind: string; x: number; z: number; tick: number } | null = null;
  /** The match ends when the current dead-ball phase does (shootout decided). */
  private finishing = false;
  private phaseTimer = 0;
  /** Restart to set up when the current dead-ball phase ends. */
  private next: { kind: RestartKind; team: TeamId; x: number; z: number } | null = null;
  private setPieceTime = 0;
  private setPieceTaken = false;
  private lastTouch: { team: TeamId; inCircle: boolean } | null = null;
  /** Attacking team that has touched the ball inside the circle it attacks, since the ball entered it. */
  private circleTouch: TeamId | null = null;
  private readonly perTeam: number;
  /** Tick the current carrier got the ball (a new carrier gets a moment before they can be tackled). */
  private possessedAt = 0;
  private readonly playerByCollider = new Map<number, number>();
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
    this.quarterSeconds = opts.quarterSeconds ?? 180;
    this.shootouts = opts.shootouts ?? false;
    this.clock = this.quarterSeconds;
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
    this.perTeam = perTeam;
    let id = 0;
    for (const team of [0, 1] as TeamId[]) {
      for (let i = 0; i < perTeam; i++) {
        const [fx, fz] = FORMATION[i];
        const sign = team === 0 ? 1 : -1;
        this.players.push(this.makePlayer(id++, team, fx * HALF_LENGTH * sign, fz * HALF_WIDTH * sign, team === 0 ? 0 : Math.PI));
      }
    }
    this.beginSetPiece({ kind: 'pushBack', team: 0, x: 0, z: 0 });
  }

  /** Start a fresh match: 0-0, first quarter, push-back. */
  resetMatch(quarterSeconds = this.quarterSeconds): void {
    this.quarterSeconds = quarterSeconds;
    this.score = [0, 0];
    this.quarter = 1;
    for (const p of this.players) Object.assign(p.state, { stamina: 1, card: 0, off: 0 });
    this.shootout = null;
    this.finishing = false;
    this.next = null;
    this.clock = this.quarterSeconds;
    this.beginSetPiece({ kind: 'pushBack', team: QUARTER_PUSHBACK[0], x: 0, z: 0 });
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
    this.playerByCollider.set(collider.handle, id);
    return {
      state: { id, team, x, z, vx: 0, vz: 0, facing, charge: 0, chargeKind: null, ballSide: 1, sinceStrike: 99, stamina: 1, card: 0, off: 0 },
      home: { x, z, facing },
      body,
      collider,
      prev: emptyCommand(),
      noTrapUntil: 0,
      dragCooldown: 0,
      tackleUntil: 0,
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
    this.passTarget = -1;
    this.possessedAt = this.tick;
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
      if (o === p || o.state.team !== p.state.team || o.state.off > 0) continue;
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

  /** Outfield player of `team` nearest the ball (for "switch player"). */
  nearestToBall(team: TeamId, exclude = -1): number {
    const b = this.ball.translation();
    let best = -1;
    let bestD = Infinity;
    for (const p of this.players) {
      if (p.state.team !== team || p.state.id === exclude || p.state.off > 0 || this.isKeeper(p.state.id)) continue;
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
    const live = this.phase === 'play' || this.phase === 'setPiece';

    for (const p of this.players) {
      const cmd = commands.get(p.state.id) ?? emptyCommand();
      this.stepPlayer(p, cmd, live);
      p.prev = { ...cmd };
    }
    this.separatePlayers();

    if (this.phase === 'setPiece') this.updateSetPiece();
    if (live) {
      this.updatePossession();
      this.keeperSaves();
      this.updateRules();
    }

    this.applyTurfDrag();

    const preV = this.ball.linvel();
    const preSpeed = Math.hypot(preV.x, preV.y, preV.z);
    this.world.step(this.eventQueue);
    this.drainCollisions(preSpeed, preV.y);

    // A whistle during the tick (foul) already stopped play.
    if (this.phase === 'play' || this.phase === 'setPiece') {
      this.checkBallOut();
      this.updateCircleTouch();
    } else if (!live && this.phase !== 'fullTime') {
      this.updatePhaseTimer();
    }
    if (this.phase === 'play') this.updateClock();

    this.tick++;
  }

  private stepPlayer(p: Player, cmd: PlayerCommand, live: boolean): void {
    const s = p.state;
    const carrying = this.possessor === s.id;
    s.sinceStrike += DT;
    if (s.off > 0) {
      this.serveSuspension(p);
      return;
    }
    const frozen = this.isFrozen(s.id);

    locomote(s, cmd, carrying, frozen);
    const mag = Math.hypot(cmd.moveX, cmd.moveZ);
    const mx = cmd.moveX / Math.max(1, mag);
    const mz = cmd.moveZ / Math.max(1, mag);

    p.body.setNextKinematicTranslation({ x: s.x, y: PLAYER.height / 2, z: s.z });

    if (p.dragCooldown > 0) p.dragCooldown -= DT;
    if (!live) {
      s.charge = 0;
      s.chargeKind = null;
      p.pending = null;
      return;
    }

    // Standing still at a corner or stroke: only the taker may play the ball.
    const fixedTaker = this.setPiece !== null && isFixed(this.setPiece.kind) && this.setPiece.taker === s.id;
    if (frozen && !(fixedTaker && this.setPiece!.kind !== 'shootout')) {
      s.charge = 0;
      s.chargeKind = null;
      p.pending = null;
      return;
    }

    // Skill (tap): drag the ball across to the other side of the stick.
    if (cmd.skill && !p.prev.skill && carrying && !frozen && p.dragCooldown <= 0) {
      s.ballSide = s.ballSide === 1 ? -1 : 1;
      p.dragCooldown = 0.15;
      this.events.push({ type: 'drag', player: s.id });
    }

    // Knock-on: push the ball into space ahead and chase it.
    if (cmd.knock && !p.prev.knock && carrying && !frozen) {
      const aim = this.aimOf(s, mx, mz, mag);
      const b = this.ball.translation();
      const sp = TUNING.knockSpeed + Math.max(0, s.vx * aim.x + s.vz * aim.z);
      this.setPossessor(-1);
      this.ball.setLinvel({ x: aim.x * sp, y: 0, z: aim.z * sp }, true);
      this.touch(s.team, b.x, b.z);
      if (this.phase === 'setPiece') this.setPieceTaken = true;
      p.noTrapUntil = this.tick + 12;
      // Burst after it.
      const burst = Math.max(Math.hypot(s.vx, s.vz), PLAYER.jogSpeed);
      s.vx = aim.x * burst;
      s.vz = aim.z * burst;
      this.events.push({ type: 'knock', player: s.id });
      return;
    }

    // Pass without the ball, next to an opponent's ball: tackle.
    if (cmd.pass && !p.prev.pass && !carrying && this.tryTackle(p)) {
      p.prev = { ...cmd };
      return;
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
    // Corners are pushed in and strokes are flicked, whichever button you use.
    const injecting = this.setPiece?.kind === 'shortCorner';
    if (injecting) kind = 'pass';
    const penalty = this.setPiece?.kind === 'stroke';
    const flick = penalty || (kind === 'lift' && charge >= 0.25 && inCircle(s.team, b.x, b.z));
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

    if (flick) {
      eventKind = 'flick';
      ({ dirX, dirZ, speed, vy } = this.flick(s, b, charge, aimZ));
    } else if (kind === 'pass') {
      target = this.findPassTarget(p, aimX, aimZ, 3, 50);
      if (charge < 0.3) {
        eventKind = 'push';
        if (target >= 0) {
          const t = this.players[target].state;
          const d = Math.hypot(t.x - b.x, t.z - b.z);
          speed = clamp(TUNING.pushArrival + d * TUNING.pushPerMetre, TUNING.pushMin, TUNING.pushMax);
          if (injecting) speed = Math.min(speed * 1.2, TUNING.trapSpeed);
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

    if (this.shootout) target = -1; // nobody to pass to
    this.ball.setLinvel({ x: dirX * speed, y: vy, z: dirZ * speed }, true);
    this.ball.setAngvel({ x: 0, y: 0, z: 0 }, true);
    // Lift the ball a touch so a raised strike doesn't scrape the turf on the first tick.
    if (vy > 0) this.ball.setTranslation({ x: b.x, y: Math.max(b.y, BALL.radius + 0.01), z: b.z }, true);

    this.touch(s.team, b.x, b.z);
    if (this.phase === 'setPiece') this.setPieceTaken = true;
    if (this.possessor === s.id) this.setPossessor(-1);
    p.noTrapUntil = this.tick + 18;
    s.sinceStrike = 0;
    this.passTarget = target;
    this.lastStrike = { player: s.id, team: s.team, kind: eventKind, x: b.x, z: b.z, tick: this.tick };
    if (this.corner && this.corner.team === s.team && (eventKind === 'shot' || eventKind === 'flick')) this.corner.shots++;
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
        this.touch(p.state.team, b.x, b.z);
        return;
      }
    }

    // Loose ball: the closest eligible stick traps it.
    if (b.y > 0.35) return;
    let best = -1;
    let bestD = TUNING.controlRadius;
    for (const p of this.players) {
      if (!this.possessTeams.has(p.state.team) || this.tick < p.noTrapUntil) continue;
      if (p.state.off > 0 || (!this.setPiece && this.isFrozen(p.state.id))) continue;
      if (this.setPiece && p.state.team !== this.setPiece.team) continue;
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
    if (best >= 0 && this.lastTouch && this.players[best].state.team !== this.lastTouch.team) {
      // Cutting out an opponent's pass: a quick ball past the stick can beat you.
      const p = this.players[best];
      const rel = Math.hypot(v.x - p.state.vx, v.z - p.state.vz);
      if (rel > TUNING.interceptEasySpeed) {
        const chance = clamp(1 - (rel - TUNING.interceptEasySpeed) / 10, 0.2, 1) * (bestD < 0.35 ? 1 : 0.65);
        if (this.rng() >= chance) {
          p.noTrapUntil = this.tick + 10; // it's past them
          best = -1;
        }
      }
    }
    if (best >= 0) {
      const p = this.players[best];
      // Receive on whichever side the ball arrives.
      const { rx, rz } = this.facingVec(p.state);
      p.state.ballSide = (b.x - p.state.x) * rx + (b.z - p.state.z) * rz >= 0 ? 1 : -1;
      this.setPossessor(best);
      this.touch(p.state.team, b.x, b.z);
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
      const pid = this.playerByCollider.get(other);
      if (pid !== undefined) {
        const b = this.ball.translation();
        this.checkFeet(this.players[pid], preSpeed, b);
        this.touch(this.players[pid].state.team, b.x, b.z);
      }
    });
    // Bounces on the turf (raised balls landing).
    const vy = this.ball.linvel().y;
    if (preVy < -2 && vy > preVy + 1.5) this.events.push({ type: 'bounce', surface: 'ground', speed: -preVy });
  }

  /** Is a tackle possible right now (opponent carrying, ball near my stick, not on cooldown)? */
  canTackle(p: Player): boolean {
    if (this.possessor < 0 || this.tick < p.tackleUntil) return false;
    if (this.tick - this.possessedAt < TUNING.tackleGrace * 60) return false;
    if (p.state.off > 0 || this.phase !== 'play') return false;
    const carrier = this.players[this.possessor];
    if (carrier.state.team === p.state.team) return false;
    const b = this.ball.translation();
    const sp = this.stickPoint(p);
    return Math.hypot(b.x - sp.x, b.z - sp.z) <= TUNING.tackleReach;
  }

  private tryTackle(p: Player): boolean {
    if (!this.canTackle(p)) return false;
    const carrier = this.players[this.possessor];
    const b = this.ball.translation();
    const sp = this.stickPoint(p);
    const d = Math.hypot(b.x - sp.x, b.z - sp.z);
    // Front-on tackles work best; from behind they rarely do.
    const { fx, fz } = this.facingVec(carrier.state);
    const ox = p.state.x - carrier.state.x;
    const oz = p.state.z - carrier.state.z;
    const om = Math.hypot(ox, oz) || 1;
    const front = (ox * fx + oz * fz) / om;
    const chance = clamp(TUNING.tackleChance + 0.2 * front - 0.35 * (d / TUNING.tackleReach) + 0.15, 0.08, 0.92);
    p.tackleUntil = this.tick + Math.round(TUNING.tackleCooldown * 60);
    const won = this.rng() < chance;
    this.events.push({ type: 'tackle', player: p.state.id, won });
    if (won) {
      carrier.noTrapUntil = this.tick + 30;
      const { rx, rz } = this.facingVec(p.state);
      p.state.ballSide = (b.x - p.state.x) * rx + (b.z - p.state.z) * rz >= 0 ? 1 : -1;
      this.setPossessor(p.state.id);
      this.touch(p.state.team, b.x, b.z);
    } else if (!this.shootout) {
      const behind = front < -0.3;
      const foul = behind ? TUNING.foulBehind : front > 0.3 ? TUNING.foulFront : TUNING.foulSide;
      if (this.rng() < foul) {
        const card = behind && this.rng() < TUNING.cardChance;
        this.callFoul(p, behind ? 'Tackle from behind' : 'Stick tackle', b.x, b.z, { behind, card, advantage: true });
      }
    }
    return true;
  }

  /** Players don't walk through each other. */
  private separatePlayers(): void {
    const minD = PLAYER.radius * 2 + 0.05;
    const n = this.players.length;
    for (let i = 0; i < n; i++) {
      const a = this.players[i].state;
      if (a.off > 0) continue;
      for (let j = i + 1; j < n; j++) {
        const c = this.players[j].state;
        if (c.off > 0) continue;
        const dx = c.x - a.x;
        const dz = c.z - a.z;
        const d2 = dx * dx + dz * dz;
        if (d2 >= minD * minD) continue;
        const d = Math.sqrt(d2) || 1e-3;
        const push = (minD - d) / 2;
        const ux = d2 > 1e-8 ? dx / d : 1;
        const uz = d2 > 1e-8 ? dz / d : 0;
        a.x -= ux * push;
        a.z -= uz * push;
        c.x += ux * push;
        c.z += uz * push;
      }
    }
    for (const p of this.players) p.body.setNextKinematicTranslation({ x: p.state.x, y: PLAYER.height / 2, z: p.state.z });
  }

  /** Is this player a goalkeeper? (The first player of each team.) */
  isKeeper(id: number): boolean {
    return this.perTeam > 1 && id % this.perTeam === 0;
  }

  /** Seconds since the current set piece was set up. */
  get setPieceAge(): number {
    return this.setPieceTime;
  }

  /** Keepers reach further than their body: block, kick or glove away shots near them. */
  private keeperSaves(): void {
    if (this.possessor >= 0) return;
    const b = this.ball.translation();
    const v = this.ball.linvel();
    const speed = Math.hypot(v.x, v.y, v.z);
    if (speed < 8 || b.y > 1.8) return;
    for (const p of this.players) {
      if (!this.isKeeper(p.state.id) || this.tick < p.noTrapUntil) continue;
      if (this.isFrozen(p.state.id)) continue;
      const own = -attackDir(p.state.team); // direction of the goal they guard
      if (v.x * own < 3) continue;
      const d = Math.hypot(b.x - p.state.x, b.z - p.state.z);
      if (d > 1.2) continue;
      // One chance per shot.
      p.noTrapUntil = this.tick + 20;
      const chance = clamp(1.05 - d * 0.55 - (b.y > 1 ? 0.2 : 0) - Math.max(0, speed - 30) * 0.01, 0.25, 0.95);
      if (this.rng() >= chance) continue;
      const side = this.rng() < 0.5 ? -1 : 1;
      this.ball.setLinvel({ x: -v.x * 0.3, y: Math.min(3, speed * 0.08), z: v.z * 0.35 + side * (2 + this.rng() * 4) }, true);
      this.touch(p.state.team, b.x, b.z);
      this.events.push({ type: 'save', player: p.state.id, speed });
      return;
    }
  }

  /** Ball position and velocity. */
  ballState(): BallState {
    const t = this.ball.translation();
    const v = this.ball.linvel();
    return { x: t.x, y: t.y, z: t.z, vx: v.x, vy: v.y, vz: v.z };
  }

  /** Team of the last player to touch the ball, or null. */
  get lastTouchTeam(): TeamId | null {
    return this.lastTouch?.team ?? null;
  }

  /** Record a touch for out-of-play and goal rules. */
  private touch(team: TeamId, x: number, z: number): void {
    const inC = inCircle(team, x, z);
    this.lastTouch = { team, inCircle: inC };
    if (inC) this.circleTouch = team;
  }

  /** A goal needs an attacker's touch inside the circle, and the ball not to leave it since. */
  private updateCircleTouch(): void {
    if (this.circleTouch === null) return;
    const b = this.ball.translation();
    if (Math.abs(b.x) <= HALF_LENGTH && !inCircle(this.circleTouch, b.x, b.z)) this.circleTouch = null;
  }

  private checkBallOut(): void {
    const b = this.ball.translation();
    const r = BALL.radius;
    const overBackline = Math.abs(b.x) > HALF_LENGTH + r;
    const overSideline = Math.abs(b.z) > HALF_WIDTH + r;
    if (!overBackline && !overSideline) return;
    const t = this.lastTouch;

    if (overBackline) {
      const attacking: TeamId = b.x > 0 ? 0 : 1;
      const defending: TeamId = attacking === 0 ? 1 : 0;
      const sx = Math.sign(b.x);
      const sixteen = { kind: 'sixteen' as const, team: defending, x: sx * (HALF_LENGTH - 14.63), z: clamp(b.z, -HALF_WIDTH + 1, HALF_WIDTH - 1) };
      const longCorner = { kind: 'longCorner' as const, team: attacking, x: sx * (HALF_LENGTH - PITCH.line23), z: clamp(b.z, -HALF_WIDTH + 0.25, HALF_WIDTH - 0.25) };
      const offDefender = t !== null && t.team === defending;

      if (Math.abs(b.z) < PITCH.goalWidth / 2 && b.y < PITCH.goalHeight) {
        const noCorner = this.cornerNoGoal(attacking, b.y);
        if (this.shootout) {
          this.endAttempt(this.circleTouch === attacking, 'Not touched in the circle');
        } else if (noCorner) {
          this.events.push({ type: 'noGoal', team: attacking, reason: noCorner, award: sixteen.kind, awardTeam: defending });
          this.deadBall('noGoal', sixteen);
        } else if (this.circleTouch === attacking) {
          this.score[attacking]++;
          this.scorer = this.lastStrike?.team === attacking ? this.lastStrike.player : -1;
          this.events.push({ type: 'goal', team: attacking });
          this.deadBall('goal', { kind: 'pushBack', team: defending, x: 0, z: 0 });
        } else {
          const award = offDefender ? longCorner : sixteen;
          const reason = offDefender ? 'Off a defender: long corner' : 'Not touched in the circle';
          this.events.push({ type: 'noGoal', team: attacking, reason, award: award.kind, awardTeam: award.team });
          this.deadBall('noGoal', award);
        }
        return;
      }
      if (this.shootout) return this.endAttempt(false, 'Off target');
      if (this.stroke) return this.strokeMissed();
      const award = offDefender ? longCorner : sixteen;
      this.events.push({ type: 'out', award: award.kind, awardTeam: award.team });
      this.deadBall('out', award);
      return;
    }

    if (this.shootout) return this.endAttempt(false, 'Out of play');
    // Sideline: free hit to the other team, on the line where it went out.
    const team: TeamId = t ? (t.team === 0 ? 1 : 0) : 0;
    const award = { kind: 'freeHit' as const, team, x: clamp(b.x, -HALF_LENGTH + 0.5, HALF_LENGTH - 0.5), z: Math.sign(b.z) * (HALF_WIDTH - 0.25) };
    this.events.push({ type: 'out', award: award.kind, awardTeam: award.team });
    this.deadBall('out', award);
  }

  private updateClock(): void {
    // Corners, strokes and shootouts are always played out.
    if (this.corner || this.stroke || this.shootout) return;
    this.clock -= DT;
    if (this.clock > 0) return;
    this.clock = 0;
    this.events.push({ type: 'quarterEnd', quarter: this.quarter });
    if (this.quarter >= 4) {
      if (this.shootouts && this.score[0] === this.score[1]) {
        this.shootout = { team: 0, goals: [0, 0], taken: [0, 0], time: SHOOTOUT_SECONDS };
        this.deadBall('break', this.attemptSpot(0));
      } else this.finish();
      return;
    }
    this.deadBall('break', { kind: 'pushBack', team: QUARTER_PUSHBACK[this.quarter], x: 0, z: 0 });
  }

  private finish(): void {
    this.phase = 'fullTime';
    this.setPossessor(-1);
    this.events.push({
      type: 'fullTime',
      score: [this.score[0], this.score[1]],
      shootout: this.shootout ? [this.shootout.goals[0], this.shootout.goals[1]] : null,
    });
  }

  private deadBall(phase: 'goal' | 'noGoal' | 'out' | 'foul' | 'break', next: NonNullable<Sim['next']>): void {
    this.phase = phase;
    this.phaseTimer = phase !== 'goal' ? DEAD_BALL_SECONDS[phase] : this.shootout ? Math.min(3, this.goalSeconds) : this.goalSeconds;
    this.next = next;
    this.setPiece = null;
    this.corner = null;
    this.stroke = null;
    this.advantage = null;
    this.setPossessor(-1);
  }

  private updatePhaseTimer(): void {
    this.phaseTimer -= DT;
    if (this.phaseTimer > 0 || !this.next) return;
    if (this.finishing) {
      this.finishing = false;
      this.next = null;
      this.finish();
      return;
    }
    if (this.phase === 'break' && !this.shootout) {
      this.quarter++;
      this.clock = this.quarterSeconds;
      for (const p of this.players) p.state.stamina = Math.min(1, p.state.stamina + 0.4);
    }
    this.beginSetPiece(this.next);
    this.next = null;
  }

  /** Place the ball, line everyone up and hand the ball to the taker. */
  private beginSetPiece(r: { kind: RestartKind; team: TeamId; x: number; z: number }): void {
    const dir = attackDir(r.team);
    let facing = dir === 1 ? 0 : Math.PI;
    let taker: number;
    if (r.kind === 'pushBack') {
      for (const p of this.players) if (p.state.off <= 0) this.placePlayer(p.state.id, p.home.x, p.home.z, p.home.facing);
      taker = r.team * this.perTeam + Math.min(9, this.perTeam - 1);
      if (this.players[taker].state.off > 0) taker = this.nearestOutfield(r.team, 0, 0);
    } else if (isFixed(r.kind)) {
      ({ taker, facing } = this.layOut(r.kind, r.team, r.x, r.z));
    } else {
      taker = this.nearestOutfield(r.team, r.x, r.z);
    }
    // Stand so the stick is right on the ball (forehand side).
    const fx = Math.cos(facing);
    const fz = -Math.sin(facing);
    const tx = r.x - fx * TUNING.dribbleDistance + fz * TUNING.dribbleSide;
    const tz = r.z - fz * TUNING.dribbleDistance - fx * TUNING.dribbleSide;
    this.placePlayer(taker, tx, tz, facing);
    this.players[taker].state.ballSide = 1;
    for (const p of this.players) {
      p.pending = null;
      p.state.charge = 0;
      p.state.chargeKind = null;
    }

    this.resetBall(r.x, r.z);
    this.lastTouch = null;
    this.circleTouch = null;
    this.scorer = -1;
    this.lastStrike = null;
    this.advantage = null;
    this.stroke = null;
    this.corner = r.kind === 'shortCorner' ? { team: r.team, out: false, shots: 0, age: 0 } : null;
    if (this.shootout) this.shootout.time = SHOOTOUT_SECONDS;
    this.setPiece = { kind: r.kind, team: r.team, x: r.x, z: r.z, taker };
    this.setPieceTime = 0;
    this.setPieceTaken = false;
    this.phase = 'setPiece';
    this.enforceDistance();
    this.setPossessor(taker);
    this.events.push({ type: 'setPiece', kind: r.kind, team: r.team, taker });
  }

  private nearestOutfield(team: TeamId, x: number, z: number): number {
    let best = team * this.perTeam;
    let bestD = Infinity;
    for (const p of this.players) {
      if (p.state.team !== team) continue;
      if (this.perTeam > 1 && p.state.id === team * this.perTeam) continue; // not the keeper
      if (p.state.off > 0) continue;
      const d = Math.hypot(p.state.x - x, p.state.z - z);
      if (d < bestD) {
        bestD = d;
        best = p.state.id;
      }
    }
    return best;
  }

  /** Opponents give 5 m; at a push-back everyone also stays in their own half. */
  private enforceDistance(): void {
    const sp = this.setPiece;
    if (!sp || isFixed(sp.kind)) return;
    for (const p of this.players) {
      const s = p.state;
      if (s.id === sp.taker || s.off > 0) continue;
      if (sp.kind === 'pushBack') {
        const own = -attackDir(s.team);
        if (s.x * own < 0) this.placePlayer(s.id, 0, s.z);
      }
      if (s.team === sp.team) continue;
      const dx = s.x - sp.x;
      const dz = s.z - sp.z;
      const d = Math.hypot(dx, dz);
      if (d >= FIVE_METRES) continue;
      const ux = d > 1e-3 ? dx / d : -attackDir(sp.team);
      const uz = d > 1e-3 ? dz / d : 0;
      const limX = HALF_LENGTH + PITCH.runoffEnds - PLAYER.radius;
      const limZ = HALF_WIDTH + PITCH.runoffSides - PLAYER.radius;
      Object.assign(s, {
        x: clamp(sp.x + ux * FIVE_METRES, -limX, limX),
        z: clamp(sp.z + uz * FIVE_METRES, -limZ, limZ),
      });
      p.body.setTranslation({ x: s.x, y: PLAYER.height / 2, z: s.z }, true);
    }
  }

  /** While waiting for the taker: keep opponents back, and go live once the ball is played. */
  private updateSetPiece(): void {
    const sp = this.setPiece!;
    this.setPieceTime += DT;
    const b = this.ball.translation();
    const moved = Math.hypot(b.x - sp.x, b.z - sp.z) > 1;
    // A shootout attempt starts on the whistle, not when the ball moves.
    const started = sp.kind === 'shootout' ? this.setPieceTime > 1.3 : this.setPieceTaken || moved;
    if (started) {
      if (sp.kind === 'stroke') this.stroke = { team: sp.team, age: 0 };
      this.setPiece = null;
      this.phase = 'play';
      this.events.push({ type: 'restart' });
      return;
    }
    this.enforceDistance();
    if (!this.possessTeams.has(sp.team) && this.setPieceTime >= AUTO_TAKE_SECONDS) {
      const p = this.players[sp.taker];
      if (this.possessor !== sp.taker) this.setPossessor(sp.taker);
      const f = p.state.facing;
      this.strike(p, 'pass', sp.kind === 'stroke' ? 0.5 : 0.2, Math.cos(f), -Math.sin(f));
    }
  }

  // ------------------------------------------------------ fouls and penalties

  /** Players who must stand still: before a corner, stroke or one-on-one, and bystanders during the last two. */
  isFrozen(id: number): boolean {
    if (this.setPiece && isFixed(this.setPiece.kind)) return true;
    if (this.phase !== 'play') return false;
    if (this.stroke) return id !== other(this.stroke.team) * this.perTeam;
    if (this.shootout) return id !== this.shootoutTaker && id !== other(this.shootout.team) * this.perTeam;
    return false;
  }
  private shootoutTaker = -1;

  /** Drag flick at goal: the stick picks the side, the charge sets power and height. */
  private flick(s: PlayerState, b: { x: number; y: number; z: number }, charge: number, aimZ: number) {
    const gx = attackDir(s.team) * HALF_LENGTH;
    const err = ((this.rng() * 2 - 1) * TUNING.flickSpread * Math.PI) / 180;
    const tz = Math.abs(aimZ) > 0.25 ? clamp(aimZ * 1.3, -1, 1) * 1.35 : -Math.sign(b.z || 1) * 1.1;
    const a = Math.atan2(tz - b.z, gx - b.x) + err;
    const d = Math.hypot(tz - b.z, gx - b.x);
    const speed = lerp(TUNING.flickMin, TUNING.flickMax, charge);
    // Past ~90% it can sail over the bar.
    const height = lerp(0.3, 1.75, charge) + (this.rng() * 2 - 1) * 0.2 + Math.max(0, charge - 0.88) * 4;
    // Solve the launch speed that arrives at that height, with the ball's air drag.
    const k = TUNING.ballDamping;
    const e = Math.min(0.95, (d * k) / speed);
    const t = k > 1e-3 ? -Math.log(1 - e) / k : d / speed;
    const vy = k > 1e-3 ? ((height - b.y + (G * t) / k) * k) / (1 - Math.exp(-k * t)) - G / k : (height - b.y) / t + (G * t) / 2;
    return { dirX: Math.cos(a), dirZ: Math.sin(a), speed, vy: Math.max(0, vy) };
  }

  /** The umpire's decision: where the foul was and how bad it was set the punishment. */
  private callFoul(
    p: Player,
    reason: string,
    x: number,
    z: number,
    o: { behind?: boolean; card?: boolean; advantage?: boolean; stroke?: boolean } = {},
  ): void {
    if (this.phase !== 'play' || this.advantage || this.stroke || this.shootout) return;
    const fouled = other(p.state.team);
    const dir = attackDir(fouled);
    const toLine = HALF_LENGTH - x * dir;
    const inC = inCircle(fouled, x, z);
    const id = p.state.id;
    let next: NonNullable<Sim['next']>;
    if (o.stroke || (inC && o.behind && toLine < 9)) {
      next = { kind: 'stroke', team: fouled, x: dir * (HALF_LENGTH - PITCH.penaltySpot), z: 0 };
    } else if (inC || (o.behind && o.card && toLine < PITCH.line23)) {
      next = { kind: 'shortCorner', team: fouled, x: dir * (HALF_LENGTH - 0.1), z: cornerZ(fouled) };
    } else {
      // Free hit where it happened, but attackers can't take one within 5 m of the circle.
      let fx = clamp(x, -HALF_LENGTH + 1, HALF_LENGTH - 1);
      let fz = clamp(z, -HALF_WIDTH + 0.5, HALF_WIDTH - 0.5);
      const gz = clamp(fz, -PITCH.goalWidth / 2, PITCH.goalWidth / 2);
      const du = HALF_LENGTH - fx * dir;
      const dist = Math.hypot(du, fz - gz) || 1;
      const min = PITCH.circleRadius + FIVE_METRES;
      if (dist < min) {
        fz = clamp(gz + ((fz - gz) / dist) * min, -HALF_WIDTH + 0.5, HALF_WIDTH - 0.5);
        fx = dir * (HALF_LENGTH - Math.sqrt(Math.max(1, min * min - (fz - gz) ** 2)));
      }
      next = { kind: 'freeHit', team: fouled, x: fx, z: fz };
    }
    const whistle = () => {
      this.events.push({ type: 'foul', player: id, reason, award: next.kind, awardTeam: fouled });
      if (o.card) this.showCard(p);
      this.deadBall('foul', next);
    };
    const stillOurs = this.possessor >= 0 && this.players[this.possessor].state.team === fouled;
    if (o.advantage && !o.card && next.kind === 'freeHit' && stillOurs) {
      this.advantage = { until: this.tick + TUNING.advantageTime * 60, team: fouled, whistle };
      this.events.push({ type: 'advantage', team: fouled });
    } else whistle();
  }

  /** Green, then yellow, then red: a spell on the bench (scaled to the quarter length). */
  private showCard(p: Player): void {
    const s = p.state;
    s.card = Math.min(3, s.card + 1);
    const scale = this.quarterSeconds / 900;
    s.off = s.card === 1 ? 120 * scale : s.card === 2 ? 300 * scale : 1e6;
    this.events.push({ type: 'card', player: s.id, card: s.card });
  }

  /** Sit by the halfway line until the time is up (the clock only runs during play). */
  private serveSuspension(p: Player): void {
    const s = p.state;
    if (this.phase === 'play' && s.card < 3) s.off = Math.max(0, s.off - DT);
    s.charge = 0;
    s.chargeKind = null;
    p.pending = null;
    const side = -attackDir(s.team);
    this.placePlayer(s.id, side * (3 + (s.id % this.perTeam) * 1.1), HALF_WIDTH + 2.6, Math.PI / 2);
  }

  /** The ball has hit someone's body: feet, or a dangerous raised ball. */
  private checkFeet(p: Player, speed: number, b: { x: number; y: number; z: number }): void {
    const ls = this.lastStrike;
    if (this.phase !== 'play' || this.isKeeper(p.state.id) || p.state.off > 0 || speed < 6) return;
    if (this.possessor >= 0 || !ls || ls.player === p.state.id) return;
    // Raised hard at an opponent within 5 m: dangerous play by the striker.
    if (b.y > 0.5 && ls.team !== p.state.team && Math.hypot(b.x - ls.x, b.z - ls.z) < FIVE_METRES) {
      this.callFoul(this.players[ls.player], 'Dangerous ball', b.x, b.z);
      return;
    }
    if (b.y > 0.5 || this.rng() >= TUNING.footChance) return;
    // Stopping a goal-bound shot on the line with the body: penalty stroke.
    const dir = attackDir(ls.team);
    const goalBound =
      ls.team !== p.state.team &&
      (ls.kind === 'shot' || ls.kind === 'flick') &&
      HALF_LENGTH - b.x * dir < 3.5 &&
      Math.abs(b.z) < PITCH.goalWidth / 2 &&
      this.circleTouch === ls.team;
    this.callFoul(p, goalBound ? 'Foot on the line' : 'Foot', b.x, b.z, { stroke: goalBound });
  }

  /** Why a corner goal doesn't count, or null if it does. */
  private cornerNoGoal(attacking: TeamId, y: number): string | null {
    const c = this.corner;
    if (!c || c.team !== attacking) return null;
    if (!c.out) return 'The ball must leave the circle first';
    if (c.shots === 1 && this.lastStrike?.kind === 'shot' && this.lastTouch?.team === attacking && y > PITCH.backboardHeight) {
      return 'First hit must stay below the backboard';
    }
    return null;
  }

  /** Advantage, and the end of corners, strokes and shootout attempts. */
  private updateRules(): void {
    if (this.phase !== 'play') return;
    const holder = this.possessor >= 0 ? this.players[this.possessor].state.team : null;
    const adv = this.advantage;
    if (adv) {
      if (this.tick > adv.until) this.advantage = null;
      else if (holder !== null && holder !== adv.team) {
        this.advantage = null;
        adv.whistle();
        return;
      }
    }

    const b = this.ball.translation();
    const c = this.corner;
    if (c) {
      c.age += DT;
      if (!inCircle(c.team, b.x, b.z)) c.out = true;
      const u = HALF_LENGTH - b.x * attackDir(c.team);
      const wide = Math.hypot(u, Math.max(0, Math.abs(b.z) - PITCH.goalWidth / 2));
      if (c.age > 12 || (holder !== null && holder !== c.team) || wide > PITCH.circleRadius + FIVE_METRES) this.corner = null;
    }
    if (this.stroke) {
      this.stroke.age += DT;
      const v = this.ball.linvel();
      const saved = v.x * attackDir(this.stroke.team) < 1;
      if (holder !== null || saved || this.stroke.age > 2.5) this.strokeMissed();
    } else if (this.shootout) {
      this.shootout.time = Math.max(0, this.shootout.time - DT);
      if (this.shootout.time <= 0) this.endAttempt(false, 'Time is up');
      else if (holder !== null && holder !== this.shootout.team) this.endAttempt(false, 'Keeper wins it');
    }
  }

  /** Saved or off target: the defence restarts with a 16-yard hit. */
  private strokeMissed(): void {
    const team = this.stroke!.team;
    const award = { kind: 'sixteen' as const, team: other(team), x: attackDir(team) * (HALF_LENGTH - 14.63), z: 0 };
    this.events.push({ type: 'noGoal', team, reason: 'Stroke missed', award: award.kind, awardTeam: award.team });
    this.deadBall('noGoal', award);
  }

  /** Go straight to a corner, stroke or shootout (training, tests). */
  startRestart(kind: RestartKind, team: TeamId): void {
    const dir = attackDir(team);
    if (kind === 'shootout') this.shootout = { team, goals: [0, 0], taken: [0, 0], time: SHOOTOUT_SECONDS };
    if (kind === 'shortCorner') this.beginSetPiece({ kind, team, x: dir * (HALF_LENGTH - 0.1), z: cornerZ(team) });
    else if (kind === 'stroke') this.beginSetPiece({ kind, team, x: dir * (HALF_LENGTH - PITCH.penaltySpot), z: 0 });
    else if (kind === 'shootout') this.beginSetPiece(this.attemptSpot(team));
    else this.beginSetPiece({ kind, team, x: 0, z: 0 });
  }

  /** Training: only `ids` take part, and the ball is live on `on`'s stick at (x, z). */
  openPlay(ids: readonly number[], on: number, x: number, z: number, facing = 0): void {
    for (const p of this.players) if (!ids.includes(p.state.id)) p.state.off = 1e6;
    this.placePlayer(on, x, z, facing);
    this.players[on].state.ballSide = 1;
    const fx = Math.cos(facing);
    const fz = -Math.sin(facing);
    this.resetBall(x + fx * TUNING.dribbleDistance - fz * TUNING.dribbleSide, z + fz * TUNING.dribbleDistance + fx * TUNING.dribbleSide);
    this.setPiece = null;
    this.corner = null;
    this.stroke = null;
    this.next = null;
    this.phase = 'play';
    this.setPossessor(on);
  }

  private attemptSpot(team: TeamId) {
    return { kind: 'shootout' as const, team, x: attackDir(team) * (HALF_LENGTH - PITCH.line23), z: 0 };
  }

  /** Record a shootout attempt, then the next one or the final whistle. */
  private endAttempt(scored: boolean, reason: string): void {
    const so = this.shootout!;
    const team = so.team;
    so.taken[team]++;
    if (scored) {
      so.goals[team]++;
      this.events.push({ type: 'goal', team });
    } else {
      this.events.push({ type: 'noGoal', team, reason, award: 'shootout', awardTeam: other(team) });
    }
    // Decided once one side can't catch up (then sudden death, pair by pair).
    const rounds = Math.max(SHOOTOUT_ROUNDS, so.taken[0], so.taken[1]);
    const left = [rounds - so.taken[0], rounds - so.taken[1]];
    this.finishing = so.goals[0] > so.goals[1] + left[1] || so.goals[1] > so.goals[0] + left[0];
    if (!this.finishing) so.team = other(team);
    this.deadBall(scored ? 'goal' : 'noGoal', this.attemptSpot(so.team));
  }

  /** Line both teams up for a short corner, stroke or one-on-one. Returns the taker. */
  private layOut(kind: RestartKind, team: TeamId, bx: number, bz: number): { taker: number; facing: number } {
    const dir = attackDir(team);
    const inwards = dir === 1 ? Math.PI : 0;
    const outwards = dir === 1 ? 0 : Math.PI;
    /** u = metres out from the backline being attacked. */
    const put = (id: number, u: number, z: number, facing: number) => this.placePlayer(id, dir * (HALF_LENGTH - u), z, facing);
    const outfield = (t: TeamId, order: number[]) =>
      order.map((i) => t * this.perTeam + i).filter((id) => id < (t + 1) * this.perTeam && this.players[id].state.off <= 0);
    const def = other(team);
    const attackers = outfield(team, kind === 'shortCorner' ? [8, 9, 10, 6, 5, 7, 2, 3, 1, 4] : PENALTY_ORDER);
    const defenders = outfield(def, [6, 5, 7, 2, 3, 1, 4, 9, 8, 10]);
    put(def * this.perTeam, kind === 'stroke' ? 0.15 : 1.2, 0, inwards);
    put(team * this.perTeam, 2 * HALF_LENGTH - 6, 0, outwards);

    if (kind === 'shortCorner') {
      const side = Math.sign(bz) || 1;
      const spots: [number, number][] = [
        [16.8, 0], [16.4, -side * 5], [16.4, side * 5], [14.8, -side * 10], [23, side * 2], [32, -8], [32, 8], [40, -4], [40, 6],
      ];
      attackers.slice(1).forEach((id, i) => {
        const [u, z] = spots[Math.min(i, spots.length - 1)];
        put(id, u, z, outwards);
      });
      // Four defenders behind the line in the goal; the rest beyond halfway.
      const line = [side * 0.7, -side * 0.7, side * 2.6, -side * 2.6];
      defenders.forEach((id, i) => {
        if (i < 4) put(id, -0.5, line[i], inwards);
        else put(id, HALF_LENGTH + 3 + (i % 2) * 3, (i - 6.5) * 8, inwards);
      });
      const stopper = attackers[1];
      const tx = dir * (HALF_LENGTH - 15.6);
      return { taker: attackers[0], facing: stopper === undefined ? inwards : Math.atan2(bz, tx - bx) };
    }

    const so = kind === 'shootout' && this.shootout;
    const taker = attackers[so ? so.taken[team] % attackers.length : 0];
    if (so) this.shootoutTaker = taker;
    const u = kind === 'shootout' ? HALF_LENGTH + 2 : PITCH.line23 + 3;
    attackers.filter((id) => id !== taker).forEach((id, i) => put(id, u, -18 + i * 1.6, outwards));
    defenders.forEach((id, i) => put(id, u, 18 - i * 1.6, inwards));
    return { taker, facing: outwards };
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
      quarter: this.quarter,
      clock: this.clock,
      quarterSeconds: this.quarterSeconds,
      setPiece: this.setPiece ? { ...this.setPiece } : null,
      corner: this.corner !== null,
      shootout: this.shootout ? { ...this.shootout, goals: [...this.shootout.goals], taken: [...this.shootout.taken] } : null,
    };
  }

  /** Free the physics world (Rapier objects live in WASM memory). */
  dispose(): void {
    this.eventQueue.free();
    this.world.free();
  }
}
