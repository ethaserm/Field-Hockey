// Dev-only: poses the player model up close. Open /lab.html while `npm run dev` is running.
// Not part of the build.

import * as THREE from 'three';
import type { PlayerState } from '@dragflick/shared';
import { PlayerView, type Action, type Mood } from './character';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2a6fb0);
scene.add(new THREE.HemisphereLight(0xcfe6ff, 0x24402a, 1.1));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(6, 12, 8);
sun.castShadow = true;
Object.assign(sun.shadow.camera, { left: -12, right: 12, top: 12, bottom: -12 });
sun.shadow.mapSize.set(2048, 2048);
scene.add(sun);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshStandardMaterial({ color: 0x1c5fa8 }));
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

interface Shot { s?: Partial<PlayerState>; id?: number; ball?: [number, number, number]; has?: boolean; act?: [Action, number, number?, boolean?]; mood?: Mood; run?: number; facing?: number }
/** Pose each shot: run it for `run` seconds, playing `act` that many seconds before the end. */
export function show(shots: Shot[], cam: { yaw?: number; dist?: number; height?: number; cols?: number; gap?: number } = {}): void {
  for (const o of scene.children.filter((c) => c.userData.shot)) scene.remove(o);
  const cols = cam.cols ?? shots.length;
  const gap = cam.gap ?? 2;
  shots.forEach((sh, i) => {
    const x = ((i % cols) - (cols - 1) / 2) * gap;
    const z = Math.floor(i / cols) * 2.6;
    const st: PlayerState = {
      id: sh.id ?? 9, team: (sh.id ?? 9) >= 11 ? 1 : 0, x, z, vx: 0, vz: 0, facing: sh.facing ?? 0, charge: 0, chargeKind: null,
      ballSide: 1, sinceStrike: 99, stamina: 1, card: 0, off: 0, ...sh.s,
    };
    const v = new PlayerView(st, st.id % 11 === 0 && st.id >= 0, st.id < 0);
    const b = sh.ball ?? [0.78, 0.04, 0.3];
    const c = Math.cos(st.facing);
    const n = Math.sin(st.facing);
    const ball = { x: x + b[0] * c + b[2] * n, y: b[1], z: z - b[0] * n + b[2] * c };
    const T = sh.run ?? 1.5;
    let fired = false;
    for (let t = 0; t < T; t += 1 / 60) {
      if (sh.act && !fired && t >= T - sh.act[1]) {
        v.play(sh.act[0], sh.act[2], sh.act[3]);
        fired = true;
      }
      v.update(st, 1 / 60, { ball, hasBall: sh.has ?? false }, sh.mood ?? null);
    }
    v.root.userData.shot = true;
    scene.add(v.root);
    if (sh.ball || sh.has) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.095, 16, 12), new THREE.MeshStandardMaterial({ color: 0xffffff }));
      m.position.set(ball.x, ball.y + 0.055, ball.z);
      m.userData.shot = true;
      scene.add(m);
    }
  });
  const w = innerWidth;
  const h = innerHeight;
  renderer.setSize(w, h, false);
  const camera = new THREE.PerspectiveCamera(30, w / h, 0.1, 100);
  const yaw = cam.yaw ?? 0;
  const d = cam.dist ?? 9;
  const cz = ((Math.ceil(shots.length / cols) - 1) * 2.6) / 2;
  camera.position.set(Math.sin(yaw) * d, cam.height ?? 2, cz + Math.cos(yaw) * d);
  camera.lookAt(0, 0.85, cz);
  renderer.render(scene, camera);
}
(window as unknown as { __show: typeof show }).__show = show;
show([{}, { s: { vx: 7 } }, { has: true }]);
