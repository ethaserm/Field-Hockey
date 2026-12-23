// The clubs (all made up): names, kits, badges, ratings and players.

import type { TeamId } from '@dragflick/shared';
import { TEAM_COLORS, type Kit } from './character';

export interface Club {
  name: string;
  code: string;
  shirt: number;
  trim: number;
  shorts: number;
  pattern: Kit['pattern'];
  /** 60 (weak) to 90 (strong). 75 plays exactly at the chosen difficulty. */
  attack: number;
  defence: number;
  pace: number;
}

const club = (name: string, code: string, shirt: number, trim: number, shorts: number, pattern: Kit['pattern'], attack: number, defence: number, pace: number): Club => ({
  name, code, shirt, trim, shorts, pattern, attack, defence, pace,
});

export const CLUBS: Club[] = [
  club('Redmarsh', 'RED', 0xe8463c, 0xffffff, 0x14305a, 'hoop', 80, 76, 78),
  club('Solmere', 'SOL', 0xf5c542, 0x1a1a1a, 0x1a1a1a, 'halves', 78, 80, 76),
  club('Kestrel Bay', 'KES', 0x1fb39a, 0xffffff, 0x0c3b3a, 'plain', 74, 72, 86),
  club('Thornwick', 'THO', 0x1f7a3d, 0xf5c542, 0xffffff, 'hoop', 70, 84, 70),
  club('Grayhaven', 'GRA', 0xf4f6f8, 0x23272e, 0x23272e, 'plain', 84, 82, 74),
  club('Ironvale', 'IRO', 0x23272e, 0xff7a1a, 0x23272e, 'halves', 72, 88, 68),
  club('Emberfall', 'EMB', 0xff7a1a, 0x1a1a1a, 0x1a1a1a, 'hoop', 86, 70, 80),
  club('Palmera', 'PAL', 0xff5fa2, 0x14305a, 0x14305a, 'plain', 82, 66, 84),
  club('Frostholm', 'FRO', 0xcdebff, 0x14305a, 0x14305a, 'hoop', 76, 78, 72),
  club('Highmoor', 'HIG', 0x6b2fb3, 0xffffff, 0xffffff, 'halves', 68, 74, 74),
  club('Stormgate', 'STO', 0x7d1f3a, 0xa9d4f5, 0xffffff, 'halves', 88, 80, 82),
  club('Duneport', 'DUN', 0xd9b98a, 0x5a3218, 0x5a3218, 'plain', 66, 70, 78),
  club('Juniper Hill', 'JUN', 0xb6e34b, 0x123a2a, 0x123a2a, 'plain', 70, 68, 88),
  club('Nightwell', 'NIG', 0x14204a, 0xe8463c, 0xe8463c, 'hoop', 78, 86, 76),
  club('Costa Brisa', 'COS', 0xffffff, 0x1fb39a, 0x1fb39a, 'halves', 85, 74, 85),
  club('Larkspur', 'LAR', 0x9a6bff, 0xf5c542, 0x2a1a5a, 'hoop', 64, 66, 72),
];

const SURNAMES =
  'Dorn Vega Okoro Lindt Marsh Ito Brandt Costa Nair Falk Reyes Holm Adeyo Quill Sato Varga Penrose Duval Khatri Moss Teller Abara Novik Ryde Salas Finch Hartog Mbeki Lowe Castell Juric Pell Anand Strand Osei Bell Marek Tierney Rao Weiss Solano Craig Yun Haddad Voss Eriksen Larkin Diallo Prior Zeman Ferro Kaya Blythe Nakai Rossen Achter Doyle Mirza Stroud Ekman'.split(' ');
const INITIALS = 'ABCDEFGHIJKLMNOPRSTVWZ';

/** The same eleven names every time for a club (index 0 is the keeper). */
export function squad(c: number): string[] {
  return Array.from({ length: 11 }, (_, i) => {
    const n = c * 11 + i;
    const k = SURNAMES.length;
    // Surnames come round again after a few clubs, each time with other initials.
    return `${INITIALS[(n * 5 + Math.floor(n / k) * 3) % INITIALS.length]}. ${SURNAMES[(n * 7) % k]}`;
  });
}

export const overall = (c: Club) => Math.round((c.attack + c.defence + c.pace) / 3);

// ------------------------------------------------------------------ colours

const rgb = (h: number): [number, number, number] => [(h >> 16) & 255, (h >> 8) & 255, h & 255];
const luma = (h: number) => {
  const [r, g, b] = rgb(h);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
};
/** How different two colours look, roughly 0..765. */
export function apart(a: number, b: number): number {
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  const r = (r1 + r2) / 2;
  return Math.sqrt((2 + r / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - r) / 256) * (b1 - b2) ** 2);
}
const PITCH = 0x1668b8;
const CLASH = 190;
export const css = (h: number) => `#${h.toString(16).padStart(6, '0')}`;
/** Text colour that reads on top of `h`. */
export const ink = (h: number) => (luma(h) > 0.55 ? '#1a1a1a' : '#ffffff');
/** The shirt colour, lightened until it reads as text on dark backgrounds. */
export function accent(h: number): string {
  let k = 0;
  let out = h;
  while (luma(out) < 0.5 && k < 1) {
    k += 0.1;
    out = rgb(h).reduce((n, c) => (n << 8) | Math.round(c + (255 - c) * k), 0);
  }
  return css(out);
}

