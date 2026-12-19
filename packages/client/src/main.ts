import './style.css';
import * as THREE from 'three';
import { DT, HALF_LENGTH, HALF_WIDTH, type PlayerState, type SimSnapshot } from '@dragflick/shared';
import { Sim } from '@dragflick/sim';
import { buildPitch } from './pitch';
import { BallView, PlayerView, Selector } from './actors';
import { Input } from './input';

const CONTROLLED_ID = 9; // the home centre forward, next to the ball at push-back

async function start(): Promise<void> {
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b1d33);
  scene.fog = new THREE.Fog(0x0b1d33, 90, 220);

  const camera = new THREE.PerspectiveCamera(34, 1, 0.5, 400);

  // Lighting: sky/ground fill plus one shadow-casting "sun" that follows the play.
  scene.add(new THREE.HemisphereLight(0xcfe6ff, 0x24402a, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -22;
  sc.right = 22;
  sc.top = 22;
  sc.bottom = -22;
  sc.near = 1;
  sc.far = 120;
  sun.shadow.bias = -0.0005;
  scene.add(sun, sun.target);

  scene.add(buildPitch(renderer));

  const sim = await Sim.create();
  const input = new Input();

  let prev: SimSnapshot = sim.snapshot();
  let curr: SimSnapshot = prev;

  const playerViews = curr.players.map((p, i) => {
    const v = new PlayerView(p, i % 11 === 0);
    scene.add(v.root);
    return v;
  });
  const selector = new Selector();
  scene.add(selector.root);
  const ballView = new BallView();
  scene.add(ballView.root);

  // Broadcast camera: high on the near side, tracking a point between ball and player.
  const camTarget = new THREE.Vector3(0, 0, 0);
  const camPos = new THREE.Vector3(0, 13, 21);

  const resize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Narrow (portrait-ish) screens need a wider view.
    camera.fov = w / h < 1.2 ? 50 : 34;
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  // Keyboard users can still see the touch UI with ?touch.
  if (new URLSearchParams(location.search).has('touch')) document.body.classList.add('force-touch');

  // Android: go fullscreen on the first touch. (iOS: use Add to Home Screen.)
  window.addEventListener(
    'pointerdown',
    () => {
      if (matchMedia('(pointer: coarse)').matches && document.fullscreenEnabled && !document.fullscreenElement) {
        document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
        (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.('landscape').catch(() => {});
      }
    },
    { once: true },
  );

  const debugEl = document.getElementById('debug')!;
  let accumulator = 0;
  let last = performance.now();
  let fpsFrames = 0;
  let fpsTime = 0;
  let fps = 0;

  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const lerpAngle = (a: number, b: number, t: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;
  const interpPlayer = (a: PlayerState, b: PlayerState, t: number): PlayerState => ({
    ...b,
    x: lerp(a.x, b.x, t),
    z: lerp(a.z, b.z, t),
    facing: lerpAngle(a.facing, b.facing, t),
  });

  const frame = (now: number) => {
    const frameDt = Math.min(0.1, (now - last) / 1000);
    last = now;
    accumulator += frameDt;

    // Fixed-tick simulation; rendering interpolates between the last two ticks.
    while (accumulator >= DT) {
      prev = curr;
      sim.step(new Map([[CONTROLLED_ID, input.read()]]));
      curr = sim.snapshot();
      accumulator -= DT;
    }
    const alpha = accumulator / DT;

    let controlled: PlayerState = curr.players[CONTROLLED_ID];
    for (let i = 0; i < curr.players.length; i++) {
      const s = interpPlayer(prev.players[i], curr.players[i], alpha);
      playerViews[i].update(s);
      if (i === CONTROLLED_ID) controlled = s;
    }
    selector.update(controlled, frameDt);
    input.showCharge(curr.players[CONTROLLED_ID].charge);

    const bx = lerp(prev.ball.x, curr.ball.x, alpha);
    const by = lerp(prev.ball.y, curr.ball.y, alpha);
    const bz = lerp(prev.ball.z, curr.ball.z, alpha);
    ballView.update(bx, by, bz, curr.ball.vx, curr.ball.vz, frameDt);

    // Camera follows a blend of ball and controlled player, clamped to the pitch.
    const fx = Math.max(-HALF_LENGTH + 8, Math.min(HALF_LENGTH - 8, lerp(bx, controlled.x, 0.35)));
    const fz = Math.max(-HALF_WIDTH + 3, Math.min(HALF_WIDTH - 3, lerp(bz, controlled.z, 0.35)));
    const k = 1 - Math.exp(-frameDt * 4);
    camTarget.x += (fx - camTarget.x) * k;
    camTarget.z += (fz - camTarget.z) * k;
    camPos.set(camTarget.x, 13, camTarget.z + 21);
    camera.position.copy(camPos);
    camera.lookAt(camTarget.x, 0, camTarget.z - 1.5);

    sun.position.set(camTarget.x + 18, 40, camTarget.z + 14);
    sun.target.position.set(camTarget.x, 0, camTarget.z);

    renderer.render(scene, camera);

    fpsFrames++;
    fpsTime += frameDt;
    if (fpsTime >= 0.5) {
      fps = Math.round(fpsFrames / fpsTime);
      fpsFrames = 0;
      fpsTime = 0;
      const p = curr.players[CONTROLLED_ID];
      debugEl.textContent = `${fps} fps  tick ${curr.tick}\nspeed ${Math.hypot(p.vx, p.vz).toFixed(1)} m/s  ball ${Math.hypot(curr.ball.vx, curr.ball.vz).toFixed(1)} m/s`;
    }

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  document.getElementById('loading')!.classList.add('gone');

  // Debug hook for automated checks (Playwright).
  (window as unknown as { __game: unknown }).__game = { sim, get snapshot() { return curr; } };
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}

start().catch((err) => {
  console.error(err);
  const el = document.getElementById('loading')!;
  el.innerHTML = `DRAGFLICK<small>Could not start: ${String(err?.message ?? err)}</small>`;
});
