// The player model: one low-poly body built in code, skinned to a flat list of bones, so each
// player is a single draw call. Colours are per-vertex, shirt numbers come from a small atlas.

import * as THREE from 'three';

/** Bones. They're all children of the root; the animator places each one directly. */
export const BONE = {
  pelvis: 0, chest: 1, head: 2,
  armL: 3, foreL: 4, armR: 5, foreR: 6,
  thighL: 7, shinL: 8, footL: 9, thighR: 10, shinR: 11, footR: 12,
  stick: 13, prop: 14,
} as const;
export const BONE_COUNT = 15;

/** Body measurements in metres (+x forward, +y up, +z the player's right). */
export const BODY = {
  hipY: 0.92, hipZ: 0.1, waistY: 1.06, shoulderY: 1.42, shoulderZ: 0.2, neckY: 1.5,
  thigh: 0.43, shin: 0.42, ankleY: 0.08, upperArm: 0.29, foreArm: 0.27, stick: 0.93,
};

export type Part =
  | 'skin' | 'hair' | 'shirt' | 'trim' | 'shorts' | 'sock' | 'sockTop' | 'shoe'
  | 'stick' | 'grip' | 'pad' | 'dark' | 'number' | 'prop';
export type HairStyle = 'short' | 'bun' | 'ponytail' | 'buzz' | 'curly';
export interface Build {
  keeper: boolean;
  hair: HairStyle;
  stick: boolean;
  /** Shirt pattern. */
  pattern: 'hoop' | 'halves' | 'plain';
}

type Weight = readonly [a: number, b: number, w: number]; // w = share of bone b
/** One ring of a loft: height, front-back radius, side radius, colour from here up to the next ring. */
interface Ring { y: number; rx: number; rz: number; part: Part; cx?: number; cz?: number; w: Weight }

class Builder {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  si: number[] = [];
  sw: number[] = [];
  parts: Part[] = [];
  idx: number[] = [];

  vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, part: Part, w: Weight, u = 0.02, v = 0.98): number {
    this.pos.push(x, y, z);
    const l = Math.hypot(nx, ny, nz) || 1;
    this.nor.push(nx / l, ny / l, nz / l);
    this.uv.push(u, v);
    this.si.push(w[0], w[1], 0, 0);
    this.sw.push(1 - w[2], w[2], 0, 0);
    this.parts.push(part);
    return this.parts.length - 1;
  }

  /** Skin a tube around stacked ellipses (bottom to top). Colour bands get crisp edges. */
  loft(rings: Ring[], segs = 10): void {
    for (let i = 0; i < rings.length - 1; i++) {
      const base = this.parts.length;
      for (const r of [i, i + 1]) {
        const R = rings[r];
        // Slope of the surface, from the neighbouring rings, tilts the normal up or down.
        const lo = rings[Math.max(0, r - 1)];
        const hi = rings[Math.min(rings.length - 1, r + 1)];
        const dy = Math.max(0.004, hi.y - lo.y);
        const slope = -((hi.rx + hi.rz - lo.rx - lo.rz) / 2) / dy;
        for (let s = 0; s <= segs; s++) {
          const a = (s / segs) * Math.PI * 2;
          const c = Math.cos(a);
          const n = Math.sin(a);
          this.vert(
            (R.cx ?? 0) + c * R.rx, R.y, (R.cz ?? 0) + n * R.rz,
            c / Math.max(R.rx, 0.01) * Math.min(R.rx, R.rz), slope, n / Math.max(R.rz, 0.01) * Math.min(R.rx, R.rz),
            rings[i].part, R.w,
          );
        }
      }
      for (let s = 0; s < segs; s++) {
        const a = base + s;
        const b = a + segs + 1;
        this.idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }

  ball(x: number, y: number, z: number, rx: number, ry: number, rz: number, part: Part, bone: number, segs = 8, rows = 6): void {
    const rings: Ring[] = [];
    for (let i = 0; i <= rows; i++) {
      const a = (i / rows) * Math.PI - Math.PI / 2;
      const c = Math.max(0.001, Math.cos(a));
      rings.push({ y: y + Math.sin(a) * ry, rx: c * rx, rz: c * rz, part, cx: x, cz: z, w: [bone, bone, 0] });
    }
    this.loft(rings, segs);
  }

  /** A box with slightly bevelled look comes free from flat normals. */
  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, part: Part, bone: number): void {
    const g = new THREE.BoxGeometry(sx, sy, sz);
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const base = this.parts.length;
    for (let i = 0; i < p.count; i++) {
      this.vert(p.getX(i) + x, p.getY(i) + y, p.getZ(i) + z, n.getX(i), n.getY(i), n.getZ(i), part, [bone, bone, 0]);
    }
    for (const i of g.getIndex()!.array) this.idx.push(base + i);
    g.dispose();
  }

  /** Round tube along a path in the x-y plane (the stick). */
  tube(path: [x: number, y: number, r: number, part: Part][], zScale: number, bone: number, segs = 7): void {
    for (let i = 0; i < path.length - 1; i++) {
      const base = this.parts.length;
      for (const k of [i, i + 1]) {
        const [x, y, r] = path[k];
        const [x0, y0] = path[Math.max(0, k - 1)];
        const [x1, y1] = path[Math.min(path.length - 1, k + 1)];
        const l = Math.hypot(x1 - x0, y1 - y0) || 1;
        const nx = -(y1 - y0) / l; // sideways within the plane
        const ny = (x1 - x0) / l;
        for (let s = 0; s <= segs; s++) {
          const a = (s / segs) * Math.PI * 2;
          const c = Math.cos(a);
          const n = Math.sin(a);
          this.vert(x + nx * c * r, y + ny * c * r, n * r * zScale, nx * c, ny * c, n, path[i][3], [bone, bone, 0]);
        }
      }
      for (let s = 0; s < segs; s++) {
        const a = base + s;
        const b = a + segs + 1;
        this.idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  }

  build(): { geometry: THREE.BufferGeometry; parts: Part[] } {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.idx);
    // Generous bounds: covers dives and raised sticks in any pose.
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 2.2);
    return { geometry: g, parts: this.parts };
  }
}