type Colours = Pick<Kit, 'shirt' | 'trim' | 'shorts' | 'pattern'>;

/** What the visitors wear: their own kit unless it looks like the home side's (or the pitch). */
export function awayKit(home: Club, away: Club): Colours {
  const pattern = away.pattern;
  const options: Colours[] = [
    { shirt: away.shirt, trim: away.trim, shorts: away.shorts, pattern },
    { shirt: away.trim, trim: away.shirt, shorts: away.trim, pattern },
    { shirt: 0xf4f6f8, trim: luma(away.shirt) > 0.8 ? away.trim : away.shirt, shorts: 0x23272e, pattern },
    { shirt: 0x23272e, trim: luma(away.shirt) < 0.25 ? away.trim : away.shirt, shorts: 0x23272e, pattern },
  ];
  return options.find((o) => apart(o.shirt, home.shirt) > CLASH && apart(o.shirt, PITCH) > CLASH / 2) ?? options[2];
}

const KEEPERS = [0x34d17a, 0xb04bff, 0xff7a1a, 0xffe23d, 0xff4fa0, 0x19d3e0];

function kit(c: Colours, avoid: number[]): Kit {
  const gk = KEEPERS.reduce((best, k) => (Math.min(...avoid.map((a) => apart(a, k))) > Math.min(...avoid.map((a) => apart(a, best))) ? k : best));
  return {
    ...c,
    sock: c.shirt,
    stick: luma(c.shirt) > 0.55 ? 0x16181d : 0xf2f2f2,
    gk,
    gkTrim: luma(gk) > 0.55 ? 0x0e2440 : 0xffffff,
    number: luma(c.shirt) > 0.55 ? 0x1a1a1a : 0xffffff,
  };
}

// ------------------------------------------------------------------ the match

/** Who is playing: [home, away] as places in CLUBS. */
export const matchup: [number, number] = [0, 1];
export const teamName: [string, string] = [CLUBS[0].name, CLUBS[1].name];
export const squads: [string[], string[]] = [squad(0), squad(1)];
export const validClub = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) < CLUBS.length;

export function setMatchup(home: number, away: number): void {
  matchup[0] = home;
  matchup[1] = away;
  const h = CLUBS[home];
  const a = awayKit(h, CLUBS[away]);
  const gkA = kit(h, [h.shirt, a.shirt, PITCH]);
  TEAM_COLORS[0] = gkA;
  TEAM_COLORS[1] = kit(a, [h.shirt, a.shirt, PITCH, gkA.gk]);
  for (const t of [0, 1] as TeamId[]) {
    teamName[t] = CLUBS[matchup[t]].name;
    squads[t] = squad(matchup[t]);
  }
}

export const playerName = (id: number) => squads[id < 11 ? 0 : 1][id % 11] ?? '';

let badges = 0;
/** The club badge as an SVG. */
export function badge(i: number): string {
  const id = `bdg${badges++}`; // every copy needs its own: clip shapes in hidden screens don't work
  const c = CLUBS[i];
  const s = css(c.shirt);
  const t = css(c.trim);
  const shape = ['M8 6H56V34C56 50 42 58 32 62 22 58 8 50 8 34Z', 'M32 3 60 18V46L32 61 4 46V18Z', 'M32 3A29 29 0 1 1 31.9 3Z'][i % 3];
  const art = [
    `<path d="M0 0H32V64H0Z" fill="${t}"/>`,
    `<path d="M0 24H64V42H0Z" fill="${t}"/>`,
    `<path d="M0 50 32 22 64 50V64H0Z" fill="${t}"/>`,
    `<path d="M0 0H64L0 64Z" fill="${t}"/>`,
  ][(i >> 1) % 4];
  const edge = luma(c.shirt) > 0.55 ? '#1a1a1a' : '#ffffff';
  return (
    `<svg viewBox="0 0 64 64" class="badge" aria-hidden="true"><defs><clipPath id="${id}"><path d="${shape}"/></clipPath></defs>` +
    `<g clip-path="url(#${id})"><path d="M0 0H64V64H0Z" fill="${s}"/>${art}</g><path d="${shape}" fill="none" stroke="${edge}" stroke-width="3"/>` +
    `<text x="32" y="41" text-anchor="middle" font-size="25" font-weight="900" font-style="italic" font-family="system-ui, sans-serif" fill="#fff" stroke="#101a2c" stroke-width="5" paint-order="stroke" stroke-linejoin="round">${c.name[0]}</text></svg>`
  );
}
