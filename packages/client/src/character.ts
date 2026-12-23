// Player animation. Nothing is pre-recorded: every frame works out where the feet, hands and
// stick should be, then solves the legs and arms (two-bone IK) to reach them.

import * as THREE from 'three';
import { HALF_LENGTH, HALF_WIDTH, type PlayerState, type TeamId } from '@dragflick/shared';
import { BODY, BONE, makeCharacterMesh, type Build, type HairStyle, type Part } from './character-mesh';

export interface Kit { shirt: number; trim: number; shorts: number; sock: number; stick: number; gk: number; gkTrim: number; number: number; pattern: Build['pattern'] }

export const TEAM_COLORS: Record<TeamId, Kit> = {
  0: { shirt: 0xe8463c, trim: 0xffffff, shorts: 0x14305a, sock: 0xe8463c, stick: 0x16181d, gk: 0x34d17a, gkTrim: 0x0e2440, number: 0xffffff, pattern: 'hoop' },
  1: { shirt: 0xf5c542, trim: 0x1a1a1a, shorts: 0x1a1a1a, sock: 0xf5c542, stick: 0xf2f2f2, gk: 0xb04bff, gkTrim: 0xffffff, number: 0x1a1a1a, pattern: 'halves' },
};

const SKINS = [0xf0c9a4, 0xd9a77c, 0xb97f56, 0x8a5a3a, 0x5d3b27, 0xe8b48c];
const HAIRS = [0x1a1310, 0x3b2417, 0x6b4323, 0xc79a4e, 0x8c3f1f, 0x111111];
const STYLES: HairStyle[] = ['short', 'ponytail', 'buzz', 'bun', 'short', 'curly'];

export type Action = 'push' | 'hit' | 'flick' | 'chip' | 'tackle' | 'trap' | 'save' | 'drag' | 'stumble';
export type Mood = 'celebrate' | 'dejected' | null;
export type Signal = 'goal' | 'direct' | 'corner' | 'card';

const DURATION: Record<Action, number> = { push: 0.45, hit: 0.7, flick: 0.75, chip: 0.5, tackle: 0.5, trap: 0.3, save: 1.05, drag: 0.35, stumble: 0.7 };

type V = THREE.Vector3;
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };
/** Rises over `a` seconds, holds, falls to zero at `end`. */
const envelope = (t: number, a: number, fall: number, end: number) => smooth(t / a) * (1 - smooth((t - fall) / (end - fall)));

/** Stick swings after contact: [time, head xyz, hands xyz] in player space. */
type Key = [number, number, number, number, number, number, number];
const SWINGS: Record<'push' | 'hit' | 'flick' | 'chip', Key[]> = {
  push: [[0, 0.82, 0.05, 0.16, 0.36, 0.78, 0], [0.13, 1.2, 0.16, -0.12, 0.5, 0.78, -0.08], [0.24, 1.15, 0.2, -0.18, 0.48, 0.8, -0.1]],
  hit: [[0, 0.8, 0.05, 0.1, 0.3, 0.78, 0.02], [0.08, 1.1, 0.45, -0.35, 0.46, 0.9, -0.12], [0.18, 0.62, 1.5, -0.72, 0.42, 1.12, -0.22], [0.34, 0.1, 1.75, -0.7, 0.32, 1.2, -0.24]],
  flick: [[0, 0.72, 0.05, 0.16, 0.36, 0.7, 0], [0.12, 1.25, 0.35, 0, 0.56, 0.78, -0.08], [0.26, 1.2, 1.05, -0.16, 0.52, 0.86, -0.12], [0.42, 1.1, 1.0, -0.2, 0.48, 0.88, -0.14]],
  chip: [[0, 0.82, 0.04, 0.16, 0.34, 0.78, 0], [0.12, 1.15, 0.4, 0, 0.46, 0.84, -0.06], [0.24, 1.1, 0.5, -0.05, 0.44, 0.86, -0.08]],
};
function sampleSwing(keys: Key[], t: number, head: V, hands: V): void {
  let i = 0;
  while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const k = clamp((t - a[0]) / (b[0] - a[0]), 0, 1);
  head.set(mix(a[1], b[1], k), mix(a[2], b[2], k), mix(a[3], b[3], k));
  hands.set(mix(a[4], b[4], k), mix(a[5], b[5], k), mix(a[6], b[6], k));
}

