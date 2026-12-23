// The "Play online" panel: host or join a match by code, see who's in, start, leave.

import { NET_VERSION, maxPlayers, cleanCode, cleanName, makeCode, type GameMode, type TeamId } from '@dragflick/shared';
import { TEAM_COLORS } from './character';
import { CLUBS, teamName } from './teams';
import { loadRecord, tallyText } from './record';
import { getRoom, inArtifact, joinRoomChannel, lobbyChannel, localChannel, type Channel } from './net/channel';

const NAME_KEY = 'dragflick.name';

export interface LobbyView {
  role: 'host' | 'guest';
  code: string;
  mode: GameMode;
  /** Shown under the code. */
  message: string;
  warn?: boolean;
  players: { name: string; team: TeamId; you: boolean; ready: boolean }[];
  canStart: boolean;
  clubs: [number, number];
  /** Can choose a side right now. */
  canSwap: boolean;
  ready: boolean;
  live: boolean;
}

export interface OnlineHooks {
  host(ch: Channel, code: string, mode: GameMode, name: string, quick: boolean): void;
  join(ch: Channel, code: string, name: string): void;
  start(): void;
  swap(): void;
  /** The host picks who plays. */
  clubs(home: number, away: number): void;
  ready(): void;
  leave(): void;
  view(): LobbyView | null;
  onOpen(open: boolean): void;
}

