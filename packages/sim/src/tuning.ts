// Every number that shapes how the game feels, in one place.
// The client's tuning panel edits this object live (and saves it on the device).

export const TUNING = {
  // Close control
  /** How far in front of the body the ball sits while dribbling (m). */
  dribbleDistance: 0.78,
  /** How far to the side of the stick the ball sits (m). */
  dribbleSide: 0.3,
  /** Extra distance ahead per m/s of running speed (knock-on when sprinting). */
  dribbleLead: 0.055,
  /** How hard the stick pulls the ball back to the dribble point. */
  controlSpring: 13,
  /** Max correction speed the stick can give the ball (m/s). */
  controlMaxCorrection: 7.5,
  /** How close the ball must come to the stick to be trapped (m). */
  controlRadius: 0.8,
  /** Lose the ball if it gets this far from the stick (m). */
  loseDistance: 1.4,
  /** Balls arriving faster than this relative speed can't be trapped (m/s). */
  trapSpeed: 18,
  /** Running speed multiplier while carrying the ball. */
  dribbleSpeed: 0.93,

  // Movement
  turnRate: 13,
  dribbleTurnRate: 9,

  // Actions
  /** Seconds to fully charge a held button. */
  chargeTime: 0.75,
  pushMin: 8,
  pushMax: 18,
  /** Push pass speed: arrival speed + distance x this. */
  pushPerMetre: 0.36,
  pushArrival: 6,
  hitPassMin: 15,
  hitPassMax: 28,
  shotMin: 16,
  shotMax: 38,
  /** Upward speed of a full-power shot (m/s). */
  shotLift: 4.5,
  /** Base shot inaccuracy (degrees). */
  shotSpread: 1.5,
  /** Extra inaccuracy for an over-hit (charge above 85%). */
  overpowerSpread: 7,
  chipSpeed: 6,
  chipLift: 3.2,
  liftMinRange: 14,
  liftMaxRange: 50,
  /** 0 = no pass assistance, 1 = strong auto-aim to teammates. */
  assist: 0.8,

  // Ball
  ballDamping: 0.35,
  /** Constant turf slow-down for a rolling ball (m/s per second). */
  rollResistance: 0.7,
};

export type Tuning = typeof TUNING;

/** The default values, for a "reset" button. */
export const DEFAULT_TUNING: Readonly<Tuning> = { ...TUNING };