// Scratch space (one player is posed at a time).
const S = v3(), H = v3(), T1 = v3(), T2 = v3(), T3 = v3(), JOINT = v3(), DIR = v3(), POLE = v3();
const shL = v3(), shR = v3(), left = v3(), right = v3(), top = v3();
const AX = v3(), AY = v3(), AZ = v3();
const MAT = new THREE.Matrix4();
const EUL = new THREE.Euler(0, 0, 0, 'YZX');

export interface Scene {
  /** Ball position, for the stick, the eyes and the keeper. */
  ball: { x: number; y: number; z: number };
  hasBall: boolean;
}

export class PlayerView {
  readonly root = new THREE.Group();
  private readonly bones: THREE.Bone[];
  private readonly setPart: (p: Part, hex: number) => void;
  private readonly size: number;
  private readonly keeper: boolean;
  private readonly umpire: boolean;
  private readonly seed: number;

  // Animation state.
  private phase: number;
  private time: number;
  private vf = 0;
  private vr = 0;
  private af = 0;
  private lastFacing: number | null = null;
  private turn = 0;
  private grip = 0;
  private crouch = 0;
  private reach = 0.3;
  private readonly head = v3(0.75, 0.05, 0.3);
  private readonly hands = v3(0.3, 0.78, -0.08);
  private toe = 1;
  private lookYaw = 0;
  private action: { kind: Action; t: number; side: number; high: boolean } | null = null;
  private lastSince = 99;
  private moodAmt = 0;
  private lastMood: Mood = null;
  private signal: { kind: Signal; t: number; yaw: number } | null = null;

