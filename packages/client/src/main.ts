import './style.css';
import * as THREE from 'three';
import {
  DT,
  HALF_LENGTH,
  HALF_WIDTH,
  attackDir,
  emptyCommand,
  type GameMode,
  type PlayerCommand,
  type PlayerState,
  type SimEvent,
  type SimSnapshot,
  type RestartKind,
  type TeamId,
} from '@dragflick/shared';
import { Sim, TeamAI, inCircle, type Difficulty } from '@dragflick/sim';
import { buildPitch } from './pitch';
import { AimArrow, BallView, Selector, TargetRing } from './actors';
import { PlayerView, TEAM_COLORS, Umpires } from './character';
import { Input } from './input';
import { Sfx } from './audio';
import { initTuningPanel, loadTuning } from './tuning-panel';
import { initControlSettings } from './settings';
import { Switcher, passTargetFor } from './switcher';
import { GuestSession, HostSession, makeHuman, type Human } from './net/session';
import type { Channel } from './net/channel';
import { initOnline, type LobbyView } from './online';
const QUARTER_KEY = 'dragflick.quarterSeconds';
const DIFFICULTY_KEY = 'dragflick.difficulty';
const TEAM_NAME = ['HOME', 'AWAY'];
const RESTART_NAME: Record<RestartKind, string> = {
  pushBack: 'PUSH-BACK',
  freeHit: 'FREE HIT',
  sixteen: '16-YARD HIT',
  longCorner: 'LONG CORNER',
  shortCorner: 'SHORT CORNER',
  stroke: 'PENALTY STROKE',
  shootout: 'SHOOTOUT',
};