const B = BONE;
const only = (b: number): Weight => [b, b, 0];

function buildBody(o: Build): { geometry: THREE.BufferGeometry; parts: Part[] } {
  const m = new Builder();
  const k = o.keeper ? 1.14 : 1; // body armour under the shirt
  const D = BODY;

  // Torso: shorts up into the shirt.
  const pc = (w: number): Weight => [B.pelvis, B.chest, w];
  const hoop: Part = o.pattern === 'hoop' ? 'trim' : 'shirt';
  m.loft([
    { y: 0.84, rx: 0.06, rz: 0.09, part: 'shorts', w: only(B.pelvis) },
    { y: 0.86, rx: 0.115, rz: 0.165, part: 'shorts', w: only(B.pelvis) },
    { y: 0.95, rx: 0.12 * k, rz: 0.172 * k, part: 'shorts', w: only(B.pelvis) },
    { y: 0.99, rx: 0.125 * k, rz: 0.17 * k, part: 'shirt', w: pc(0.15) },
    { y: 1.06, rx: 0.115 * k, rz: 0.158 * k, part: 'shirt', w: pc(0.5) },
    { y: 1.15, rx: 0.12 * k, rz: 0.168 * k, part: hoop, w: pc(0.85) },
    { y: 1.23, rx: 0.13 * k, rz: 0.182 * k, part: 'shirt', w: only(B.chest) },
    { y: 1.33, rx: 0.132 * k, rz: 0.2 * k, part: 'shirt', w: only(B.chest) },
    { y: 1.41, rx: 0.112 * k, rz: 0.195 * k, part: 'shirt', w: only(B.chest) },
    { y: 1.455, rx: 0.085, rz: 0.13, part: 'trim', w: only(B.chest) },
    { y: 1.475, rx: 0.062, rz: 0.075, part: 'skin', w: only(B.chest) },
    { y: 1.5, rx: 0.052, rz: 0.055, part: 'skin', w: [B.chest, B.head, 0.5] },
    { y: 1.56, rx: 0.052, rz: 0.055, part: 'skin', w: only(B.head) },
  ], 14);

  // Head.
  if (o.keeper) {
    m.ball(0.012, 1.655, 0, 0.142, 0.158, 0.126, 'trim', B.head, 12, 8);
    // Cage in front of the face.
    m.ball(0.075, 1.62, 0, 0.085, 0.085, 0.09, 'skin', B.head, 8, 6);
    for (const y of [1.575, 1.61, 1.645]) m.box(0.165, y, 0, 0.012, 0.01, 0.15, 'dark', B.head);
    for (const z of [-0.055, 0, 0.055]) m.box(0.165, 1.61, z, 0.012, 0.09, 0.01, 'dark', B.head);
  } else {
    const h = only(B.head);
    m.loft([
      { y: 1.515, rx: 0.03, rz: 0.03, part: 'skin', cx: 0.045, w: h },
      { y: 1.525, rx: 0.062, rz: 0.055, part: 'skin', cx: 0.03, w: h },
      { y: 1.56, rx: 0.092, rz: 0.074, part: 'skin', cx: 0.014, w: h },
      { y: 1.61, rx: 0.106, rz: 0.084, part: 'skin', cx: 0.008, w: h },
      { y: 1.67, rx: 0.11, rz: 0.088, part: 'skin', cx: 0.004, w: h },
      { y: 1.72, rx: 0.098, rz: 0.08, part: 'skin', w: h },
      { y: 1.755, rx: 0.065, rz: 0.055, part: 'skin', w: h },
      { y: 1.77, rx: 0.002, rz: 0.002, part: 'skin', w: h },
    ], 12);
    m.ball(0.118, 1.615, 0, 0.018, 0.024, 0.014, 'skin', B.head, 6, 4); // nose
    for (const z of [-1, 1]) {
      m.ball(0.102, 1.645, z * 0.034, 0.012, 0.011, 0.014, 'dark', B.head, 6, 4);
      m.box(0.106, 1.67, z * 0.036, 0.012, 0.008, 0.034, 'hair', B.head);
      m.ball(0.0, 1.63, z * 0.09, 0.02, 0.03, 0.012, 'skin', B.head, 6, 4);
    }
    // Hair: a cap sitting back from the forehead, plus the style.
    const thick = o.hair === 'buzz' ? 0.006 : o.hair === 'curly' ? 0.035 : 0.016;
    m.loft([
      { y: 1.585, rx: 0.03, rz: 0.055, part: 'hair', cx: -0.07, w: h },
      { y: 1.6, rx: 0.06 + thick, rz: 0.078 + thick, part: 'hair', cx: -0.042, w: h },
      { y: 1.665, rx: 0.08 + thick, rz: 0.085 + thick, part: 'hair', cx: -0.036, w: h },
      { y: 1.7, rx: 0.088 + thick, rz: 0.084 + thick, part: 'hair', cx: -0.022, w: h },
      { y: 1.725, rx: 0.094 + thick, rz: 0.076 + thick, part: 'hair', cx: -0.004, w: h },
      { y: 1.75, rx: 0.082 + thick, rz: 0.068 + thick, part: 'hair', cx: -0.002, w: h },
      { y: 1.78 + thick * 0.6, rx: 0.045, rz: 0.04, part: 'hair', w: h },
      { y: 1.785 + thick, rx: 0.002, rz: 0.002, part: 'hair', w: h },
    ], 12);
    if (o.hair === 'bun') m.ball(-0.125, 1.73, 0, 0.05, 0.05, 0.05, 'hair', B.head);
    if (o.hair === 'ponytail') {
      m.ball(-0.125, 1.7, 0, 0.032, 0.032, 0.032, 'trim', B.head, 6, 4);
      m.loft([
        { y: 1.44, rx: 0.004, rz: 0.004, part: 'hair', cx: -0.175, w: h },
        { y: 1.5, rx: 0.026, rz: 0.028, part: 'hair', cx: -0.175, w: h },
        { y: 1.62, rx: 0.034, rz: 0.036, part: 'hair', cx: -0.16, w: h },
        { y: 1.7, rx: 0.022, rz: 0.024, part: 'hair', cx: -0.135, w: h },
      ], 7);
    }
  }

  for (const side of [-1, 1]) {
    const R = side > 0;
    // Arm, hanging down in the bind pose.
    const up = R ? B.armR : B.armL;
    const fo = R ? B.foreR : B.foreL;
    const cz = side * D.shoulderZ;
    const el = D.shoulderY - D.upperArm;
    const hand = el - D.foreArm;
    const aj = (w: number): Weight => [fo, up, w];
    const fat = o.keeper ? 1.2 : 1;
    const sleeve: Part = o.pattern === 'halves' && R ? 'trim' : 'shirt';
    const fore: Part = o.keeper ? 'shirt' : 'skin';
    m.loft([
      { y: hand - 0.035, rx: 0.004, rz: 0.004, part: 'skin', cz, w: only(fo) },
      { y: hand - 0.025, rx: 0.036, rz: 0.026, part: 'skin', cz, w: only(fo) },
      { y: hand + 0.02, rx: 0.04, rz: 0.03, part: 'skin', cz, w: only(fo) },
      { y: hand + 0.055, rx: 0.028 * fat, rz: 0.026 * fat, part: 'trim', cz, w: only(fo) }, // wristband
      { y: hand + 0.085, rx: 0.031 * fat, rz: 0.029 * fat, part: fore, cz, w: only(fo) },
      { y: el - 0.07, rx: 0.042 * fat, rz: 0.04 * fat, part: fore, cz, w: aj(0) },
      { y: el, rx: 0.041 * fat, rz: 0.04 * fat, part: fore, cz, w: aj(0.5) },
      { y: el + 0.07, rx: 0.045 * fat, rz: 0.045 * fat, part: o.keeper ? 'shirt' : 'skin', cz, w: aj(1) },
      { y: el + 0.1, rx: 0.047 * fat, rz: 0.047 * fat, part: 'trim', cz, w: only(up) },
      { y: el + 0.101, rx: 0.062 * fat, rz: 0.06 * fat, part: 'trim', cz, w: only(up) },
      { y: el + 0.122, rx: 0.063 * fat, rz: 0.061 * fat, part: sleeve, cz, w: only(up) },
      { y: D.shoulderY - 0.02, rx: 0.074 * fat, rz: 0.066 * fat, part: sleeve, cz, w: only(up) },
      { y: D.shoulderY + 0.03, rx: 0.058 * fat, rz: 0.05 * fat, part: sleeve, cz: cz - side * 0.012, w: [up, B.chest, 0.4] },
      { y: D.shoulderY + 0.05, rx: 0.003, rz: 0.003, part: sleeve, cz: cz - side * 0.03, w: [up, B.chest, 0.6] },
    ], 9);
    if (o.keeper) {
      // Big rectangular hand protectors.
      m.box(0.03, hand - 0.03, cz, 0.05, 0.22, 0.17, 'pad', fo);
      m.box(0.057, hand - 0.03, cz, 0.006, 0.16, 0.05, 'trim', fo);
    }

    // Leg.
    const th = R ? B.thighR : B.thighL;
    const sh = R ? B.shinR : B.shinL;
    const ft = R ? B.footR : B.footL;
    const lz = side * D.hipZ;
    const knee = D.hipY - D.thigh;
    const lj = (w: number): Weight => [sh, th, w];
    m.loft([
      { y: D.ankleY - 0.02, rx: 0.036, rz: 0.034, part: 'sock', cz: lz, w: only(ft) },
      { y: D.ankleY + 0.03, rx: 0.038, rz: 0.036, part: 'sock', cz: lz, w: [sh, ft, 0.35] },
      { y: 0.2, rx: 0.052, rz: 0.049, part: 'sock', cz: lz, w: only(sh) },
      { y: 0.33, rx: 0.066, rz: 0.06, part: 'sock', cz: lz, cx: -0.008, w: only(sh) },
      { y: 0.385, rx: 0.062, rz: 0.058, part: 'sockTop', cz: lz, cx: -0.004, w: only(sh) },
      { y: 0.425, rx: 0.06, rz: 0.057, part: 'sockTop', cz: lz, w: lj(0.1) },
      { y: 0.426, rx: 0.053, rz: 0.051, part: 'skin', cz: lz, w: lj(0.1) },
      { y: knee, rx: 0.058, rz: 0.055, part: 'skin', cz: lz, cx: 0.006, w: lj(0.5) },
      { y: knee + 0.07, rx: 0.062, rz: 0.06, part: 'skin', cz: lz, w: lj(0.95) },
      { y: 0.655, rx: 0.075, rz: 0.072, part: 'skin', cz: lz, w: only(th) },
      { y: 0.656, rx: 0.094, rz: 0.09, part: 'trim', cz: lz, w: only(th) },
      { y: 0.672, rx: 0.095, rz: 0.09, part: 'shorts', cz: lz, w: only(th) },
      { y: 0.8, rx: 0.105, rz: 0.088, part: 'shorts', cz: lz, w: only(th) },
      { y: 0.9, rx: 0.112, rz: 0.08, part: 'shorts', cz: lz * 0.9, w: [th, B.pelvis, 0.4] },
      { y: 0.95, rx: 0.09, rz: 0.06, part: 'shorts', cz: lz * 0.85, w: [th, B.pelvis, 0.8] },
    ], 10);
    // Shoe: sole plus a rounded upper.
    m.ball(0.055, 0.045, lz, 0.135, 0.042, 0.047, 'shoe', ft, 10, 6);
    m.ball(-0.02, 0.065, lz, 0.062, 0.055, 0.044, 'shoe', ft, 8, 6);
    m.box(0.045, 0.012, lz, 0.22, 0.02, 0.075, 'dark', ft);
    if (o.keeper) {
      // Leg guards and kickers.
      m.box(0.075, 0.33, lz, 0.1, 0.5, 0.23, 'pad', sh);
      m.box(0.128, 0.33, lz, 0.012, 0.42, 0.06, 'trim', sh);
      m.box(0.062, 0.6, lz, 0.075, 0.12, 0.21, 'pad', sh);
      m.box(0.08, 0.07, lz, 0.26, 0.13, 0.19, 'pad', ft);
      m.box(0.08, 0.137, lz, 0.24, 0.01, 0.05, 'trim', ft);
    }
  }

  // Shirt numbers: patches just off the chest and back, following the curve.
  const patch = (dirX: 1 | -1, y0: number, y1: number, half: number) => {
    const base = m.parts.length;
    const cols = 6;
    for (let i = 0; i <= cols; i++) {
      const t = (i / cols) * 2 - 1;
      for (const v of [0, 1]) {
        const y = y0 + (y1 - y0) * v;
        const f = (y - 1.15) / 0.18;
        const rx = (0.12 + 0.012 * Math.min(1, f)) * k + 0.007;
        const rz = (0.168 + 0.03 * Math.min(1, f)) * k + 0.007;
        const z = t * half;
        const c = Math.sqrt(Math.max(0, 1 - (z / rz) ** 2));
        // Reads left to right when you look at it from outside.
        m.vert(dirX * c * rx, y, z, dirX * c, 0.1, z / rz, 'number', only(B.chest), dirX < 0 ? (t + 1) / 2 : (1 - t) / 2, v);
      }
    }
    for (let i = 0; i < cols; i++) {
      const a = base + i * 2;
      if (dirX < 0) m.idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      else m.idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  };
  patch(-1, 1.13, 1.38, 0.125);
  patch(1, 1.22, 1.36, 0.07);

  if (o.stick) {
    // Top of the grip at the origin, shaft down -y, hook curling round to +x.
    const L = D.stick;
    m.tube([
      [0, 0.004, 0.002, 'grip'], [0, 0, 0.023, 'grip'], [0, -0.34, 0.021, 'grip'], [0, -0.341, 0.018, 'stick'],
      [0, -L + 0.2, 0.021, 'stick'], [0.001, -L + 0.07, 0.027, 'stick'], [0.016, -L + 0.022, 0.029, 'stick'],
      [0.05, -L, 0.029, 'stick'], [0.088, -L + 0.012, 0.028, 'stick'], [0.108, -L + 0.045, 0.026, 'stick'], [0.112, -L + 0.062, 0.003, 'stick'],
    ], 0.8, B.stick);
  } else {
    // Umpires: a card, tucked away (zero size) until it's shown.
    m.box(0, 0.07, 0, 0.008, 0.13, 0.09, 'prop', B.prop);
  }
  return m.build();
}

const cache = new Map<string, { geometry: THREE.BufferGeometry; parts: Part[] }>();

/** Shirt number atlas: 4×3 cells; the top-left corner is solid white for everything else. */
let atlas: THREE.Texture | null = null;
function numberAtlas(): THREE.Texture {
  if (atlas) return atlas;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 384;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 128, 128);
  g.font = '900 118px "Arial Black", Impact, system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (let n = 1; n <= 11; n++) {
    g.save();
    g.translate((n % 4) * 128 + 64, Math.floor(n / 4) * 128 + 68);
    if (n >= 10) g.scale(0.72, 1);
    g.fillText(String(n), 0, 0);
    g.restore();
  }
  atlas = new THREE.CanvasTexture(c);
  atlas.anisotropy = 4;
  return atlas;
}

