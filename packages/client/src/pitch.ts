// Builds the pitch, line markings (exactly to FIH scale), goals and boards.

import * as THREE from 'three';
import { HALF_LENGTH, HALF_WIDTH, PITCH } from '@dragflick/shared';

const TOTAL_HALF_L = HALF_LENGTH + PITCH.runoffEnds;
const TOTAL_HALF_W = HALF_WIDTH + PITCH.runoffSides;
const PX_PER_M = 40;

const COLORS = {
  field: '#1f5fae',
  fieldStripe: '#1c579f',
  runoff: '#2f7d4a',
  line: '#ffffff',
};

/** Draws turf and every line marking into one canvas texture. */
function drawPitchTexture(maxSize: number): HTMLCanvasElement {
  const scale = Math.min(PX_PER_M, maxSize / (TOTAL_HALF_L * 2));
  const w = Math.round(TOTAL_HALF_L * 2 * scale);
  const h = Math.round(TOTAL_HALF_W * 2 * scale);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  // World (x, z) -> canvas pixels.
  const X = (x: number) => (x + TOTAL_HALF_L) * scale;
  const Z = (z: number) => (z + TOTAL_HALF_W) * scale;
  const M = (m: number) => m * scale;

  g.fillStyle = COLORS.runoff;
  g.fillRect(0, 0, w, h);

  // Field of play with mowing-style stripes (10 bands goal to goal).
  const bands = 10;
  const bandLen = PITCH.length / bands;
  for (let i = 0; i < bands; i++) {
    g.fillStyle = i % 2 === 0 ? COLORS.field : COLORS.fieldStripe;
    g.fillRect(X(-HALF_LENGTH + i * bandLen), Z(-HALF_WIDTH), M(bandLen) + 1, M(PITCH.width));
  }

  // Fibre grain, so the turf isn't a flat colour up close.
  const grain = document.createElement('canvas');
  grain.width = grain.height = 256;
  const gg = grain.getContext('2d')!;
  const img = gg.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const light = Math.random() < 0.5;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = light ? 255 : 0;
    img.data[i + 3] = Math.random() * (light ? 16 : 34);
  }
  gg.putImageData(img, 0, 0);
  g.fillStyle = g.createPattern(grain, 'repeat')!;
  g.fillRect(0, 0, w, h);

  g.strokeStyle = COLORS.line;
  g.fillStyle = COLORS.line;
  g.lineWidth = Math.max(2, M(PITCH.lineWidth));
  g.lineCap = 'butt';

  const line = (x1: number, z1: number, x2: number, z2: number) => {
    g.beginPath();
    g.moveTo(X(x1), Z(z1));
    g.lineTo(X(x2), Z(z2));
    g.stroke();
  };

  // Boundary, centre line and 23 m lines.
  g.strokeRect(X(-HALF_LENGTH), Z(-HALF_WIDTH), M(PITCH.length), M(PITCH.width));
  line(0, -HALF_WIDTH, 0, HALF_WIDTH);
  for (const s of [1, -1]) {
    const x23 = s * (HALF_LENGTH - PITCH.line23);
    line(x23, -HALF_WIDTH, x23, HALF_WIDTH);
  }
  // Centre spot.
  g.beginPath();
  g.arc(X(0), Z(0), M(0.1), 0, Math.PI * 2);
  g.fill();

  const halfGoal = PITCH.goalWidth / 2;
  for (const s of [-1, 1]) {
    const gx = s * HALF_LENGTH;
    // Arc angles in canvas space: canvas +y = world +z.
    const inward = s < 0 ? 0 : Math.PI;
    const drawD = (r: number) => {
      g.beginPath();
      if (s < 0) {
        g.arc(X(gx), Z(-halfGoal), M(r), -Math.PI / 2, inward);
        g.lineTo(X(gx + r), Z(halfGoal));
        g.arc(X(gx), Z(halfGoal), M(r), inward, Math.PI / 2);
      } else {
        g.arc(X(gx), Z(-halfGoal), M(r), -Math.PI / 2, -inward, true);
        g.lineTo(X(gx - r), Z(halfGoal));
        g.arc(X(gx), Z(halfGoal), M(r), inward, Math.PI / 2, true);
      }
      g.stroke();
    };
    drawD(PITCH.circleRadius);
    // Broken line 5 m outside the circle: 0.3 m marks every 3 m.
    g.setLineDash([M(0.3), M(2.7)]);
    drawD(PITCH.circleRadius + PITCH.dashedCircleOffset);
    g.setLineDash([]);

    // Penalty spot.
    g.beginPath();
    g.arc(X(gx - s * PITCH.penaltySpot), Z(0), M(0.075), 0, Math.PI * 2);
    g.fill();

    // Penalty corner marks on the backline (5 m and 10 m from the posts) and
    // long corner marks on the sidelines (5 m from the backline).
    for (const zSide of [-1, 1]) {
      for (const d of [5, 10]) {
        const z = zSide * (halfGoal + d);
        line(gx, z, gx - s * 0.3, z);
      }
      const lx = gx - s * 5;
      line(lx, zSide * HALF_WIDTH, lx, zSide * (HALF_WIDTH - 0.3));
    }
  }
  return c;
}

function netTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(255,255,255,0.9)';
  g.lineWidth = 3;
  g.strokeRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function buildGoal(side: 1 | -1): THREE.Group {
  const goal = new THREE.Group();
  const halfGoal = PITCH.goalWidth / 2;
  const postR = 0.05;
  const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 });

  const postGeo = new THREE.CylinderGeometry(postR, postR, PITCH.goalHeight, 12);
  for (const z of [halfGoal + postR, -halfGoal - postR]) {
    const post = new THREE.Mesh(postGeo, white);
    post.position.set(0, PITCH.goalHeight / 2, z);
    post.castShadow = true;
    goal.add(post);
  }
  const bar = new THREE.Mesh(new THREE.BoxGeometry(postR * 2, postR * 2, PITCH.goalWidth + postR * 4), white);
  bar.position.set(0, PITCH.goalHeight + postR, 0);
  bar.castShadow = true;
  goal.add(bar);

  const boardMat = new THREE.MeshStandardMaterial({ color: 0x0d2a52, roughness: 0.6 });
  const back = new THREE.Mesh(new THREE.BoxGeometry(0.05, PITCH.backboardHeight, PITCH.goalWidth), boardMat);
  back.position.set(side * PITCH.goalDepth, PITCH.backboardHeight / 2, 0);
  goal.add(back);
  for (const z of [halfGoal + postR, -halfGoal - postR]) {
    const sb = new THREE.Mesh(new THREE.BoxGeometry(PITCH.goalDepth, PITCH.backboardHeight, 0.05), boardMat);
    sb.position.set((side * PITCH.goalDepth) / 2, PITCH.backboardHeight / 2, z);
    goal.add(sb);
  }

  // Net: back, roof and sides.
  const tex = netTexture();
  const netMat = (rx: number, ry: number) => {
    const t = tex.clone();
    t.needsUpdate = true;
    t.repeat.set(rx, ry);
    return new THREE.MeshBasicMaterial({ map: t, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
  };
  const cell = 0.1;
  const backNet = new THREE.Mesh(new THREE.PlaneGeometry(PITCH.goalWidth, PITCH.goalHeight), netMat(PITCH.goalWidth / cell, PITCH.goalHeight / cell));
  backNet.rotation.y = Math.PI / 2;
  backNet.position.set(side * (PITCH.goalDepth + 0.03), PITCH.goalHeight / 2, 0);
  goal.add(backNet);
  const roof = new THREE.Mesh(new THREE.PlaneGeometry(PITCH.goalDepth, PITCH.goalWidth), netMat(PITCH.goalDepth / cell, PITCH.goalWidth / cell));
  roof.rotation.x = -Math.PI / 2;
  roof.position.set((side * PITCH.goalDepth) / 2, PITCH.goalHeight, 0);
  goal.add(roof);
  for (const z of [halfGoal + 0.08, -halfGoal - 0.08]) {
    const sn = new THREE.Mesh(new THREE.PlaneGeometry(PITCH.goalDepth, PITCH.goalHeight), netMat(PITCH.goalDepth / cell, PITCH.goalHeight / cell));
    sn.position.set((side * PITCH.goalDepth) / 2, PITCH.goalHeight / 2, z);
    goal.add(sn);
  }

  goal.position.x = side * HALF_LENGTH;
  return goal;
}

/** Flags at the four corners. */
function buildFlags(): THREE.Group {
  const group = new THREE.Group();
  const pole = new THREE.MeshLambertMaterial({ color: 0xf4f7fb });
  const cloth = new THREE.MeshLambertMaterial({ color: 0xff7a2f, side: THREE.DoubleSide });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.3, 6), pole);
      p.position.set(sx * HALF_LENGTH, 0.65, sz * HALF_WIDTH);
      p.castShadow = true;
      const f = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3), cloth);
      f.position.set(sx * HALF_LENGTH + 0.16, 1.14, sz * HALF_WIDTH);
      f.rotation.y = 0.35;
      group.add(p, f);
    }
  }
  return group;
}

/** Soft blotches: where the turf is wetter it shines more under the lights. */
function wetnessTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgb(0,175,0)';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 90; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const r = 14 + Math.random() * 40;
    const v = Math.random() < 0.6 ? 95 : 235;
    for (const ox of [-256, 0, 256]) {
      for (const oy of [-256, 0, 256]) {
        const grd = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        grd.addColorStop(0, `rgba(0,${v},0,0.35)`);
        grd.addColorStop(1, `rgba(0,${v},0,0)`);
        g.fillStyle = grd;
        g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(4, 2.5);
  return t;
}

export function buildPitch(renderer: THREE.WebGLRenderer): THREE.Group {
  const group = new THREE.Group();

  const maxTex = Math.min(renderer.capabilities.maxTextureSize, 4096);
  const tex = new THREE.CanvasTexture(drawPitchTexture(maxTex));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;

  const turf = new THREE.Mesh(
    new THREE.PlaneGeometry(TOTAL_HALF_L * 2, TOTAL_HALF_W * 2),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.75, roughnessMap: wetnessTexture() }),
  );
  turf.rotation.x = -Math.PI / 2;
  turf.receiveShadow = true;
  group.add(turf);

  // Ground around the arena.
  const outer = new THREE.Mesh(
    new THREE.PlaneGeometry(400, 400),
    new THREE.MeshStandardMaterial({ color: 0x1b2f49, roughness: 1 }),
  );
  outer.rotation.x = -Math.PI / 2;
  outer.position.y = -0.01;
  group.add(outer);

  group.add(buildGoal(1), buildGoal(-1), buildFlags());
  return group;
}
