import './style.css';
import * as THREE from 'three';
import {
  BALL,
  DT,
  HALF_LENGTH,
  attackDir,
  emptyCommand,
  type GameMode,
  type PlayerCommand,
  type PlayerState,
  type SimEvent,
  type SimSnapshot,
  type RestartKind,
  type TeamId,
  PHRASES,
  cleanCode,
  cleanName,
} from '@dragflick/shared';
import { Sim, TeamAI, inCircle, type Difficulty } from '@dragflick/sim';
import { buildPitch } from './pitch';
import { Spray, Stadium, type TimeOfDay } from './stadium';
import { CameraRig, INTRO_SECONDS } from './camera';
import { Replay } from './replay';
import { AutoQuality, initDisplay } from './display';
import { AimArrow, BallView, Selector, TargetRing } from './actors';
import { PlayerView, TEAM_COLORS, Umpires } from './character';
import { Input } from './input';
import { Sfx, initSoundSettings } from './audio';
import { initTuningPanel, loadTuning } from './tuning-panel';
import { initControlSettings } from './settings';
import { Switcher, passTargetFor } from './switcher';
import { GuestSession, HostSession, makeHuman, nextTurn, type Human } from './net/session';
import type { Channel } from './net/channel';
import { Predictor } from './net/predict';
import { addResult } from './record';
import { nameTag } from './actors';
import { CLUBS, accent, matchup, playerName, setMatchup, teamName, validClub } from './teams';
import { MatchStats } from './stats';
import { initMenu, paintTeams, renderScorers, renderStats } from './menu';
import { recordResult, yourGame, type Cup } from './tournament';
import { GATES, GATE_HALF, Training, keepBest, type Drill } from './training';
import { initOnline, type LobbyView } from './online';
const QUARTER_KEY = 'dragflick.quarterSeconds';
const DIFFICULTY_KEY = 'dragflick.difficulty';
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
  const camera = new THREE.PerspectiveCamera(31, 1, 0.5, 700);

  const rig = new CameraRig(camera);
  const stadium = new Stadium(scene, renderer);
  const spray = new Spray();
  scene.add(spray.root);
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
  const tags = [0, 1, 2, 3, 4].map(() => {
    const t = nameTag();
    scene.add(t.root);
    return t;
  });
  const otherMarkers = [0, 1, 2, 3, 4].map(() => {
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

  const resize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h, false);
    rig.resize(w / h);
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

  const muteBtns = document.querySelectorAll<HTMLElement>('[data-mute]');
  const syncMute = () => muteBtns.forEach((b) => b.classList.toggle('off', sfx.muted));
  syncMute();
  initSoundSettings(sfx);
  muteBtns.forEach((b) =>
    b.addEventListener('click', () => {
      sfx.setMuted(!sfx.muted);
      syncMute();
    }),
  );
  // Look and camera settings.
  const auto = new AutoQuality();
  let matchTime: TimeOfDay = (['night', 'dusk', 'day'] as const)[Math.floor(Math.random() * 3)];
  const applyDisplay = () => {
    stadium.setTime(display.time === 'auto' ? matchTime : display.time);
    rig.mode = display.camera;
    const q = display.graphics === 'auto' ? auto.tier : display.graphics;
    stadium.setQuality(q);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, q === 'high' ? 2 : q === 'medium' ? 1.5 : 1));
    resize();
  };
  const display = initDisplay(() => applyDisplay());
  applyDisplay();

  /** Cinematics: the opening sweep and goal replays. Offline the match waits for them. */
  const replay = new Replay();
  const noIntro = new URLSearchParams(location.search).has('nointro');
  let intro = -1; // seconds in, or -1 when it's not running
  const cineTag = document.getElementById('cine')!;
  const cinematic = () => intro >= 0 || replay.active;
  let soundOn = false;
  const skipCinematic = () => {
    if (paused) return;
    // The first tap only switches the sound on: browsers keep it off until then.
    if (!soundOn) return void (soundOn = true);
    if (intro >= 0) intro = -1;
    if (replay.active && role === 'offline') replay.stop();
  };
  window.addEventListener('pointerdown', (e) => {
    if (!(e.target as Element | null)?.closest?.('#topright, #tuning, #help, #online, #fulltime, #menu, #pause')) skipCinematic();
    else soundOn = true;
  });
  window.addEventListener('keydown', (e) => {
    if (!e.repeat && !['KeyH', 'Backquote', 'Escape'].includes(e.code)) skipCinematic();
  });

  // Settings and help pause the match.
  const controls = initControlSettings(input);
  let settingsOpen = false;
  const help = document.getElementById('help')!;
  let paused = false;
  let helpOpen = false;
  let onlineOpen = false;
  let pauseOpen = false;
  // Pausing only works offline: an online match keeps going.
  const updatePaused = () => (paused = role === 'offline' && (settingsOpen || helpOpen || onlineOpen || pauseOpen));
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
  document.getElementById('help-close')!.addEventListener('click', () => setHelp(false));
  input.onKey = (code) => {
    if (code === 'KeyP' || (code === 'Escape' && !helpOpen)) {
      if (!menu.open && ft.hidden && !onlineOpen && !settingsOpen) setPause(!pauseOpen);
      return;
    }
    if (role !== 'offline' && /^Digit[1-6]$/.test(code)) say(Number(code[5]) - 1);
    if (code === 'KeyH') setHelp(!helpOpen);
    else if (code === 'Escape' && helpOpen) setHelp(false);
  };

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
    if (training && s.shootout) return `${trainingText()} · ${s.shootout.time.toFixed(1)}`;
    if (s.shootout && s.phase !== 'fullTime') return `SHOOTOUT ${s.shootout.goals[0]}–${s.shootout.goals[1]} · ${s.shootout.time.toFixed(1)}`;
    if (s.phase === 'fullTime') return 'FT';
    if (s.phase === 'break' && s.clock <= 0) return s.quarter === 2 ? 'HT' : `END Q${s.quarter}`;
    // Shown as a real 15-minute hockey quarter, whatever the chosen length.
    if (training) return trainingText();
    const t = Math.ceil((s.clock / s.quarterSeconds) * 900);
    return `Q${s.quarter} ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };

  const cardEl = document.getElementById('card')!;
  // Full-time screen.
  const ft = document.getElementById('fulltime')!;
  const ftAgain = document.getElementById('ft-again')!;
  const ftWait = document.getElementById('ft-wait')!;
  const lengthButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-q]')];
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
  const stats = new MatchStats();
  const breakStats = document.getElementById('break-stats')!;
  /** The drill or cup being played, if any. */
  let training: Training | null = null;
  let cup: Cup | null = null;
  /** Counts matches, so a late full-time screen can tell it's no longer wanted. */
  let matchNumber = 0;
  /** A fresh match on this device's sim (offline, or as the host). */
  const resetLocalMatch = () => {
    matchNumber++;
    ft.hidden = true;
    breakStats.hidden = true;
    stats.reset();
    input.takeFlick();
    replay.clear();
    sim.resetMatch(quarterSeconds);
    ai.forEach((a) => a.reset());
    humans.forEach((h) => h.sw.reset());
    controlled = local.sw.controlled;
    curr = prev = sim.snapshot();
    sim.drainEvents();
  };
  const restartMatch = () => {
    if (role === 'guest') return;
    if (training) return startDrill(training.drill);
    resetLocalMatch();
    // The next match kicks off at another time of day.
    matchTime = matchTime === 'night' ? 'day' : matchTime === 'day' ? 'dusk' : 'night';
    applyDisplay();
    if (role === 'offline' && !noIntro) intro = 0;
    hostSession?.startMatch();
  };

  // ------------------------------------------------------------------ clubs, menus and modes

  /** Put two clubs on the pitch: kits, names, crowd and how well the AI plays. */
  const useClubs = (home: number, away: number, force = false) => {
    if (!validClub(home) || !validClub(away) || (!force && matchup[0] === home && matchup[1] === away)) return;
    setMatchup(home, away);
    for (const t of [0, 1]) ai[t].rating = CLUBS[matchup[t]];
    playerViews.forEach((old, i) => {
      scene.remove(old.root);
      old.dispose();
      playerViews[i] = new PlayerView(curr.players[i], i % 11 === 0);
      scene.add(playerViews[i].root);
    });
    stadium.setTeams();
    paintTeams();
    replay.clear();
  };

  /** Cones for the slalom. The next gate glows. */
  const gates = GATES.map(({ x, z }) => {
    const g = new THREE.Group();
    const mat = new THREE.MeshLambertMaterial({ color: 0xff7a1a });
    for (const side of [-1, 1]) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.45, 12), mat);
      cone.position.set(x, 0.225, z + side * GATE_HALF);
      cone.castShadow = true;
      g.add(cone);
    }
    const line = new THREE.Mesh(new THREE.PlaneGeometry(0.16, GATE_HALF * 2), new THREE.MeshBasicMaterial({ color: 0xffe23d, transparent: true, opacity: 0.8, depthWrite: false }));
    line.rotation.x = -Math.PI / 2;
    line.position.set(x, 0.02, z);
    g.add(line);
    g.visible = false;
    scene.add(g);
    return { root: g, mat, line };
  });

  const goHome = () => {
    if (role !== 'offline') {
      forgetMatch();
      endOnline();
    }
    leaveModes();
    setPause(false);
    resetLocalMatch();
    menu.show('home');
  };
  /** Back to a plain match: no drill or cup going on. */
  const leaveModes = () => {
    training = null;
    cup = null;
    intro = -1;
    sim.shootouts = true;
    document.body.classList.remove('training');
    gates.forEach((g) => (g.root.visible = false));
  };
  const begin = () => {
    menu.hide();
    restartMatch();
    if (!localStorage.getItem('dragflick.seenHelp')) setHelp(true);
  };
  const startDrill = (d: Drill) => {
    leaveModes();
    menu.hide();
    resetLocalMatch();
    document.body.classList.add('training');
    training = new Training(d, sim, {
      placed() {
        ai.forEach((a) => a.reset());
        local.sw.reset();
        replay.clear();
        prev = curr = sim.snapshot();
        banner.classList.remove('show');
      },
      result: (good, text) => showBanner(text, '', good ? '#57d98a' : '#ffffff', 1.7, true),
      gate: () => sfx.applause(0.5, 0.5),
      finished(score) {
        const best = keepBest(d, score);
        leaveModes();
        resetLocalMatch();
        menu.drillFinished(d, score, best);
      },
    });
    training.next();
    if (d.id === 'slalom') showBanner('GO!', 'Dribble the ball through the glowing gates', '#ffffff', 2.4, true);
    if (d.id === 'free') showBanner('FREE PRACTICE', 'Pause to leave', '#ffffff', 2.4, true);
    if (!localStorage.getItem('dragflick.seenHelp')) setHelp(true);
  };
  const trainingText = () => {
    const t = training!;
    if (t.drill.id === 'free') return 'Free practice';
    if (t.drill.id === 'slalom') return `${t.time.toFixed(1)} s`;
    return `Go ${Math.min(t.attempt + 1, t.drill.tries)} of ${t.drill.tries}`;
  };
  const menu = initMenu({
    play(home, away) {
      leaveModes();
      useClubs(home, away);
      begin();
    },
    cupMatch(c) {
      const g = yourGame(c);
      if (!g) return;
      leaveModes();
      cup = c;
      sim.shootouts = g.stage > 2; // group matches can be drawn
      useClubs(c.you, g.a === c.you ? g.b : g.a);
      begin();
    },
    drill: startDrill,
    online: () => online.setOpen(true),
    settings: () => document.getElementById('btn-tune')!.click(),
    help: () => setHelp(true),
    opened() {
      banner.classList.remove('show');
      cardEl.hidden = true;
    },
  });
  const pauseEl = document.getElementById('pause')!;
  const setPause = (open: boolean) => {
    pauseOpen = open;
    pauseEl.hidden = !open;
    document.getElementById('pause-title')!.textContent = role === 'offline' ? 'Paused' : 'Match menu';
    document.getElementById('p-restart')!.hidden = role === 'guest' || hostSession?.epoch === 0;
    updatePaused();
  };
  const press = (id: string, then: () => void) =>
    document.getElementById(id)!.addEventListener('click', () => {
      setPause(false);
      then();
    });
  document.getElementById('btn-pause')!.addEventListener('click', () => setPause(!pauseOpen));
  press('p-resume', () => {});
  press('p-restart', restartMatch);
  press('p-quit', goHome);
  press('btn-help', () => setHelp(true));
  press('btn-online', () => online.setOpen(true));
  document.getElementById('btn-tune')!.addEventListener('click', () => setPause(false));
  document.getElementById('net-pill')!.addEventListener('click', () => online.setOpen(true));
  document.getElementById('ft-menu')!.addEventListener('click', goHome);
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
    ftAgain.textContent = cup ? 'Continue' : 'Play again';
    renderStats(document.getElementById('ft-stats')!, stats);
    renderScorers(document.getElementById('ft-scorers')!, stats);
    ft.hidden = false;
  };
  ftAgain.addEventListener('click', () => {
    if (!cup) return restartMatch();
    leaveModes();
    resetLocalMatch();
    menu.refreshCup();
    menu.show('cup');
  });
  const isMine = (player: number) => curr.players[player]?.team === myTeam;

  // ------------------------------------------------------------------ online

  // Guests pick who to switch to with the same rules, using the host's picture of the match.
  let guestOthers: number[] = [];
  const guestSw = new Switcher(1, () => guestOthers);
  /** Moves my own player at once instead of waiting for the host. */
  const predictor = new Predictor();
  /** How far each player is drawn from where the host's (delayed) picture has them. */
  const nudges = new Map<number, { x: number; z: number }>();
  const session = (key: string, make?: () => string): string => {
    try {
      let v = sessionStorage.getItem(key);
      if (!v && make) sessionStorage.setItem(key, (v = make()));
      return v ?? '';
    } catch {
      return make?.() ?? '';
    }
  };
  const forgetMatch = () => {
    try {
      sessionStorage.removeItem('dragflick.last');
    } catch {
      /* storage unavailable */
    }
  };
  /** This tab's identity, so a host can give me my place back. */
  const uid = session('dragflick.uid', () => Math.random().toString(36).slice(2, 14));
  let quickWait = -1;
  const netPill = document.getElementById('net-pill')!;

  const setRole = (r: typeof role) => {
    role = r;
    if (r !== 'offline') {
      leaveModes();
      setPause(false);
      menu.hide();
    }
    replay.stop();
    document.body.classList.toggle('net-guest', r === 'guest');
    document.body.classList.toggle('net', r !== 'offline');
    chatMenu.hidden = true;
    predictor.clear();
    nudges.clear();
    heard.clear();
    quickWait = -1;
    netPill.hidden = r === 'offline';
    updatePaused();
  };
  const endOnline = () => {
    hostSession?.leave();
    guest?.leave();
    hostSession = null;
    guest = null;
    humans.splice(1);
    local.team = local.sw.team = 0;
    myTeam = 0;
    flip = 1;
    setRole('offline');
  };
  const startOnline = () => {
    if (!hostSession) return;
    quickWait = -1;
    resetLocalMatch();
    hostSession.startMatch();
    controlled = local.sw.controlled;
  };

  // Quick chat: everyone in the match reads everyone's latest phrase.
  const chatLog = document.getElementById('chat-log')!;
  const chatMenu = document.getElementById('chat-menu')!;
  const heard = new Map<string, number>();
  let chatN = Math.floor(Math.random() * 1e6);
  let chatAt = 0;
  const matchChannel = () => hostSession?.ch ?? guest?.ch ?? null;
  const showChat = (name: string, team: TeamId, text: string) => {
    const line = document.createElement('div');
    const who = document.createElement('b');
    who.textContent = name;
    who.style.color = accent(TEAM_COLORS[team].shirt);
    line.append(who, text);
    line.addEventListener('animationend', () => line.remove());
    chatLog.append(line);
    while (chatLog.children.length > 4) chatLog.firstChild!.remove();
  };
  const say = (i: number) => {
    chatMenu.hidden = true;
    const now = performance.now();
    if (!PHRASES[i] || !matchChannel() || now - chatAt < 1200) return;
    chatAt = now;
    matchChannel()!.set({ em: [++chatN, i] });
    showChat('You', myTeam, PHRASES[i]);
  };
  PHRASES.forEach((text, i) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.addEventListener('click', () => say(i));
    chatMenu.append(b);
  });
  document.getElementById('btn-chat')!.addEventListener('click', () => (chatMenu.hidden = !chatMenu.hidden));
  const hearChat = () => {
    const people = guest ? guest.hu.map(([team, , name]) => ({ team, name })) : humans.map((h) => ({ team: h.team, name: h.name }));
    for (const p of matchChannel()?.peers() ?? []) {
      const em = p.state.em;
      if (p.isMe || !Array.isArray(em)) continue;
      const n = Number(em[0]);
      const was = heard.get(p.id);
      heard.set(p.id, n);
      const text = PHRASES[Number(em[1])];
      const name = cleanName(p.state.name);
      const who = people.find((h) => h.name === name); // only people in the match
      if (was !== undefined && was !== n && text && who) showChat(name, who.team, text);
    }
    // First sight of someone: whatever they said before now is old news.
    for (const p of matchChannel()?.peers() ?? []) if (!heard.has(p.id)) heard.set(p.id, -1);
  };

  const online = initOnline({
    host(ch: Channel, code: string, mode: GameMode, name: string, quick: boolean) {
      endOnline();
      local.name = name;
      hostSession = new HostSession(ch, code, mode, name, humans);
      setRole('host');
      hostSession.clubs = [...matchup];
      if (quick) quickWait = 5;
      resetLocalMatch();
    },
    join(ch: Channel, code: string, name: string) {
      endOnline();
      guest = new GuestSession(ch, code, name, performance.now(), uid);
      guestStatus = '';
      guestMatch = 0;
      predictedTick = -1;
      setRole('guest');
      ft.hidden = true;
    },
    start: startOnline,
    swap() {
      if (guest) guest.wantTeam = (1 - guest.team) as TeamId;
      else if (hostSession) {
        hostSession.setTeam(local, (1 - local.team) as TeamId);
        myTeam = local.team;
        flip = myTeam === 1 ? -1 : 1;
      }
    },
    clubs(home: number, away: number) {
      if (!hostSession || hostSession.epoch > 0) return;
      useClubs(home, away);
      hostSession.clubs = [home, away];
    },
    ready() {
      if (guest) guest.ready = !guest.ready;
    },
    leave: goHome,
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
              ? quickWait >= 0
                ? 'Looking for an opponent… You can also send a friend this code.'
                : 'Send this code to a friend. They open the game, tap ONLINE and type it in. Waiting for players…'
              : quickWait >= 0
                ? `Opponent found! Starting in ${Math.ceil(quickWait)}…`
                : humans.slice(1).every((h) => h.ready)
                  ? 'Everyone is ready.'
                  : 'Start when you like. Players can pick a side and say when they are ready.',
          players: humans.map((h) => ({ name: h.name, team: h.team, you: h === local, ready: h !== local && h.ready })),
          clubs: hostSession.clubs,
          canStart: true,
          canSwap: !live && hostSession.mode === 'versus',
          ready: true,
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
          players: g.hu.map(([team, , name, ready], i) => ({ name: i === 0 ? `${name} (host)` : name, team, you: i === g.meIndex, ready: i > 0 && ready })),
          clubs: g.clubs,
          canStart: false,
          canSwap: g.status === 'lobby' && g.mode === 'versus',
          ready: g.ready,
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
  /** Make the players act out an event (live, and again in replays). */
  const animate = (e: SimEvent, s: SimSnapshot) => {
    if (e.type === 'strike') {
      playerViews[e.player]?.play(e.kind === 'shot' ? 'hit' : e.kind === 'lift' ? 'flick' : e.kind);
      if (e.speed > 11) spray.burst(s.ball.x, s.ball.z, s.ball.vx, s.ball.vz, Math.min(26, Math.round(e.speed)));
    } else if (e.type === 'trap' || e.type === 'tackle' || e.type === 'drag') playerViews[e.player]?.play(e.type);
    else if (e.type === 'save') keeperSave(e.player, s.ball.x, s.ball.y, s.ball.z);
  };
  /** Sounds, shakes and banners. (Who you control is handled by the Switcher.) */
  let sinceShot = 99;
  const placeSound = (x: number, z: number) => sfx.place((x - rig.target.x) * flip, Math.hypot(x - camera.position.x, camera.position.y, z - camera.position.z));
  const handleEvent = (e: SimEvent) => {
    stats.event(e, curr);
    replay.note(e, curr.tick);
    placeSound(curr.ball.x, curr.ball.z);
    if (!replay.active) animate(e, curr);
    switch (e.type) {
      case 'strike':
        sfx.strike(e.kind, e.speed);
        if (e.kind === 'shot' || (e.kind === 'flick' && e.speed > 12)) sinceShot = 0;
        if (curr.players[e.player]) lastShooter[curr.players[e.player].team] = e.player;
        if (e.kind === 'shot' && e.speed > 26) {
          if (role !== 'guest') hitStop = 0.06;
          rig.shake = Math.max(rig.shake, 0.12);
        }
        break;
      case 'trap':
        sfx.trap();
        break;
      case 'tackle':
        sfx.clash();
        if (e.won) {
          if (isMine(e.player)) input.buzz(25);
          rig.shake = Math.max(rig.shake, 0.08);
        }
        break;
      case 'save':
        stadium.excite(-1, 0.75);
        sfx.pads(e.speed);
        sfx.ooh();
        sfx.applause(0.7, 0.9);
        sinceShot = 99;
        rig.shake = Math.max(rig.shake, 0.2);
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
          rig.shake = Math.max(rig.shake, Math.min(0.5, e.speed / 50));
        } else if (e.surface === 'post') {
          sfx.post(e.speed);
          if (e.speed > 6) sfx.ooh(1.1);
          rig.shake = Math.max(rig.shake, 0.2);
        } else if (e.surface === 'board') sfx.board(e.speed);
        else if (e.surface === 'net') sfx.net();
        else sfx.thud(e.speed);
        break;
      case 'goal': {
        const c = TEAM_COLORS[e.team].shirt;
        if (!training) {
          const by = lastShooter[e.team] >= 0 && !curr.shootout ? playerName(lastShooter[e.team]) : '';
          showBanner('GOAL!', by ? `${by} scores for ${teamName[e.team]}` : `${teamName[e.team]} score`, accent(c), 1.9);
        }
        stadium.goal(e.team);
        happyTeam = e.team;
        scorer = lastShooter[e.team];
        sinceGoal = 0;
        umpires.signal('goal', curr.ball.x, -Math.sign(curr.ball.x));
        sfx.whistle('long');
        sfx.roar(e.team, e.team === myTeam ? 1 : 0.8);
        sinceShot = 99;
        rig.shake = Math.max(rig.shake, 0.35);
        break;
      }
      case 'noGoal':
        if (!training) showBanner('NO GOAL', e.reason, '#ffffff', 2);
        sfx.whistle();
        sfx.aww();
        stadium.excite(-1, 0.5);
        break;
      case 'out':
        if (!training) showBanner(RESTART_NAME[e.award], `${teamName[e.awardTeam]} ball`, accent(TEAM_COLORS[e.awardTeam].shirt), 1.3, true);
        umpires.signal('direct', curr.ball.x, attackDir(e.awardTeam));
        sfx.whistle();
        // A shot that went close.
        if (sinceShot < 2.5 && Math.abs(curr.ball.x) > HALF_LENGTH - 2 && Math.abs(curr.ball.z) < 9) sfx.ooh(0.9);
        sinceShot = 99;
        break;
      case 'foul':
        if (!training) showBanner(RESTART_NAME[e.award], `${e.reason} · ${teamName[e.awardTeam]} ball`, accent(TEAM_COLORS[e.awardTeam].shirt), 1.8, true);
        umpires.signal(e.award === 'freeHit' ? 'direct' : 'corner', curr.ball.x, attackDir(e.awardTeam));
        if (e.reason.includes('ackle')) {
          // Whoever was hacked goes stumbling.
          const o = curr.players[e.player];
          const hurt = curr.players.find((p) => p.team !== o.team && Math.hypot(p.x - o.x, p.z - o.z) < 2.5);
          if (hurt) playerViews[hurt.id].play('stumble', hurt.id % 2 ? 1 : -1);
        }
        sfx.whistle(e.award === 'stroke' || e.award === 'shortCorner' ? 'long' : 'short');
        if (e.award === 'stroke' || e.award === 'shortCorner') sfx.applause(0.8, 0.3);
        break;
      case 'advantage':
        showBanner('ADVANTAGE', 'Play on', accent(TEAM_COLORS[e.team].shirt), 0.9);
        break;
      case 'card':
        umpires.signal('card', curr.ball.x, 1, e.card);
        cardEl.textContent = `${CARDS[e.card]} · ${playerName(e.player)}, ${teamName[curr.players[e.player]?.team ?? 0]}`;
        cardEl.style.setProperty('--card', CARD_COLORS[e.card] ?? '');
        cardEl.hidden = false;
        cardTimer = 4;
        break;
      case 'setPiece': {
        const hint = HINTS[e.kind];
        if (hint) showBanner(RESTART_NAME[e.kind], hint[e.team === myTeam ? 0 : 1], accent(TEAM_COLORS[e.team].shirt), 3.2, true);
        break;
      }
      case 'quarterEnd': {
        const title = e.quarter === 4 ? 'FULL TIME' : e.quarter === 2 ? 'HALF-TIME' : `END OF Q${e.quarter}`;
        showBanner(title, `${curr.score[0]} – ${curr.score[1]}`, '#ffffff', 3, e.quarter < 4);
        sfx.whistle(e.quarter === 4 ? 'end' : 'long');
        sfx.applause(1, 0.6);
        if (e.quarter < 4) {
          renderStats(breakStats, stats, true);
          breakStats.hidden = false;
        }
        break;
      }
      case 'fullTime': {
        const [h, a] = e.shootout ?? e.score;
        happyTeam = h === a ? null : h > a ? 0 : 1;
        if (happyTeam !== null) stadium.goal(happyTeam);
        scorer = -1;
        if (role !== 'offline') {
          const people = guest ? guest.hu.map(([team, , name]) => ({ team, name })) : humans;
          const them = people.filter((h) => h.team !== myTeam).map((h) => h.name);
          const mode = guest?.mode ?? hostSession!.mode;
          if (mode === 'coop' || them.length) addResult(mode, myTeam, [h, a], them);
        }
        if (happyTeam !== null) sfx.roar(happyTeam);
        else sfx.applause();
        // Written down straight away, so closing the page doesn't lose it.
        if (cup) {
          recordResult(cup, e.score, e.shootout);
          menu.refreshCup();
        }
        const n = matchNumber;
        setTimeout(() => n === matchNumber && showFullTime(e.score, e.shootout), 2600);
        break;
      }
    }
  };

  const whoEl = document.getElementById('who')!;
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
    else if (!paused && !(role === 'offline' && cinematic())) accumulator += frameDt;
    const demo = menu.open && role === 'offline'; // AI against AI behind the menus
    sim.goalSeconds = role === 'host' ? 8.8 : display.replays ? 2.7 : 4.2;
    local.sw.auto = controls.autoSwitch();

    if (hostSession) {
      const { joined, left } = hostSession.poll(curr, now);
      for (const h of joined) if (hostSession.epoch > 0) showBanner(`${h.name} ${h.returned ? 'is back' : 'joined'}`, teamName[h.team], accent(TEAM_COLORS[h.team].shirt), 2);
      for (const h of left) showBanner(`${h.name} left`, 'The AI takes over', '#ffffff', 2);
      if (hostSession.epoch === 0) {
        accumulator = 0; // waiting in the lobby
        // A quick match starts by itself once someone turns up.
        if (quickWait >= 0) {
          quickWait = humans.length > 1 ? quickWait - frameDt : 5;
          if (quickWait < 0) {
            startOnline();
            online.setOpen(false);
          }
        }
      }
    }

    while (accumulator >= DT) {
      const cmd = demo ? emptyCommand() : readCommand();
      if (!demo) handleSwitching(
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
      for (const t of [0, 1] as TeamId[]) ai[t].update(sim, cmds, demo ? [] : humans.filter((h) => h.team === t).map((h) => h.sw.controlled));
      if (!demo) for (const h of humans) {
        const c = h === local ? cmd : hostSession!.takeCommand(h);
        cmds.set(h.sw.controlled, h.sw.filter(c, curr));
      }
      sim.step(cmds);
      curr = sim.snapshot();
      if (demo) {
        for (const e of sim.drainEvents()) {
          animate(e, curr);
          if (e.type === 'goal') {
            stadium.goal(e.team);
            happyTeam = e.team;
          }
        }
        if (curr.phase === 'fullTime') resetLocalMatch();
        accumulator -= DT;
        continue;
      }
      replay.record(curr);
      stats.watch(curr);
      const drill = training;
      for (const e of sim.drainEvents()) {
        drill?.event(e);
        for (const h of humans) h.sw.onEvent(e, curr);
        if (e.type === 'setPiece') nextTurn(e.team);
        hostSession?.record(e, curr.tick);
        handleEvent(e);
      }
      hostSession?.publish(curr, now);
      accumulator -= DT;
      drill?.tick(curr, DT);
      if (training !== drill) accumulator = 0; // that was the last go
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
      if (g.status === 'live' && guestStatus !== 'live' && online.open) online.setOpen(false);
      if (g.status === 'lobby' || g.status === 'live') {
        myTeam = g.team;
        flip = myTeam === 1 ? -1 : 1;
        guestSw.team = myTeam;
      }
      if (g.status === 'live') {
        try {
          sessionStorage.setItem('dragflick.last', g.code);
        } catch {
          /* storage unavailable */
        }
      } else if (g.status === 'hostLeft' || g.status === 'notFound') forgetMatch();
      guestStatus = g.status;
    }
    useClubs(...g.clubs);
    // Sides can change in the lobby.
    if ((g.status === 'lobby' || g.status === 'live') && myTeam !== g.team) {
      myTeam = g.team;
      flip = myTeam === 1 ? -1 : 1;
      guestSw.team = myTeam;
    }
    if (g.newMatch !== guestMatch) {
      predictor.clear();
      nudges.clear();
      guestMatch = g.newMatch;
      matchNumber++;
      stats.reset();
      ft.hidden = true;
    }
    controlled = g.controlled(now);
    guestOthers = g.hu.filter(([t, c]) => t === myTeam && c !== controlled).map(([, c]) => c);
    guestSw.controlled = controlled;
    // My own player: start from the host's newest word and replay what it hasn't seen.
    const fresh = g.buf.latest;
    if (fresh && fresh.tick !== predictedTick) {
      predictedTick = fresh.tick;
      const p = fresh.players[controlled];
      if (p && fresh.phase === 'play' && p.off === 0 && !g.locked && g.status === 'live') predictor.reconcile(p, g.ack, fresh.possessor === controlled);
      else predictor.clear();
    }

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
      const before = g.seq;
      g.send(cmd, now);
      predictor.step(cmd, g.seq > before ? g.seq : g.seq + 1);
      accumulator -= DT;
    }
    const r = g.buf.advance(frameDt);
    if (!r) return 0;
    prev = r.a;
    curr = r.b;
    replay.record(curr);
    stats.watch(curr);
    for (const e of g.takeEvents()) handleEvent(e);
    if (curr.phase !== 'fullTime' && !ft.hidden && role === 'guest') ft.hidden = true;
    return r.t;
  };

  let predictedTick = -1;
  /** Work out how far to draw players from the host's delayed picture: mine ahead, others easing back. */
  const updateNudges = (dt: number) => {
    const p = predictor.id === controlled ? predictor.view(Math.min(1, accumulator / DT)) : null;
    for (const [id, n] of nudges) {
      if (id === controlled && p) continue;
      const k = Math.exp(-dt * 7);
      n.x *= k;
      n.z *= k;
      if (Math.hypot(n.x, n.z) < 0.01) nudges.delete(id);
    }
    blend = p && blendId === controlled ? Math.min(1, blend + dt * 5) : 0;
    blendId = controlled;
    return p;
  };
  const ballNudge = { x: 0, z: 0 };
  let blend = 0;
  let blendId = -1;
  let pillTime = 0;
  let replayed = false;
  let dribbled = 0;
  let nextTap = 2;
  let wasStar = false;
  let wasShown = false;
  let wasMenu = true;
  const frame = (now: number) => {
    const frameDt = Math.max(0, Math.min(0.1, (now - last) / 1000)); // the first frame's stamp can be early
    last = now;

    const liveAlpha = guest ? stepGuest(guest, frameDt, now) : stepLocalMatch(frameDt, now);
    if (controlled < 0 || !curr.players[controlled]) controlled = myTeam === 0 ? 9 : 20;

    // What's on screen: the live match, or a replay of it.
    if (curr.phase === 'goal' && !curr.shootout && !training && !menu.open && display.replays && sinceGoal > 2.2 && !replayed) {
      replayed = true;
      replay.start();
    }
    if (curr.phase !== 'goal') {
      replayed = false;
      sinceGoal = 0; // online, the phase can arrive just before the goal event
      replay.stop();
    }
    let from = prev;
    let to = curr;
    let alpha = liveAlpha;
    let dt = frameDt;
    const shown = replay.active && !paused ? replay.advance(frameDt) : null;
    if (shown) {
      ({ a: from, b: to, t: alpha, dt } = shown);
      sfx.slow = 0.62;
      placeSound(to.ball.x, to.ball.z);
      for (const e of shown.events) {
        animate(e, to);
        if (e.type === 'strike') sfx.strike(e.kind, e.speed);
        else if (e.type === 'bounce' && e.surface === 'net') sfx.net();
        else if (e.type === 'bounce' && e.surface === 'backboard') sfx.backboard(e.speed);
        else if (e.type === 'bounce' && e.surface === 'post') sfx.post(e.speed);
        else if (e.type === 'save') sfx.pads(e.speed);
      }
      sfx.slow = 1;
    }
    if (intro >= 0 && !paused && (intro += frameDt) > INTRO_SECONDS) intro = -1;
    const cine = cinematic();
    document.body.classList.toggle('cinema', cine);
    document.body.classList.toggle('lineup', intro >= 0.5 && intro < INTRO_SECONDS - 0.7);
    cineTag.textContent = replay.active ? 'REPLAY' : `${teamName[0]} v ${teamName[1]}`;
    if (curr.phase !== 'break') breakStats.hidden = true;
    document.body.classList.toggle('interval', !breakStats.hidden);
    let bx = lerp(from.ball.x, to.ball.x, alpha);
    const by = lerp(from.ball.y, to.ball.y, alpha);
    let bz = lerp(from.ball.z, to.ball.z, alpha);
    // Guests: my player where my buttons have taken them, and the ball with them if it's on my stick.
    const ahead = guest && !shown ? updateNudges(frameDt) : null;
    if (guest && ahead) {
      const p = interpPlayer(from.players[controlled], to.players[controlled], alpha);
      nudges.set(controlled, { x: (ahead.x - p.x) * blend, z: (ahead.z - p.z) * blend });
    }
    const carrierId = to.possessor;
    if (guest && !shown) {
      const n = nudges.get(carrierId);
      ballNudge.x += ((n?.x ?? 0) - ballNudge.x) * (1 - Math.exp(-frameDt * (n ? 25 : 9)));
      ballNudge.z += ((n?.z ?? 0) - ballNudge.z) * (1 - Math.exp(-frameDt * (n ? 25 : 9)));
      bx += ballNudge.x;
      bz += ballNudge.z;
    }
    if (curr.phase !== 'goal' && curr.phase !== 'fullTime') happyTeam = null;
    sinceGoal += frameDt;
    // Keepers go for shots just before they arrive (saved or not).
    const bv = to.ball;
    if (to.phase === 'play' && to.possessor < 0 && Math.hypot(bv.vx, bv.vz) > 11) {
      const k = to.players[bv.vx > 0 ? 11 : 0]; // each keeper guards the goal behind them
      const t = (k.x - bv.x) / bv.vx;
      const z = bv.z + bv.vz * t;
      if (t > 0 && t < 0.2 && Math.abs(z - k.z) < 2.6 && Math.abs(z) < 3) keeperSave(k.id, k.x, Math.max(0, bv.y + bv.vy * t - 4.9 * t * t), z);
    }
    const ballScene = { x: bx, y: by, z: bz };
    let me: PlayerState = to.players[controlled];
    for (let i = 0; i < to.players.length; i++) {
      const s = interpPlayer(from.players[i], to.players[i], alpha);
      const nudge = shown ? undefined : nudges.get(i);
      if (nudge) {
        s.x += nudge.x;
        s.z += nudge.z;
        if (ahead && i === controlled) {
          s.vx = ahead.vx;
          s.vz = ahead.vz;
          s.facing = lerpAngle(s.facing, ahead.facing, blend);
        }
      }
      const mood = happyTeam === null || (shown && to.phase !== 'goal') || s.off > 0 ? null : s.team === happyTeam ? 'celebrate' : 'dejected';
      playerViews[i].update(s, dt, { ball: ballScene, hasBall: to.possessor === i }, mood);
      if (i === controlled) me = s;
    }
    selector.root.visible = curr.phase !== 'goal' && curr.phase !== 'fullTime' && intro < 0 && !menu.open;
    selector.update(me, frameDt);
    // Markers under the other people playing.
    const others: { id: number; name: string }[] = guest
      ? guest.hu.filter((_, i) => i !== guest!.meIndex).map(([, id, name]) => ({ id, name }))
      : humans.filter((h) => h !== local).map((h) => ({ id: h.sw.controlled, name: h.name }));
    hearChat();
    otherMarkers.forEach((m, i) => {
      const id = others[i]?.id ?? -1;
      m.root.visible = id >= 0 && !!curr.players[id] && selector.root.visible;
      if (m.root.visible) m.update(interpPlayer(prev.players[id], curr.players[id], liveAlpha), frameDt);
      tags[i].show(m.root.visible && !cine ? others[i].name : '', curr.players[id]?.team ?? 0, playerViews[id]?.root.position);
    });
    const raw = curr.players[controlled];
    input.showCharge(raw.chargeKind, raw.charge);
    input.setSkillLabel(curr.possessor === controlled ? 'DRAG' : 'SWITCH');
    const theyHaveIt = curr.possessor >= 0 && curr.players[curr.possessor].team !== myTeam;
    input.setPassLabel(theyHaveIt ? 'TACKLE' : 'PASS');

    umpires.update(bx, by, bz, dt);
    ballView.update(bx, by, bz, to.ball.vx, to.ball.vz, dt);
    // A hard, low ball skims up a little water.
    if (by < BALL.radius * 1.6 && Math.hypot(to.ball.vx, to.ball.vz) > 13 && dt > 0) spray.burst(bx, bz, to.ball.vx * 0.5, to.ball.vz * 0.5, 1);
    spray.update(dt);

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

    // ---- camera
    const star = curr.phase === 'goal' && sinceGoal > 0.8 && scorer >= 0 && !training && !menu.open ? curr.players[scorer] : null;
    if (menu.open) rig.menu(ballScene, frameDt);
    else if (shown) {
      const goal = replay.goalSide * HALF_LENGTH;
      rig.replay(shown.angle, ballScene, goal, flip, frameDt, shown.cut);
    } else if (star) rig.celebrate(star, frameDt, !wasStar);
    else {
      rig.match(curr, ballScene, me, flip, frameDt, wasStar || wasShown || wasMenu);
      if (intro >= 0) rig.intro(intro / INTRO_SECONDS, flip);
    }
    document.body.classList.toggle('celebrate', star !== null);
    wasStar = star !== null && !shown;
    wasShown = shown !== null;
    wasMenu = menu.open;
    // A building attack gets the crowd up.
    if (curr.phase === 'play' && curr.possessor >= 0) {
      const t = curr.players[curr.possessor].team;
      if (inCircle(t, bx, bz)) stadium.excite(t, 0.45);
    }
    stadium.update(frameDt, camera, shown || star ? (star && !shown ? star.x : bx) : rig.target.x, shown || star ? (star && !shown ? star.z : bz) : rig.target.z);
    // ---- sound
    if (!paused) sinceShot += frameDt;
    const carrier = curr.phase === 'play' && curr.possessor >= 0 ? curr.players[curr.possessor] : null;
    if (carrier && !shown && !paused && !menu.open && (dribbled += Math.hypot(carrier.vx, carrier.vz) * frameDt) > nextTap) {
      dribbled = 0;
      nextTap = 1.5 + Math.random() * 1.1;
      placeSound(bx, bz);
      sfx.dribble();
    }
    // How close the ball is to the goal under attack.
    const toGoal = Math.hypot(HALF_LENGTH - Math.abs(curr.ball.x), curr.ball.z);
    const danger = curr.phase === 'play' || curr.phase === 'setPiece' ? Math.max(0, Math.min(1, (30 - toGoal) / 20)) : 0;
    const special = curr.setPiece?.kind === 'shortCorner' || curr.setPiece?.kind === 'stroke' || curr.shootout !== null;
    const [sh, sa] = curr.score;
    sfx.update(frameDt, {
      danger: curr.phase === 'fullTime' ? 0 : special ? Math.max(danger, 0.75) : danger,
      playing: curr.phase === 'play',
      leader: sh === sa ? null : sh > sa ? 0 : 1,
      paused,
      music: menu.open ? 0.6 : paused ? 0.25 : intro >= 0 ? 0.7 : shown ? 0.45 : !ft.hidden ? 0.6 : 0,
      flip,
    });
    if (display.graphics === 'auto' && !paused && auto.sample(frameDt)) applyDisplay();

    if (cardTimer > 0 && (cardTimer -= frameDt) <= 0) cardEl.hidden = true;
    if (bannerTimer > 0) {
      bannerTimer -= frameDt;
      if (bannerTimer <= 0) banner.classList.remove('show');
    }
    scoreEl.textContent = training ? (training.drill.id === 'slalom' ? `${training.gate}/8` : String(training.score)) : `${curr.score[0]} – ${curr.score[1]}`;
    whoEl.textContent = selector.root.visible ? `${(controlled % 11) + 1}  ${playerName(controlled)}` : '';
    if (training?.drill.id === 'slalom') {
      gates.forEach((g, i) => {
        g.root.visible = true;
        g.line.visible = i === training!.gate;
        g.mat.color.setHex(i < training!.gate ? 0x57d98a : i === training!.gate ? 0xffe23d : 0xff7a1a);
      });
    }
    clockEl.textContent = clockText(curr);
    stadium.setScreen(scoreEl.textContent, clockEl.textContent, shown ? 'REPLAY' : curr.phase === 'goal' ? 'GOAL!' : '');
    // 5 m ring around the ball at set pieces.
    fiveRing.visible = !cine && !menu.open && curr.phase === 'setPiece' && !HINTS[curr.setPiece?.kind ?? 'freeHit'];
    if (fiveRing.visible) fiveRing.position.set(curr.ball.x, 0.02, curr.ball.z);

    renderer.render(scene, camera);

    pillTime += frameDt;
    if (pillTime > 0.5) {
      pillTime = 0;
      if (hostSession) {
        netPill.textContent = `${humans.length} ${humans.length === 1 ? 'player' : 'players'}`;
        netPill.classList.remove('bad');
      } else if (guest) {
        const ok = guest.status === 'live' || guest.status === 'lobby';
        netPill.textContent = ok ? `${Math.round(guest.rtt)} ms` : `${guest.code} · ${guest.status === 'searching' ? 'connecting…' : 'disconnected'}`;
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
  // Reloaded in the middle of someone's match: offer the way back.
  const unfinished = cleanCode(session('dragflick.last'));
  if (unfinished) online.offer(`Go back to match ${unfinished}?`, unfinished);

  useClubs(...menu.picks, true);
  // `?nointro` goes straight onto the pitch (for testing).
  if (noIntro) begin();
  else menu.show('home');
  document.getElementById('loading')!.classList.add('gone');

  // Debug hook for automated checks (Playwright).
  (window as unknown as { __game: unknown }).__game = {
    sim,
    get snapshot() {
      return curr;
    },
    renderer,
    sfx,
    get intro() {
      return intro;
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
    menu,
    stats,
    get training() {
      return training;
    },
    predictor,
    views: playerViews,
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
