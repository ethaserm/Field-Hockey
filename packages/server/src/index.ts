// Headless AI vs AI match: a soak test for the sim and AI, and proof the sim
// runs in Node. Phase 5 turns this package into the Colyseus multiplayer server.
//
//   npm run headless -- [quarterSeconds] [difficulty] [seed]

import { emptyCommand, type PlayerCommand, type SimEvent } from '@dragflick/shared';
import { HALF_LENGTH, PITCH } from '@dragflick/shared';
import { Sim, TeamAI, inCircle, type Difficulty } from '@dragflick/sim';

const argv = (globalThis as { process?: { argv: string[] } }).process?.argv ?? [];
const quarterSeconds = Number(argv[2] ?? 60);
const difficulty = (argv[3] ?? 'normal') as Difficulty;
const seed = Number(argv[4] ?? 1);

const sim = await Sim.create({ quarterSeconds, seed, shootouts: true });
const ai = [new TeamAI(0, difficulty, seed), new TeamAI(1, difficulty, seed + 1)];
const counts = new Map<string, number>();
const count = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
const possession = [0, 0];
let longestSetPiece = 0;
let setPieceTicks = 0;
let lastPiece = '';
let lastPass: number | null = null;
const zones = [0, 0, 0, 0]; // 23 m areas, between, middle 40 m, circles

const start = performance.now();
let ticks = 0;
while (sim.phase !== 'fullTime' && ticks < quarterSeconds * 4 * 60 * 4 + 60 * 300) {
  const cmds = new Map<number, PlayerCommand>();
  ai[0].update(sim, cmds);
  ai[1].update(sim, cmds);
  for (const p of sim.players) if (!cmds.has(p.state.id)) cmds.set(p.state.id, emptyCommand());
  sim.step(cmds);
  ticks++;
  if (sim.possessor >= 0) possession[sim.players[sim.possessor].state.team]++;
  const b = sim.ballState();
  zones[Math.abs(b.x) > HALF_LENGTH - PITCH.line23 ? 0 : Math.abs(b.x) > 20 ? 1 : 2]++;
  if (inCircle(0, b.x, b.z) || inCircle(1, b.x, b.z)) zones[3]++;
  setPieceTicks = sim.phase === 'setPiece' ? setPieceTicks + 1 : 0;
  longestSetPiece = Math.max(longestSetPiece, setPieceTicks);
  for (const e of sim.drainEvents() as SimEvent[]) {
    if (e.type === 'strike') {
      count(`${e.kind}${e.target >= 0 ? '' : ' (no target)'}`);
      if (e.kind === 'push' || e.kind === 'hit') lastPass = sim.players[e.player].state.team;
    } else if (e.type === 'trap' && lastPass !== null) {
      count(sim.players[e.player].state.team === lastPass ? 'pass completed' : 'pass intercepted');
      lastPass = null;
    }
    if (e.type === 'foul') count(`foul: ${e.reason} -> ${e.award}`);
    else if (e.type === 'card') count(`card ${e.card}`);
    else if (e.type === 'setPiece') count(`setPiece: ${e.kind}`);
    else if (e.type === 'goal') {
      count(`goal from ${lastPiece}`);
    }
    if (e.type === 'setPiece') lastPiece = e.kind;
    if (e.type === 'tackle') count(e.won ? 'tackle won' : 'tackle missed');
    else if (e.type === 'out' || e.type === 'noGoal') count(`${e.type}: ${e.award}`);
    else if (e.type !== 'bounce' && e.type !== 'drag') count(e.type);
  }
}
const ms = performance.now() - start;
const pct = (n: number) => `${Math.round((n / ticks) * 100)}%`;
const total = possession[0] + possession[1] || 1;
console.log(`${difficulty}, ${quarterSeconds}s quarters, seed ${seed}: ${sim.phase} after ${ticks} ticks in ${ms.toFixed(0)} ms`);
console.log(`Score ${sim.score[0]}-${sim.score[1]}, possession ${Math.round((possession[0] / total) * 100)}% / ${Math.round((possession[1] / total) * 100)}%`);
if (sim.shootout) console.log(`Shootout ${sim.shootout.goals.join('-')} from ${sim.shootout.taken.join('/')}`);
console.log(`Ball: 23m areas ${pct(zones[0])}, 23m-20m ${pct(zones[1])}, middle ${pct(zones[2])}, in a circle ${pct(zones[3])}`);
console.log(`Longest set piece wait: ${(longestSetPiece / 60).toFixed(1)}s`);
console.log(Object.fromEntries([...counts].sort((a, b) => b[1] - a[1])));
console.log('AI decisions', ai[0].stats, ai[1].stats);
sim.dispose();
