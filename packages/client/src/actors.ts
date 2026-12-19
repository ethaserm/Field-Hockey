// Placeholder player and ball visuals (replaced by real models in Phase 7).

import * as THREE from 'three';
import { BALL, PLAYER, type PlayerState, type TeamId } from '@dragflick/shared';

export const TEAM_COLORS: Record<TeamId, { shirt: number; shorts: number; gk: number }> = {
  0: { shirt: 0xe8463c, shorts: 0x0e2440, gk: 0x34d17a },
  1: { shirt: 0xf5c542, shorts: 0x1a1a1a, gk: 0xb04bff },
};

const SKIN = 0xd9a77c;

export class PlayerView {
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();

  constructor(state: PlayerState, isKeeper: boolean) {
    const colors = TEAM_COLORS[state.team];
    const shirtMat = new THREE.MeshStandardMaterial({ color: isKeeper ? colors.gk : colors.shirt, roughness: 0.7 });
    const shortsMat = new THREE.MeshStandardMaterial({ color: colors.shorts, roughness: 0.8 });
    const skinMat = new THREE.MeshStandardMaterial({ color: SKIN, roughness: 0.8 });

    const legs = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.17, 0.85, 10), shortsMat);
    legs.position.y = 0.43;
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(PLAYER.radius * 0.8, 0.45, 4, 10), shirtMat);
    torso.position.y = 1.15;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 10), skinMat);
    head.position.y = 1.63;
    for (const m of [legs, torso, head]) {
      m.castShadow = true;
      this.body.add(m);
    }

    // Stick: shaft from the hands down to a hook just in front-right of the feet.
    const stickMat = new THREE.MeshStandardMaterial({ color: 0x1b1b1b, roughness: 0.4 });
    const stick = new THREE.Group();
    const shaftLen = 0.95;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, shaftLen, 6), stickMat);
    shaft.position.y = shaftLen / 2;
    const hook = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.05, 0.035), stickMat);
    hook.position.set(0.05, 0.02, 0);
    stick.add(shaft, hook);
    stick.position.set(0.55, 0.03, 0.18); // forehand side (+z is the right hand when facing +x)
    stick.rotation.z = 0.75; // lean the shaft back towards the hands
    stick.castShadow = true;
    shaft.castShadow = true;
    this.body.add(stick);

    this.root.add(this.body);
  }

  update(s: PlayerState): void {
    this.root.position.set(s.x, 0, s.z);
    this.root.rotation.y = s.facing;
    // A small run lean.
    const speed = Math.hypot(s.vx, s.vz);
    this.body.rotation.z = -Math.min(0.18, speed * 0.02);
  }
}

/** Ring and arrow marking the player you control. */
export class Selector {
  readonly root = new THREE.Group();
  private readonly arrow: THREE.Mesh;
  private t = 0;

  constructor() {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.7, 32),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.02;
    this.arrow = new THREE.Mesh(
      new THREE.ConeGeometry(0.22, 0.4, 3),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    this.arrow.rotation.x = Math.PI;
    this.root.add(ring, this.arrow);
  }

  update(s: PlayerState, dt: number): void {
    this.t += dt;
    this.root.position.set(s.x, 0, s.z);
    this.arrow.position.y = 2.35 + Math.sin(this.t * 5) * 0.08;
    this.arrow.rotation.y += dt * 2;
  }
}

/** The ball is drawn larger than real so it reads on a phone screen. */
export const BALL_VISUAL_SCALE = 2.6;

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
