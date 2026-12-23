import { describe, expect, it } from 'vitest';
import { emptyCommand, type PlayerCommand, type PlayerState } from '@dragflick/shared';
import { locomote } from '@dragflick/sim';
import { Predictor } from './predict';

const player = (): PlayerState => ({
  id: 9, team: 0, x: 0, z: 0, vx: 0, vz: 0, facing: 0, charge: 0, chargeKind: null,
  ballSide: 1, sinceStrike: 9, stamina: 1, card: 0, off: 0,
});

/** A host that hears each command `lag` ticks late, and whose reports take `lag` ticks to come back. */
function play(lag: number, ticks: number, buttons: (t: number) => Partial<PlayerCommand>) {
  const host = player();
  const mine = player(); // the same buttons with no lag at all
  const pred = new Predictor();
  pred.reconcile(host, 0, false);
  const up: { at: number; cmd: PlayerCommand; seq: number }[] = [];
  const down: { at: number; s: PlayerState; ack: number }[] = [];
  let heard = emptyCommand();
  let ack = 0;
  let worst = 0;
  let step = 0;
  let last = 0;
  for (let t = 1; t <= ticks; t++) {
    const cmd = { ...emptyCommand(), ...buttons(t) };
    pred.step(cmd, t);
    locomote(mine, cmd, false, false);
    up.push({ at: t + lag, cmd, seq: t });
    while (up.length && up[0].at <= t) ({ cmd: heard, seq: ack } = up.shift()!);
    locomote(host, heard, false, false);
    if (t % 2 === 0) down.push({ at: t + lag, s: { ...host }, ack });
    while (down.length && down[0].at <= t) {
      const d = down.shift()!;
      pred.reconcile(d.s, d.ack, false);
    }
    const v = pred.view(1)!;
    worst = Math.max(worst, Math.hypot(v.x - mine.x, v.z - mine.z));
    step = Math.max(step, Math.abs(v.x - last));
    last = v.x;
  }
  return { worst, step, pred, mine, host };
}

describe('guest movement prediction', () => {
  it('moves at once and matches a game with no lag', () => {
    const r = play(6, 240, (t) => ({ moveX: t < 90 ? 1 : t < 150 ? -1 : 0, moveZ: t % 80 < 40 ? 0.6 : -0.2, sprint: t > 40 }));
    expect(r.worst).toBeLessThan(0.05);
  });

  it('starts moving on the first tick, long before the host answers', () => {
    const r = play(8, 6, () => ({ moveX: 1 }));
    expect(r.pred.view(1)!.x).toBeCloseTo(r.mine.x, 5);
    expect(r.mine.x).toBeGreaterThan(0);
    expect(r.host.x).toBe(0);
  });

  it('eases to the host when something it could not know happened', () => {
    const p = new Predictor();
    const s = player();
    p.reconcile(s, 0, false);
    p.reconcile({ ...s, x: 1 }, 0, false);
    expect(p.view(1)!.x).toBeCloseTo(0); // no visible jump
    for (let i = 1; i <= 40; i++) p.step(emptyCommand(), i);
    expect(p.view(1)!.x).toBeCloseTo(1, 1);
    p.reconcile({ ...s, x: 30 }, 40, false); // a real jump is followed straight away
    expect(p.view(1)!.x).toBeCloseTo(30);
  });
});