export function initOnline(hooks: OnlineHooks) {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const panel = $('online');
  const note = $('on-note');
  const menu = $('on-menu');
  const lobby = $('on-lobby');
  const nameInput = $<HTMLInputElement>('on-name');
  const codeInput = $<HTMLInputElement>('on-code');
  const games = $('on-games');
  const lobbyMsg = $('on-lobby-msg');
  const players = $('on-players');
  const startBtn = $<HTMLButtonElement>('on-start');
  const publicBox = $<HTMLInputElement>('on-public');
  const toast = $('invite');

  try {
    nameInput.value = localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    /* storage off */
  }
  const myName = () => cleanName(nameInput.value);
  nameInput.addEventListener('change', () => {
    try {
      localStorage.setItem(NAME_KEY, myName());
    } catch {
      /* storage off */
    }
  });

  let mode: 'room' | 'local' | 'none' | 'checking' = 'checking';
  let lobbyCh: Channel | null = null;
  let busy = false;
  const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

  const setNote = (text: string, warn = false) => {
    note.textContent = text;
    note.classList.toggle('warn', warn);
  };

  const checkAvailability = async () => {
    if (!inArtifact()) {
      mode = 'local';
      lobbyCh = localChannel('lobby');
      setNote('Test mode: this copy of the game links tabs of the same browser. Real online play works in the Claude artifact version.');
      return;
    }
    setNote('Connecting…');
    const room = await getRoom();
    if (!room) {
      mode = 'none';
      setNote("Online play isn't available here. You need to be signed in to Claude and have this page shared with you; people who open it from a public link can't connect.", true);
      return;
    }
    mode = 'room';
    lobbyCh = await lobbyChannel();
    setNote('Host a match and send your friend the code, or join theirs. They need this page open too. Others on this screen can see your name.');
  };
  const ready = checkAvailability();

  const channelFor = async (code: string): Promise<Channel | null> => {
    await ready;
    if (mode === 'local') return localChannel(`m-${code}`);
    if (mode === 'room') return joinRoomChannel(`dfk-${code.toLowerCase()}`).catch(() => null);
    return null;
  };

  // The lobby: everyone with the page open. People appear in it once they've opened this panel.
  interface Listed { peer: string; name: string; code: string | null; mode: GameMode; n: number; live: boolean; quick: boolean; invite: [string, string, number] | null }
  const listed = (): Listed[] =>
    (lobbyCh?.peers() ?? [])
      .filter((p) => !p.isMe)
      .map((p) => ({ peer: p.id, g: p.state.dfk as Record<string, unknown> | undefined }))
      .filter(({ g }) => !!g && g.v === NET_VERSION)
      .map(({ peer, g }) => {
        const inv = g!.inv as unknown[] | undefined;
        const code = typeof g!.code === 'string' ? cleanCode(g!.code) : null;
        const invCode = Array.isArray(inv) && typeof inv[1] === 'string' ? cleanCode(inv[1]) : null;
        return {
          peer,
          name: cleanName(g!.name, 'Someone'),
          code,
          mode: g!.mode === 'coop' ? 'coop' : 'versus',
          n: Math.max(1, Math.min(6, Math.round(Number(g!.n)) || 1)),
          live: g!.live === 1,
          quick: g!.q === 1,
          invite: invCode ? [String(inv![0]), invCode, Number(inv![2]) || 0] : null,
        };
      });

  /** What the lobby sees of me; sent only when it changes. */
  let shown = false;
  let quick = false;
  let isPublic = true;
  let invite: [string, string, number] | null = null;
  let lastCard = '';
  const updateCard = () => {
    if (!lobbyCh || !shown) return;
    const v = hooks.view();
    const mine = v?.role === 'host' ? v : null;
    const card = {
      v: NET_VERSION,
      name: myName(),
      code: mine && isPublic ? mine.code : null,
      mode: mine?.mode ?? 'versus',
      n: mine?.players.length ?? 1,
      live: v?.live ? 1 : 0,
      q: mine && quick && !mine.live ? 1 : 0,
      inv: mine ? invite : null,
    };
    const key = JSON.stringify(card);
    if (key === lastCard) return;
    lastCard = key;
    lobbyCh.set({ dfk: card });
  };

  /** Redraw a list only when it has changed: swapping buttons under a finger loses the tap. */
  const drawn = new Map<HTMLElement, string>();
  const changed = (el: HTMLElement, what: unknown) => {
    const key = JSON.stringify(what);
    if (drawn.get(el) === key) return false;
    drawn.set(el, key);
    return true;
  };

  const renderGames = () => {
    const open = listed()
      .filter((g) => g.code && g.n < maxPlayers(g.mode))
      .slice(0, 6);
    if (!changed(games, open)) return;
    games.replaceChildren(
      ...open.map((g) => {
          const b = document.createElement('button');
          b.textContent = `${g.name}'s ${g.mode === 'coop' ? 'co-op' : 'versus'} match · ${g.n}/${maxPlayers(g.mode)}${g.live ? ' · playing' : ''}`;
          b.addEventListener('click', () => join(g.code!));
          return b;
        }),
    );
  };

  /** Who else is around. While hosting, each gets an Invite button. */
  const renderPeople = (list: HTMLElement, inviteTo: string | null) => {
    const people = listed().slice(0, 8);
    if (!changed(list, [people, inviteTo, invite])) return;
    const book = loadRecord().people;
    const none = document.createElement('li');
    none.className = 'none';
    none.textContent = 'Nobody else right now. People show up here once they open this screen.';
    list.replaceChildren(
      ...(people.length
        ? people.map((p) => {
            const li = document.createElement('li');
            const name = document.createElement('b');
            name.textContent = p.name;
            const info = document.createElement('small');
            info.textContent = p.live ? 'playing' : book[p.name] ? tallyText(book[p.name]) : '';
            li.append(name, info);
            if (inviteTo && !p.live) {
              const b = document.createElement('button');
              b.textContent = invite?.[0] === p.peer ? 'Invited' : 'Invite';
              b.addEventListener('click', () => {
                invite = [p.peer, inviteTo, Date.now()];
                updateCard();
                refresh();
              });
              li.append(b);
            }
            return li;
          })
        : [none]),
    );
  };

  const renderRecord = () => {
    const r = loadRecord();
    $('on-record').textContent = `Versus: ${tallyText(r.versus)}  |  Co-op: ${tallyText(r.coop)}`;
  };

  const host = async (m: GameMode, asQuick = false) => {
    if (busy) return;
    busy = true;
    const code = makeCode();
    const ch = await channelFor(code);
    busy = false;
    if (!ch) return setNote("Couldn't create a match. Try again in a moment.", true);
    quick = asQuick;
    isPublic = asQuick || publicBox.checked;
    invite = null;
    hooks.host(ch, code, m, myName(), asQuick);
    updateCard();
    refresh();
  };

  /** Join someone waiting for a quick match, or an open versus lobby; otherwise wait for someone. */
  const quickMatch = async () => {
    await ready;
    if (mode === 'none') return;
    shown = true;
    const open = listed().filter((g) => g.code && !g.live && g.mode === 'versus' && g.n < maxPlayers('versus'));
    const pick = open.find((g) => g.quick) ?? open[0];
    if (pick) return join(pick.code!);
    return host('versus', true);
  };
  $('on-quick').addEventListener('click', quickMatch);

  // Once a second, even with the panel closed: invites, and quick matches finding each other.
  const seenInvites = new Set<string>();
  const offer = (text: string, code: string) => {
    toast.querySelector('span')!.textContent = text;
    toast.hidden = false;
    (toast.querySelector('.yes') as HTMLButtonElement).onclick = () => {
      toast.hidden = true;
      setOpen(true);
      join(code);
    };
  };
  (toast.querySelector('.no') as HTMLButtonElement).onclick = () => (toast.hidden = true);
  setInterval(() => {
    if (!lobbyCh) return;
    updateCard();
    const v = hooks.view();
    const me = lobbyCh.peers().find((p) => p.isMe)?.id;
    for (const p of listed()) {
      if (!p.invite || p.invite[0] !== me) continue;
      const key = `${p.peer}/${p.invite[1]}/${p.invite[2]}`;
      if (seenInvites.has(key)) continue;
      seenInvites.add(key);
      if (!v) offer(`${p.name} invited you to a match`, p.invite[1]);
    }
    // Two people pressed Quick match at the same moment: the later code joins the earlier one.
    if (quick && v?.role === 'host' && !v.live && v.players.length === 1) {
      const other = listed().find((g) => g.quick && g.code && g.n === 1 && g.code < v.code);
      if (other) join(other.code!);
    }
  }, 1000);

  const join = async (raw: string) => {
    const code = cleanCode(raw);
    if (!code) return setNote('Match codes are 4 letters or numbers.', true);
    if (busy) return;
    busy = true;
    const ch = await channelFor(code);
    busy = false;
    if (!ch) return setNote("Couldn't connect. Try again in a moment.", true);
    quick = false;
    invite = null;
    hooks.join(ch, code, myName());
    updateCard();
    refresh();
  };

  panel.querySelectorAll<HTMLButtonElement>('[data-host]').forEach((b) =>
    b.addEventListener('click', () => host(b.dataset.host as GameMode)),
  );
  $('on-join').addEventListener('submit', (e) => {
    e.preventDefault();
    join(codeInput.value);
  });
  startBtn.addEventListener('click', () => {
    hooks.start();
    setOpen(false);
  });
  $('on-leave').addEventListener('click', () => {
    hooks.leave();
    quick = false;
    invite = null;
    updateCard();
    refresh();
  });
  $('on-swap').addEventListener('click', () => {
    hooks.swap();
    refresh();
  });
  $('on-ready').addEventListener('click', () => {
    hooks.ready();
    refresh();
  });

  const clubPickers = [$<HTMLSelectElement>('on-home'), $<HTMLSelectElement>('on-away')];
  clubPickers.forEach((sel, side) => {
    CLUBS.forEach((c, i) => sel.add(new Option(c.name, String(i))));
    sel.addEventListener('change', () => {
      const [h, a] = clubPickers.map((x) => Number(x.value));
      if (h !== a) hooks.clubs(h, a);
      else hooks.clubs(...(side === 0 ? [h, (h + 1) % CLUBS.length] : [(a + 1) % CLUBS.length, a]) as [number, number]);
      refresh();
    });
  });

  let open = false;
  let timer = 0;
  const setOpen = (o: boolean) => {
    open = o;
    panel.hidden = !o;
    clearInterval(timer);
    if (o) {
      shown = true;
      toast.hidden = true;
      renderRecord();
      updateCard();
      refresh();
      timer = window.setInterval(refresh, 300);
    }
    hooks.onOpen(o);
  };
  $('on-close').addEventListener('click', () => setOpen(false));

  function refresh() {
    const v = hooks.view();
    menu.hidden = !!v;
    lobby.hidden = !v;
    if (!v) {
      renderGames();
      renderPeople($('on-people'), null);
      return;
    }
    $('on-code-show').textContent = v.code;
    lobbyMsg.textContent = v.message;
    lobbyMsg.classList.toggle('warn', !!v.warn);
    clubPickers.forEach((sel, i) => {
      if (document.activeElement !== sel) sel.value = String(v.clubs[i]);
      sel.disabled = v.live;
    });
    if (changed(players, [v.players, v.live, teamName])) players.replaceChildren(
      ...v.players.map((p) => {
        const li = document.createElement('li');
        const dot = document.createElement('i');
        dot.style.background = hex(TEAM_COLORS[p.team].shirt);
        const name = document.createElement('b');
        name.textContent = p.name + (p.you ? ' (you)' : '');
        const side = document.createElement('span');
        side.textContent = teamName[p.team] + (!v.live && p.ready ? ' · ready' : '');
        side.classList.toggle('rdy', !v.live && p.ready);
        li.append(dot, name, side);
        return li;
      }),
    );
    startBtn.hidden = !v.canStart;
    startBtn.textContent = v.live ? 'Restart match' : 'Start match';
    const readyBtn = $('on-ready');
    readyBtn.hidden = v.role !== 'guest' || v.live || !!v.warn;
    readyBtn.textContent = v.ready ? 'Not ready' : "I'm ready";
    $('on-swap').hidden = !v.canSwap;
    $('on-settings').hidden = v.role !== 'host';
    $('on-invite').hidden = v.role !== 'host';
    if (v.role === 'host') renderPeople($('on-people2'), v.code);
    $('on-leave').textContent = v.live ? 'Leave match' : 'Leave';
  }

  return {
    setOpen,
    get open() {
      return open;
    },
    refresh,
    /** Offer to go back to a match you dropped out of. */
    offer,
  };
}
