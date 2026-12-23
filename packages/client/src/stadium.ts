// Everything around the pitch: stands, crowd, LED boards, floodlights, sky and the match lighting.

import * as THREE from 'three';
import { HALF_LENGTH, HALF_WIDTH, PITCH } from '@dragflick/shared';
import { TEAM_COLORS } from './character';
import { CLUBS, css, ink, matchup } from './teams';

export type TimeOfDay = 'day' | 'dusk' | 'night';
export type Quality = 'low' | 'medium' | 'high';

const EDGE_X = HALF_LENGTH + PITCH.runoffEnds;
const EDGE_Z = HALF_WIDTH + PITCH.runoffSides;

interface Look {
  top: number; horizon: number; fog: [number, number];
  hemi: [sky: number, ground: number, strength: number];
  sun: [color: number, strength: number, x: number, y: number, z: number];
  lamps: number;
  exposure: number;
}
const LOOKS: Record<TimeOfDay, Look> = {
  day: { top: 0x2f7fd6, horizon: 0xc4e2fa, fog: [140, 420], hemi: [0xdcecff, 0x47634c, 1.35], sun: [0xfff2dc, 2.7, 18, 40, 14], lamps: 0, exposure: 1.02 },
  dusk: { top: 0x1f2c5c, horizon: 0xff9a62, fog: [130, 380], hemi: [0xe6e0ff, 0x33405f, 1.35], sun: [0xffcfa0, 3.0, -28, 28, 14], lamps: 0.7, exposure: 1.08 },
  night: { top: 0x040915, horizon: 0x16294c, fog: [120, 340], hemi: [0xb2caff, 0x1c2b44, 0.95], sun: [0xf4f8ff, 2.9, 14, 40, 18], lamps: 1, exposure: 1.1 },
};
const DENSITY: Record<Quality, number> = { low: 0.28, medium: 0.55, high: 0.9 };

/** Made-up sponsors. */
const SPONSORS = ['DRAGFLICK', 'NORDVALE WATER', 'KESTREL STICKS', 'PUDDLE ENERGY', 'OAK & ASTRO', 'TURFWORKS', 'BRIGHTMERE FM', 'SIXTEEN YARD COFFEE'];

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** One stand's slope: rows of steps, an optional upper tier. Local space: +z away from the pitch. */
interface Tier { z: number; y: number; rows: number; depth: number; rise: number }
const LOWER: Tier = { z: 3.4, y: 1.1, rows: 13, depth: 0.85, rise: 0.42 };
const UPPER: Tier = { z: 16.2, y: 9.6, rows: 10, depth: 0.85, rise: 0.56 };

