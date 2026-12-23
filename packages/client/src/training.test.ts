import { DT, HALF_LENGTH, emptyCommand, type PlayerCommand } from '@dragflick/shared';
import { Sim, TeamAI } from '@dragflick/sim';
import { describe, expect, it } from 'vitest';
import { DRILLS, GATES, Training, type DrillId } from './training';

async function run(id: DrillId, seconds: number, drive?: (sim: Sim, t: Training) => Map<number, PlayerCommand>) {
  const sim = await Sim.create({ seed: 4 });
  const ai = [new TeamAI(0, 'hard', 3), new TeamAI(1, 'normal', 5)];
  let final: number | null = null;
  const results: string[] = [];
  const t = new Training(DRILLS.find((d) => d.id === id)!, sim, {
    placed: () => ai.forEach((a) => a.reset()),
    result: (_, text) => results.push(text),
    gate: () => {},
    finished: (n) => (final = n),
  });
  t.next();
  for (let i = 0; i < seconds * 60 && final === null; i++) {
    const cmds = drive ? drive(sim, t) : new Map<number, PlayerCommand>();
    if (!drive) ai.forEach((a) => a.update(sim, cmds));
    sim.step(cmds);
    const s = sim.snapshot();
    for (const e of sim.drainEvents()) t.event(e);
    t.tick(s, DT);
  }
  return { final, results, t };
}

describe('training drills', () => {
  for (const id of ['corners', 'strokes', 'oneOnOne', 'keeper'] as const) {
    it(`${id}: plays five goes and finishes`, async () => {
      const { final, results } = await run(id, 260);
      expect(final).not.toBeNull();
      expect(results.length).toBeGreaterThanOrEqual(5);
    }, 30000);
  }
  it('slalom: can be run with the ball, gate by gate', async () => {
    const { final } = await run('slalom', 90, (sim, tr) => {
      const p = sim.players[9].state;
      const b = sim.ballState();
      const g = GATES[tr.gate];
      const beyond = b.x > g.x - 1.2 ? g.x + 2 : g.x - 1;
      const [dx, dz] = [beyond - b.x, g.z - b.z];
      const d = Math.hypot(dx, dz) || 1;
      const cmd = { ...emptyCommand(), moveX: dx / d, moveZ: dz / d };
      return new Map([[p.id, cmd]]);
    });
    expect(final).not.toBeNull();
  }, 30000);
  it('free practice never ends on its own', async () => {
    const { final } = await run('free', 20);
    expect(final).toBeNull();
    expect(HALF_LENGTH).toBeGreaterThan(40);
  }, 30000);
});
