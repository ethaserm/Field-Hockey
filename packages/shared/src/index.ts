// Shared constants and types used by the sim, the client and the server.
// Units: metres, seconds, kilograms. Axes: x = along the pitch (goal to goal),
// z = across the pitch (sideline to sideline), y = up. Centre spot is (0, 0, 0).

export const PITCH = {
  length: 91.4,
  width: 55,
  /** Distance of each 23 m line from its backline. */
  line23: 22.9,
  /** Radius of the shooting circle arcs, measured from each goal post. */
  circleRadius: 14.63,
  /** The broken line 5 m outside the circle. */
  dashedCircleOffset: 5,
  goalWidth: 3.66,
  goalHeight: 2.14,
  goalDepth: 1.2,
  backboardHeight: 0.46,
  /** Penalty spot distance from the goal line (inner edge of the line). */
  penaltySpot: 6.475,
  lineWidth: 0.075,
  /** Run-off around the field of play. */
  runoffEnds: 5,
  runoffSides: 4,
} as const;

export const HALF_LENGTH = PITCH.length / 2;
export const HALF_WIDTH = PITCH.width / 2;

export const BALL = {
  radius: 0.0365,
  mass: 0.163,
} as const;

export const PLAYER = {
  radius: 0.35,
  height: 1.75,
  jogSpeed: 6.2,
  sprintSpeed: 8.6,
  accel: 22,
  decel: 28,
  /** How far in front of the body the stick head sits. */
  stickReach: 0.95,
} as const;

export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;

export type TeamId = 0 | 1;

/** One tick of intent from any controller: touch, keyboard, gamepad, AI or a remote player. */
export interface PlayerCommand {
  /** Desired movement in world space, x and z in [-1, 1]. */
  moveX: number;
  moveZ: number;
  sprint: boolean;
  /** True while the hit button is held; the sim fires on release. */
  hit: boolean;
}

export const emptyCommand = (): PlayerCommand => ({ moveX: 0, moveZ: 0, sprint: false, hit: false });

export interface PlayerState {
  id: number;
  team: TeamId;
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** Facing angle in radians around +y, 0 = facing +x. */
  facing: number;
  /** 0..1 hit charge while the hit button is held. */
  charge: number;
}

export interface BallState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface SimSnapshot {
  tick: number;
  players: PlayerState[];
  ball: BallState;
}