  constructor(state: PlayerState, isKeeper: boolean, umpire = false) {
    const kit = TEAM_COLORS[state.team];
    const n = state.id < 0 ? 0 : (state.id % 11) + 1;
    this.seed = state.id < 0 ? 7 - state.id * 3 : state.id;
    const pick = <A>(a: A[], k: number) => a[(this.seed * k + 3) % a.length];
    const shirt = umpire ? 0x35c9e8 : isKeeper ? kit.gk : kit.shirt;
    const dark = umpire ? 0x101820 : kit.shorts;
    const colors: Record<Part, number> = {
      skin: pick(SKINS, 5), hair: pick(HAIRS, 7), shirt,
      trim: umpire ? 0x101820 : isKeeper ? kit.gkTrim : kit.trim,
      shorts: dark, sock: umpire ? 0x101820 : isKeeper ? shirt : kit.sock, sockTop: umpire ? 0x101820 : kit.trim,
      shoe: pick([0xffffff, 0x20242c, 0xff5a36, 0x35d0ff, 0xd7ff3e], 3),
      stick: kit.stick, grip: kit.shirt, pad: isKeeper ? kit.gk : 0xffffff, dark: 0x15171c,
      number: isKeeper ? kit.gkTrim : umpire ? shirt : kit.number, prop: 0x3ecf6b,
    };
    const c = makeCharacterMesh(
      { keeper: isKeeper, hair: pick(STYLES, 1), stick: !umpire, pattern: umpire || isKeeper ? 'plain' : kit.pattern },
      colors, Math.max(1, n),
    );
    this.bones = c.bones;
    this.setPart = c.setPart;
    this.keeper = isKeeper;
    this.umpire = umpire;
    this.size = isKeeper ? 1.05 : 0.97 + ((this.seed * 37) % 11) * 0.009;
    this.phase = (this.seed * 0.37) % 1;
    this.time = this.seed * 1.7;
    c.mesh.scale.setScalar(this.size);
    this.root.add(c.mesh);
    this.mesh = c.mesh;
    this.bones[BONE.prop].scale.setScalar(0.001);
  }
  private readonly mesh: THREE.SkinnedMesh;

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.skeleton.dispose();
  }

  /** Play a one-off action. `side`: which way (-1 left, 1 right) for saves and stumbles. */
  play(kind: Action, side = 0, high = false): void {
    // A trap or drag never cuts off a swing or dive.
    if ((kind === 'trap' || kind === 'drag') && this.action && this.action.kind !== 'trap') return;
    this.action = { kind, t: 0, side, high };
  }

  get busy(): boolean {
    return this.action !== null;
  }

  /** Umpire signals. `yaw` is the world direction to point in. */
  signalTo(kind: Signal, yaw: number, card = 0): void {
    this.signal = { kind, t: 0, yaw };
    if (card) this.setPart('prop', [0, 0x3ecf6b, 0xffd23e, 0xff4438][card]);
  }

  update(s: PlayerState, dt: number, scene?: Scene, mood: Mood = null): void {
    this.time += dt;
    this.root.position.set(s.x, 0, s.z);
    this.root.rotation.y = s.facing;
    const c = Math.cos(s.facing);
    const n = Math.sin(s.facing);
    const ease = (r: number) => 1 - Math.exp(-dt * r);

    // ---- motion in the player's own frame
    const vf = s.vx * c - s.vz * n;
    const vr = s.vx * n + s.vz * c;
    const before = this.vf;
    this.vf += (vf - this.vf) * ease(14);
    this.vr += (vr - this.vr) * ease(14);
    if (dt > 0) this.af += (clamp((this.vf - before) / dt, -14, 14) - this.af) * ease(7);
    const dyaw = this.lastFacing === null ? 0 : Math.atan2(Math.sin(s.facing - this.lastFacing), Math.cos(s.facing - this.lastFacing));
    this.lastFacing = s.facing;
    if (dt > 0) this.turn += (clamp(dyaw / dt, -8, 8) - this.turn) * ease(9);
    const speed = Math.hypot(this.vf, this.vr);
    const run = smooth((speed - 1) / 5);
    const moving = clamp(speed / 0.7, 0, 1);
    const pivot = moving < 1 ? clamp((Math.abs(this.turn) - 0.8) / 3, 0, 1) * (1 - moving) : 0;
    const strideLen = 0.95 + 0.36 * speed;
    this.phase = (this.phase + dt * Math.max(speed / strideLen, pivot * 1.8)) % 1;

    // ---- the ball, in the player's own frame (and size)
    let bx = 5, by = 0, bz = 0;
    if (scene) {
      const dx = scene.ball.x - s.x;
      const dz = scene.ball.z - s.z;
      bx = (dx * c - dz * n) / this.size;
      bz = (dx * n + dz * c) / this.size;
      by = scene.ball.y / this.size;
    }
    const ballDist = Math.hypot(bx, bz);
    const has = !!scene?.hasBall;

    // ---- actions
    if (s.sinceStrike < 0.08 && this.lastSince > s.sinceStrike + 0.05 && !(this.action && this.action.kind in SWINGS && this.action.t < 0.1)) this.play('push');
    this.lastSince = s.sinceStrike;
    if (this.action && (this.action.t += dt) > DURATION[this.action.kind]) this.action = null;
    const act = this.action;
    const swing = act && act.kind in SWINGS ? (act.kind as keyof typeof SWINGS) : null;
    const swingW = act && swing ? 1 - smooth((act.t - DURATION[swing] * 0.6) / (DURATION[swing] * 0.4)) : 0;
    const lunge = act?.kind === 'tackle' ? envelope(act.t, 0.1, 0.22, 0.5) : 0;
    const stumble = act?.kind === 'stumble' ? envelope(act.t, 0.12, 0.3, 0.7) : 0;
    const dive = act?.kind === 'save' && act.high ? envelope(act.t, 0.14, 0.6, 1.05) : 0;
    const kick = act?.kind === 'save' && !act.high ? envelope(act.t, 0.09, 0.4, 0.9) : 0;
    if (mood) this.lastMood = mood;
    this.moodAmt += ((mood ? 1 : 0) - this.moodAmt) * ease(6);
    const joy = this.lastMood === 'celebrate' ? this.moodAmt : 0;
    const gloom = this.lastMood === 'dejected' ? this.moodAmt : 0;

    // ---- how low, and whether both hands are on the stick
    const charge = s.chargeKind ? s.charge : 0;
    const ready = this.keeper || this.umpire || mood ? 0 : clamp((7 - ballDist) / 3, 0, 1) * (1 - run * 0.75);
    const wantGrip = this.umpire || this.keeper ? 0 : Math.max(has ? 1 : 0, s.chargeKind ? 1 : 0, swingW > 0.05 ? 1 : 0, lunge > 0.05 ? 1 : 0, ready) * (1 - this.moodAmt);
    this.grip += (wantGrip - this.grip) * ease(has || swing ? 16 : 7);
    const g = smooth(this.grip);
    const keeperSet = this.keeper && !mood ? clamp((22 - ballDist) / 8, 0, 1) : 0;
    const wantCrouch = Math.max(g * (has || s.chargeKind ? 1 : 0.8), keeperSet * 0.75);
    this.crouch += (wantCrouch - this.crouch) * ease(10);
    const low = this.crouch;

    // ---- pelvis, chest, head
    const w = this.phase * Math.PI * 2;
    const bob = Math.cos(w * 2) * (0.012 + 0.022 * run) * moving;
    const breathe = Math.sin(this.time * 1.9) * (1 - moving);
    const hop = joy * Math.abs(Math.sin(this.time * (6 + (this.seed % 3)))) * (this.seed % 3 === 1 ? 0.05 : 0.24) * (1 - run);
    const back = charge * (s.chargeKind === 'shoot' ? 1 : s.chargeKind === 'pass' ? 0.7 : 0.15);
    const through = swing === 'hit' ? swingW : swing ? swingW * 0.45 : 0;

    const pelvisPos = T1.set(
      -0.06 * low + 0.24 * lunge + 0.05 * through,
      BODY.hipY - 0.025 - 0.035 * run - 0.13 * low - 0.13 * lunge - 0.16 * kick - 0.08 * dive - 0.05 * stumble + bob + hop,
      0.02 * Math.sin(w) * moving,
    );
    const lean = 0.05 + 0.025 * speed * (vf >= 0 ? 1 : -0.4) + clamp(this.af * 0.018, -0.2, 0.22);
    const yawTwist = 0.13 * Math.sin(w) * moving;
    // Positive pitch = lean forward; yaw + = turn left; roll + = lean right.
    const setEuler = (b: number, pitch: number, yaw: number, roll: number) => this.bones[b].quaternion.setFromEuler(EUL.set(roll, yaw, -pitch));
    const bank = clamp(-this.turn * speed * 0.012, -0.22, 0.22);
    setEuler(BONE.pelvis, lean * 0.6 + 0.3 * low + 0.15 * lunge - 0.1 * joy, yawTwist - 0.3 * back + 0.25 * through, bank);
    setEuler(
      BONE.chest,
      lean + 0.74 * low + 0.25 * lunge + 0.22 * gloom + 0.45 * stumble - 0.14 * joy + 0.012 * breathe + 0.1 * (swing === 'flick' ? swingW : 0) - 0.25 * back - 0.3 * through,
      -yawTwist * 1.1 - 0.75 * back + 0.75 * through + 0.12 * g,
      bank * 1.3 + 0.1 * g + 0.25 * stumble * (act?.side || 1),
    );
    const pelvis = this.bones[BONE.pelvis];
    const chest = this.bones[BONE.chest];
    const skull = this.bones[BONE.head];
    pelvis.position.copy(pelvisPos);
    chest.position.set(0, BODY.waistY - BODY.hipY, 0).applyQuaternion(pelvis.quaternion).add(pelvis.position);
    skull.position.set(0, BODY.neckY - BODY.waistY, 0).applyQuaternion(chest.quaternion).add(chest.position);
    // Eyes on the ball, within what a neck can do.
    const wantLook = scene ? clamp(Math.atan2(-bz, bx), -1.1, 1.1) : 0;
    this.lookYaw += ((mood ? 0 : wantLook) - this.lookYaw) * ease(8);
    const lookDown = scene && !mood ? clamp(Math.atan2(1.4 - by, Math.max(0.6, ballDist)), 0, 0.75) * 0.7 : 0;
    setEuler(BONE.head, lookDown + 0.55 * gloom - 0.2 * joy, this.lookYaw, 0);

    // ---- feet
    const dirF = speed > 0.05 ? this.vf / speed : 1;
    const dirR = speed > 0.05 ? this.vr / speed : 0;
    const duty = mix(0.6, 0.3, run);
    const half = Math.min(0.52, (duty * strideLen) / 2) * moving;
    const lift = 0.09 + 0.27 * run;
    const stance = mix(0.13 + 0.09 * low + 0.12 * keeperSet, 0.075, moving * run);
    for (const side of [-1, 1] as const) {
      const p = (this.phase + (side > 0 ? 0 : 0.5)) % 1;
      let along: number, up: number, pitch: number;
      if (p < duty) {
        const u = p / duty;
        along = half * (1 - 2 * u);
        const heel = smooth((u - 0.6) / 0.4);
        up = 0.09 * heel;
        pitch = 0.65 * heel - 0.18 * (1 - smooth(u / 0.25));
      } else {
        const u = (p - duty) / (1 - duty);
        along = half * (2 * smooth(u) - 1);
        up = mix(0.09, 0, smooth(u)) + lift * Math.sin(Math.PI * Math.pow(u, 0.8));
        pitch = mix(0.9, -0.18, smooth(u * 1.1));
      }
      const m = Math.max(moving, pivot * 0.35);
      const ankle = T2.set(0.02 + along * dirF, BODY.ankleY + up * m, side * stance + along * dirR);
      // Planted stances for strikes, tackles and saves: left foot forward, right foot back.
      const plant = Math.max(back, through, g * 0.35 * (1 - moving)) * (1 - 0.7 * moving);
      ankle.x += plant * (side < 0 ? 0.24 : -0.2);
      ankle.x += lunge * (side > 0 ? 0.62 : -0.22);
      ankle.y += hop;
      pitch = pitch * m + plant * (side > 0 ? 0.35 : 0) + (hop > 0.03 ? 0.5 * joy : 0);
      ankle.y += plant * (side > 0 ? 0.03 : 0);
      if (kick > 0 && act) {
        // Pad save: that leg shoots out sideways.
        ankle.z += side * 0.12 * kick + (side === act.side ? side * 0.55 * kick : 0);
      }
      if (dive > 0 && act) ankle.z += side * 0.08 * dive;
      const hip = T3.set(0, -0.02, side * BODY.hipZ).applyQuaternion(pelvis.quaternion).add(pelvis.position);
      const turnOut = side * (0.12 + 0.35 * kick);
      POLE.set(1, 0.15, turnOut + 0.12 * side * low);
      const th = side < 0 ? BONE.thighL : BONE.thighR;
      this.limb(th, th + 1, hip, ankle, BODY.thigh, BODY.shin, POLE, 1);
      const foot = this.bones[th + 2];
      foot.position.copy(ankle);
      foot.quaternion.setFromEuler(EUL.set(0, -turnOut, -pitch));
    }

    // ---- shoulders
    shL.set(0, BODY.shoulderY - BODY.waistY, -BODY.shoulderZ).applyQuaternion(chest.quaternion).add(chest.position);
    shR.set(0, BODY.shoulderY - BODY.waistY, BODY.shoulderZ).applyQuaternion(chest.quaternion).add(chest.position);

    // ---- free arms: pumping at a run, hanging at rest
    const freeArm = (side: 1 | -1, out: V) => {
      const sw = (side > 0 ? -1 : 1) * Math.sin(w) * moving; // opposite the leg
      out.set(
        mix(0.05, 0.2 + 0.24 * sw, run) + 0.14 * sw * (1 - run),
        mix(-0.53, -0.3 + 0.12 * sw, run) + 0.01 * breathe,
        side * mix(0.07, 0.02 - 0.06 * sw, run),
      );
    };
    freeArm(-1, T2);
    left.copy(T2).add(shL);
    freeArm(1, T2);
    right.copy(T2).add(shR);

    if (this.keeper) {
      // Hands up and out, ready.
      left.lerp(T2.set(0.34, -0.2, -0.16).add(shL), Math.max(keeperSet, 0.3) * (1 - 0.6 * run));
      right.lerp(T2.set(0.34, -0.3, 0.16).add(shR), Math.max(keeperSet, 0.3) * (1 - 0.6 * run));
      if (act?.kind === 'save') {
        const e = Math.max(dive, kick);
        // Diving, the body lies along the dive, so stretching "up" reaches out to the side.
        const near = act.side < 0 ? left : right;
        const far = act.side < 0 ? right : left;
        const nearSh = act.side < 0 ? shL : shR;
        const farSh = act.side < 0 ? shR : shL;
        near.lerp(act.high ? T2.set(0.2, 0.48, act.side * 0.06).add(nearSh) : T2.set(0.25, -0.42, act.side * 0.3).add(nearSh), e);
        far.lerp(act.high ? T2.set(0.32, 0.3, act.side * 0.12).add(farSh) : T2.set(0.3, -0.35, 0).add(farSh), e);
      }
    }
    if (joy > 0.01) {
      const pump = Math.sin(this.time * 9 + this.seed);
      const style = this.seed % 3;
      if (style === 0) { // both arms up
        left.lerp(T2.set(0.1, 0.48, -0.16 - 0.04 * pump).add(shL), joy);
        right.lerp(T2.set(0.1, 0.48, 0.16 + 0.04 * pump).add(shR), joy);
      } else if (style === 1) { // fist pump, stick low
        left.lerp(T2.set(0.32, 0.12 + 0.16 * pump, 0.02).add(shL), joy);
        right.lerp(T2.set(0.1, -0.45, 0.16).add(shR), joy);
      } else { // arms wide, stick punched high
        left.lerp(T2.set(0.05, 0.1, -0.5).add(shL), joy);
        right.lerp(T2.set(0.12, 0.42 + 0.1 * pump, 0.1).add(shR), joy);
      }
    }
    if (gloom > 0.01) {
      left.lerp(T2.set(0.03, 0.02, -0.24).add(pelvis.position), gloom * 0.95 * (1 - run)); // hand on hip
    }
    if (this.signal) this.umpireSignal(dt, s.facing);

    // ---- the stick
    if (!this.umpire) {
      // Two-handed: head on the ball, or in front ready for it.
      const side = s.ballSide;
      S.set(0.74, 0.05, 0.28 * side);
      H.set(0.33, 0.8, -0.07 + (side < 0 ? 0.1 : 0));
      if (has) {
        S.set(clamp(bx - 0.03, 0.45, 1.05), 0.045, clamp(bz - 0.05 * side, -0.55, 0.55));
        if (act?.kind === 'drag') S.y += 0.14 * Math.sin((act.t / DURATION.drag) * Math.PI);
      } else if (!swing) {
        S.y = 0.05 + 0.12 * run;
        S.x += 0.04 * Math.sin(w * 2) * moving;
      }
      if (s.chargeKind === 'lift') {
        S.x -= 0.18 * charge; // stick laid back under the ball
        H.x += 0.02;
        H.y -= 0.12 * charge;
      } else if (back > 0) {
        const b2 = smooth(back * 1.15);
        S.lerp(T2.set(-0.42, 0.75 + 0.75 * back, 0.72), b2);
        // Arc out and round, not straight through the hip.
        S.z += Math.sin(b2 * Math.PI) * 0.3;
        H.lerp(T2.set(0.14, 1.0, 0.3), b2);
      }
      if (act && swing) {
        sampleSwing(SWINGS[swing], act.t, T2, T3);
        S.lerp(T2, swingW);
        H.lerp(T3, swingW);
      }
      if (lunge > 0) {
        S.lerp(T2.set(clamp(bx, 0.9, 1.5), 0.05, clamp(bz, -0.4, 0.4)), lunge);
        H.lerp(T2.set(0.68, 0.55, 0.02), lunge);
      }
      const rate = ease(swing && act!.t < 0.35 ? 70 : lunge > 0 ? 40 : has ? 26 : 16);
      this.head.lerp(S, rate);
      this.hands.lerp(H, rate);
      DIR.copy(this.hands).sub(this.head).normalize(); // head to grip

      // One-handed carry: held a third of the way down, head forward and low.
      const up = joy * (this.seed % 3 === 1 ? 0 : 1);
      T2.set(mix(-0.5, 0.12, up), mix(0.42 + 0.2 * run, -1, up), mix(-0.04, 0.05, up));
      if (this.keeper) T2.set(-0.35, 0.7, -0.25);
      if (this.keeper && act?.kind === 'save') T2.lerp(T3.set(0, 0.3, -act.side), Math.max(dive, kick));
      T2.normalize();
      DIR.lerp(T2, 1 - g).normalize();

      // Top of the stick: so the head stays on the ball two-handed, or it hangs from the right hand.
      T1.copy(right).addScaledVector(DIR, this.keeper ? 0.2 : 0.32);
      T3.copy(this.head).addScaledVector(DIR, BODY.stick);
      top.copy(T1).lerp(T3, g);

      // Right hand as far down the shaft as it can reach.
      const wantReach = swing === 'hit' || back > 0.2 ? 0.15 : 0.42;
      let r = 0.14;
      for (let k = wantReach; k > 0.14; k -= 0.03) {
        if (T2.copy(top).addScaledVector(DIR, -k).distanceTo(shR) < 0.54) { r = k; break; }
      }
      this.reach += (r - this.reach) * ease(18);
      right.lerp(T2.copy(top).addScaledVector(DIR, -this.reach), g);
      left.lerp(T2.copy(top).addScaledVector(DIR, -0.05), g);

      const stick = this.bones[BONE.stick];
      stick.position.copy(top);
      // Toe points away on the forehand and turns over on the reverse side.
      this.toe += (side - this.toe) * ease(20);
      POLE.set(0.25, 0, Math.abs(this.toe) < 0.15 ? 0.15 : this.toe);
      this.aim(stick.quaternion, DIR.negate(), POLE);
    }

    // ---- arms
    POLE.set(-0.75, -0.55, -0.75 + 0.2 * joy);
    this.limb(BONE.armL, BONE.foreL, shL, left, BODY.upperArm, BODY.foreArm, POLE, -1);
    POLE.set(-0.75, -0.55, 0.75 - 0.2 * joy);
    this.limb(BONE.armR, BONE.foreR, shR, right, BODY.upperArm, BODY.foreArm, POLE, -1);

    // ---- diving: the whole body tips over sideways
    const tip = dive * (act?.side || 1) * 1.15;
    this.mesh.rotation.x = tip;
    // Off the ground to meet a high ball, then down on the turf.
    const air = act?.kind === 'save' && act.high ? Math.sin(Math.min(1, act.t / 0.5) * Math.PI) * 0.38 : 0;
    this.mesh.position.set(0, dive * 0.12 + air, 0);
  }

  /** Two-bone IK: put `end` where asked (or as near as the limb allows) and bend towards `pole`. */
  private limb(upper: number, lower: number, start: V, end: V, l1: number, l2: number, pole: V, front: 1 | -1): void {
    DIR.copy(end).sub(start);
    let d = DIR.length() || 1e-4;
    DIR.divideScalar(d);
    const max = (l1 + l2) * 0.998;
    if (d > max) {
      d = max;
      end.copy(start).addScaledVector(DIR, d);
    }
    d = Math.max(d, 0.12);
    const a = clamp((l1 * l1 + d * d - l2 * l2) / (2 * d), -l1, l1);
    const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    AX.copy(pole).addScaledVector(DIR, -pole.dot(DIR)).normalize();
    JOINT.copy(start).addScaledVector(DIR, a).addScaledVector(AX, h);
    // The knee is on the front of the leg; the elbow on the back of the arm.
    const hint = AZ.copy(AX).multiplyScalar(front);
    const hx = hint.x, hy = hint.y, hz = hint.z;
    const u = this.bones[upper];
    const l = this.bones[lower];
    u.position.copy(start);
    this.aim(u.quaternion, DIR.copy(JOINT).sub(start).normalize(), hint);
    l.position.copy(JOINT);
    this.aim(l.quaternion, DIR.copy(end).sub(JOINT).normalize(), hint.set(hx, hy, hz));
  }

  /** Rotate a bone so its -y runs along `down` and its +x faces `front`. */
  private aim(q: THREE.Quaternion, down: V, front: V): void {
    AY.copy(down).negate();
    AX.copy(front).addScaledVector(AY, -front.dot(AY));
    if (AX.lengthSq() < 1e-6) AX.set(1, 0, 0).addScaledVector(AY, -AY.x);
    AX.normalize();
    const zx = AX.y * AY.z - AX.z * AY.y;
    const zy = AX.z * AY.x - AX.x * AY.z;
    const zz = AX.x * AY.y - AX.y * AY.x;
    MAT.makeBasis(AX, AY, AZ.set(zx, zy, zz));
    q.setFromRotationMatrix(MAT);
  }

  private umpireSignal(dt: number, facing: number): void {
    const sg = this.signal!;
    sg.t += dt;
    const end = sg.kind === 'card' ? 3 : 2;
    const e = envelope(sg.t, 0.2, end - 0.35, end);
    const a = sg.yaw - facing; // into the umpire's own frame
    const px = Math.cos(a);
    const pz = -Math.sin(a);
    const prop = this.bones[BONE.prop];
    if (sg.kind === 'card') {
      right.lerp(T2.set(0.12, 0.54, 0.04).add(shR), e);
      prop.scale.setScalar(Math.max(0.001, e * 1.5));
      prop.position.copy(right);
      prop.quaternion.identity();
    } else if (sg.kind === 'direct') {
      // One arm out level, towards the attacked goal.
      const [hand, sh] = pz > 0 ? [right, shR] : [left, shL];
      hand.lerp(T2.set(px * 0.54, 0.02, pz * 0.54).add(sh), e);
    } else {
      // Goal and short corner: both arms level, to the centre or to the goal.
      right.lerp(T2.set(px * 0.52, 0, pz * 0.52).add(shR), e);
      left.lerp(T2.set(px * 0.52, 0, pz * 0.52).add(shL), e);
    }
    if (sg.t > end) {
      this.signal = null;
      prop.scale.setScalar(0.001);
    }
  }
}

