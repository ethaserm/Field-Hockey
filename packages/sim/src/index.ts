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
  emptyCommand,
  type PlayerCommand,
  type PlayerState,
  type SimSnapshot,
  type TeamId,
} from '@dragflick/shared';

let rapierReady: Promise<void> | null = null;
/** Loads the physics engine (WASM). Safe to call many times. */
export function initPhysics(): Promise<void> {
  rapierReady ??= RAPIER.init();
  return rapierReady;
}

interface Player {
  state: PlayerState;
  body: RAPIER.RigidBody;
  hitCooldown: number;
  wasHitHeld: boolean;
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
}

export class Sim {
  tick = 0;
  readonly players: Player[] = [];
  private readonly world: RAPIER.World;
  private readonly ball: RAPIER.RigidBody;

  /** Use Sim.create(): the physics engine has to load first. */
  private constructor(opts: SimOptions) {
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = DT;

    this.buildStatic();

    const ballDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(0, BALL.radius, 0)
      .setLinearDamping(0.35)
      .setAngularDamping(0.8)
      .setCcdEnabled(true);
    this.ball = this.world.createRigidBody(ballDesc);
    this.world.createCollider(
      RAPIER.ColliderDesc.ball(BALL.radius).setMass(BALL.mass).setRestitution(0.35).setFriction(0.6),
      this.ball,
    );

    const perTeam = Math.max(1, Math.min(11, opts.playersPerTeam ?? 11));
    let id = 0;
    for (const team of [0, 1] as TeamId[]) {
      for (let i = 0; i < perTeam; i++) {
        const [fx, fz] = FORMATION[i];
        const sign = team === 0 ? 1 : -1;
        // The kick-off taker stands next to the ball.
        const isTaker = team === 0 && i === 9;
        const x = isTaker ? -1.2 : fx * HALF_LENGTH * sign;
        const z = isTaker ? 0 : fz * HALF_WIDTH * sign;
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
    this.world.createCollider(RAPIER.ColliderDesc.capsule(halfHeight, PLAYER.radius).setFriction(0.2), body);
    return {
      state: { id, team, x, z, vx: 0, vz: 0, facing, charge: 0 },
      body,
      hitCooldown: 0,
      wasHitHeld: false,
    };
  }

  /** Ground, run-off boundary boards and both goals. */
  private buildStatic(): void {
    const fixed = (desc: RAPIER.ColliderDesc) => this.world.createCollider(desc);
    const totalHalfL = HALF_LENGTH + PITCH.runoffEnds;
    const totalHalfW = HALF_WIDTH + PITCH.runoffSides;

    // Ground: a thick slab whose top face sits at y = 0.
    fixed(RAPIER.ColliderDesc.cuboid(totalHalfL + 5, 0.5, totalHalfW + 5).setTranslation(0, -0.5, 0).setFriction(0.7));

    // Low boards at the edge of the run-off keep the ball in the arena for now.
    const boardH = 0.4;
    fixed(RAPIER.ColliderDesc.cuboid(totalHalfL, boardH, 0.1).setTranslation(0, boardH, totalHalfW));
    fixed(RAPIER.ColliderDesc.cuboid(totalHalfL, boardH, 0.1).setTranslation(0, boardH, -totalHalfW));
    fixed(RAPIER.ColliderDesc.cuboid(0.1, boardH, totalHalfW).setTranslation(totalHalfL, boardH, 0));
    fixed(RAPIER.ColliderDesc.cuboid(0.1, boardH, totalHalfW).setTranslation(-totalHalfL, boardH, 0));

    for (const side of [1, -1]) {
      const lineX = side * HALF_LENGTH;
      const backX = side * (HALF_LENGTH + PITCH.goalDepth);
      const midX = (lineX + backX) / 2;
      const halfGoalW = PITCH.goalWidth / 2;
      const postR = 0.05;
      // Posts and crossbar.
      for (const z of [halfGoalW + postR, -halfGoalW - postR]) {
        fixed(RAPIER.ColliderDesc.cylinder(PITCH.goalHeight / 2, postR).setTranslation(lineX, PITCH.goalHeight / 2, z).setRestitution(0.5));
      }
      fixed(RAPIER.ColliderDesc.cuboid(postR, postR, halfGoalW + postR * 2).setTranslation(lineX, PITCH.goalHeight + postR, 0));
      // Backboard (the famous "thwack") and side boards.
      fixed(RAPIER.ColliderDesc.cuboid(0.025, PITCH.backboardHeight / 2, halfGoalW).setTranslation(backX, PITCH.backboardHeight / 2, 0).setRestitution(0.15));
      for (const z of [halfGoalW + postR, -halfGoalW - postR]) {
        fixed(RAPIER.ColliderDesc.cuboid(PITCH.goalDepth / 2, PITCH.backboardHeight / 2, 0.025).setTranslation(midX, PITCH.backboardHeight / 2, z).setRestitution(0.15));
      }
      // Net: soft walls behind and above (stop the ball, almost no bounce).
      const netDesc = (d: RAPIER.ColliderDesc) => d.setRestitution(0.02).setFriction(1);
      fixed(netDesc(RAPIER.ColliderDesc.cuboid(0.02, PITCH.goalHeight / 2, halfGoalW).setTranslation(backX + side * 0.03, PITCH.goalHeight / 2, 0)));
      fixed(netDesc(RAPIER.ColliderDesc.cuboid(PITCH.goalDepth / 2, 0.02, halfGoalW).setTranslation(midX, PITCH.goalHeight, 0)));
      for (const z of [halfGoalW + 0.08, -halfGoalW - 0.08]) {
        fixed(netDesc(RAPIER.ColliderDesc.cuboid(PITCH.goalDepth / 2, PITCH.goalHeight / 2, 0.02).setTranslation(midX, PITCH.goalHeight / 2, z)));
      }
    }
  }

  /** Advance one fixed tick. `commands` maps player id to that player's command. */
  step(commands: ReadonlyMap<number, PlayerCommand>): void {
    for (const p of this.players) {
      this.stepPlayer(p, commands.get(p.state.id) ?? emptyCommand());
    }
    this.world.step();
    this.tick++;
  }

  private stepPlayer(p: Player, cmd: PlayerCommand): void {
    const s = p.state;
    // Movement: accelerate towards the desired velocity, capped by jog or sprint speed.
    let mx = cmd.moveX;
    let mz = cmd.moveZ;
    const mag = Math.hypot(mx, mz);
    if (mag > 1) {
      mx /= mag;
      mz /= mag;
    }
    const maxSpeed = cmd.sprint ? PLAYER.sprintSpeed : PLAYER.jogSpeed;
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

    // Stay inside the run-off area.
    const limX = HALF_LENGTH + PITCH.runoffEnds - PLAYER.radius;
    const limZ = HALF_WIDTH + PITCH.runoffSides - PLAYER.radius;
    s.x = Math.max(-limX, Math.min(limX, s.x));
    s.z = Math.max(-limZ, Math.min(limZ, s.z));

    // Turn to face the direction of travel (smoothly).
    const speed = Math.hypot(s.vx, s.vz);
    if (speed > 0.4) {
      const target = Math.atan2(-s.vz, s.vx);
      let diff = target - s.facing;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      const turnRate = 12 * DT;
      s.facing += Math.max(-turnRate, Math.min(turnRate, diff));
    }

    p.body.setNextKinematicTranslation({ x: s.x, y: PLAYER.height / 2, z: s.z });

    // Hit: hold to charge, release to strike if the ball is at the stick.
    if (p.hitCooldown > 0) p.hitCooldown -= DT;
    if (cmd.hit) {
      s.charge = Math.min(1, s.charge + DT / 0.7);
    } else if (p.wasHitHeld) {
      this.tryHit(p);
      s.charge = 0;
    }
    p.wasHitHeld = cmd.hit;
  }

  private tryHit(p: Player): void {
    if (p.hitCooldown > 0) return;
    const s = p.state;
    const fx = Math.cos(s.facing);
    const fz = -Math.sin(s.facing);
    const stickX = s.x + fx * PLAYER.stickReach * 0.7;
    const stickZ = s.z + fz * PLAYER.stickReach * 0.7;
    const b = this.ball.translation();
    const dist = Math.hypot(b.x - stickX, b.z - stickZ);
    if (dist > 0.9 || b.y > 0.6) return;
    // Tap = push pass (~9 m/s), full charge = hard hit (~30 m/s).
    const speed = 9 + 21 * s.charge;
    this.ball.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.ball.applyImpulse({ x: fx * speed * BALL.mass, y: 0, z: fz * speed * BALL.mass }, true);
    p.hitCooldown = 0.25;
  }

  /** Place the ball (e.g. for a restart). */
  resetBall(x = 0, z = 0): void {
    this.ball.setTranslation({ x, y: BALL.radius, z }, true);
    this.ball.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.ball.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  snapshot(): SimSnapshot {
    const t = this.ball.translation();
    const v = this.ball.linvel();
    return {
      tick: this.tick,
      players: this.players.map((p) => ({ ...p.state })),
      ball: { x: t.x, y: t.y, z: t.z, vx: v.x, vy: v.y, vz: v.z },
    };
  }

  /** Free the physics world (Rapier objects live in WASM memory). */
  dispose(): void {
    this.world.free();
  }
}
