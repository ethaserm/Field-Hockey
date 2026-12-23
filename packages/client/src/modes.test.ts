import { describe, expect, it } from 'vitest';
import { CLUBS, apart, awayKit, squad } from './teams';
import { champion, newCup, recordResult, table, yourGame } from './tournament';

const seeded = (n: number) => () => (n = (n * 16807) % 2147483647) / 2147483647;

describe('clubs', () => {
  it('never meet in kits that look alike', () => {
    for (const h of CLUBS) for (const a of CLUBS) if (h !== a) expect(apart(h.shirt, awayKit(h, a).shirt), `${h.name} v ${a.name}`).toBeGreaterThan(190);
  });
  it('have eleven different players each', () => {
    expect(new Set(CLUBS.flatMap((_, i) => squad(i))).size).toBe(11 * CLUBS.length);
  });
});

describe('cup', () => {
  it('goes from the groups to a final when you keep winning', () => {
    const cup = newCup(3, seeded(5));
    for (let i = 0; i < 5; i++) {
      expect(cup.stage).toBe(i);
      expect(yourGame(cup)).not.toBeNull();
      recordResult(cup, [3, 0], null, seeded(9 + i));
    }
    expect(table(cup, 0)[0]).toMatchObject({ club: 3, points: 9, played: 3 });
    expect(champion(cup)).toBe(3);
  });
  it('carries on without you when you go out', () => {
    for (let s = 1; s < 40; s++) {
      const cup = newCup(0, seeded(s));
      for (let i = 0; i < 3; i++) recordResult(cup, [0, 5], null, seeded(s * 7 + i));
      expect(yourGame(cup)).toBeNull();
      expect(champion(cup)).not.toBeNull();
      expect(champion(cup)).not.toBe(0);
    }
  });
  it('lets a shootout decide a semi-final', () => {
    const cup = newCup(1, seeded(8));
    for (let i = 0; i < 3; i++) recordResult(cup, [4, 0], null, seeded(i + 2));
    recordResult(cup, [1, 1], [3, 2], seeded(4));
    expect(cup.stage).toBe(4);
    recordResult(cup, [2, 2], [1, 3], seeded(4));
    expect(champion(cup)).not.toBe(1);
  });
});
