// A "channel" is a group of pages that each keep one small state object up to date and see
// everyone else's (latest value wins, nothing is queued). That's all online play needs:
// the host's state carries the match, each guest's carries their buttons.
//
// Two ways to get one:
//  - In a Claude artifact: the platform's `room` capability (named rooms + presence).
//  - Anywhere else: a BroadcastChannel, which links tabs of the same browser (for testing).

export interface NetPeer {
  id: string;
  isMe: boolean;
  state: Readonly<Record<string, unknown>>;
}

export interface Channel {
  readonly kind: 'room' | 'local';
  set(patch: Record<string, unknown>): void;
  /** Everyone here, me included. The same array until something changes. */
  peers(): readonly NetPeer[];
  connected(): boolean;
  leave(): void;
}

// ------------------------------------------------------------------ room

interface RoomPeer {
  peer: string;
  sameTab: boolean;
  presence: Readonly<Record<string, unknown>>;
}
interface NamedRoomApi {
  presence(patch: Record<string, unknown>): Promise<void>;
  peers(): readonly RoomPeer[];
  connected(): boolean;
  leave(): Promise<void>;
}
interface RoomApi extends NamedRoomApi {
  join(name: string): Promise<NamedRoomApi>;
}

let roomPromise: Promise<RoomApi | null> | null = null;

/** The artifact platform's room, or null outside an artifact or when this viewer can't use it. */
export function getRoom(): Promise<RoomApi | null> {
  if (!roomPromise) {
    const claude = (window as unknown as { claude?: { use?: (n: string) => Promise<unknown> } }).claude;
    if (!claude?.use) roomPromise = Promise.resolve(null);
    else
      roomPromise = Promise.race([
        claude.use('room').then((r) => (r as RoomApi | null) ?? null).catch(() => null),
        new Promise<null>((res) => setTimeout(() => res(null), 20000)),
      ]);
  }
  return roomPromise;
}

/** True when this page runs inside a Claude artifact (so `room` is the way online). */
export const inArtifact = () =>
  typeof (window as unknown as { claude?: { use?: unknown } }).claude?.use === 'function';

function wrapRoom(r: NamedRoomApi): Channel {
  let lastRaw: readonly RoomPeer[] | null = null;
  let mapped: readonly NetPeer[] = [];
  let left = false;
  return {
    kind: 'room',
    set(patch) {
      if (!left) r.presence(patch).catch(() => {});
    },
    peers() {
      if (left) return [];
      const raw = r.peers();
      if (raw !== lastRaw) {
        lastRaw = raw;
        mapped = raw.map((p) => ({ id: p.peer, isMe: p.sameTab, state: p.presence ?? {} }));
      }
      return mapped;
    },
    connected: () => !left && r.connected(),
    leave() {
      left = true;
      r.leave().catch(() => {});
    },
  };
}

export async function joinRoomChannel(name: string): Promise<Channel | null> {
  const room = await getRoom();
  if (!room) return null;
  return wrapRoom(await room.join(name));
}

/** The shared lobby (everyone with the page open): where hosts list their open games. */
export async function lobbyChannel(): Promise<Channel | null> {
  const room = await getRoom();
  return room ? wrapRoom(room) : null;
}

// ----------------------------------------------------------------- local

/** `?lag=80` holds every message back by 80 ms (give or take a little), to test on one computer. */
const LAG = Math.max(0, Math.min(1000, Number(new URLSearchParams(location.search).get('lag')) || 0));

const TAB_ID = Math.random().toString(36).slice(2, 10);

/** Tabs of this browser on the same page. For testing online play on one computer. */
export function localChannel(name: string): Channel {
  const bc = new BroadcastChannel(`dragflick-${name}`);
  let mine: Record<string, unknown> = {};
  const others = new Map<string, { state: Record<string, unknown>; seen: number }>();
  let list: NetPeer[] = [{ id: TAB_ID, isMe: true, state: mine }];
  let dirty = true;
  let sendTimer = 0;
  let lastSend = 0;
  let left = false;

  const rebuild = () => {
    const now = performance.now();
    for (const [id, o] of others) if (now - o.seen > 4000) {
      others.delete(id);
      dirty = true;
    }
    if (!dirty) return;
    dirty = false;
    list = [{ id: TAB_ID, isMe: true, state: mine }, ...[...others].map(([id, o]) => ({ id, isMe: false, state: o.state }))];
  };
  const send = (bye = false) => {
    lastSend = performance.now();
    bc.postMessage({ from: TAB_ID, state: mine, bye });
  };
  const receive = (ev: MessageEvent) => {
    if (left) return;
    const d = ev.data as { from?: unknown; state?: unknown; bye?: unknown; hello?: unknown };
    if (typeof d?.from !== 'string') return;
    if (d.hello) send();
    if (d.bye) others.delete(d.from);
    else if (d.state && typeof d.state === 'object') others.set(d.from, { state: d.state as Record<string, unknown>, seen: performance.now() });
    dirty = true;
  };
  bc.onmessage = LAG ? (ev) => setTimeout(() => receive(ev), LAG * (0.85 + Math.random() * 0.3)) : receive;
  const beat = setInterval(() => send(), 1000);
  bc.postMessage({ from: TAB_ID, hello: true });
  addEventListener('pagehide', () => !left && send(true));

  return {
    kind: 'local',
    set(patch) {
      if (left) return;
      mine = { ...mine };
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) delete mine[k];
        else mine[k] = v;
      }
      dirty = true;
      // At most ~30 messages a second, like room presence.
      const wait = 33 - (performance.now() - lastSend);
      if (wait <= 0) send();
      else if (!sendTimer) sendTimer = window.setTimeout(() => ((sendTimer = 0), send()), wait);
    },
    peers() {
      rebuild();
      return list;
    },
    connected: () => !left,
    leave() {
      if (left) return;
      send(true);
      left = true;
      clearInterval(beat);
      clearTimeout(sendTimer);
      bc.close();
    },
  };
}
