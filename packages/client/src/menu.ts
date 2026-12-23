// Everything around the match: main menu, team select, the cup, training, pause, line-ups
// and the stats tables. The match itself keeps running behind the menus (AI against AI).

import type { TeamId } from '@dragflick/shared';
import { TEAM_COLORS } from './character';
import type { MatchStats } from './stats';
import { CLUBS, accent, awayKit, badge, css, matchup, overall, playerName, squads, teamName } from './teams';
import { STAGES, champion, loadCup, newCup, saveCup, table, winner, yourGame, type Cup } from './tournament';
import { DRILLS, bests, scoreText, starsFor, type Drill } from './training';

export type Screen = 'home' | 'teams' | 'cup' | 'training';
export interface MenuHooks {
  play(home: number, away: number): void;
  cupMatch(cup: Cup): void;
  drill(d: Drill): void;
  online(): void;
  settings(): void;
  help(): void;
  opened(open: boolean): void;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const PICK = 'dragflick.clubs.v1';

/** Fill an element with HTML built only from our own club and drill data (never player input). */
const fill = (el: HTMLElement, html: string) => (el.innerHTML = html);
const starRow = (n: number) => `<span class="stars" aria-label="${n} of 3 stars">${'★'.repeat(n)}<i>${'★'.repeat(3 - n)}</i></span>`;
const bar = (label: string, v: number) => `<div class="bar"><span>${label}</span><i><b style="width:${((v - 50) / 45) * 100}%"></b></i><em>${v}</em></div>`;

export function initMenu(hooks: MenuHooks) {
  const root = $('menu');
  let picks: [number, number] = [0, 1];
  try {
    const p = JSON.parse(localStorage.getItem(PICK) ?? 'null') as unknown;
    if (Array.isArray(p) && p.length === 2 && p.every((n) => Number.isInteger(n) && CLUBS[n]) && p[0] !== p[1]) picks = p as [number, number];
  } catch {
    /* first visit */
  }
  let screen: Screen = 'home';
  let open = false;

  const show = (s: Screen) => {
    screen = s;
    open = true;
    root.hidden = false;
    document.body.classList.add('menu');
    root.querySelectorAll<HTMLElement>('[data-screen]').forEach((el) => (el.hidden = el.dataset.screen !== s));
    root.classList.toggle('home', s === 'home');
    root.scrollTop = 0;
    if (s === 'teams') renderTeams();
    if (s === 'cup') renderCup();
    if (s === 'training') renderTraining();
    hooks.opened(true);
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) root.querySelector<HTMLElement>(`[data-screen="${s}"] .primary`)?.focus();
  };
  const hide = () => {
    if (!open) return;
    open = false;
    root.hidden = true;
    document.body.classList.remove('menu');
    hooks.opened(false);
  };