/** A stand's concrete, as the extruded outline of its steps. */
function standGeometry(length: number, tiers: Tier[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const c = new THREE.Color();
  const quad = (a: number[], b: number[], d: number[], e: number[], hex: number) => {
    const i = pos.length / 3;
    pos.push(...a, ...b, ...d, ...e);
    c.setHex(hex);
    for (let k = 0; k < 4; k++) col.push(c.r, c.g, c.b);
    idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  const L = length / 2;
  for (const t of tiers) {
    // Front wall.
    const base = t === tiers[0] ? 0 : t.y - 1.5;
    quad([-L, base, t.z], [L, base, t.z], [L, t.y, t.z], [-L, t.y, t.z], t === tiers[0] ? 0x14263f : 0xe9eef5);
    for (let r = 0; r < t.rows; r++) {
      const z = t.z + r * t.depth;
      const y = t.y + r * t.rise;
      quad([-L, y, z], [L, y, z], [L, y, z + t.depth], [-L, y, z + t.depth], 0x6a7a92);
      quad([-L, y, z + t.depth], [L, y, z + t.depth], [L, y + t.rise, z + t.depth], [-L, y + t.rise, z + t.depth], r % 2 ? 0x2f66b0 : 0x2a5a9e); // seat backs
    }
    // Closed ends.
    const z1 = t.z + t.rows * t.depth;
    const y1 = t.y + t.rows * t.rise;
    for (const s of [-1, 1]) {
      const x = s * L;
      const p = [[x, base, t.z], [x, base, z1], [x, y1, z1], [x, t.y, t.z]];
      if (s < 0) p.reverse();
      quad(p[0], p[1], p[2], p[3], 0x1b2b42);
    }
  }
  // Back wall up to the top row.
  const last = tiers[tiers.length - 1];
  const zb = last.z + last.rows * last.depth;
  const yb = last.y + last.rows * last.rise + 2.2;
  quad([-L, 0, zb], [L, 0, zb], [L, yb, zb], [-L, yb, zb], 0x182840);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A seated fan: torso, head and two arms (tucked in until something happens). */
function fanGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const part: number[] = []; // (skin?, arm?)
  const idx: number[] = [];
  const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, skin: number, arm: number) => {
    const g = new THREE.BoxGeometry(sx, sy, sz);
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const base = pos.length / 3;
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i) + x, p.getY(i) + y, p.getZ(i) + z);
      nor.push(n.getX(i), n.getY(i), n.getZ(i));
      part.push(skin, arm);
    }
    // Skip the undersides and backs: nobody sees them.
    g.getIndex()!.array.forEach((i) => {
      const face = Math.floor(i / 4);
      if (face !== 3 && face !== 5) idx.push(base + i);
    });
    g.dispose();
  };
  box(0, 0.32, 0, 0.42, 0.62, 0.26, 0, 0);
  box(0, 0.76, 0, 0.2, 0.24, 0.2, 1, 0);
  box(-0.24, 0.42, 0, 0.09, 0.42, 0.1, 0, 1);
  box(0.24, 0.42, 0, 0.09, 0.42, 0.1, 0, 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 2));
  g.setIndex(idx);
  return g;
}

interface Side { root: THREE.Group; crowd: THREE.InstancedMesh; total: number; hidden: (c: THREE.Vector3) => boolean }

const goalBoard = (team: 0 | 1) =>
  canvasTexture(1024, 64, (g) => {
    const shirt = TEAM_COLORS[team].shirt;
    g.fillStyle = css(shirt);
    g.fillRect(0, 0, 1024, 64);
    g.fillStyle = ink(shirt);
    g.font = 'italic 900 52px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let i = 0; i < 4; i++) g.fillText('GOAL!', 128 + i * 256, 35);
  });

export class Stadium {
  /** Seats in each stand: [whose fan (-1 neutral), wears the trim colour, brightness]. */
  private readonly fans: { mesh: THREE.InstancedMesh; who: [number, boolean, number][] }[] = [];
  private readonly shells: THREE.MeshLambertMaterial[] = [];

  /** Two different clubs are playing: new colours for the crowd, benches, boards and big screen. */
  setTeams(): void {
    const col = new THREE.Color();
    for (const { mesh, who } of this.fans) {
      who.forEach(([team, trim, light], i) => {
        if (team < 0) return;
        const k = TEAM_COLORS[team as 0 | 1];
        mesh.setColorAt(i, col.setHex(trim ? k.trim : k.shirt).multiplyScalar(light));
      });
      mesh.instanceColor!.needsUpdate = true;
    }
    this.shells.forEach((m, t) => m.color.setHex(TEAM_COLORS[t as 0 | 1].shirt));
    const showing = this.ledGoal.indexOf(this.led.map as (typeof this.ledGoal)[number]);
    for (const t of [0, 1] as const) {
      this.ledGoal[t].dispose();
      this.ledGoal[t] = goalBoard(t);
      this.ledGoal[t].wrapS = THREE.RepeatWrapping;
    }
    if (showing >= 0) this.led.map = this.ledSponsors;
    this.screenKey = '';
  }