let material: THREE.MeshStandardMaterial | null = null;

/** A skinned mesh for one player: shares shape with everyone of the same build, own colours and number. */
export function makeCharacterMesh(o: Build, colors: Record<Part, number>, shirtNumber: number): { mesh: THREE.SkinnedMesh; bones: THREE.Bone[]; setPart: (p: Part, hex: number) => void } {
  const key = JSON.stringify(o);
  let base = cache.get(key);
  if (!base) cache.set(key, (base = buildBody(o)));
  const { geometry: shared, parts } = base;

  const g = new THREE.BufferGeometry();
  for (const n of ['position', 'normal', 'skinIndex', 'skinWeight']) g.setAttribute(n, shared.getAttribute(n));
  g.setIndex(shared.getIndex());
  g.boundingSphere = shared.boundingSphere;
  const col = new THREE.Float32BufferAttribute(new Float32Array(parts.length * 3), 3);
  const uv = (shared.getAttribute('uv') as THREE.BufferAttribute).clone();
  const tmp = new THREE.Color();
  const cellU = (shirtNumber % 4) / 4;
  const cellV = 1 - (Math.floor(shirtNumber / 4) + 1) / 3;
  parts.forEach((p, i) => {
    tmp.setHex(colors[p]);
    col.setXYZ(i, tmp.r, tmp.g, tmp.b);
    if (p === 'number') uv.setXY(i, cellU + uv.getX(i) / 4, cellV + uv.getY(i) / 3);
  });
  g.setAttribute('color', col);
  g.setAttribute('uv', uv);

  material ??= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, map: numberAtlas(), alphaTest: 0.5 });
  const mesh = new THREE.SkinnedMesh(g, material);
  mesh.castShadow = true;
  mesh.boundingSphere = shared.boundingSphere!;

  const D = BODY;
  const el = D.shoulderY - D.upperArm;
  const knee = D.hipY - D.thigh;
  const bind: [number, number, number][] = [
    [0, D.hipY, 0], [0, D.waistY, 0], [0, D.neckY, 0],
    [0, D.shoulderY, -D.shoulderZ], [0, el, -D.shoulderZ], [0, D.shoulderY, D.shoulderZ], [0, el, D.shoulderZ],
    [0, D.hipY, -D.hipZ], [0, knee, -D.hipZ], [0, D.ankleY, -D.hipZ],
    [0, D.hipY, D.hipZ], [0, knee, D.hipZ], [0, D.ankleY, D.hipZ],
    [0, 0, 0], [0, 0, 0],
  ];
  const bones = bind.map(() => new THREE.Bone());
  const inverses = bind.map(([x, y, z]) => new THREE.Matrix4().makeTranslation(-x, -y, -z));
  for (const b of bones) mesh.add(b);
  mesh.bind(new THREE.Skeleton(bones, inverses), new THREE.Matrix4());
  return {
    mesh,
    bones,
    setPart: (p, hex) => {
      tmp.setHex(hex);
      parts.forEach((q, i) => q === p && col.setXYZ(i, tmp.r, tmp.g, tmp.b));
      col.needsUpdate = true;
    },
  };
}