/** What to do at the big set pieces: [attacking, defending]. */
const HINTS: Partial<Record<RestartKind, [string, string]>> = {
  shortCorner: ['PASS to push it out, then SHOOT, or hold LIFT to drag flick', 'Run out as soon as the ball is played'],
  stroke: ['Hold SHOOT for power and height, joystick picks the side', 'You are the keeper: dive up or down as they flick'],
  shootout: ['8 seconds: beat the keeper', 'You are the keeper: rush out and TACKLE'],
};
const CARDS = ['', 'GREEN CARD', 'YELLOW CARD', 'RED CARD'];
const CARD_COLORS = ['', '#3ecf6b', '#ffd23e', '#ff4438'];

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
  const sim = await Sim.create({ quarterSeconds, shootouts: true, seed: (Date.now() >>> 0) % 100000 });
  // The AI runs the away team, and your teammates when you're not controlling them.
  const ai = [new TeamAI(0, difficulty, 11), new TeamAI(1, difficulty, 29)];
  const input = new Input();
  const sfx = new Sfx();


  // Everyone playing. Offline it's just you; hosting online, guests are added as they join.
  const humans: Human[] = [];
  const local = makeHuman('local', 'You', 0, humans);
  humans.push(local);
  let role: 'offline' | 'host' | 'guest' = 'offline';
  let hostSession: HostSession | null = null;
  let guest: GuestSession | null = null;
  /** The team you play for (guests in versus are AWAY). */
  let myTeam: TeamId = 0;
  /** Guests in versus see the pitch from the other side, so they attack to the right too. */
  let flip = 1;
  /** Who you control (guests: as the host last said, or as just asked for). */
  let controlled = local.sw.controlled;
  let prev: SimSnapshot = sim.snapshot();
  let curr: SimSnapshot = prev;

  const playerViews = curr.players.map((p, i) => {
    const v = new PlayerView(p, i % 11 === 0);
    scene.add(v.root);
    return v;
  });
  const selector = new Selector();
  // Rings under the other people in an online match.
  const otherMarkers = [0, 1, 2].map(() => {
    const m = new Selector(0xffd24a, false);
    m.root.visible = false;
    scene.add(m.root);
    return m;
  });
  const umpires = new Umpires();
  scene.add(umpires.root);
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
  let onlineOpen = false;
  // Pausing only works offline: an online match keeps going.
  const updatePaused = () => (paused = role === 'offline' && (settingsOpen || helpOpen || onlineOpen));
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
  const showBanner = (title: string, sub: string, color: string, seconds: number, slim = false) => {
    banner.classList.toggle('slim', slim);
    bannerTitle.textContent = title;
    bannerTitle.style.color = color;
    bannerSub.textContent = sub;
    banner.classList.add('show');
    bannerTimer = seconds;
  };
  const scoreEl = document.getElementById('score')!;
  const clockEl = document.getElementById('clock')!;
  const clockText = (s: SimSnapshot) => {
    if (s.shootout && s.phase !== 'fullTime') return `SHOOTOUT ${s.shootout.goals[0]}–${s.shootout.goals[1]} · ${s.shootout.time.toFixed(1)}`;
    if (s.phase === 'fullTime') return 'FT';
    if (s.phase === 'break' && s.clock <= 0) return s.quarter === 2 ? 'HT' : `END Q${s.quarter}`;
    // Shown as a real 15-minute hockey quarter, whatever the chosen length.
    const t = Math.ceil((s.clock / s.quarterSeconds) * 900);
    return `Q${s.quarter} ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };

  // Full-time screen.
  const ft = document.getElementById('fulltime')!;
  const ftAgain = document.getElementById('ft-again')!;
  const ftWait = document.getElementById('ft-wait')!;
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
  /** A fresh match on this device's sim (offline, or as the host). */
  const resetLocalMatch = () => {
    ft.hidden = true;
    sim.resetMatch(quarterSeconds);
    ai.forEach((a) => a.reset());
    humans.forEach((h) => h.sw.reset());
    controlled = local.sw.controlled;
    curr = prev = sim.snapshot();
    sim.drainEvents();
  };
  const restartMatch = () => {
    if (role === 'guest') return;
    resetLocalMatch();
    hostSession?.startMatch();
  };
  document.getElementById('tune-restart')!.addEventListener('click', restartMatch);
  const showFullTime = (score: [number, number], so: [number, number] | null) => {
    document.getElementById('ft-score')!.textContent = `${score[0]} – ${score[1]}`;
    const mine = (so ?? score)[myTeam];
    const theirs = (so ?? score)[1 - myTeam];
    document.getElementById('ft-verdict')!.textContent = mine > theirs ? 'You win!' : mine < theirs ? 'You lose' : 'A draw';
    if (so) document.getElementById('ft-verdict')!.textContent += ` (${so[0]} – ${so[1]} in the shootout)`;
    const isGuest = role === 'guest';
    ftAgain.hidden = isGuest;
    ftWait.hidden = !isGuest;
    ft.querySelectorAll<HTMLElement>('.lengths').forEach((el) => (el.style.display = isGuest ? 'none' : ''));
    ft.hidden = false;
  };
  ftAgain.addEventListener('click', restartMatch);
  const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;
  const isMine = (player: number) => curr.players[player]?.team === myTeam;

  // ------------------------------------------------------------------ online

  // Guests pick who to switch to with the same rules, using the host's picture of the match.
  let guestOthers: number[] = [];
  const guestSw = new Switcher(1, () => guestOthers);
  const netPill = document.getElementById('net-pill')!;

  const setRole = (r: typeof role) => {
    role = r;
    document.body.classList.toggle('net-guest', r === 'guest');
    netPill.hidden = r === 'offline';
    updatePaused();
  };
  const endOnline = () => {
    hostSession?.leave();
    guest?.leave();
    hostSession = null;
    guest = null;
    humans.splice(1);
    myTeam = 0;
    flip = 1;
    setRole('offline');
  };
  const online = initOnline({
    host(ch: Channel, code: string, mode: GameMode, name: string) {
      endOnline();
      local.name = name;
      hostSession = new HostSession(ch, code, mode, name, humans);
      setRole('host');
      resetLocalMatch();
    },
    join(ch: Channel, code: string, name: string) {
      endOnline();
      guest = new GuestSession(ch, code, name, performance.now());
      setRole('guest');
      ft.hidden = true;
    },
    start() {
      if (!hostSession) return;
      resetLocalMatch();
      hostSession.startMatch();
    },
    leave() {
      online.unadvertise();
      endOnline();
      resetLocalMatch();
    },
    view(): LobbyView | null {
      if (hostSession) {
        const live = hostSession.epoch > 0;
        return {
          role: 'host',
          code: hostSession.code,
          mode: hostSession.mode,
          message: live
            ? 'Match in progress. Others can still join with the code.'
            : humans.length === 1
              ? 'Send this code to a friend. They open the game, tap ONLINE and type it in. Waiting for players…'
              : 'Ready when you are.',
          players: humans.map((h) => ({ name: h.name, team: h.team, you: h === local })),
          canStart: true,
          live,
        };
      }
      if (guest) {
        const g = guest;
        const msg: Record<typeof g.status, [string, boolean]> = {
          searching: [`Looking for match ${g.code}…`, false],
          notFound: [`No match found with code ${g.code}. Check the code, and that the host still has the page open.`, true],
          full: ['That match is full.', true],
          lobby: [`You're in! Waiting for ${g.hostName} to start the match.`, false],
          live: [`Match in progress · ${Math.round(g.rtt)} ms`, false],
          hostLeft: ['The host left the match.', true],
        };
        const [message, warn] = msg[g.status];
        return {
          role: 'guest',
          code: g.code,
          mode: g.mode,
          message,
          warn,
          players: g.hu.map(([team, ctl, name], i) => ({ name: i === 0 ? `${name} (host)` : name, team, you: i > 0 && team === g.team && ctl === g.ctl })),
          canStart: false,
          live: g.status === 'live',
        };
      }
      return null;
    },
    onOpen(open: boolean) {
      onlineOpen = open;
      updatePaused();
    },
  });

  // ------------------------------------------------------------------ events

  let hitStop = 0;
  const cardEl = document.getElementById('card')!;
  let cardTimer = 0;
  /** Who is celebrating (after a goal or a win), and the scorer the camera goes to. */
  let happyTeam: TeamId | null = null;
  let scorer = -1;
  let lastShooter: [number, number] = [-1, -1];
  let sinceGoal = 0;
  /** A keeper goes for the ball: which way, and high or low. */
  const keeperSave = (id: number, x: number, y: number, z: number) => {
    const p = curr.players[id];
    if (!p || playerViews[id].busy) return;
    const right = (x - p.x) * Math.sin(p.facing) + (z - p.z) * Math.cos(p.facing);
    playerViews[id].play('save', right < 0 ? -1 : 1, y > 0.55 || Math.abs(right) > 0.95);
  };
  /** Sounds, shakes and banners. (Who you control is handled by the Switcher.) */
  const handleEvent = (e: SimEvent) => {
    switch (e.type) {
      case 'strike':
        sfx.strike(e.kind, e.speed);
        playerViews[e.player]?.play(e.kind === 'shot' ? 'hit' : e.kind === 'lift' ? 'flick' : e.kind);
        if (curr.players[e.player]) lastShooter[curr.players[e.player].team] = e.player;
        if (e.kind === 'shot' && e.speed > 26) {
          if (role !== 'guest') hitStop = 0.06;
          shake = Math.max(shake, 0.12);
        }
        break;
      case 'trap':
        sfx.trap();
        playerViews[e.player]?.play('trap');
        break;
      case 'tackle':
        playerViews[e.player]?.play('tackle');
        if (e.won) {
          sfx.trap();
          if (isMine(e.player)) input.buzz(25);
          shake = Math.max(shake, 0.08);
        } else sfx.thud(4);
        break;
      case 'save':
        keeperSave(e.player, curr.ball.x, curr.ball.y, curr.ball.z);
        sfx.thud(e.speed);
        sfx.roar(0.45);
        shake = Math.max(shake, 0.2);
        break;
      case 'drag':
        sfx.drag();
        playerViews[e.player]?.play('drag');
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
        showBanner('GOAL!', `${TEAM_NAME[e.team]} score`, hex(c), 1.7);
        happyTeam = e.team;
        scorer = lastShooter[e.team];
        sinceGoal = 0;
        umpires.signal('goal', curr.ball.x, -Math.sign(curr.ball.x));
        sfx.whistle(true);
        sfx.roar(e.team === myTeam ? 1 : 0.5);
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
        umpires.signal('direct', curr.ball.x, attackDir(e.awardTeam));
        sfx.whistle();
        break;
      case 'foul':
        showBanner(RESTART_NAME[e.award], `${e.reason} · ${TEAM_NAME[e.awardTeam]} ball`, hex(TEAM_COLORS[e.awardTeam].shirt), 1.8);
        umpires.signal(e.award === 'freeHit' ? 'direct' : 'corner', curr.ball.x, attackDir(e.awardTeam));
        if (e.reason.includes('ackle')) {
          // Whoever was hacked goes stumbling.
          const o = curr.players[e.player];
          const hurt = curr.players.find((p) => p.team !== o.team && Math.hypot(p.x - o.x, p.z - o.z) < 2.5);
          if (hurt) playerViews[hurt.id].play('stumble', hurt.id % 2 ? 1 : -1);
        }
        sfx.whistle(e.award === 'stroke' || e.award === 'shortCorner');
        if (e.award !== 'freeHit') sfx.roar(0.4);
        break;
      case 'advantage':
        showBanner('ADVANTAGE', 'Play on', hex(TEAM_COLORS[e.team].shirt), 0.9);
        break;
      case 'card':
        umpires.signal('card', curr.ball.x, 1, e.card);
        cardEl.textContent = `${CARDS[e.card]} · ${TEAM_NAME[curr.players[e.player]?.team ?? 0]} ${(e.player % 11) + 1}`;
        cardEl.style.setProperty('--card', CARD_COLORS[e.card] ?? '');
        cardEl.hidden = false;
        cardTimer = 4;
        break;
      case 'setPiece': {
        const hint = HINTS[e.kind];
        if (hint) showBanner(RESTART_NAME[e.kind], hint[e.team === myTeam ? 0 : 1], hex(TEAM_COLORS[e.team].shirt), 3.2, true);
        break;
      }
      case 'quarterEnd': {
        const title = e.quarter === 4 ? 'FULL TIME' : e.quarter === 2 ? 'HALF-TIME' : `END OF Q${e.quarter}`;
        showBanner(title, `${curr.score[0]} – ${curr.score[1]}`, '#ffffff', 3);
        sfx.whistle(true);
        break;
      }
      case 'fullTime': {
        const [h, a] = e.shootout ?? e.score;
        happyTeam = h === a ? null : h > a ? 0 : 1;
        scorer = -1;
        sfx.roar(0.7);
        setTimeout(() => showFullTime(e.score, e.shootout), 2600);
        break;
      }
    }
  };

  const debugEl = document.getElementById('debug')!;
  let accumulator = 0;
  let last = performance.now();
  let fpsFrames = 0;
  let fpsTime = 0;
  let prevSkill = false;
  let lastCmd: PlayerCommand = emptyCommand();
  let guestStatus = '';
  let guestMatch = 0;

  /** This tick's buttons, turned into pitch directions (flipped for the far-side view). */
  const readCommand = (): PlayerCommand => {
    const cmd = input.read();
    cmd.moveX *= flip;
    cmd.moveZ *= flip;
    return cmd;
  };

  /** Switch-player button and swipes. `sw` holds the rules; `take` makes the switch. */
  const handleSwitching = (cmd: PlayerCommand, sw: Switcher, take: (id: number) => void, knock: (x: number, z: number) => void) => {
    const hasBall = curr.possessor === controlled;
    // The skill button switches when you don't have the ball. Holding the stick picks the
    // teammate in that direction; otherwise the one nearest the ball.
    if (cmd.skill && !prevSkill && !hasBall) {
      const dirPick = Math.hypot(cmd.moveX, cmd.moveZ) > 0.5 ? sw.toward(curr, cmd.moveX, cmd.moveZ) : -1;
      const next = dirPick >= 0 ? dirPick : sw.nearest(curr);
      if (next >= 0) take(next);
    }
    prevSkill = cmd.skill;
    // Swipe / right-stick flick: knock-on with the ball, switch in that direction without.
    const flick = input.takeFlick();
    if (flick) {
      if (hasBall) knock(flick.x * flip, flick.z * flip);
      else {
        const next = sw.toward(curr, flick.x * flip, flick.z * flip);
        if (next >= 0) take(next);
      }
    }
  };

  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const lerpAngle = (a: number, b: number, t: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;
  const interpPlayer = (a: PlayerState, b: PlayerState, t: number): PlayerState => ({
    ...b,
    x: lerp(a.x, b.x, t),
    z: lerp(a.z, b.z, t),
    facing: lerpAngle(a.facing, b.facing, t),
  });

  /** Run the real match: offline, or as the host. */
  const stepLocalMatch = (frameDt: number, now: number) => {
    if (hitStop > 0) hitStop -= frameDt;
    else if (!paused) accumulator += frameDt;
    local.sw.auto = controls.autoSwitch();

    if (hostSession) {
      const { joined, left } = hostSession.poll(curr);
      for (const h of joined) if (hostSession.epoch > 0) showBanner(`${h.name} joined`, TEAM_NAME[h.team], hex(TEAM_COLORS[h.team].shirt), 2);
      for (const h of left) showBanner(`${h.name} left`, 'The AI takes over', '#ffffff', 2);
      if (hostSession.epoch === 0) accumulator = 0; // waiting in the lobby
    }

    while (accumulator >= DT) {
      const cmd = readCommand();
      handleSwitching(
        cmd,
        local.sw,
        (id) => (local.sw.controlled = id),
        (x, z) => {
          cmd.knock = true;
          cmd.moveX = x;
          cmd.moveZ = z;
        },
      );
      lastCmd = cmd;
      prev = curr;
      const cmds = new Map<number, PlayerCommand>();
      for (const t of [0, 1] as TeamId[]) ai[t].update(sim, cmds, humans.filter((h) => h.team === t).map((h) => h.sw.controlled));
      for (const h of humans) {
        const c = h === local ? cmd : hostSession!.takeCommand(h);
        cmds.set(h.sw.controlled, h.sw.filter(c, curr));
      }
      sim.step(cmds);
      curr = sim.snapshot();
      for (const e of sim.drainEvents()) {
        for (const h of humans) h.sw.onEvent(e, curr);
        hostSession?.record(e, curr.tick);
        handleEvent(e);
      }
      hostSession?.publish(curr, now);
      accumulator -= DT;
    }
    if (hostSession && hostSession.epoch === 0) hostSession.publish(null, now);
    controlled = local.sw.controlled;
    return accumulator / DT;
  };

  /** Watch the host's match and send our buttons. */
  const stepGuest = (g: GuestSession, frameDt: number, now: number) => {
    g.poll(now);
    if (g.status !== guestStatus) {
      if (g.status === 'hostLeft' || g.status === 'notFound' || g.status === 'full') online.setOpen(true);
      if (g.status === 'live' && guestStatus === 'lobby' && online.open) online.setOpen(false);
      if (g.status === 'lobby' || g.status === 'live') {
        myTeam = g.team;
        flip = myTeam === 1 ? -1 : 1;
        guestSw.team = myTeam;
      }
      guestStatus = g.status;
    }
    if (g.newMatch !== guestMatch) {
      guestMatch = g.newMatch;
      ft.hidden = true;
    }
    controlled = g.controlled(now);
    guestOthers = g.hu.filter(([t, c]) => t === myTeam && c !== controlled).map(([, c]) => c);
    guestSw.controlled = controlled;

    accumulator += frameDt;
    while (accumulator >= DT) {
      const cmd = readCommand();
      if (controlled >= 0 && g.status === 'live') {
        handleSwitching(
          cmd,
          guestSw,
          (id) => g.requestSwitch(id, now),
          (x, z) => g.knock(x, z),
        );
      }
      lastCmd = cmd;
      g.send(cmd, now);
      accumulator -= DT;
    }
    const r = g.buf.advance(frameDt);
    if (!r) return 0;
    prev = r.a;
    curr = r.b;
    for (const e of g.takeEvents()) handleEvent(e);
    if (curr.phase !== 'fullTime' && !ft.hidden && role === 'guest') ft.hidden = true;
    return r.t;
  };

  let zoom = 1;
  let pillTime = 0;
  const frame = (now: number) => {
    const frameDt = Math.min(0.1, (now - last) / 1000);
    last = now;

    const alpha = guest ? stepGuest(guest, frameDt, now) : stepLocalMatch(frameDt, now);
    if (controlled < 0 || !curr.players[controlled]) controlled = myTeam === 0 ? 9 : 20;

    const bx = lerp(prev.ball.x, curr.ball.x, alpha);
    const by = lerp(prev.ball.y, curr.ball.y, alpha);
    const bz = lerp(prev.ball.z, curr.ball.z, alpha);
    if (curr.phase !== 'goal' && curr.phase !== 'fullTime') happyTeam = null;
    sinceGoal += frameDt;
    // Keepers go for shots just before they arrive (saved or not).
    const bv = curr.ball;
    if (curr.phase === 'play' && curr.possessor < 0 && Math.hypot(bv.vx, bv.vz) > 11) {
      const k = curr.players[bv.vx > 0 ? 11 : 0]; // each keeper guards the goal behind them
      const t = (k.x - bv.x) / bv.vx;
      const z = bv.z + bv.vz * t;
      if (t > 0 && t < 0.2 && Math.abs(z - k.z) < 2.6 && Math.abs(z) < 3) keeperSave(k.id, k.x, Math.max(0, bv.y + bv.vy * t - 4.9 * t * t), z);
    }
    const ballScene = { x: bx, y: by, z: bz };
    let me: PlayerState = curr.players[controlled];
    for (let i = 0; i < curr.players.length; i++) {
      const s = interpPlayer(prev.players[i], curr.players[i], alpha);
      const mood = happyTeam === null || s.off > 0 ? null : s.team === happyTeam ? 'celebrate' : 'dejected';
      playerViews[i].update(s, frameDt, { ball: ballScene, hasBall: curr.possessor === i }, mood);
      if (i === controlled) me = s;
    }
    selector.root.visible = curr.phase !== 'goal' && curr.phase !== 'fullTime';
    selector.update(me, frameDt);
    // Markers under the other people playing.
    const others: number[] = guest
      ? guest.hu.map(([, c]) => c).filter((c) => c !== controlled)
      : humans.filter((h) => h !== local).map((h) => h.sw.controlled);
    otherMarkers.forEach((m, i) => {
      const id = others[i];
      m.root.visible = id !== undefined && id >= 0 && !!curr.players[id] && selector.root.visible;
      if (m.root.visible) m.update(interpPlayer(prev.players[id], curr.players[id], alpha), frameDt);
    });
    const raw = curr.players[controlled];
    input.showCharge(raw.chargeKind, raw.charge);
    input.setSkillLabel(curr.possessor === controlled ? 'DRAG' : 'SWITCH');
    const theyHaveIt = curr.possessor >= 0 && curr.players[curr.possessor].team !== myTeam;
    input.setPassLabel(theyHaveIt ? 'TACKLE' : 'PASS');

    umpires.update(bx, by, bz, frameDt);
    ballView.update(bx, by, bz, curr.ball.vx, curr.ball.vz, frameDt);

    // Aim arrow and pass target while a strike is charging.
    let target: { x: number; z: number } | null = null;
    if (raw.chargeKind) {
      const m = Math.hypot(lastCmd.moveX, lastCmd.moveZ);
      let dx = m > 0.2 ? lastCmd.moveX / m : Math.cos(raw.facing);
      let dz = m > 0.2 ? lastCmd.moveZ / m : -Math.sin(raw.facing);
      let length = 2 + raw.charge * 7;
      const flicking = raw.chargeKind === 'lift' && raw.charge >= 0.25 && inCircle(raw.team, bx, bz);
      if (raw.chargeKind === 'shoot' || flicking) {
        // Shots go at the goal: point the arrow there.
        const gx = attackDir(raw.team) * HALF_LENGTH;
        const gz = Math.abs(lastCmd.moveZ) > 0.25 ? Math.max(-1, Math.min(1, lastCmd.moveZ * 1.3)) * 1.55 : -Math.sign(bz || 1) * 1.1;
        const d = Math.hypot(gx - bx, gz - bz) || 1;
        dx = (gx - bx) / d;
        dz = (gz - bz) / d;
        length = Math.min(d - 0.5, 3 + raw.charge * 9);
      } else {
        const lift = raw.chargeKind === 'lift';
        const tid = passTargetFor(curr, controlled, dx, dz, lift ? 12 : 3, lift ? 60 : 50);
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
    // Guests on the away team watch from the far side, so they attack to the right too.
    let lookX = lerp(bx, me.x, 0.35);
    let lookZ = lerp(bz, me.z, 0.35);
    // Keep the goal in frame for corners, strokes and one-on-ones.
    const fixed = curr.setPiece?.kind === 'shortCorner' || curr.setPiece?.kind === 'stroke';
    const oneOnOne = curr.shootout !== null && curr.phase !== 'fullTime';
    if (fixed || oneOnOne || curr.corner) {
      const goalX = Math.sign(bx || 1) * HALF_LENGTH;
      lookX = lerp(goalX, bx, 0.4) - (curr.corner ? Math.sign(goalX) * 4 : 0);
      lookZ = bz * (curr.corner ? 0.25 : 0.5);
    }
    // After a goal, go in close on the scorer.
    const star = curr.phase === 'goal' && sinceGoal > 0.8 && scorer >= 0 ? curr.players[scorer] : null;
    if (star) {
      lookX = star.x;
      lookZ = star.z;
    }
    const fx = Math.max(-HALF_LENGTH + 5, Math.min(HALF_LENGTH - 5, lookX));
    const fz = Math.max(-HALF_WIDTH + 3, Math.min(HALF_WIDTH - 3, lookZ));
    const k = 1 - Math.exp(-frameDt * 4);
    camTarget.x += (fx - camTarget.x) * k;
    camTarget.z += (fz - camTarget.z) * k;
    shake = Math.max(0, shake - frameDt * 1.2);
    const sx = (Math.random() - 0.5) * shake;
    const sy = (Math.random() - 0.5) * shake;
    // Closer for strokes and corners.
    const wantZoom = star ? 0.5 : curr.setPiece?.kind === 'stroke' ? 0.75 : curr.corner || oneOnOne ? 0.9 : 0.88;
    zoom += (wantZoom - zoom) * (1 - Math.exp(-frameDt * 2.5));
    camera.position.set(camTarget.x + sx, 13 * zoom + sy, camTarget.z + 21 * zoom * flip);
    camera.lookAt(camTarget.x + sx * 0.5, 0, camTarget.z - 1.5 * flip);

    sun.position.set(camTarget.x + 18, 40, camTarget.z + 14);
    sun.target.position.set(camTarget.x, 0, camTarget.z);

    if (cardTimer > 0 && (cardTimer -= frameDt) <= 0) cardEl.hidden = true;
    if (bannerTimer > 0) {
      bannerTimer -= frameDt;
      if (bannerTimer <= 0) banner.classList.remove('show');
    }
    scoreEl.textContent = `${curr.score[0]} – ${curr.score[1]}`;
    clockEl.textContent = clockText(curr);
    // 5 m ring around the ball at set pieces.
    fiveRing.visible = curr.phase === 'setPiece' && !HINTS[curr.setPiece?.kind ?? 'freeHit'];
    if (fiveRing.visible) fiveRing.position.set(curr.ball.x, 0.02, curr.ball.z);

    renderer.render(scene, camera);

    pillTime += frameDt;
    if (pillTime > 0.5) {
      pillTime = 0;
      if (hostSession) {
        netPill.textContent = `HOST ${hostSession.code} · ${humans.length} ${humans.length === 1 ? 'player' : 'players'}`;
        netPill.classList.remove('bad');
      } else if (guest) {
        const ok = guest.status === 'live' || guest.status === 'lobby';
        netPill.textContent = ok ? `${guest.code} · ${Math.round(guest.rtt)} ms` : `${guest.code} · ${guest.status === 'searching' ? 'connecting…' : 'disconnected'}`;
        netPill.classList.toggle('bad', !ok || guest.rtt > 220);
      }
    }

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
    get role() {
      return role;
    },
    get guest() {
      return guest;
    },
    get host() {
      return hostSession;
    },
    get humans() {
      return humans;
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