  readonly sun = new THREE.DirectionalLight();
  private readonly hemi = new THREE.HemisphereLight();
  private readonly sides: Side[] = [];
  private readonly uniforms = { uTime: { value: 0 }, uExcite: { value: new THREE.Vector2() }, uGlow: { value: 0 } };
  private readonly sky: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private readonly lamps: THREE.MeshBasicMaterial;
  private readonly halos: THREE.SpriteMaterial;
  private readonly led: THREE.MeshBasicMaterial;
  private readonly ledSponsors: THREE.Texture;
  private readonly ledGoal: [THREE.Texture, THREE.Texture];
  private goalFlash = 0;
  private readonly screenCanvas = document.createElement('canvas');
  private readonly screenTex: THREE.CanvasTexture;
  private screenKey = '';
  private readonly sunDir = new THREE.Vector3();
  private shadowSize = 0;
  time: TimeOfDay = 'night';

  constructor(private readonly scene: THREE.Scene, private readonly renderer: THREE.WebGLRenderer) {
    scene.fog = new THREE.Fog(0, 100, 300);
    this.sun.castShadow = true;
    Object.assign(this.sun.shadow.camera, { left: -24, right: 24, top: 22, bottom: -22, near: 1, far: 120 });
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.02;
    scene.add(this.hemi, this.sun, this.sun.target);

    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(330, 24, 14),
      new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: { top: { value: new THREE.Color() }, horizon: { value: new THREE.Color() }, stars: { value: 0 } },
        vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform float stars; varying vec3 vP;
          float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
          void main(){
            float k = pow(clamp(vP.y * 1.5, 0.0, 1.0), 0.6);
            vec3 c = mix(horizon, top, k);
            c += stars * k * step(0.9985, h(floor(normalize(vP) * 170.0))) * 0.7;
            gl_FragColor = vec4(c, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.sky.renderOrder = -1;
    scene.add(this.sky);

    // ---- stands
    const concrete = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const roofMat = new THREE.MeshLambertMaterial({ color: 0xdfe7f1, side: THREE.DoubleSide });
    const fan = fanGeometry();
    const fanMat = this.crowdMaterial();
    const add = (length: number, tiers: Tier[], x: number, z: number, rotY: number, hidden: Side['hidden']) => {
      const root = new THREE.Group();
      root.position.set(x, 0, z);
      root.rotation.y = rotY;
      root.add(new THREE.Mesh(standGeometry(length, tiers), concrete));
      if (tiers.length > 1) {
        // Cantilever roof over the upper tier.
        const last = tiers[tiers.length - 1];
        const zb = last.z + last.rows * last.depth;
        const yb = last.y + last.rows * last.rise + 5.5;
        const roof = new THREE.Mesh(new THREE.BoxGeometry(length + 2, 0.35, 15), roofMat);
        roof.position.set(0, yb, zb - 7);
        roof.rotation.x = -0.06;
        root.add(roof);
        const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.35, yb, 0.5), roofMat, 8);
        const m = new THREE.Matrix4();
        for (let i = 0; i < 8; i++) posts.setMatrixAt(i, m.makeTranslation(((i + 0.5) / 8 - 0.5) * length, yb / 2, zb + 0.3));
        root.add(posts);
      }
      const { mesh, total } = this.buildCrowd(fan, fanMat, length, tiers, rotY, x);
      root.add(mesh);
      scene.add(root);
      this.sides.push({ root, crowd: mesh, total, hidden });
    };
    const longSide = EDGE_X * 2 - 4;
    const endSide = EDGE_Z * 2 - 2;
    // Hide whichever stand the camera is sitting in.
    add(longSide, [LOWER, UPPER], 0, -EDGE_Z, Math.PI, (c) => c.z < -EDGE_Z);
    add(longSide, [LOWER, UPPER], 0, EDGE_Z, 0, (c) => c.z > EDGE_Z);
    add(endSide, [LOWER], EDGE_X, 0, Math.PI / 2, (c) => c.x > EDGE_X);
    add(endSide, [LOWER], -EDGE_X, 0, -Math.PI / 2, (c) => c.x < -EDGE_X);

    // ---- LED boards (they line up with the physics boards)
    this.ledSponsors = canvasTexture(2048, 64, (g) => {
      const w = 2048 / SPONSORS.length;
      const bg = ['#e8463c', '#0e2440', '#f5c542', '#123a6b', '#0f7a4a', '#101418', '#5a2ea6', '#0e2440'];
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      SPONSORS.forEach((s, i) => {
        g.fillStyle = bg[i];
        g.fillRect(i * w, 0, w, 64);
        g.fillStyle = i === 2 ? '#1a1a1a' : '#fff';
        let size = 40;
        do g.font = `italic 900 ${size--}px system-ui, sans-serif`; while (g.measureText(s).width > w - 24);
        g.fillText(s, (i + 0.5) * w, 35);
      });
    });
    this.ledGoal = [goalBoard(0), goalBoard(1)];
    for (const t of [this.ledSponsors, ...this.ledGoal]) t.wrapS = THREE.RepeatWrapping;
    this.led = new THREE.MeshBasicMaterial({ map: this.ledSponsors, side: THREE.DoubleSide });
    scene.add(new THREE.Mesh(this.boardGeometry(), this.led));

    // ---- floodlights at the corners
    this.lamps = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
    this.halos = new THREE.SpriteMaterial({
      map: canvasTexture(128, 128, (g) => {
        const r = g.createRadialGradient(64, 64, 2, 64, 64, 64);
        r.addColorStop(0, 'rgba(255,255,255,1)');
        r.addColorStop(0.2, 'rgba(220,235,255,0.45)');
        r.addColorStop(1, 'rgba(200,220,255,0)');
        g.fillStyle = r;
        g.fillRect(0, 0, 128, 128);
      }),
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    const mast = new THREE.MeshLambertMaterial({ color: 0x8b98a8 });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const t = new THREE.Group();
        t.position.set(sx * (EDGE_X + 9), 0, sz * (EDGE_Z + 9));
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.7, 34, 8), mast);
        pole.position.y = 17;
        const head = new THREE.Group();
        head.position.y = 35;
        head.lookAt(t.position.x * -1 * 0.4 + 0, 0, 0);
        const frame = new THREE.Mesh(new THREE.BoxGeometry(7, 4.4, 0.4), mast);
        frame.position.z = -0.3;
        const lamps = new THREE.InstancedMesh(new THREE.CircleGeometry(0.55, 12), this.lamps, 15);
        const m = new THREE.Matrix4();
        for (let i = 0; i < 15; i++) lamps.setMatrixAt(i, m.makeTranslation(((i % 5) - 2) * 1.35, (Math.floor(i / 5) - 1) * 1.35, 0));
        head.add(frame, lamps);
        const halo = new THREE.Sprite(this.halos);
        halo.scale.setScalar(26);
        halo.position.y = 35;
        t.add(pole, head, halo);
        scene.add(t);
        head.updateWorldMatrix(true, false);
        head.lookAt(0, 0, 0);
      }
    }

    // ---- big screens at both ends
    this.screenCanvas.width = 512;
    this.screenCanvas.height = 256;
    this.screenTex = new THREE.CanvasTexture(this.screenCanvas);
    this.screenTex.colorSpace = THREE.SRGBColorSpace;
    const screenMat = new THREE.MeshBasicMaterial({ map: this.screenTex });
    for (const s of [-1, 1]) {
      const x = s * (EDGE_X + 15.5);
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.8, 9, 17), mast);
      box.position.set(x + s * 0.5, 13.5, 0);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(16, 8), screenMat);
      face.position.set(x, 13.5, 0);
      face.rotation.y = (-s * Math.PI) / 2;
      scene.add(box, face);
    }

    this.buildDugouts();
    this.setTime('night');
  }

  /** Lit crowd with a vertex-shader bounce, so thousands of fans cost one draw call a stand. */
  private crowdMaterial(): THREE.MeshLambertMaterial {
    const m = new THREE.MeshLambertMaterial({ color: 0xffffff });
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.uniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>
          attribute vec2 aPart; attribute vec3 aFan; // aFan: random, home share, away share
          uniform float uTime; uniform vec2 uExcite;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float ex = clamp(aFan.y * uExcite.x + aFan.z * uExcite.y, 0.0, 1.0);
          float beat = uTime * (7.0 + aFan.x * 4.0) + aFan.x * 40.0;
          float up = smoothstep(0.1, 0.6, ex * (0.65 + 0.7 * aFan.x)); // some stand up sooner than others
          transformed.y += up * (0.28 + 0.16 * abs(sin(beat))) + 0.012 * sin(uTime * 1.3 + aFan.x * 60.0);
          transformed.y += aPart.y * up * (0.42 + 0.1 * sin(beat * 1.7));
          transformed.x += 0.02 * sin(uTime * 0.7 + aFan.x * 90.0);`)
        .replace('#include <color_vertex>', `#include <color_vertex>
          vec3 skin = mix(vec3(0.75, 0.48, 0.31), vec3(0.16, 0.075, 0.04), fract(aFan.x * 7.3));
          vColor.rgb = mix(vColor.rgb, skin, aPart.x);`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uGlow;')
        .replace('#include <opaque_fragment>', 'outgoingLight += diffuseColor.rgb * uGlow;\n#include <opaque_fragment>');
    };
    return m;
  }

  private buildCrowd(fan: THREE.BufferGeometry, mat: THREE.Material, length: number, tiers: Tier[], rotY: number, sideX: number): { mesh: THREE.InstancedMesh; total: number } {
    const seats: [number, number, number][] = [];
    const pitch = 0.62;
    const n = Math.floor((length - 1) / pitch);
    for (const t of tiers) {
      for (let r = 0; r < t.rows; r++) {
        for (let i = 0; i < n; i++) {
          if (i % 28 < 2) continue; // aisles
          seats.push([(i - (n - 1) / 2) * pitch, t.y + r * t.rise, t.z + (r + 0.5) * t.depth]);
        }
      }
    }
    // Shuffled, so showing only the first few hundred still fills the stand evenly.
    let seed = 7 + Math.round(rotY * 100) + sideX;
    const rnd = () => (seed = (seed * 16807 + 11) % 2147483647) / 2147483647;
    seed = Math.abs(seed) + 1;
    for (let i = seats.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [seats[i], seats[j]] = [seats[j], seats[i]];
    }
    const g = fan.clone();
    const info = new Float32Array(seats.length * 3);
    const mesh = new THREE.InstancedMesh(g, mat, seats.length);
    const m = new THREE.Matrix4();
    const rot = new THREE.Matrix4().makeRotationY(Math.PI); // face the pitch
    const col = new THREE.Color();
    const neutral = [0xdfe5ec, 0x32435c, 0x7d8ea3, 0x3a6ea8, 0x93a86c, 0xb65c4a, 0x23272e, 0xc9b79a];
    const who: [number, boolean, number][] = [];
    seats.forEach(([x, y, z], i) => {
      m.copy(rot).setPosition(x + (rnd() - 0.5) * 0.1, y, z);
      mesh.setMatrixAt(i, m);
      // Home fans fill one half of the ground, away fans the other.
      const worldX = Math.abs(sideX) > 1 ? sideX : x * Math.cos(rotY);
      const homeEnd = clamp01(0.5 - worldX / 60);
      const r = rnd();
      const fanOf = r < 0.62 ? (rnd() < homeEnd ? 0 : 1) : -1;
      if (fanOf < 0) col.setHex(neutral[Math.floor(rnd() * neutral.length)]);
      const trim = fanOf >= 0 && rnd() >= 0.8;
      if (fanOf >= 0) col.setHex(trim ? TEAM_COLORS[fanOf as 0 | 1].trim : TEAM_COLORS[fanOf as 0 | 1].shirt);
      const light = 0.7 + rnd() * 0.35;
      col.multiplyScalar(light);
      who.push([fanOf, trim, light]);
      mesh.setColorAt(i, col);
      info.set([rnd(), fanOf === 0 ? 1 : fanOf < 0 ? 0.55 : 0, fanOf === 1 ? 1 : fanOf < 0 ? 0.55 : 0], i * 3);
    });
    g.setAttribute('aFan', new THREE.InstancedBufferAttribute(info, 3));
    mesh.frustumCulled = false;
    this.fans.push({ mesh, who });
    return { mesh, total: seats.length };
  }

  /** One strip round the pitch, with the adverts running along it. */
  private boardGeometry(): THREE.BufferGeometry {
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    const h = 0.85;
    const run = 52; // metres per texture repeat
    // Facing inwards, each side reads left to right.
    const corners: [number, number, number, number][] = [
      [-EDGE_X, -EDGE_Z, EDGE_X, -EDGE_Z], [EDGE_X, -EDGE_Z, EDGE_X, EDGE_Z],
      [EDGE_X, EDGE_Z, -EDGE_X, EDGE_Z], [-EDGE_X, EDGE_Z, -EDGE_X, -EDGE_Z],
    ];
    for (const [x0, z0, x1, z1] of corners) {
      const i = pos.length / 3;
      const u = Math.hypot(x1 - x0, z1 - z0) / run;
      pos.push(x0, 0, z0, x1, 0, z1, x1, h, z1, x0, h, z0);
      uv.push(0, 0, u, 0, u, 1, 0, 1);
      idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    return g;
  }

  /** Team benches behind the far boards. */
  private buildDugouts(): void {
    for (const [x, team] of [[-14, 0], [14, 1]] as const) {
      const g = new THREE.Group();
      g.position.set(x, 0, -EDGE_Z - 1.9);
      const shell = new THREE.MeshLambertMaterial({ color: TEAM_COLORS[team].shirt, side: THREE.DoubleSide });
      this.shells.push(shell);
      const roof = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 8, 10, 1, true, -Math.PI * 0.5, Math.PI * 0.62), shell);
      roof.rotation.z = Math.PI / 2;
      roof.rotation.y = 0;
      roof.position.set(0, 0.55, 0.35);
      const bench = new THREE.Mesh(new THREE.BoxGeometry(7.4, 0.45, 0.5), new THREE.MeshLambertMaterial({ color: 0x20304a }));
      bench.position.set(0, 0.35, 0);
      g.add(roof, bench);
      this.scene.add(g);
    }
  }

  setTime(t: TimeOfDay): void {
    this.time = t;
    const l = LOOKS[t];
    const u = this.sky.material.uniforms;
    u.top.value.setHex(l.top);
    u.horizon.value.setHex(l.horizon);
    u.stars.value = t === 'night' ? 1 : 0;
    const fog = this.scene.fog as THREE.Fog;
    fog.color.setHex(l.horizon).lerp(new THREE.Color(l.top), 0.25);
    [fog.near, fog.far] = l.fog;
    this.hemi.color.setHex(l.hemi[0]);
    this.hemi.groundColor.setHex(l.hemi[1]);
    this.hemi.intensity = l.hemi[2];
    this.sun.color.setHex(l.sun[0]);
    this.sun.intensity = l.sun[1];
    this.sunDir.set(l.sun[2], l.sun[3], l.sun[4]);
    this.lamps.color.setScalar(0.35 + 0.65 * (l.lamps > 0 ? 1 : 0));
    this.halos.opacity = l.lamps;
    this.halos.visible = l.lamps > 0;
    this.uniforms.uGlow.value = t === 'night' ? 0.05 : 0;
    this.led.color.setScalar(t === 'day' ? 0.85 : 1.15);
    this.renderer.toneMappingExposure = l.exposure;
  }

  setQuality(q: Quality): void {
    for (const s of this.sides) s.crowd.count = Math.round(s.total * DENSITY[q]);
    const size = q === 'high' ? 2048 : 1024;
    if (size !== this.shadowSize) {
      this.shadowSize = size;
      this.sun.shadow.mapSize.set(size, size);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
  }

  /** Get fans going: 1 = goal, 0.4 = a good chance. */
  excite(team: 0 | 1 | -1, amount: number): void {
    const e = this.uniforms.uExcite.value;
    if (team !== 1) e.x = Math.max(e.x, amount);
    if (team !== 0) e.y = Math.max(e.y, amount);
  }

  goal(team: 0 | 1): void {
    this.uniforms.uExcite.value.set(0, 0);
    this.excite(team, 1.5);
    this.goalFlash = 6;
    this.led.map = this.ledGoal[team];
  }

  /** Big screen: redrawn only when the text changes. */
  setScreen(score: string, clock: string, title = ''): void {
    const key = score + clock + title;
    if (key === this.screenKey) return;
    this.screenKey = key;
    const g = this.screenCanvas.getContext('2d')!;
    g.fillStyle = '#081428';
    g.fillRect(0, 0, 512, 256);
    const [home, away] = [TEAM_COLORS[0].shirt, TEAM_COLORS[1].shirt];
    g.fillStyle = css(home);
    g.fillRect(0, 0, 256, 62);
    g.fillStyle = css(away);
    g.fillRect(256, 0, 256, 62);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = '900 38px system-ui, sans-serif';
    g.fillStyle = ink(home);
    g.fillText(CLUBS[matchup[0]].code, 128, 33);
    g.fillStyle = ink(away);
    g.fillText(CLUBS[matchup[1]].code, 384, 33);
    g.fillStyle = '#fff';
    g.font = `italic 900 ${title ? 92 : 112}px system-ui, sans-serif`;
    g.fillText(title || score, 256, 138);
    g.font = '700 34px system-ui, sans-serif';
    g.fillStyle = '#9fc3ee';
    g.fillText(clock, 256, 225);
    this.screenTex.needsUpdate = true;
  }

  update(dt: number, camera: THREE.Camera, focusX: number, focusZ: number): void {
    this.uniforms.uTime.value += dt;
    this.uniforms.uExcite.value.multiplyScalar(Math.exp(-dt * 0.28));
    this.sun.position.set(focusX, 0, focusZ).add(this.sunDir);
    this.sun.target.position.set(focusX, 0, focusZ);
    for (const s of this.sides) s.root.visible = !s.hidden(camera.position);
    this.sky.position.copy(camera.position);
    if (this.goalFlash > 0 && (this.goalFlash -= dt) <= 0) this.led.map = this.ledSponsors;
    if (this.led.map) this.led.map.offset.x += dt * (this.goalFlash > 0 ? 0.12 : 0.008);
  }
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** Water flying off the turf when the ball is struck hard. */
export class Spray {
  readonly root: THREE.Points;
  private readonly n = 160;
  private readonly pos = new Float32Array(this.n * 3).fill(-10);
  private readonly vel = new Float32Array(this.n * 3);
  private readonly life = new Float32Array(this.n);
  private next = 0;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.root = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xe6f4ff, size: 0.07, transparent: true, opacity: 0.75, depthWrite: false }));
    this.root.frustumCulled = false;
  }

  burst(x: number, z: number, vx: number, vz: number, count: number): void {
    for (let i = 0; i < count; i++) {
      const k = this.next;
      this.next = (k + 1) % this.n;
      this.pos.set([x + (Math.random() - 0.5) * 0.2, 0.04, z + (Math.random() - 0.5) * 0.2], k * 3);
      const f = 0.06 + Math.random() * 0.2;
      this.vel.set([vx * f + (Math.random() - 0.5) * 1.8, 0.8 + Math.random() * 2.2, vz * f + (Math.random() - 0.5) * 1.8], k * 3);
      this.life[k] = 0.7;
    }
  }

  update(dt: number): void {
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const j = i * 3;
      this.vel[j + 1] -= 9.8 * dt;
      for (let a = 0; a < 3; a++) this.pos[j + a] += this.vel[j + a] * dt;
      if (this.life[i] <= 0 || this.pos[j + 1] < 0) {
        this.life[i] = 0;
        this.pos[j + 1] = -10;
      }
    }
    this.root.geometry.getAttribute('position').needsUpdate = true;
  }
}
