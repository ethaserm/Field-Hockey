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

/** Team 0 attacks the +x goal, team 1 attacks the -x goal. */
export const attackDir = (team: TeamId): 1 | -1 => (team === 0 ? 1 : -1);

/** One tick of intent from any controller: touch, keyboard, gamepad, AI or a remote player.
 *  Buttons are "held" flags; the sim acts on press and release edges. */
export interface PlayerCommand {
  /** Desired movement in world space, x and z in [-1, 1]. Also the aim direction. */
  moveX: number;
  moveZ: number;
  sprint: boolean;
  /** Tap = push pass, hold = hit pass. Without the ball, near an opponent's ball: tackle. */
  pass: boolean;
  /** Hold to charge a shot, release to strike. */
  shoot: boolean;
  /** Tap = chip, hold = aerial (overhead lift). */
  lift: boolean;
  /** Tap with the ball = drag it to the other side of the stick. */
  skill: boolean;
  /** With the ball: knock it a few metres ahead in the move direction and burst after it. */
  knock: boolean;
}

export const emptyCommand = (): PlayerCommand => ({
  moveX: 0,
  moveZ: 0,
  sprint: false,
  pass: false,
  shoot: false,
  lift: false,
  skill: false,
  knock: false,
});

export type ChargeKind = 'pass' | 'shoot' | 'lift' | null;

export interface PlayerState {
  id: number;
  team: TeamId;
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** Facing angle in radians around +y, 0 = facing +x. */
  facing: number;
  /** 0..1 charge of the action button being held. */
  charge: number;
  chargeKind: ChargeKind;
  /** Which side of the stick the ball is on: 1 = forehand (right), -1 = reverse (left). */
  ballSide: 1 | -1;
  /** Seconds since this player last struck the ball (for the swing animation). */
  sinceStrike: number;
  /** 0..1: sprinting uses it up, it comes back while jogging. */
  stamina: number;
  /** Highest card shown: 0 none, 1 green, 2 yellow, 3 red. */
  card: number;
  /** Seconds of suspension left (0 = on the pitch). */
  off: number;
}

export interface BallState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

/** play = ball live; setPiece = ball placed, waiting for the taker; goal/noGoal/out = dead ball
 *  (banner showing); break = between quarters; fullTime = match over. */
export type MatchPhase = 'play' | 'setPiece' | 'goal' | 'noGoal' | 'out' | 'foul' | 'break' | 'fullTime';

export type RestartKind = 'pushBack' | 'freeHit' | 'sixteen' | 'longCorner' | 'shortCorner' | 'stroke' | 'shootout';

/** One-on-ones after a drawn match. */
export interface Shootout {
  /** Team attacking now. */
  team: TeamId;
  goals: [number, number];
  taken: [number, number];
  /** Seconds left in this attempt. */
  time: number;
}

export interface SetPiece {
  kind: RestartKind;
  team: TeamId;
  x: number;
  z: number;
  taker: number;
}

export interface SimSnapshot {
  tick: number;
  players: PlayerState[];
  ball: BallState;
  /** Player id in possession, or -1. */
  possessor: number;
  score: [number, number];
  phase: MatchPhase;
  /** 1..4 */
  quarter: number;
  /** Sim seconds left in the quarter. */
  clock: number;
  quarterSeconds: number;
  setPiece: SetPiece | null;
  /** A short corner is being played out. */
  corner: boolean;
  shootout: Shootout | null;
}

/** Things that happened during a tick, for sound, camera and UI effects. */
export type SimEvent =
  | { type: 'strike'; player: number; kind: 'push' | 'hit' | 'shot' | 'lift' | 'chip' | 'flick'; speed: number; target: number }
  | { type: 'trap'; player: number }
  | { type: 'drag'; player: number }
  | { type: 'knock'; player: number }
  | { type: 'tackle'; player: number; won: boolean }
  | { type: 'save'; player: number; speed: number }
  | { type: 'bounce'; surface: 'backboard' | 'post' | 'board' | 'net' | 'player' | 'ground'; speed: number }
  | { type: 'goal'; team: TeamId }
  | { type: 'foul'; player: number; reason: string; award: RestartKind; awardTeam: TeamId }
  /** Fouled, but `team` still has the ball: play on. */
  | { type: 'advantage'; team: TeamId }
  /** 1 green, 2 yellow, 3 red. */
  | { type: 'card'; player: number; card: number }
  | { type: 'noGoal'; team: TeamId; reason: string; award: RestartKind; awardTeam: TeamId }
  | { type: 'out'; award: RestartKind; awardTeam: TeamId }
  /** Ball placed for a restart; `taker` has it. */
  | { type: 'setPiece'; kind: RestartKind; team: TeamId; taker: number }
  /** The set piece was taken: play is live again. */
  | { type: 'restart' }
  | { type: 'quarterEnd'; quarter: number }
  | { type: 'fullTime'; score: [number, number]; shootout: [number, number] | null };

export * from './net';
