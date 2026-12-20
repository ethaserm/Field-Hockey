import './style.css';
import * as THREE from 'three';
import {
  DT,
  HALF_LENGTH,
  HALF_WIDTH,
  emptyCommand,
  type PlayerCommand,
  type PlayerState,
  type SimEvent,
  type SimSnapshot,
  type RestartKind,
  type TeamId,
} from '@dragflick/shared';
import { Sim, TeamAI, type Difficulty } from '@dragflick/sim';
import { buildPitch } from './pitch';
import { AimArrow, BallView, PlayerView, Selector, TargetRing, TEAM_COLORS } from './actors';
import { Input } from './input';
import { Sfx } from './audio';
import { initTuningPanel, loadTuning } from './tuning-panel';
import { initControlSettings } from './settings';

const HUMAN_TEAM: TeamId = 0;
const PUSH_BACK_TAKER = 9; // the home centre forward, next to the ball at push-back
const QUARTER_KEY = 'dragflick.quarterSeconds';
const DIFFICULTY_KEY = 'dragflick.difficulty';
const TEAM_NAME = ['HOME', 'AWAY'];
const RESTART_NAME: Record<RestartKind, string> = {
  pushBack: 'PUSH-BACK',
  freeHit: 'FREE HIT',
  sixteen: '16-YARD HIT',
  longCorner: 'LONG CORNER',
};