  // ---- home
  $('m-play').addEventListener('click', () => show('teams'));
  $('m-cup').addEventListener('click', () => show('cup'));
  $('m-training').addEventListener('click', () => {
    drillDone = null;
    show('training');
  });
  $('m-online').addEventListener('click', hooks.online);
  $('m-settings').addEventListener('click', hooks.settings);
  $('m-help').addEventListener('click', hooks.help);
  root.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => show('home')));

  // ---- team select
  const clubCard = (i: number, kit: { shirt: number; trim: number; shorts: number }) => {
    const c = CLUBS[i];
    return `${badge(i)}<h3>${c.name}</h3><div class="kit"><i style="background:${css(kit.shirt)}"></i><i style="background:${css(kit.trim)}"></i><i style="background:${css(kit.shorts)}"></i><strong>${overall(c)}</strong></div>${bar('ATT', c.attack)}${bar('DEF', c.defence)}${bar('PACE', c.pace)}`;
  };
  const renderTeams = () => {
    fill($('pick-0'), clubCard(picks[0], CLUBS[picks[0]]));
    fill($('pick-1'), clubCard(picks[1], awayKit(CLUBS[picks[0]], CLUBS[picks[1]])));
  };
  const turn = (side: number, by: number) => {
    const n = CLUBS.length;
    do picks[side] = (picks[side] + by + n) % n; while (picks[0] === picks[1]);
    try {
      localStorage.setItem(PICK, JSON.stringify(picks));
    } catch {
      /* storage unavailable */
    }
    renderTeams();
  };
  root.querySelectorAll<HTMLButtonElement>('[data-turn]').forEach((b) =>
    b.addEventListener('click', () => turn(Number(b.dataset.side), Number(b.dataset.turn))),
  );
  $('teams-random').addEventListener('click', () => turn(1, 1 + Math.floor(Math.random() * (CLUBS.length - 2))));
  $('teams-go').addEventListener('click', () => hooks.play(...picks));

  // ---- the cup
  let cup = loadCup();
  const cupBody = $('cup-body');
  const cupGo = $<HTMLButtonElement>('cup-go');
  const cupNew = $<HTMLButtonElement>('cup-new');
  let choosing = false;
  const groupTable = (c: Cup, g: 0 | 1) =>
    `<table><caption>Group ${'AB'[g]}</caption><thead><tr><th></th><th>P</th><th>W</th><th>D</th><th>L</th><th>GD</th><th>Pts</th></tr></thead><tbody>${table(c, g)
      .map((r, i) => `<tr class="${r.club === c.you ? 'you' : ''} ${i < 2 ? 'through' : ''}"><td>${badge(r.club)}${CLUBS[r.club].name}</td><td>${r.played}</td><td>${r.won}</td><td>${r.drawn}</td><td>${r.lost}</td><td>${r.diff > 0 ? '+' : ''}${r.diff}</td><td><b>${r.points}</b></td></tr>`)
      .join('')}</tbody></table>`;
  const renderCup = () => {
    if (!cup || choosing) {
      fill(cupBody, `<p class="lead">Eight clubs, two groups, then semi-finals and a final. Pick your club.</p><div class="grid">${CLUBS.map((c, i) => `<button data-club="${i}">${badge(i)}<span>${c.name}</span><small>${overall(c)}</small></button>`).join('')}</div>`);
      cupBody.querySelectorAll<HTMLButtonElement>('[data-club]').forEach((b) =>
        b.addEventListener('click', () => {
          cup = newCup(Number(b.dataset.club));
          choosing = false;
          saveCup(cup);
          renderCup();
        }),
      );
      cupGo.hidden = true;
      cupNew.hidden = !choosing;
      cupNew.textContent = 'Keep current cup';
      return;
    }
    const c = cup;
    const next = yourGame(c);
    const champ = champion(c);
    const line = (g: Cup['games'][number]) => {
      const so = g.pa || g.pb ? ` <small>(${g.pa}–${g.pb})</small>` : '';
      const name = (n: number) => `<span class="${g.played && winner(g) === n ? 'won' : ''}">${CLUBS[n].name}</span>`;
      return `<li class="${g.a === c.you || g.b === c.you ? 'you' : ''}">${name(g.a)} <b>${g.played ? `${g.sa} – ${g.sb}` : 'v'}</b> ${name(g.b)}${so}</li>`;
    };
    const knock = c.games.filter((g) => g.stage > 2);
    let head: string;
    if (next) {
      const opp = next.a === c.you ? next.b : next.a;
      head = `${STAGES[c.stage]}: ${CLUBS[c.you].name} v ${CLUBS[opp].name}`;
    } else if (champ === c.you) head = `Champions! ${CLUBS[c.you].name} win the cup 🏆`;
    else {
      const lost = [...c.games].reverse().find((g) => g.played && (g.a === c.you || g.b === c.you))!;
      head = `${lost.stage === 4 ? 'Runners-up' : lost.stage === 3 ? 'Out in the semi-final' : 'Out in the group stage'}. ${CLUBS[champ ?? c.you].name} won the cup`;
    }
    fill(
      cupBody,
      `<p class="lead">${head}</p>${knock.length ? `<ul class="knock">${knock.map((g) => `<li class="head">${STAGES[g.stage]}</li>${line(g)}`).join('')}</ul>` : ''}<div class="tables">${groupTable(c, 0)}${groupTable(c, 1)}</div>`,
    );
    cupGo.hidden = !next;
    cupNew.hidden = false;
    cupNew.textContent = 'New cup';
  };
  cupGo.addEventListener('click', () => cup && yourGame(cup) && hooks.cupMatch(cup));
  cupNew.addEventListener('click', () => {
    // Starting again asks for a club first; the old cup stays until one is picked.
    choosing = !choosing;
    renderCup();
  });

  // ---- training
  let drillDone: { drill: Drill; score: number; best: boolean } | null = null;
  const renderTraining = () => {
    const best = bests();
    const done = $('drill-done');
    done.hidden = !drillDone;
    if (drillDone) {
      const { drill, score } = drillDone;
      fill(done, `<div><small>${drill.name}</small><b>${scoreText(drill, score)}</b>${starRow(starsFor(drill, score))}${drillDone.best ? '<em>New best!</em>' : ''}</div><button class="primary">Go again</button>`);
      done.querySelector('button')!.addEventListener('click', () => hooks.drill(drill));
    }
    fill(
      $('drills'),
      DRILLS.map((d, i) => {
        const b = best[d.id];
        return `<button data-drill="${i}"><b>${d.name}</b><small>${d.about}</small>${d.tries ? `<span class="best">${b === undefined ? 'Not played' : `Best ${scoreText(d, b)}`}${starRow(b === undefined ? 0 : starsFor(d, b))}</span>` : ''}</button>`;
      }).join(''),
    );
    $('drills').querySelectorAll<HTMLButtonElement>('[data-drill]').forEach((b) => b.addEventListener('click', () => hooks.drill(DRILLS[Number(b.dataset.drill)])));
  };

  return {
    show,
    hide,
    get open() {
      return open;
    },
    get screen() {
      return screen;
    },
    get picks() {
      return picks;
    },
    /** A drill has finished: show how it went. */
    drillFinished(drill: Drill, score: number, best: boolean) {
      drillDone = { drill, score, best };
      show('training');
    },
    refreshCup() {
      if (cup) saveCup(cup);
      renderCup();
    },
  };
}

