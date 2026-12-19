import { describe, expect, it } from 'vitest';
import { BALL, HALF_LENGTH, TICK_RATE, emptyCommand, type PlayerCommand, type SimEvent } from '@dragflick/shared';
import { Sim, inCircle } from './index';

const TAKER = 9; // home centre forward, next to the ball at push-back

const run = (sim: Sim, ticks: number, cmd?: Partial<PlayerCommand>, id = TAKER) => {
  const events: SimEvent[] = [];
  for (let i = 0; i < ticks; i++) {
    sim.step(cmd ? new Map([[id, { ...emptyCommand(), ...cmd }]]) : new Map());
    events.push(...sim.drainEvents());
  }
  return events;
};

/** Hold a button for `ticks`, then release it. */
const press = (sim: Sim, button: 'pass' | 'shoot' | 'lift', ticks: number, extra: Partial<PlayerCommand> = {}, id = TAKER) => [
  ...run(sim, ticks, { ...extra, [button]: true }, id),
  ...run(sim, 1, extra, id),
];

/** Put the taker at (x, z) facing +x with the ball on his stick. */
const setUp = async (x: number, z: number) => {
  const sim = await Sim.create();
  sim.placePlayer(TAKER, x, z, 0);
  const sp = sim.stickPoint(sim.players[TAKER]);
  sim.resetBall(sp.x, sp.z);
  run(sim, 2);
  return sim;
};

describe('Sim basics', () => {
  it('starts with 22 players and the ball on the centre spot', async () => {
    const sim = await Sim.create();
    const snap = sim.snapshot();
    expect(snap.players).toHaveLength(22);
    expect(snap.ball.x).toBeCloseTo(0);
    expect(snap.ball.y).toBeCloseTo(BALL.radius, 2);
    expect(snap.score).toEqual([0, 0]);
  });

  it('moves a player from its command and caps speed', async () => {
    const sim = await Sim.create();
    const id = 3;
    const startX = sim.snapshot().players[id].x;
    run(sim, TICK_RATE, { moveX: 1 }, id);
    const p = sim.snapshot().players[id];
    expect(p.x - startX).toBeGreaterThan(4);
    expect(Math.hypot(p.vx, p.vz)).toBeLessThanOrEqual(6.21);
  });

  it('knows the shooting circle', () => {
    expect(inCircle(0, HALF_LENGTH - 10, 0)).toBe(true);
    expect(inCircle(0, HALF_LENGTH - 16, 0)).toBe(false);
    expect(inCircle(0, HALF_LENGTH - 1, 12)).toBe(true);
    expect(inCircle(1, HALF_LENGTH - 10, 0)).toBe(false); // team 1 attacks the other end
  });
});

describe('Close control', () => {
  it('the push-back taker traps the ball', async () => {
    const sim = await Sim.create();
    const events = run(sim, 3);
    expect(sim.possessor).toBe(TAKER);
    expect(events.some((e) => e.type === 'trap')).toBe(true);
  });

  it('keeps the ball while dribbling and sprinting', async () => {
    const sim = await setUp(-30, 0);
    run(sim, TICK_RATE * 2, { moveX: 1, sprint: true });
    run(sim, TICK_RATE, { moveX: 0.6, moveZ: -0.8 });
    expect(sim.possessor).toBe(TAKER);
    const { players, ball } = sim.snapshot();
    const p = players[TAKER];
    expect(Math.hypot(ball.x - p.x, ball.z - p.z)).toBeLessThan(1.6);
    expect(p.x).toBeGreaterThan(-20);
  });

  it('drags the ball to the reverse side', async () => {
    const sim = await setUp(-30, 0);
    const events = [...run(sim, 1, { skill: true }), ...run(sim, 20)];
    expect(events.some((e) => e.type === 'drag')).toBe(true);
    expect(sim.players[TAKER].state.ballSide).toBe(-1);
    expect(sim.possessor).toBe(TAKER);
  });
});

describe('Passing and shooting', () => {
  it('a push pass auto-aims at a teammate who traps it', async () => {
    const sim = await Sim.create();
    run(sim, 3);
    // Teammate 10 is ahead and to the side; aim roughly at them.
    const t = sim.players[10].state;
    const p = sim.players[TAKER].state;
    const ax = t.x - p.x;
    const az = t.z - p.z;
    const m = Math.hypot(ax, az);
    const events = press(sim, 'pass', 3, { moveX: ax / m + 0.2, moveZ: az / m });
    const strike = events.find((e) => e.type === 'strike');
    expect(strike && strike.type === 'strike' && strike.target).toBe(10);
    run(sim, TICK_RATE * 4);
    expect(sim.possessor).toBe(10);
  });

  it('a hard hit pass to a teammate is still trappable', async () => {
    const sim = await Sim.create();
    run(sim, 3);
    const t = sim.players[10].state;
    const p = sim.players[TAKER].state;
    const m = Math.hypot(t.x - p.x, t.z - p.z);
    press(sim, 'pass', 45, { moveX: (t.x - p.x) / m, moveZ: (t.z - p.z) / m });
    run(sim, TICK_RATE * 3);
    expect(sim.possessor).toBe(10);
  });

  it('a charged shot from inside the circle scores', async () => {
    const sim = await setUp(HALF_LENGTH - 9, 0);
    const events = [...press(sim, 'shoot', 25), ...run(sim, TICK_RATE * 2)];
    expect(events.some((e) => e.type === 'goal')).toBe(true);
    expect(sim.score).toEqual([1, 0]);
    expect(sim.phase).toBe('goal');
    run(sim, TICK_RATE * 4);
    expect(sim.phase).toBe('play');
  });

  it('a shot from outside the circle does not count', async () => {
    const sim = await setUp(HALF_LENGTH - 20, 0);
    const events = [...press(sim, 'shoot', 30), ...run(sim, TICK_RATE * 2)];
    expect(events.some((e) => e.type === 'goal')).toBe(false);
    expect(events.some((e) => e.type === 'noGoal')).toBe(true);
    expect(sim.score).toEqual([0, 0]);
  });

  it('an aerial lifts the ball over players', async () => {
    const sim = await setUp(-30, 0);
    press(sim, 'lift', 30, { moveX: 1 });
    let maxY = 0;
    for (let i = 0; i < 60; i++) {
      run(sim, 1);
      maxY = Math.max(maxY, sim.snapshot().ball.y);
    }
    expect(maxY).toBeGreaterThan(3);
  });
});

describe('Determinism', () => {
  it('gives the same result for the same commands', async () => {
    const script = (sim: Sim) => {
      for (let i = 0; i < 300; i++) {
        const t = i / 60;
        sim.step(
          new Map([
            [TAKER, { ...emptyCommand(), moveX: Math.cos(t), moveZ: Math.sin(t), sprint: i % 50 < 25, shoot: i % 90 < 30, skill: i % 37 === 0 }],
          ]),
        );
      }
      return sim.snapshot();
    };
    const a = await Sim.create();
    const b = await Sim.create();
    expect(script(a)).toEqual(script(b));
  });
});
