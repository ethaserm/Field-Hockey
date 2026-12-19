import { describe, expect, it } from 'vitest';
import { BALL, TICK_RATE, emptyCommand, type PlayerCommand } from '@dragflick/shared';
import { Sim } from './index';

const run = (sim: Sim, ticks: number, cmds: Map<number, PlayerCommand> = new Map()) => {
  for (let i = 0; i < ticks; i++) sim.step(cmds);
};

describe('Sim', () => {
  it('starts with 22 players and the ball on the centre spot', async () => {
    const sim = await Sim.create();
    const snap = sim.snapshot();
    expect(snap.players).toHaveLength(22);
    expect(snap.ball.x).toBeCloseTo(0);
    expect(snap.ball.y).toBeCloseTo(BALL.radius, 2);
    sim.dispose();
  });

  it('ball rests on the turf', async () => {
    const sim = await Sim.create();
    run(sim, TICK_RATE * 2);
    const b = sim.snapshot().ball;
    expect(b.y).toBeGreaterThan(BALL.radius * 0.8);
    expect(b.y).toBeLessThan(BALL.radius * 1.2);
    sim.dispose();
  });

  it('moves a player from its command and caps speed', async () => {
    const sim = await Sim.create();
    const id = 3;
    const startX = sim.snapshot().players[id].x;
    run(sim, TICK_RATE, new Map([[id, { ...emptyCommand(), moveX: 1 }]]));
    const p = sim.snapshot().players[id];
    expect(p.x - startX).toBeGreaterThan(4);
    expect(Math.hypot(p.vx, p.vz)).toBeLessThanOrEqual(6.21);
    sim.dispose();
  });

  it('a charged hit drives the ball forward', async () => {
    const sim = await Sim.create();
    const taker = 9; // stands next to the ball facing +x
    run(sim, 30, new Map([[taker, { ...emptyCommand(), hit: true }]]));
    run(sim, 1, new Map([[taker, emptyCommand()]]));
    run(sim, 2);
    const b = sim.snapshot().ball;
    expect(b.vx).toBeGreaterThan(18);
    expect(Math.abs(b.vz)).toBeLessThan(1);
    sim.dispose();
  });

  it('is deterministic for the same commands', async () => {
    const script = (sim: Sim) => {
      for (let i = 0; i < 240; i++) {
        const t = i / 60;
        sim.step(new Map([[9, { moveX: Math.cos(t), moveZ: Math.sin(t), sprint: i % 50 < 25, hit: i % 40 < 20 }]]));
      }
      return sim.snapshot();
    };
    const a = await Sim.create();
    const b = await Sim.create();
    expect(script(a)).toEqual(script(b));
    a.dispose();
    b.dispose();
  });
});
