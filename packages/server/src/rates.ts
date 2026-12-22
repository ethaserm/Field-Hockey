// How often set pieces go in, AI vs AI: npx tsx packages/server/src/rates.ts [difficulty]
import type { PlayerCommand, RestartKind, SimEvent } from '@dragflick/shared';
import { Sim, TeamAI, type Difficulty } from '@dragflick/sim';

const argv = (globalThis as { process?: { argv: string[] } }).process?.argv ?? [];
const difficulty = (argv[2] ?? 'normal') as Difficulty;
for (const kind of ['shortCorner', 'stroke', 'shootout'] as RestartKind[]) {
  const results: Record<string, number> = {};
  for (let seed = 1; seed <= 60; seed++) {
    const sim = await Sim.create({ seed });
    const ai = [new TeamAI(0, difficulty, seed), new TeamAI(1, difficulty, seed + 99)];
    sim.startRestart(kind, 0);
    sim.drainEvents();
    let result = 'nothing';
    for (let i = 0; i < 60 * 14 && result === 'nothing'; i++) {
      const cmds = new Map<number, PlayerCommand>();
      ai[0].update(sim, cmds);
      ai[1].update(sim, cmds);
      sim.step(cmds);
      for (const e of sim.drainEvents() as SimEvent[]) {
        if (e.type === 'goal') result = 'GOAL';
        else if (e.type === 'noGoal') result = e.reason;
        else if (e.type === 'foul') result = `foul -> ${e.award}`;
        else if (e.type === 'out') result = `out -> ${e.award}`;
      }
      if (kind === 'shortCorner' && sim.phase === 'play' && !sim.corner && result === 'nothing') result = 'cleared';
    }
    results[result] = (results[result] ?? 0) + 1;
    sim.dispose();
  }
  console.log(kind, results);
}