// ------------------------------------------------------------------ in the match

/** Team names and colours wherever the page shows them. */
export function paintTeams(): void {
  for (const t of [0, 1] as TeamId[]) {
    const k = TEAM_COLORS[t];
    const key = t === 0 ? 'home' : 'away';
    const st = document.documentElement.style;
    st.setProperty(`--${key}`, css(k.shirt));
    st.setProperty(`--${key}-ink`, k.number === 0xffffff ? '#fff' : '#1a1a1a');
    st.setProperty(`--${key}-text`, accent(k.shirt));
    $(`sb-${key}`).textContent = CLUBS[matchup[t]].code;
    fill($(`ft-${key}`), `${badge(matchup[t])}<span>${teamName[t]}</span>`);
    fill(
      $(`lu-${key}`),
      `<h3>${badge(matchup[t])}<span>${teamName[t]}</span></h3><ol>${squads[t].map((n, i) => `<li><b>${i + 1}</b>${n}${i === 0 ? ' <small>GK</small>' : ''}</li>`).join('')}</ol>`,
    );
  }
}

export function renderStats(el: HTMLElement, stats: MatchStats, short = false): void {
  const rows = short ? stats.rows().slice(0, 5) : stats.rows();
  fill(
    el,
    rows
      .map(([name, a, b]) => {
        const share = a + b ? (a / (a + b)) * 100 : 50;
        return `<div class="stat"><b>${a}</b><span>${name}</span><b>${b}</b><i><u style="width:${share}%"></u><u></u></i></div>`;
      })
      .join(''),
  );
}

export function renderScorers(el: HTMLElement, stats: MatchStats): void {
  const list = (t: TeamId) => stats.goals.filter((g) => g.team === t).map((g) => `<li>${g.player >= 0 ? playerName(g.player) : 'Goal'} ${g.minute}'</li>`).join('');
  const best = stats.best();
  fill(el, `<ul>${list(0)}</ul><ul>${list(1)}</ul>${best >= 0 ? `<p>Player of the match: <b>${playerName(best)}</b> (${teamName[best < 11 ? 0 : 1]})</p>` : ''}`);
}
