// The ball and on-pitch markers. Players and umpires are in character.ts.

import * as THREE from 'three';
import { BALL, type PlayerState } from '@dragflick/shared';

/** Ring and arrow marking the player you control. */
export class Selector {
  readonly root = new THREE.Group();
  private readonly arrow: THREE.Mesh;
  private t = 0;

  /** `color`: white for you; other people in an online match get their team colour. */
  constructor(color = 0xffffff, private readonly showStamina = true) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.7, 32),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    this.arrow = new THREE.Mesh(
      new THREE.ConeGeometry(0.22, 0.4, 3),
      new THREE.MeshBasicMaterial({ color }),
    );
    this.arrow.rotation.x = Math.PI;
    // Stamina arc just outside the ring (shown while it isn't full).
    this.stamina = new THREE.Mesh(
      new THREE.RingGeometry(0.76, 0.86, 48, 1, Math.PI / 2, Math.PI * 2),
      new THREE.MeshBasicMaterial({ color: 0x5fe08a, transparent: true, opacity: 0.95, depthWrite: false }),
    );
    this.stamina.rotation.x = -Math.PI / 2;
    this.stamina.position.y = 0.02;
    this.root.add(ring, this.arrow, this.stamina);
  }

  private readonly stamina: THREE.Mesh;
  private shownStamina = 1;

  update(s: PlayerState, dt: number): void {
    this.t += dt;
    this.root.position.set(s.x, 0, s.z);
    const st = Math.round(s.stamina * 50) / 50;
    if (st !== this.shownStamina) {
      this.shownStamina = st;
      this.stamina.geometry.dispose();
      this.stamina.geometry = new THREE.RingGeometry(0.76, 0.86, 48, 1, Math.PI / 2, Math.PI * 2 * Math.max(0.001, st));
      (this.stamina.material as THREE.MeshBasicMaterial).color.set(st > 0.5 ? 0x5fe08a : st > 0.25 ? 0xffb340 : 0xff5040);
    }
    this.stamina.visible = this.showStamina && st < 0.99;
    this.arrow.position.y = 2.35 + Math.sin(this.t * 5) * 0.08;
    this.arrow.rotation.y += dt * 2;
  }
}

/** The ball is drawn larger than real so it reads on a phone screen. */
export const BALL_VISUAL_SCALE = 2.3;

export class BallView {
  readonly root = new THREE.Group();
  private readonly mesh: THREE.Mesh;
  private readonly shadow: THREE.Mesh;
  private readonly halo: THREE.Mesh;

  constructor() {
    const r = BALL.radius * BALL_VISUAL_SCALE;
    this.mesh = new THREE.Mesh(
      new THREE.SphereGeometry(r, 20, 14),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, emissive: 0x222222 }),
    );
    this.mesh.castShadow = true;
    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(r * 1.3, 16),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }),
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = 0.012;
    // A faint ring on the turf so the ball is easy to find on a small screen.
    this.halo = new THREE.Mesh(
      new THREE.RingGeometry(r * 2.2, r * 3, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false }),
    );
    this.halo.rotation.x = -Math.PI / 2;
    this.root.add(this.mesh, this.shadow, this.halo);
  }

  update(x: number, y: number, z: number, vx: number, vz: number, dt: number): void {
    const r = BALL.radius * BALL_VISUAL_SCALE;
    this.mesh.position.set(x, y - BALL.radius + r, z);
    this.shadow.position.set(x, 0.012, z);
    this.halo.position.set(x, 0.014, z);
    // Fake roll so it looks alive.
    this.mesh.rotation.z -= (vx * dt) / r;
    this.mesh.rotation.x += (vz * dt) / r;
  }
}

/** Flat arrow on the turf showing where a charged strike will go. */
export class AimArrow {
  readonly root = new THREE.Group();
  private readonly shaft: THREE.Mesh;
  private readonly tip: THREE.Mesh;
  private readonly mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75, depthWrite: false });
  private static readonly COLORS = { pass: 0x7dffb0, shoot: 0xffb07a, lift: 0x8fe6ff };

  constructor() {
    this.shaft = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.16), this.mat);
    this.shaft.rotation.x = -Math.PI / 2;
    const tipShape = new THREE.Shape();
    tipShape.moveTo(0, 0.32);
    tipShape.lineTo(0.5, 0);
    tipShape.lineTo(0, -0.32);
    tipShape.closePath();
    this.tip = new THREE.Mesh(new THREE.ShapeGeometry(tipShape), this.mat);
    this.tip.rotation.x = -Math.PI / 2;
    this.root.add(this.shaft, this.tip);
    this.root.visible = false;
  }

  /** Show from (x, z) in direction (dx, dz) with `length` metres, or hide. */
  update(kind: 'pass' | 'shoot' | 'lift' | null, x: number, z: number, dx: number, dz: number, length: number): void {
    if (!kind) {
      this.root.visible = false;
      return;
    }
    this.root.visible = true;
    this.mat.color.setHex(AimArrow.COLORS[kind]);
    this.root.position.set(x, 0.03, z);
    this.root.rotation.y = Math.atan2(-dz, dx);
    this.shaft.scale.x = length;
    this.shaft.position.x = 0.35 + length / 2;
    this.tip.position.x = 0.35 + length;
  }
}

/** Pulsing ring under the teammate a pass will go to. */
export class TargetRing {
  readonly root: THREE.Mesh;
  private t = 0;

  constructor() {
    this.root = new THREE.Mesh(
      new THREE.RingGeometry(0.6, 0.8, 28),
      new THREE.MeshBasicMaterial({ color: 0x7dffb0, transparent: true, opacity: 0.85, depthWrite: false }),
    );
    this.root.rotation.x = -Math.PI / 2;
    this.root.position.y = 0.025;
    this.root.visible = false;
  }

  update(at: { x: number; z: number } | null, dt: number): void {
    this.root.visible = !!at;
    if (!at) return;
    this.t += dt;
    this.root.position.x = at.x;
    this.root.position.z = at.z;
    const s = 1 + Math.sin(this.t * 10) * 0.08;
    this.root.scale.set(s, s, s);
  }
}

/** Floating name above another person's player. */
export function nameTag() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const root = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, toneMapped: false, fog: false }));
  root.scale.set(3, 0.75, 1);
  root.renderOrder = 10;
  root.visible = false;
  let key = '';
  return {
    root,
    show(name: string, team: 0 | 1, at?: THREE.Vector3) {
      root.visible = name !== '' && !!at;
      if (!root.visible) return;
      root.position.set(at!.x, 2.35, at!.z);
      if (key === name + team) return;
      key = name + team;
      const g = c.getContext('2d')!;
      g.clearRect(0, 0, 256, 64);
      let size = 34;
      do g.font = `800 ${size--}px system-ui, sans-serif`; while (g.measureText(name).width > 220 && size > 12);
      const w = Math.min(250, g.measureText(name).width + 28);
      g.fillStyle = 'rgba(8, 20, 40, 0.72)';
      g.fillRect(128 - w / 2, 8, w, 46);
      g.fillStyle = team === 0 ? '#e8463c' : '#f5c542';
      g.fillRect(128 - w / 2, 50, w, 5);
      g.fillStyle = '#fff';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(name, 128, 31);
      tex.needsUpdate = true;
    },
  };
}
