import { describe, expect, it } from 'vitest';
import {
  SnapshotBuffer,
  cleanCode,
  cleanName,
  decodeCommand,
  decodeEvent,
  decodeSnapshot,
  emptyCommand,
  encodeCommand,
  encodeEvent,
  encodeSnapshot,
  makeCode,
  type SimSnapshot,
} from './index';

const snap = (tick: number, x = 1.234): SimSnapshot => ({
  tick,
  possessor: 3,
  score: [2, 1],
  phase: 'setPiece',
  quarter: 3,
  clock: 97.5,
  quarterSeconds: 180,
  setPiece: { kind: 'longCorner', team: 1, x: -22.9, z: 27.25, taker: 14 },
  corner: true,
  shootout: { team: 1, goals: [2, 1], taken: [3, 2], time: 6.5 },
  ball: { x: 1.5, y: 0.0365, z: -3.25, vx: 12.3, vy: 0, vz: -4.5 },
  players: Array.from({ length: 22 }, (_, i) => ({
    id: i,
    team: (i < 11 ? 0 : 1) as 0 | 1,
    x: x + i,
    z: -i * 0.5,
    vx: 3.21,
    vz: -1.5,
    facing: 1.2345,
    charge: i === 3 ? 0.5 : 0,
    chargeKind: i === 3 ? ('shoot' as const) : null,
    ballSide: (i % 2 ? 1 : -1) as 1 | -1,
    sinceStrike: 2.5,
    stamina: 0.75,
    card: i === 5 ? 1 : 0,
    off: i === 5 ? 24 : 0,
  })),
});

describe('net codec', () => {
  it('round-trips a snapshot within rounding and stays small', () => {
    const s = snap(1200);
    const enc = encodeSnapshot(s);
    expect(JSON.stringify(enc).length).toBeLessThan(2000);
    const d = decodeSnapshot(JSON.parse(JSON.stringify(enc)))!;
    expect(d.tick).toBe(1200);
    expect(d.phase).toBe('setPiece');
    expect(d.setPiece).toEqual(s.setPiece);
    expect(d.score).toEqual([2, 1]);
    expect(d.shootout).toEqual(s.shootout);
    expect(d.corner).toBe(true);
    expect([d.players[5].card, d.players[5].off]).toEqual([1, 24]);
    expect(d.ball.x).toBeCloseTo(1.5, 3);
    expect(d.players[3].chargeKind).toBe('shoot');
    expect(d.players[3].ballSide).toBe(1);
    expect(d.players[4].ballSide).toBe(-1);
    expect(d.players[21].team).toBe(1);
    expect(d.players[5].x).toBeCloseTo(6.23, 2);
    expect(d.players[5].facing).toBeCloseTo(1.2345, 2);
  });

  it('rejects junk', () => {
    expect(decodeSnapshot('hello')).toBeNull();
    expect(decodeSnapshot([1, 2, 3])).toBeNull();
    const bad = encodeSnapshot(snap(5));
    bad.pop();
    expect(decodeSnapshot(bad)).toBeNull();
    const c = decodeCommand([9999, -9999, 'x']);
    expect(Math.hypot(c.moveX, c.moveZ)).toBeLessThanOrEqual(1.0001);
    expect(c.pass).toBe(false);
    expect(decodeEvent([1, 2, 99])).toBeNull();
  });

  it('round-trips commands and events', () => {
    const c = { ...emptyCommand(), moveX: 0.5, moveZ: -0.25, pass: true, sprint: true };
    expect(decodeCommand(encodeCommand(c))).toEqual(c);
    const events = [
      { type: 'strike', player: 4, kind: 'shot', speed: 31.27, target: -1 },
      { type: 'noGoal', team: 1, reason: 'Not touched in the circle', award: 'sixteen', awardTeam: 0 },
      { type: 'fullTime', score: [3, 2], shootout: null },
      { type: 'fullTime', score: [2, 2], shootout: [4, 3] },
      { type: 'foul', player: 4, reason: 'Foot', award: 'shortCorner', awardTeam: 1 },
      { type: 'card', player: 4, card: 2 },
      { type: 'restart' },
      { type: 'tackle', player: 12, won: true },
      { type: 'bounce', surface: 'post', speed: 9 },
    ] as const;
    events.forEach((event, i) => {
      const d = decodeEvent(JSON.parse(JSON.stringify(encodeEvent({ seq: i, tick: 10 + i, event }))))!;
      expect(d.seq).toBe(i);
      expect(d.tick).toBe(10 + i);
      if (event.type === 'strike') expect(d.event).toEqual({ ...event, speed: 31.3 });
      else expect(d.event).toEqual(event);
    });
  });

  it('codes and names are cleaned', () => {
    const code = makeCode();
    expect(cleanCode(code.toLowerCase())).toBe(code);
    expect(cleanCode('ab')).toBeNull();
    expect(cleanCode('AB0O')).toBeNull(); // 0 and O are left out: too easy to mix up
    expect(cleanName('  <b>Ethan</b>\u200b  ')).toBe('<b>Ethan</b>');
    expect(cleanName(42)).toBe('Player');
  });
});

describe('snapshot buffer', () => {
  it('shows the match a few ticks behind and interpolates', () => {
    const buf = new SnapshotBuffer();
    let now = 0;
    for (let t = 0; t <= 40; t += 2) {
      buf.push(snap(t, t * 0.1), now);
      now += 1000 / 30;
    }
    const r = buf.advance(1 / 60)!;
    expect(r.a.tick).toBeLessThanOrEqual(r.b.tick);
    expect(buf.renderTick).toBeGreaterThan(40 - buf.delay - 1);
    expect(buf.renderTick).toBeLessThan(40);
    expect(r.t).toBeGreaterThanOrEqual(0);
    expect(r.t).toBeLessThanOrEqual(1);
    // Old and repeated snapshots are ignored; a new match starts over after clear().
    expect(buf.push(snap(40), now)).toBe(false);
    buf.clear();
    expect(buf.push(snap(2), now)).toBe(true);
    expect(buf.latest!.tick).toBe(2);
  });
});
