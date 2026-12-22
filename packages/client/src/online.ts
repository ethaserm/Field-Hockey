// The "Play online" panel: host or join a match by code, see who's in, start, leave.

import { NET_VERSION, cleanCode, cleanName, makeCode, type GameMode, type TeamId } from '@dragflick/shared';
import { TEAM_COLORS } from './character';
import { getRoom, inArtifact, joinRoomChannel, lobbyChannel, localChannel, type Channel } from './net/channel';

const NAME_KEY = 'dragflick.name';

export interface LobbyView {
  role: 'host' | 'guest';
  code: string;
  mode: GameMode;
  /** Shown under the code. */
  message: string;
  warn?: boolean;
  players: { name: string; team: TeamId; you: boolean }[];
  canStart: boolean;
  live: boolean;
}

export interface OnlineHooks {
  host(ch: Channel, code: string, mode: GameMode, name: string): void;
  join(ch: Channel, code: string, name: string): void;
  start(): void;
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
    setNote('Host a match and send your friend the code, or join theirs. They need this page open too.');
  };
  const ready = checkAvailability();

  const channelFor = async (code: string): Promise<Channel | null> => {
    await ready;
    if (mode === 'local') return localChannel(`m-${code}`);
    if (mode === 'room') return joinRoomChannel(`dfk-${code.toLowerCase()}`).catch(() => null);
    return null;
  };

  // Open games other hosts are advertising in the lobby.
  const renderGames = () => {
    if (!lobbyCh) return;
    const list = lobbyCh
      .peers()
      .filter((p) => !p.isMe)
      .map((p) => p.state.dfk as Record<string, unknown> | undefined)
      .filter((g): g is Record<string, unknown> => !!g && g.v === NET_VERSION && typeof g.code === 'string' && !!cleanCode(g.code));
    games.replaceChildren(
      ...list.slice(0, 6).map((g) => {
        const b = document.createElement('button');
        const code = cleanCode(g.code as string)!;
        b.textContent = `${cleanName(g.name, 'Someone')}'s ${g.mode === 'coop' ? 'co-op' : 'versus'} match · ${code}`;
        b.addEventListener('click', () => join(code));
        return b;
      }),
    );
  };

  const advertise = (code: string | null, m?: GameMode) => {
    lobbyCh?.set({ dfk: code ? { v: NET_VERSION, code, mode: m, name: myName() } : null });
  };

  const host = async (m: GameMode) => {
    if (busy) return;
    busy = true;
    const code = makeCode();
    const ch = await channelFor(code);
    busy = false;
    if (!ch) return setNote("Couldn't create a match. Try again in a moment.", true);
    hooks.host(ch, code, m, myName());
    advertise(code, m);
    refresh();
  };

  const join = async (raw: string) => {
    const code = cleanCode(raw);
    if (!code) return setNote('Match codes are 4 letters or numbers.', true);
    if (busy) return;
    busy = true;
    const ch = await channelFor(code);
    busy = false;
    if (!ch) return setNote("Couldn't connect. Try again in a moment.", true);
    hooks.join(ch, code, myName());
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
    advertise(null);
    refresh();
  });

  let open = false;
  let timer = 0;
  const setOpen = (o: boolean) => {
    open = o;
    panel.hidden = !o;
    clearInterval(timer);
    if (o) {
      refresh();
      timer = window.setInterval(refresh, 300);
    }
    hooks.onOpen(o);
  };
  $('btn-online').addEventListener('click', () => setOpen(!open));
  $('on-close').addEventListener('click', () => setOpen(false));

  function refresh() {
    const v = hooks.view();
    menu.hidden = !!v;
    lobby.hidden = !v;
    if (!v) {
      renderGames();
      return;
    }
    $('on-code-show').textContent = v.code;
    lobbyMsg.textContent = v.message;
    lobbyMsg.classList.toggle('warn', !!v.warn);
    players.replaceChildren(
      ...v.players.map((p) => {
        const li = document.createElement('li');
        const dot = document.createElement('i');
        dot.style.background = hex(TEAM_COLORS[p.team].shirt);
        const name = document.createElement('b');
        name.textContent = p.name + (p.you ? ' (you)' : '');
        const side = document.createElement('span');
        side.textContent = p.team === 0 ? 'HOME' : 'AWAY';
        li.append(dot, name, side);
        return li;
      }),
    );
    startBtn.hidden = !v.canStart;
    startBtn.textContent = v.live ? 'Restart match' : 'Start match';
    $('on-leave').textContent = v.live ? 'Leave match' : 'Leave';
  }

  return {
    setOpen,
    get open() {
      return open;
    },
    refresh,
    /** Stop advertising (host left or started a new code). */
    unadvertise: () => advertise(null),
  };
}
