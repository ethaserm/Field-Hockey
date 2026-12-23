// The cup: eight clubs, two groups of four, semi-finals and a final. You play your own
// matches; the others are worked out from the clubs' ratings.

import { CLUBS, overall, validClub } from './teams';

export interface CupGame { stage: number; a: number; b: number; sa: number; sb: number; /** Shootout, if it needed one. */ pa: number; pb: number; played: boolean }
export interface Cup {
  you: number;
  /** Group A is the first four, group B the last four. */
  clubs: number[];
  /** 0-2 group rounds, 3 semi-finals, 4 final, 5 finished. */
  stage: number;
  games: CupGame[];
}
export interface Row { club: number; played: number; won: number; drawn: number; lost: number; diff: number; scored: number; points: number }
type Rnd = () => number;

export const STAGES = ['Group match 1', 'Group match 2', 'Group match 3', 'Semi-final', 'Final'];
const ROUNDS = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]];
const STORE = 'dragflick.cup.v1';
const game = (stage: number, a: number, b: number): CupGame => ({ stage, a, b, sa: 0, sb: 0, pa: 0, pb: 0, played: false });

export function newCup(you: number, rnd: Rnd = Math.random): Cup {
  const others = CLUBS.map((_, i) => i).filter((i) => i !== you);
  for (let i = others.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [others[i], others[j]] = [others[j], others[i]];
  }
  const clubs = [you, ...others.slice(0, 7)];
  const games = ROUNDS.flatMap((r, s) => [0, 4].flatMap((g) => r.map(([a, b]) => game(s, clubs[g + a], clubs[g + b]))));
  return { you, clubs, stage: 0, games };
}

export function table(cup: Cup, group: 0 | 1): Row[] {
  const rows = cup.clubs.slice(group * 4, group * 4 + 4).map((club) => ({ club, played: 0, won: 0, drawn: 0, lost: 0, diff: 0, scored: 0, points: 0 }));
  for (const g of cup.games) {
    if (!g.played || g.stage > 2) continue;
    for (const [club, us, them] of [[g.a, g.sa, g.sb], [g.b, g.sb, g.sa]]) {
      const r = rows.find((x) => x.club === club);
      if (!r) continue;
      r.played++;
      r.scored += us;
      r.diff += us - them;
      if (us > them) r.won++;
      else if (us === them) r.drawn++;
      else r.lost++;
      r.points = r.won * 3 + r.drawn;
    }
  }
  return rows.sort((p, q) => q.points - p.points || q.diff - p.diff || q.scored - p.scored || cup.clubs.indexOf(p.club) - cup.clubs.indexOf(q.club));
}

export const winner = (g: CupGame) => (g.sa + g.pa / 100 > g.sb + g.pb / 100 ? g.a : g.b);

/** Your next match, or null if you're out or it's over. */
export function yourGame(cup: Cup): CupGame | null {
  return cup.games.find((g) => g.stage === cup.stage && !g.played && (g.a === cup.you || g.b === cup.you)) ?? null;
}
export function champion(cup: Cup): number | null {
  const f = cup.games.find((g) => g.stage === 4 && g.played);
  return f ? winner(f) : null;
}

function goals(rnd: Rnd, mean: number): number {
  let n = 0;
  for (let p = rnd(), limit = Math.exp(-mean); p > limit && n < 9; p *= rnd()) n++;
  return n;
}
function play(g: CupGame, rnd: Rnd): void {
  const edge = (overall(CLUBS[g.a]) - overall(CLUBS[g.b])) / 12;
  g.sa = goals(rnd, Math.max(0.4, 1.8 + edge));
  g.sb = goals(rnd, Math.max(0.4, 1.8 - edge));
  if (g.stage > 2 && g.sa === g.sb) {
    const loser = Math.floor(rnd() * 4);
    [g.pa, g.pb] = rnd() < 0.5 + edge / 6 ? [loser + 1, loser] : [loser, loser + 1];
  }
  g.played = true;
}

/** Finish everyone else's games, stage by stage, until you're needed again (or it's over). */
function advance(cup: Cup, rnd: Rnd): void {
  while (cup.stage < 5 && !yourGame(cup)) {
    for (const g of cup.games) if (g.stage === cup.stage && !g.played) play(g, rnd);
    if (cup.stage === 2) {
      const [a, b] = [table(cup, 0), table(cup, 1)];
      cup.games.push(game(3, a[0].club, b[1].club), game(3, b[0].club, a[1].club));
    } else if (cup.stage === 3) {
      const [s1, s2] = cup.games.filter((g) => g.stage === 3);
      cup.games.push(game(4, winner(s1), winner(s2)));
    }
    cup.stage++;
  }
}

/** Write down your result (you first) and move the cup on. */
export function recordResult(cup: Cup, score: [number, number], shootout: [number, number] | null, rnd: Rnd = Math.random): void {
  const g = yourGame(cup);
  if (!g) return;
  const home = g.a === cup.you;
  const put = ([us, them]: [number, number]) => (home ? [us, them] : [them, us]);
  [g.sa, g.sb] = put(score);
  if (shootout) [g.pa, g.pb] = put(shootout);
  g.played = true;
  advance(cup, rnd);
}

export function loadCup(): Cup | null {
  try {
    const c = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Cup | null;
    if (!c || !validClub(c.you) || !Array.isArray(c.clubs) || c.clubs.length !== 8 || !c.clubs.every(validClub) || !Array.isArray(c.games)) return null;
    return c.games.every((g) => validClub(g.a) && validClub(g.b)) ? c : null;
  } catch {
    return null;
  }
}
export function saveCup(c: Cup): void {
  try {
    localStorage.setItem(STORE, JSON.stringify(c));
  } catch {
    /* storage unavailable */
  }
}
