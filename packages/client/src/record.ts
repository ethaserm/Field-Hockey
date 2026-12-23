// Your online record, kept on this device: overall and against each person (by nickname).

import type { TeamId } from '@dragflick/shared';

type Tally = [won: number, drawn: number, lost: number];
interface Book { versus: Tally; coop: Tally; people: Record<string, Tally> }
const STORE = 'dragflick.record.v1';

const tally = (v: unknown): Tally => (Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n)) ? (v as Tally) : [0, 0, 0]);

export function loadRecord(): Book {
  let raw: Partial<Book> = {};
  try {
    raw = JSON.parse(localStorage.getItem(STORE) ?? '{}') ?? {};
  } catch {
    /* none yet */
  }
  const people: Book['people'] = Object.create(null);
  for (const [name, t] of Object.entries(raw.people ?? {})) people[name] = tally(t);
  return { versus: tally(raw.versus), coop: tally(raw.coop), people };
}

/** Write down a finished online match. */
export function addResult(mode: 'versus' | 'coop', mine: TeamId, final: [number, number], opponents: string[]): void {
  const diff = final[mine] - final[1 - mine];
  const i = diff > 0 ? 0 : diff === 0 ? 1 : 2;
  const book = loadRecord();
  book[mode][i]++;
  if (mode === 'versus') {
    for (const name of new Set(opponents)) {
      const t = book.people[name] ?? [0, 0, 0];
      t[i]++;
      delete book.people[name]; // most recent last
      book.people[name] = t;
    }
    const names = Object.keys(book.people);
    for (const old of names.slice(0, Math.max(0, names.length - 40))) delete book.people[old];
  }
  try {
    localStorage.setItem(STORE, JSON.stringify(book));
  } catch {
    /* storage unavailable */
  }
}

export const tallyText = ([w, d, l]: Tally) => `${w} won · ${d} drawn · ${l} lost`;
