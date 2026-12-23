import { Sim, TeamAI } from '@dragflick/sim';
import { expect, it } from 'vitest';
import { MatchStats } from './stats';
import { CLUBS } from './teams';

async function match(home: number, away: number, seed: number, quarter = 90) {
  const sim = await Sim.create({ seed, quarterSeconds: quarter });
  const ai = [new TeamAI(0, 'normal', seed), new TeamAI(1, 'normal', seed + 9)];
  ai[0].rating = CLUBS[home];
  ai[1].rating = CLUBS[away];
  const stats = new MatchStats();
  sim.drainEvents();
  for (let i = 0; i < 60 * 1500 && sim.phase !== 'fullTime'; i++) {
    const cmds = new Map();
    ai.forEach((a) => a.update(sim, cmds));
    sim.step(cmds);
    const s = sim.snapshot();
    stats.watch(s);
    for (const e of sim.drainEvents()) stats.event(e, s);
  }
  const { score } = sim;
  sim.dispose();
  return { score, stats };
}

it('counts a whole match sensibly', async () => {
  const { score, stats } = await match(10, 15, 3); // strongest against weakest
  expect(stats.goals.filter((g) => g.team === 0).length).toBe(score[0]);
  expect(stats.goals.filter((g) => g.team === 1).length).toBe(score[1]);
  const [a, b] = stats.share();
  expect(a + b).toBe(100);
  expect(Math.min(a, b)).toBeGreaterThan(15);
  expect(stats.entries[0] + stats.entries[1]).toBeGreaterThan(3);
  for (const t of [0, 1]) expect(stats.onTarget[t]).toBeGreaterThanOrEqual(score[t]);
}, 60000);