/** Two umpires, one per half, jogging along with play on opposite sides of the pitch. */
export class Umpires {
  readonly root = new THREE.Group();
  private readonly list = [1, -1].map((side) => {
    const state: PlayerState = {
      id: -1 - (side > 0 ? 0 : 1), team: 0, x: side * 12, z: -side * (HALF_WIDTH - 5), vx: 0, vz: 0, facing: 0,
      charge: 0, chargeKind: null, ballSide: 1, sinceStrike: 99, stamina: 1, card: 0, off: 0,
    };
    const view = new PlayerView(state, false, true);
    this.root.add(view.root);
    return { side, state, view };
  });

  /** The umpire nearest the ball makes the signal. `dirX`: which goal it points at. */
  signal(kind: Signal, bx: number, dirX: number, card = 0): void {
    const u = this.list.find((o) => o.side * bx >= 0) ?? this.list[0];
    const yaw = dirX > 0 ? 0 : Math.PI;
    u.view.signalTo(kind, yaw, card);
  }

  update(bx: number, by: number, bz: number, dt: number): void {
    for (const u of this.list) {
      const s = u.state;
      const tx = u.side * Math.max(4, Math.min(HALF_LENGTH - 4, bx * u.side + 5));
      const tz = -u.side * (HALF_WIDTH - (bx * u.side > HALF_LENGTH - 16 ? 9 : 4));
      const dx = tx - s.x;
      const dz = tz - s.z;
      const d = Math.hypot(dx, dz);
      const v = Math.min(6, d * 1.2);
      s.vx = d > 0.3 ? (dx / d) * v : 0;
      s.vz = d > 0.3 ? (dz / d) * v : 0;
      s.x += s.vx * dt;
      s.z += s.vz * dt;
      const want = Math.atan2(-(bz - s.z), bx - s.x); // always watching the ball
      s.facing += Math.atan2(Math.sin(want - s.facing), Math.cos(want - s.facing)) * (1 - Math.exp(-dt * 5));
      u.view.update(s, dt, { ball: { x: bx, y: by, z: bz }, hasBall: false });
    }
  }
}
