import { describe, expect, it } from 'vitest';
import { NET_VERSION, emptyCommand, type SimSnapshot } from '@dragflick/shared';
import { Sim } from '@dragflick/sim';
import type { Channel, NetPeer } from './channel';
import { GuestSession, HostSession, makeHuman, type Human } from './session';

/** A room in memory: everyone sees everyone's latest state. */
function room() {
  const all = new Map<string, Record<string, unknown>>();
  return (id: string): Channel => {
    all.set(id, {});
    return {
      kind: 'local',
      set: (p) => void all.set(id, JSON.parse(JSON.stringify({ ...all.get(id), ...p }))),
      peers: () => [...all].map(([k, state]): NetPeer => ({ id: k, isMe: k === id, state })),
      connected: () => true,
      leave: () => void all.delete(id),
    };
  };
}

async function setup(mode: 'versus' | 'coop' = 'versus') {
  const join = room();
  const sim = await Sim.create({ seed: 1 });
  const s: SimSnapshot = sim.snapshot();
  const humans: Human[] = [];
  humans.push(makeHuman('local', 'Host', 0, humans));
  const host = new HostSession(join('host'), 'ABCD', mode, 'Host', humans);
  let t = 0;
  const guest = (id: string, uid = id) => new GuestSession(join(id), 'ABCD', id, t, uid);
  const tick = (...gs: GuestSession[]) => {
    t += 300;
    gs.forEach((g) => g.send(emptyCommand(), t, true));
    const r = host.poll(s, t);
    host.publish(host.epoch ? { ...s, tick: s.tick + Math.round(t / 100) * 2 } : null, t);
    gs.forEach((g) => g.poll(t));
    return r;
  };
  return { host, humans, guest, tick, s, skip: (ms: number) => (t += ms) };
}

describe('online sessions', () => {
  it('balances versus teams, lets people swap sides, and fills up at 3 v 3', async () => {
    const { host, humans, guest, tick } = await setup();
    const gs = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => guest(n));
    tick(...gs);
    tick(...gs);
    expect(humans.filter((h) => h.team === 0).length).toBe(3);
    expect(humans.filter((h) => h.team === 1).length).toBe(3);
    expect(gs[5].status).toBe('full');
    // Everyone controls somebody different.
    expect(new Set(humans.map((h) => h.sw.controlled)).size).toBe(6);
    // Full sides can't be joined; with room they can.
    const a = gs[0];
    const side = a.team;
    a.wantTeam = (1 - side) as 0 | 1;
    tick(...gs);
    expect(a.team).toBe(side);
    const other = gs.find((g) => g !== a && g.status === 'lobby' && g.team !== side)!;
    other.leave();
    const rest = gs.filter((g) => g !== other && g !== gs[5]);
    tick(...rest);
    tick(...rest);
    expect(a.team).toBe(1 - side);
    expect(host.humans.find((h) => h.name === 'a')!.sw.team).toBe(1 - side);
  });

  it('keeps your place if you drop out and come back', async () => {
    const { host, humans, guest, tick, skip } = await setup();
    const a = guest('a');
    const b = guest('b');
    tick(a, b);
    host.startMatch();
    tick(a, b);
    const team = b.team;
    humans.find((h) => h.name === 'b')!.sw.controlled = team * 11 + 4;
    b.leave();
    expect(tick(a).left.map((h) => h.name)).toEqual(['b']);
    const back = guest('b2', 'b'); // a new connection from the same person
    const r = tick(a, back);
    expect(r.joined[0].returned).toBe(true);
    expect(back.team).toBe(team);
    expect(back.ctl).toBe(team * 11 + 4);
    // Too long away and you're a newcomer.
    back.leave();
    tick(a);
    skip(200000);
    expect(tick(a, guest('b3', 'b')).joined[0].returned).toBe(false);
  });

  it('a full match state stays under the 4 KB presence limit', async () => {
    const { host, guest, tick, s } = await setup();
    const gs = [1, 2, 3, 4, 5].map((n) => guest(`${n}-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`));
    tick(...gs);
    host.startMatch();
    for (let i = 0; i < 40; i++) host.record({ type: 'foul', player: 12, reason: 'Tackle from behind the player', award: 'freeHit', awardTeam: 1 }, 5000);
    const p = s.players.map((q) => ({ ...q, x: -45.67, z: -27.45, vx: -8.12, vz: -8.12, facing: -3.141, sinceStrike: 98.76, off: 1200, charge: 0.55 }));
    host.publish({ ...s, tick: 54000, players: p }, 1e6);
    const state = host.ch.peers().find((q) => q.isMe)!.state;
    expect(state.v).toBe(NET_VERSION);
    expect(JSON.stringify(state).length).toBeLessThan(4000);
    expect((state.ev as unknown[]).length).toBeGreaterThan(3);
  });
});
