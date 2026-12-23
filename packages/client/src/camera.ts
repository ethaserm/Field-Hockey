// Camera work: the match view, goal close-ups, the opening sweep and replay angles.

import * as THREE from 'three';
import { HALF_LENGTH, HALF_WIDTH, PITCH, type SimSnapshot } from '@dragflick/shared';

export type CameraMode = 'broadcast' | 'close' | 'high';

const MODES: Record<CameraMode, { height: number; back: number; ahead: number; fov: number }> = {
  broadcast: { height: 10.5, back: 22.5, ahead: 2.6, fov: 31 },
  close: { height: 8.2, back: 17.5, ahead: 1.8, fov: 31 },
  high: { height: 17, back: 21, ahead: 1, fov: 34 },
};
export const INTRO_SECONDS = 6;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const smooth = (t: number) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };

export class CameraRig {
  readonly target = new THREE.Vector3();
  mode: CameraMode = 'broadcast';
  shake = 0;
  private zoom = 1;
  private kick = 0;
  private portrait = false;
  private readonly look = new THREE.Vector3();
  private orbit = 0;

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.portrait = aspect < 1.2; // narrow screens need a wider view
    this.camera.updateProjectionMatrix();
  }

  private fov(v: number): void {
    const f = this.portrait ? v * 1.5 : v;
    if (Math.abs(f - this.camera.fov) < 0.02) return;
    this.camera.fov = f;
    this.camera.updateProjectionMatrix();
  }

  private jolt(dt: number): void {
    this.shake = Math.max(0, this.shake - dt * 1.2);
    this.camera.position.x += (Math.random() - 0.5) * this.shake;
    this.camera.position.y += (Math.random() - 0.5) * this.shake;
  }

  /** Side-on match view. `flip` = -1 watches from the far side. */
  match(s: SimSnapshot, ball: { x: number; z: number }, me: { x: number; z: number; vx: number; vz: number }, flip: number, dt: number, snap = false): void {
    // Between the ball and your player, leaning the way the ball is travelling.
    let x = lerp(ball.x, me.x, 0.35) + clamp(s.ball.vx * 0.3, -5, 5);
    let z = lerp(ball.z, me.z, 0.35) + clamp(s.ball.vz * 0.15, -2, 2);
    const kind = s.setPiece?.kind;
    const oneOnOne = s.shootout !== null && s.phase !== 'fullTime';
    // Keep the goal in frame for corners, strokes and one-on-ones.
    if (kind === 'shortCorner' || kind === 'stroke' || oneOnOne || s.corner) {
      const goalX = Math.sign(ball.x || 1) * HALF_LENGTH;
      x = lerp(goalX, ball.x, 0.4) - (s.corner ? Math.sign(goalX) * 4 : 0);
      z = ball.z * (s.corner ? 0.25 : 0.5);
    }
    x = clamp(x, -HALF_LENGTH + 5, HALF_LENGTH - 5);
    z = clamp(z, -HALF_WIDTH + 3, HALF_WIDTH - 3);
    const k = snap ? 1 : 1 - Math.exp(-dt * 4);
    this.target.x += (x - this.target.x) * k;
    this.target.z += (z - this.target.z) * k;

    // Ease out when the ball is flying, in for strokes.
    const want = kind === 'stroke' ? 0.82 : 1 + clamp((Math.hypot(s.ball.vx, s.ball.vz) - 12) / 25, 0, 1) * 0.12;
    this.zoom = snap ? want : this.zoom + (want - this.zoom) * (1 - Math.exp(-dt * 2));
    const sprint = clamp((Math.hypot(me.vx, me.vz) - 6.5) / 2, 0, 1);
    this.kick += (sprint * 1.6 - this.kick) * (1 - Math.exp(-dt * 3));
    const m = MODES[this.mode];
    this.camera.position.set(this.target.x, m.height * this.zoom, this.target.z + m.back * this.zoom * flip);
    this.jolt(dt);
    this.fov(m.fov + this.kick);
    this.camera.lookAt(this.target.x, 0, this.target.z - m.ahead * flip);
  }

  /** Low and close on the scorer, drifting round, with the crowd behind. */
  celebrate(p: { x: number; z: number }, dt: number, first: boolean): void {
    if (first) {
      this.orbit = 0;
      this.look.set(p.x, 1.1, p.z);
    }
    this.orbit += dt;
    this.look.lerp(new THREE.Vector3(p.x, 1.1, p.z), 1 - Math.exp(-dt * 6));
    // From the middle of the pitch, so the stands fill the background.
    const a = Math.atan2(-this.look.z * 1.4, -Math.sign(this.look.x) * 14) + 0.35 - this.orbit * 0.14;
    const d = 10;
    this.camera.position.set(this.look.x + Math.cos(a) * d, 2.9 + this.orbit * 0.15, this.look.z + Math.sin(a) * d);
    this.jolt(dt);
    this.fov(34);
    this.camera.lookAt(this.look);
  }

  /** Opening sweep: along the far stand, then up and back to the match view. `t` 0..1. */
  intro(t: number, flip: number): void {
    const m = MODES[this.mode];
    const e = smooth((t - 0.45) / 0.55);
    const x = lerp(-34 + 26 * t, this.target.x, e);
    this.camera.position.set(x, lerp(3 + 6 * t, m.height, e), lerp(14 - 6 * t, this.target.z + m.back, e) * flip);
    this.fov(lerp(46, m.fov, e));
    this.look.set(lerp(x + 16, this.target.x, e), lerp(7.5, 0, e), lerp(-HALF_WIDTH - 12, this.target.z - m.ahead, e) * flip);
    this.camera.lookAt(this.look);
  }

  /** Behind the menus: a slow drift round the play. */
  menu(ball: { x: number; z: number }, dt: number): void {
    this.orbit += dt;
    this.look.lerp(new THREE.Vector3(clamp(ball.x, -34, 34), 1, clamp(ball.z, -18, 18) * 0.7), 1 - Math.exp(-dt * 1.2));
    this.target.set(this.look.x, 0, this.look.z);
    const a = Math.PI / 2 + Math.sin(this.orbit * 0.07) * 0.9;
    this.camera.position.set(this.look.x + Math.cos(a) * 19, 5.5 + Math.sin(this.orbit * 0.11) * 1.5, this.look.z + Math.sin(a) * 19);
    this.fov(38);
    // Look a little left, so the action sits beside the menu buttons.
    this.camera.lookAt(this.look.x - 4, 1.2, this.look.z);
  }

  /** Replay angles: run alongside the ball, then cut to behind the goal. */
  replay(angle: 'track' | 'goal', ball: { x: number; y: number; z: number }, goalX: number, near: number, dt: number, first: boolean): void {
    const s = Math.sign(goalX);
    const by = Math.min(ball.y, 2.5);
    if (first) this.look.set(ball.x, by, ball.z);
    this.look.lerp(new THREE.Vector3(ball.x, by, ball.z), 1 - Math.exp(-dt * 9));
    if (angle === 'track') {
      const z = clamp(this.look.z + near * 11, -HALF_WIDTH - 2.5, HALF_WIDTH + 2.5);
      this.camera.position.set(this.look.x - s * 5, 2.6, z);
      this.fov(36);
      this.camera.lookAt(this.look.x + s * 2, 0.7 + by * 0.4, this.look.z);
    } else {
      this.camera.position.set(goalX + s * (PITCH.runoffEnds - 0.6), 3.1, near * 4.2);
      this.fov(42);
      this.camera.lookAt(this.look.x * 0.75 + goalX * 0.25, 0.6 + by * 0.4, this.look.z * 0.8);
    }
  }
}
