// Placeholder player and ball visuals (replaced by real models in Phase 7).

import * as THREE from 'three';
import { BALL, HALF_LENGTH, HALF_WIDTH, PLAYER, type PlayerState, type TeamId } from '@dragflick/shared';

export const TEAM_COLORS: Record<TeamId, { shirt: number; shorts: number; gk: number }> = {
  0: { shirt: 0xe8463c, shorts: 0x0e2440, gk: 0x34d17a },
  1: { shirt: 0xf5c542, shorts: 0x1a1a1a, gk: 0xb04bff },
};

const SKIN = 0xd9a77c;

export class PlayerView {
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();

  constructor(state: PlayerState, isKeeper: boolean, kit?: { shirt: number; shorts: number }) {
    const colors = kit ? { ...kit, gk: kit.shirt } : TEAM_COLORS[state.team];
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

    // Stick: a shaft of fixed length from the hands to the head, posed every frame.
    const stickMat = new THREE.MeshStandardMaterial({ color: 0x1b1b1b, roughness: 0.4 });
    this.shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1, 6), stickMat);
    this.shaft.castShadow = true;
    this.hook = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.05, 0.04), stickMat);
    this.hook.castShadow = true;
    this.body.add(this.shaft, this.hook);

    if (kit) this.shaft.visible = this.hook.visible = false; // umpires don't carry a stick
    this.root.add(this.body);
  }

  private readonly shaft: THREE.Mesh;
  private readonly hook: THREE.Mesh;
  private readonly head = new THREE.Vector3(0.75, 0.04, 0.3);
  private readonly tmpTarget = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private static readonly UP = new THREE.Vector3(0, 1, 0);
  private static readonly ANCHOR = new THREE.Vector3(0.12, 1.02, 0.08);

  update(s: PlayerState, dt: number): void {
    this.root.position.set(s.x, 0, s.z);
    this.root.rotation.y = s.facing;
    // A small run lean.
    const speed = Math.hypot(s.vx, s.vz);
    this.body.rotation.z = -Math.min(0.18, speed * 0.02);

    // Where the stick head should be (local space: +x forward, +z right hand).
    const side = s.ballSide;
    const t = this.tmpTarget.set(0.76, 0.04, 0.3 * side);
    if (s.chargeKind === 'lift') {
      t.lerp(this.tmpDir.set(0.45, 0.02, 0.32 * side), s.charge);
    } else if (s.chargeKind) {
      // Backswing: the head rises behind the player as the strike charges.
      const back = s.chargeKind === 'shoot' ? 1 : 0.7;
      t.lerp(this.tmpDir.set(-0.2, 0.95, 0.6), s.charge * back);
    }
    let rate = 18;
    if (s.sinceStrike < 0.28) {
      // Follow-through after a strike.
      const k = 1 - s.sinceStrike / 0.28;
      t.lerp(this.tmpDir.set(1.05, 0.75, -0.15), k);
      rate = 40;
    }
    this.head.lerp(t, 1 - Math.exp(-dt * rate));

    // Shaft from the head towards the hands, always the same length.
    const dir = this.tmpDir.copy(PlayerView.ANCHOR).sub(this.head).normalize();
    const len = 0.98;
    this.shaft.position.copy(this.head).addScaledVector(dir, len / 2);
    this.shaft.quaternion.setFromUnitVectors(PlayerView.UP, dir);
    this.shaft.scale.set(1, len, 1);
    this.hook.position.copy(this.head);
  }
}

/** Two umpires, one per half, jogging along with play on opposite sides of the pitch. */
export class Umpires {
  readonly root = new THREE.Group();
  private readonly list = [1, -1].map((side) => {
    const state: PlayerState = {
      id: -1, team: 0, x: side * 12, z: -side * (HALF_WIDTH - 5), vx: 0, vz: 0, facing: 0,
      charge: 0, chargeKind: null, ballSide: 1, sinceStrike: 99, stamina: 1, card: 0, off: 0,
    };
    const view = new PlayerView(state, false, { shirt: 0x35c9e8, shorts: 0x101820 });
    this.root.add(view.root);
    return { side, state, view };
  });

  update(bx: number, bz: number, dt: number): void {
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
      s.facing = Math.atan2(-(bz - s.z), bx - s.x); // always watching the ball
      u.view.update(s, dt);
    }
  }
}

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