async function start(): Promise<void> {
  loadTuning();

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
  const fiveRing = new THREE.Mesh(
    new THREE.RingGeometry(4.92, 5, 64),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, depthWrite: false }),
  );
  fiveRing.rotation.x = -Math.PI / 2;
  fiveRing.visible = false;
  scene.add(fiveRing);

  let quarterSeconds = Number(localStorage.getItem(QUARTER_KEY)) || 180;
  let difficulty = (localStorage.getItem(DIFFICULTY_KEY) as Difficulty | null) ?? 'normal';
  if (!['easy', 'normal', 'hard'].includes(difficulty)) difficulty = 'normal';
  const sim = await Sim.create({ quarterSeconds, seed: (Date.now() >>> 0) % 100000 });
  // The AI runs the away team, and your teammates when you're not controlling them.
  const ai = [new TeamAI(0, difficulty, 11), new TeamAI(1, difficulty, 29)];
  const input = new Input();
  const sfx = new Sfx();

  let controlled = PUSH_BACK_TAKER;
  let prev: SimSnapshot = sim.snapshot();
  let curr: SimSnapshot = prev;

  const playerViews = curr.players.map((p, i) => {
    const v = new PlayerView(p, i % 11 === 0);
    scene.add(v.root);
    return v;
  });
  const selector = new Selector();
  const ballView = new BallView();
  const aimArrow = new AimArrow();
  const targetRing = new TargetRing();
  scene.add(selector.root, ballView.root, aimArrow.root, targetRing.root);

  // Broadcast camera: high on the near side, tracking a point between ball and player.
  const camTarget = new THREE.Vector3(0, 0, 0);
  let shake = 0;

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

  // Top-right buttons.
  const muteBtn = document.getElementById('btn-mute')!;
  const syncMute = () => muteBtn.classList.toggle('off', sfx.muted);
  syncMute();
  muteBtn.addEventListener('click', () => {
    sfx.setMuted(!sfx.muted);
    syncMute();
  });
  // Settings and help pause the match.
  const controls = initControlSettings(input);
  let settingsOpen = false;
  const help = document.getElementById('help')!;
  let paused = false;
  let helpOpen = false;
  const updatePaused = () => (paused = settingsOpen || helpOpen);
  initTuningPanel((open) => {
    settingsOpen = open;
    updatePaused();
  });
  const setHelp = (open: boolean) => {
    helpOpen = open;
    help.hidden = !open;
    updatePaused();
    if (!open) localStorage.setItem('dragflick.seenHelp', '1');
  };
  document.getElementById('btn-help')!.addEventListener('click', () => setHelp(!helpOpen));
  document.getElementById('help-close')!.addEventListener('click', () => setHelp(false));
  input.onKey = (code) => {
    if (code === 'KeyH') setHelp(!helpOpen);
    else if (code === 'Escape' && helpOpen) setHelp(false);
  };
  // First visit: show how to play.
  if (!localStorage.getItem('dragflick.seenHelp')) setHelp(true);

  // Banner for goals, no-goals and outs.
  const banner = document.getElementById('banner')!;
  const bannerTitle = banner.querySelector('b')!;
  const bannerSub = banner.querySelector('small')!;
  let bannerTimer = 0;
  const showBanner = (title: string, sub: string, color: string, seconds: number) => {
    bannerTitle.textContent = title;
    bannerTitle.style.color = color;
    bannerSub.textContent = sub;
    banner.classList.add('show');
    bannerTimer = seconds;
  };
  const scoreEl = document.getElementById('score')!;
  const clockEl = document.getElementById('clock')!;
  const clockText = (s: SimSnapshot) => {
    if (s.phase === 'fullTime') return 'FT';
    if (s.phase === 'break' && s.clock <= 0) return s.quarter === 2 ? 'HT' : `END Q${s.quarter}`;
    // Shown as a real 15-minute hockey quarter, whatever the chosen length.
    const t = Math.ceil((s.clock / s.quarterSeconds) * 900);
    return `Q${s.quarter} ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };

  // Full-time screen.
  const ft = document.getElementById('fulltime')!;
  const lengthButtons = [...ft.querySelectorAll<HTMLButtonElement>('.lengths button')];
  const markLength = () => lengthButtons.forEach((b) => b.classList.toggle('on', Number(b.dataset.q) === quarterSeconds));
  lengthButtons.forEach((b) =>
    b.addEventListener('click', () => {
      quarterSeconds = Number(b.dataset.q);
      localStorage.setItem(QUARTER_KEY, String(quarterSeconds));
      markLength();
    }),
  );
  markLength();
  const diffButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-d]')];
  const markDifficulty = () => diffButtons.forEach((b) => b.classList.toggle('on', b.dataset.d === difficulty));
  diffButtons.forEach((b) =>
    b.addEventListener('click', () => {
      difficulty = b.dataset.d as Difficulty;
      localStorage.setItem(DIFFICULTY_KEY, difficulty);
      ai[1].difficulty = difficulty;
      ai[0].difficulty = difficulty;
      markDifficulty();
    }),
  );
  markDifficulty();
  const restartMatch = () => {
    ft.hidden = true;
    sim.resetMatch(quarterSeconds);
    ai.forEach((a) => a.reset());
    controlled = PUSH_BACK_TAKER;
    curr = prev = sim.snapshot();
    sim.drainEvents();
  };
  document.getElementById('tune-restart')!.addEventListener('click', restartMatch);
  const showFullTime = (score: [number, number]) => {
    document.getElementById('ft-score')!.textContent = `${score[0]} – ${score[1]}`;
    document.getElementById('ft-verdict')!.textContent =
      score[0] > score[1] ? 'You win!' : score[0] < score[1] ? 'You lose' : 'A draw';
    ft.hidden = false;
  };
  document.getElementById('ft-again')!.addEventListener('click', restartMatch);
  const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

  /** The opponents won the ball: if you're far away, jump to the closest teammate (like FC). */
  const autoSwitch = () => {
    if (!controls.autoSwitch()) return;
    const b = curr.ball;
    const me = curr.players[controlled];
    if (Math.hypot(me.x - b.x, me.z - b.z) < 10) return;
    const next = sim.nearestToBall(HUMAN_TEAM);
    if (next >= 0 && !sim.isKeeper(next)) controlled = next;
  };

  /** The outfield teammate most in direction (dx, dz) from the player you control. */
  const switchToward = (dx: number, dz: number): number => {
    const me = curr.players[controlled];
    const m = Math.hypot(dx, dz) || 1;
    let best = -1;
    let bestScore = Infinity;
    for (const p of curr.players) {
      if (p.team !== HUMAN_TEAM || p.id === controlled || sim.isKeeper(p.id)) continue;
      const ox = p.x - me.x;
      const oz = p.z - me.z;
      const d = Math.hypot(ox, oz) || 1;
      const ang = Math.acos(Math.max(-1, Math.min(1, (ox * dx + oz * dz) / (d * m))));
      if (ang > Math.PI / 3) continue;
      const score = ang * 20 + d * 0.3;
      if (score < bestScore) {
        bestScore = score;
        best = p.id;
      }
    }
    return best;
  };

  let hitStop = 0;
  let moveLock = false;
  const handleEvent = (e: SimEvent) => {
    switch (e.type) {
      case 'strike':
        sfx.strike(e.kind, e.speed);
        if (e.kind === 'shot' && e.speed > 26) {
          hitStop = 0.06;
          shake = Math.max(shake, 0.12);
        }
        // Pass to a teammate: control goes with the ball (like FC). The receiver ignores the
        // stick until you let go of it, so the thumb still aiming the pass doesn't run him away.
        if (e.target >= 0 && curr.players[e.player].team === HUMAN_TEAM && e.player === controlled) {
          controlled = e.target;
          moveLock = true;
        }
        break;
      case 'trap':
        sfx.trap();
        if (curr.players[e.player].team === HUMAN_TEAM) controlled = e.player;
        else autoSwitch();
        break;
      case 'tackle':
        if (e.won) {
          sfx.trap();
          if (curr.players[e.player].team === HUMAN_TEAM) input.buzz(25);
          shake = Math.max(shake, 0.08);
          if (curr.players[e.player].team === HUMAN_TEAM) controlled = e.player;
          else autoSwitch();
        } else sfx.thud(4);
        break;
      case 'save':
        sfx.thud(e.speed);
        sfx.roar(0.45);
        shake = Math.max(shake, 0.2);
        break;
      case 'drag':
        sfx.drag();
        break;
      case 'knock':
        sfx.strike('push', 6);
        break;
      case 'bounce':
        if (e.surface === 'backboard') {
          sfx.backboard(e.speed);
          shake = Math.max(shake, Math.min(0.5, e.speed / 50));
        } else if (e.surface === 'post') {
          sfx.post(e.speed);
          shake = Math.max(shake, 0.2);
        } else if (e.surface === 'board') sfx.board(e.speed);
        else if (e.surface === 'net') sfx.net();
        else sfx.thud(e.speed);
        break;
      case 'goal': {
        const c = TEAM_COLORS[e.team].shirt;
        showBanner('GOAL!', e.team === HUMAN_TEAM ? 'HOME score' : 'AWAY score', hex(c), 2.6);
        sfx.whistle(true);
        sfx.roar(1);
        shake = Math.max(shake, 0.35);
        break;
      }
      case 'noGoal':
        showBanner('NO GOAL', e.reason, '#ffffff', 2);
        sfx.whistle();
        sfx.groan();
        break;
      case 'out':
        showBanner(RESTART_NAME[e.award], `${TEAM_NAME[e.awardTeam]} ball`, hex(TEAM_COLORS[e.awardTeam].shirt), 1.3);
        sfx.whistle();
        break;
      case 'setPiece':
        // You take your own team's set pieces.
        if (e.team === HUMAN_TEAM) {
          controlled = e.taker;
          moveLock = true;
        }
        break;
      case 'quarterEnd': {
        const title = e.quarter === 4 ? 'FULL TIME' : e.quarter === 2 ? 'HALF-TIME' : `END OF Q${e.quarter}`;
        showBanner(title, `${curr.score[0]} – ${curr.score[1]}`, '#ffffff', 3);
        sfx.whistle(true);
        break;
      }
      case 'fullTime':
        sfx.roar(0.7);
        setTimeout(() => showFullTime(e.score), 2200);
        break;
    }
  };

  const debugEl = document.getElementById('debug')!;
  let accumulator = 0;
  let last = performance.now();
  let fpsFrames = 0;
  let fpsTime = 0;
  let prevSkill = false;
  let lastCmd: PlayerCommand = emptyCommand();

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

    if (hitStop > 0) hitStop -= frameDt;
    else if (!paused) accumulator += frameDt;

    // Fixed-tick simulation; rendering interpolates between the last two ticks.
    while (accumulator >= DT) {
      const cmd = input.read();
      lastCmd = cmd;
      // Switch player: the skill button when your team doesn't have the ball. Holding the
      // stick picks the teammate in that direction; otherwise the one nearest the ball.
      const hasBall = curr.possessor === controlled;
      if (cmd.skill && !prevSkill && !hasBall) {
        const dirPick = Math.hypot(cmd.moveX, cmd.moveZ) > 0.5 ? switchToward(cmd.moveX, cmd.moveZ) : -1;
        const next = dirPick >= 0 ? dirPick : sim.nearestToBall(HUMAN_TEAM, controlled);
        if (next >= 0) controlled = next;
      }
      prevSkill = cmd.skill;
      // Swipe / right-stick flick: knock-on with the ball, switch in that direction without.
      const flick = input.takeFlick();
      if (flick) {
        if (hasBall) {
          cmd.knock = true;
          cmd.moveX = flick.x;
          cmd.moveZ = flick.z;
        } else {
          const next = switchToward(flick.x, flick.z);
          if (next >= 0) controlled = next;
        }
      }
      if (moveLock) {
        if (Math.hypot(cmd.moveX, cmd.moveZ) < 0.3 || curr.possessor === controlled) moveLock = false;
        else cmd.moveX = cmd.moveZ = 0;
      }

      prev = curr;
      const cmds = new Map<number, PlayerCommand>();
      ai[0].update(sim, cmds, controlled);
      ai[1].update(sim, cmds);
      cmds.set(controlled, cmd);
      sim.step(cmds);
      curr = sim.snapshot();
      for (const e of sim.drainEvents()) handleEvent(e);
      accumulator -= DT;
    }
    const alpha = accumulator / DT;

    let me: PlayerState = curr.players[controlled];
    for (let i = 0; i < curr.players.length; i++) {
      const s = interpPlayer(prev.players[i], curr.players[i], alpha);
      playerViews[i].update(s, frameDt);
      if (i === controlled) me = s;
    }
    selector.update(me, frameDt);
    const raw = curr.players[controlled];
    input.showCharge(raw.chargeKind, raw.charge);
    input.setSkillLabel(curr.possessor === controlled ? 'DRAG' : 'SWITCH');
    const theyHaveIt = curr.possessor >= 0 && curr.players[curr.possessor].team !== HUMAN_TEAM;
    input.setPassLabel(theyHaveIt ? 'TACKLE' : 'PASS');

    const bx = lerp(prev.ball.x, curr.ball.x, alpha);
    const by = lerp(prev.ball.y, curr.ball.y, alpha);
    const bz = lerp(prev.ball.z, curr.ball.z, alpha);
    ballView.update(bx, by, bz, curr.ball.vx, curr.ball.vz, frameDt);

    // Aim arrow and pass target while a strike is charging.
    let target: { x: number; z: number } | null = null;
    if (raw.chargeKind) {
      const m = Math.hypot(lastCmd.moveX, lastCmd.moveZ);
      let dx = m > 0.2 ? lastCmd.moveX / m : Math.cos(raw.facing);
      let dz = m > 0.2 ? lastCmd.moveZ / m : -Math.sin(raw.facing);
      let length = 2 + raw.charge * 7;
      if (raw.chargeKind === 'shoot') {
        // Shots go at the goal: point the arrow there.
        const gx = HALF_LENGTH;
        const gz = Math.abs(lastCmd.moveZ) > 0.25 ? Math.max(-1, Math.min(1, lastCmd.moveZ * 1.3)) * 1.55 : -Math.sign(bz || 1) * 1.1;
        const d = Math.hypot(gx - bx, gz - bz) || 1;
        dx = (gx - bx) / d;
        dz = (gz - bz) / d;
        length = Math.min(d - 0.5, 3 + raw.charge * 9);
      } else {
        const tid = sim.findPassTarget(sim.players[controlled], dx, dz, raw.chargeKind === 'lift' ? 12 : 3, raw.chargeKind === 'lift' ? 60 : 50);
        if (tid >= 0) {
          const t = curr.players[tid];
          target = { x: t.x, z: t.z };
          const d = Math.hypot(t.x - bx, t.z - bz) || 1;
          dx = (t.x - bx) / d;
          dz = (t.z - bz) / d;
          length = Math.max(1, d - 1.2);
        }
      }
      aimArrow.update(raw.chargeKind, bx, bz, dx, dz, length);
    } else {
      aimArrow.update(null, 0, 0, 0, 0, 0);
    }
    targetRing.update(target, frameDt);

    // Camera follows a blend of ball and controlled player, clamped to the pitch.
    const fx = Math.max(-HALF_LENGTH + 8, Math.min(HALF_LENGTH - 8, lerp(bx, me.x, 0.35)));
    const fz = Math.max(-HALF_WIDTH + 3, Math.min(HALF_WIDTH - 3, lerp(bz, me.z, 0.35)));
    const k = 1 - Math.exp(-frameDt * 4);
    camTarget.x += (fx - camTarget.x) * k;
    camTarget.z += (fz - camTarget.z) * k;
    shake = Math.max(0, shake - frameDt * 1.2);
    const sx = (Math.random() - 0.5) * shake;
    const sy = (Math.random() - 0.5) * shake;
    camera.position.set(camTarget.x + sx, 13 + sy, camTarget.z + 21);
    camera.lookAt(camTarget.x + sx * 0.5, 0, camTarget.z - 1.5);

    sun.position.set(camTarget.x + 18, 40, camTarget.z + 14);
    sun.target.position.set(camTarget.x, 0, camTarget.z);

    if (bannerTimer > 0) {
      bannerTimer -= frameDt;
      if (bannerTimer <= 0) banner.classList.remove('show');
    }
    scoreEl.textContent = `${curr.score[0]} – ${curr.score[1]}`;
    clockEl.textContent = clockText(curr);
    // 5 m ring around the ball at set pieces.
    fiveRing.visible = curr.phase === 'setPiece';
    if (fiveRing.visible) fiveRing.position.set(curr.ball.x, 0.02, curr.ball.z);

    renderer.render(scene, camera);

    fpsFrames++;
    fpsTime += frameDt;
    if (fpsTime >= 0.5) {
      const fps = Math.round(fpsFrames / fpsTime);
      fpsFrames = 0;
      fpsTime = 0;
      const p = curr.players[controlled];
      debugEl.textContent = `${fps} fps\n${Math.hypot(p.vx, p.vz).toFixed(1)} m/s · ball ${Math.hypot(curr.ball.vx, curr.ball.vz).toFixed(1)}`;
    }

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  document.getElementById('loading')!.classList.add('gone');

  // Debug hook for automated checks (Playwright).
  (window as unknown as { __game: unknown }).__game = {
    sim,
    get snapshot() {
      return curr;
    },
    get controlled() {
      return controlled;
    },
  };
}

if ('serviceWorker' in navigator && import.meta.env.PROD && !location.hostname.endsWith('claudeusercontent.com')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}

start().catch((err) => {
  console.error(err);
  const el = document.getElementById('loading')!;
  el.innerHTML = `DRAGFLICK<small>Could not start: ${String(err?.message ?? err)}</small>`;
});
