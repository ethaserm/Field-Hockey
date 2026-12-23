// Online match logic. The host runs the real match (sim + AI) and publishes snapshots;
// guests publish their buttons and watch. All state travels as presence on a Channel.

import {
  EVENT_KEEP_TICKS,
  MAX_HUMANS,
  MAX_PER_SIDE,
  NET_VERSION,
  STATE_BUDGET,
  SnapshotBuffer,
  cleanName,
  decodeCommand,
  decodeEvent,
  decodeSnapshot,
  emptyCommand,
  encodeCommand,
  encodeEvent,
  encodeSnapshot,
  maxPlayers,
  type GameMode,
  type NetEvent,
  type PlayerCommand,
  type SimEvent,
  type SimSnapshot,
  type TeamId,
} from '@dragflick/shared';
import { Switcher } from '../switcher';
import type { Channel, NetPeer } from './channel';

/** One person playing: you, or someone online. */
export interface Human {
  /** 'local' or the peer id. */
  id: string;
  name: string;
  team: TeamId;
  sw: Switcher;
  /** Latest buttons. */
  cmd: PlayerCommand;
  /** One-tick knock-on waiting to be applied: direction. */
  knock: { x: number; z: number } | null;
  kn: number;
  rq: number;
  seq: number;
  /** Same person, even after reconnecting. */
  uid: string;
  /** Came back to the place they left. */
  returned: boolean;
  ready: boolean;
}

/** Humans on a team take its set pieces in turn. */
const turns: [number, number] = [0, 0];
export const nextTurn = (team: TeamId): void => void turns[team]++;

/** What a guest's place is remembered by if they drop out, and for how long (ms). */
interface Seat { uid: string; team: TeamId; controlled: number; until: number }
const SEAT_MS = 120000;

export function makeHuman(id: string, name: string, team: TeamId, humans: Human[]): Human {
  const h: Human = {
    id,
    name,
    team,
    sw: null as unknown as Switcher,
    cmd: emptyCommand(),
    knock: null,
    kn: -1,
    rq: -1,
    seq: 0,
    uid: '',
    returned: false,
    ready: false,
  };
  h.sw = new Switcher(
    team,
    () => humans.filter((o) => o !== h && o.team === h.team).map((o) => o.sw.controlled),
    () => {
      const mates = humans.filter((o) => o.team === h.team);
      return mates[turns[h.team] % mates.length] === h;
    },
  );
  return h;
}

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

// ------------------------------------------------------------------ host

export class HostSession {
  /** 0 while in the lobby; goes up each time a match starts. */
  epoch = 0;
  private events: NetEvent[] = [];
  private seq = 0;
  private lastPublish = 0;
  private full = new Set<string>();
  /** The clubs playing: [home, away]. */
  clubs: [number, number] = [0, 1];
  private seats: Seat[] = [];

  constructor(
    readonly ch: Channel,
    readonly code: string,
    readonly mode: GameMode,
    readonly name: string,
    readonly humans: Human[],
  ) {}

  /** Move someone to the other side (before the match starts). */
  setTeam(h: Human, team: TeamId): void {
    if (this.epoch > 0 || this.mode === 'coop' || h.team === team) return;
    if (this.humans.filter((o) => o.team === team).length >= MAX_PER_SIDE) return;
    h.team = team;
    h.sw.team = team;
    this.spread();
  }

  /** Give everyone a different player to start with. */
  private spread(): void {
    for (const h of this.humans) h.sw.controlled = -1;
    for (const h of this.humans) {
      // Centre forward first, then the players around them.
      const pick = [9, 8, 10, 7, 6, 5].map((n) => n + h.team * 11).find((id) => h.sw.canTake(id));
      h.sw.controlled = pick ?? h.team * 11 + 9;
    }
  }

  private teamForNewcomer(): TeamId {
    if (this.mode === 'coop') return 0;
    const n = [0, 0];
    for (const h of this.humans) n[h.team]++;
    return n[1] <= n[0] ? 1 : 0;
  }

  /** Read every guest's latest state. Returns what changed, for messages on screen. */
  poll(s: SimSnapshot, now: number): { joined: Human[]; left: Human[] } {
    const joined: Human[] = [];
    const left: Human[] = [];
    const peers = this.ch.peers();
    const guests = new Map<string, NetPeer>();
    for (const p of peers) if (!p.isMe && p.state.v === NET_VERSION && p.state.role === 'guest' && p.state.code === this.code) guests.set(p.id, p);

    for (let i = this.humans.length - 1; i >= 1; i--) {
      const h = this.humans[i];
      if (guests.has(h.id)) continue;
      this.humans.splice(i, 1);
      left.push(h);
      this.seats = this.seats.filter((q) => q.uid !== h.uid);
      if (h.uid && this.epoch > 0) this.seats.push({ uid: h.uid, team: h.team, controlled: h.sw.controlled, until: now + SEAT_MS });
    }
    this.seats = this.seats.filter((q) => q.until > now);
    for (const id of this.full) if (!guests.has(id)) this.full.delete(id);

    for (const [id, p] of guests) {
      let h = this.humans.find((x) => x.id === id);
      if (!h) {
        if (this.humans.length >= maxPlayers(this.mode)) {
          this.full.add(id);
          continue;
        }
        this.full.delete(id);
        const uid = typeof p.state.uid === 'string' ? p.state.uid.slice(0, 24) : '';
        let seat = this.seats.find((q) => q.uid === uid && uid !== '');
        if (seat && this.humans.filter((o) => o.team === seat!.team).length >= (this.mode === 'coop' ? 4 : MAX_PER_SIDE)) seat = undefined;
        h = makeHuman(id, cleanName(p.state.name), seat?.team ?? this.teamForNewcomer(), this.humans);
        h.uid = uid;
        h.returned = !!seat;
        this.humans.push(h);
        if (this.epoch === 0) this.spread();
        else {
          h.sw.controlled = -1;
          const free = h.sw.nearest(s);
          const back = seat?.controlled ?? -1;
          h.sw.controlled = h.sw.canTake(back) && !(s.players[back].off > 0) ? back : free >= 0 ? free : h.team * 11 + 7;
        }
        joined.push(h);
      }
      const st = p.state;
      h.name = cleanName(st.name);
      h.cmd = decodeCommand(st.c);
      h.seq = num(st.seq);
      h.ready = st.rd === 1;
      if (st.tm === 0 || st.tm === 1) this.setTeam(h, st.tm);
      // Knock-on: a counter, so a quick flick isn't lost between messages.
      if (Array.isArray(st.kn)) {
        const k = num(st.kn[0], -1);
        if (h.kn >= 0 && k !== h.kn) {
          const x = Math.max(-1, Math.min(1, num(st.kn[1]) / 100));
          const z = Math.max(-1, Math.min(1, num(st.kn[2]) / 100));
          h.knock = { x, z };
        }
        h.kn = k;
      }
      // Switch requests: [request number, player id].
      if (Array.isArray(st.rq)) {
        const r = num(st.rq[0], -1);
        if (r > h.rq) {
          h.rq = r;
          const want = Math.round(num(st.rq[1], -1));
          if (h.sw.canTake(want) && !s.shootout && !(s.players[want]?.off > 0)) h.sw.controlled = want;
        }
      }
    }
    return { joined, left };
  }

  /** The commands for every online human this tick (knock-ons used up). */
  takeCommand(h: Human): PlayerCommand {
    const cmd = { ...h.cmd };
    if (h.knock) {
      cmd.knock = true;
      cmd.moveX = h.knock.x;
      cmd.moveZ = h.knock.z;
      h.knock = null;
    }
    return cmd;
  }

  record(e: SimEvent, tick: number): void {
    // Rolling-ball noise isn't worth sending.
    if (e.type === 'bounce' && (e.surface === 'ground' || e.speed < 3)) return;
    this.events.push({ seq: this.seq++, tick, event: e });
    while (this.events.length && (this.events[0].tick < tick - EVENT_KEEP_TICKS || this.events.length > 24)) this.events.shift();
  }

  startMatch(): void {
    turns[0] = turns[1] = 0;
    this.spread();
    this.epoch++;
  }

  private base(): Record<string, unknown> {
    return {
      v: NET_VERSION,
      role: 'host',
      code: this.code,
      mode: this.mode,
      name: this.name,
      live: this.epoch,
      tk: this.clubs,
      // [peer, team, ack, controlled, stick locked] for each guest; team -1 = game full.
      sl: [
        ...this.humans.slice(1).map((h) => [h.id, h.team, h.seq, h.sw.controlled, h.sw.moveLock ? 1 : 0]),
        ...[...this.full].map((id) => [id, -1, 0, -1, 0]),
      ],
      // [team, controlled, name, ready] for everyone playing (host first).
      hu: this.humans.map((h, i) => [h.team, h.sw.controlled, h.name, i === 0 || h.ready ? 1 : 0]),
    };
  }

  /** Send the match. Call every tick; it sends at the snapshot rate. */
  publish(s: SimSnapshot | null, now: number): void {
    if (s && this.epoch > 0) {
      if (s.tick % 2 !== 0) return;
      const state = { ...this.base(), s: encodeSnapshot(s) };
      // Newest events first until the message is full.
      let room = STATE_BUDGET - new TextEncoder().encode(JSON.stringify(state)).length;
      const ev: ReturnType<typeof encodeEvent>[] = [];
      for (let i = this.events.length - 1; i >= 0; i--) {
        const e = encodeEvent(this.events[i]);
        if ((room -= JSON.stringify(e).length + 1) < 20) break;
        ev.unshift(e);
      }
      this.ch.set({ ...state, ev });
    } else if (now - this.lastPublish > 250) {
      this.lastPublish = now;
      this.ch.set({ ...this.base(), s: null, ev: [] });
    }
  }

  leave(): void {
    this.ch.leave();
  }
}

// ----------------------------------------------------------------- guest

export type GuestStatus = 'searching' | 'notFound' | 'full' | 'lobby' | 'live' | 'hostLeft';

export class GuestSession {
  readonly buf = new SnapshotBuffer();
  status: GuestStatus = 'searching';
  team: TeamId = 1;
  mode: GameMode = 'versus';
  hostName = '';
  /** Who the host says I control. */
  ctl = -1;
  /** Last message of mine the host had seen, and whether it's ignoring my stick (after a pass). */
  ack = -1;
  locked = false;
  /** Side I'd like to play on, and whether I'm ready. */
  wantTeam: TeamId | -1 = -1;
  ready = false;
  /** [team, controlled, name] for everyone in the match. */
  hu: [TeamId, number, string, boolean][] = [];
  /** The clubs playing, as the host chose. */
  clubs: [number, number] = [0, 1];
  /** Which of those is me. */
  meIndex = -1;
  rtt = 0;
  private epoch = -1;
  private hostState: unknown = null;
  private hostId = '';
  /** Newest event played (-2: nothing heard from the host yet). */
  private lastEvSeq = -2;
  private pending: NetEvent[] = [];
  seq = 0;
  private sent = new Map<number, number>();
  private lastSend = 0;
  private kn = 0;
  private knDir = [0, 0];
  private rq = 0;
  private rqWant = -1;
  private rqAt = -1e9;
  private started: number;
  private lostAt = -1;
  /** Bumped when a new match starts (the screen resets). */
  newMatch = 0;

  constructor(
    readonly ch: Channel,
    readonly code: string,
    public name: string,
    now: number,
    /** Lets the host recognise me if I drop out and come back. */
    readonly uid = '',
  ) {
    this.started = now;
    this.send(emptyCommand(), now, true);
  }

  /** Read the host's latest state. */
  poll(now: number): void {
    const host = this.ch.peers().find((p) => !p.isMe && p.state.v === NET_VERSION && p.state.role === 'host' && p.state.code === this.code);
    if (!host) {
      if (this.status === 'searching' && now - this.started > 12000) this.status = 'notFound';
      if (this.status === 'live' || this.status === 'lobby') {
        if (this.lostAt < 0) this.lostAt = now;
        else if (now - this.lostAt > 4000) this.status = 'hostLeft';
      }
      return;
    }
    this.lostAt = -1;
    if (host.state === this.hostState) return;
    this.hostState = host.state;
    this.hostId = host.id;
    const st = host.state;
    this.mode = st.mode === 'coop' ? 'coop' : 'versus';
    this.hostName = cleanName(st.name, 'Host');
    if (Array.isArray(st.tk)) this.clubs = [Math.round(num(st.tk[0], 0)), Math.round(num(st.tk[1], 1))];
    const me = this.ch.peers().find((p) => p.isMe)?.id;
    const slot = Array.isArray(st.sl) ? (st.sl as unknown[]).find((x) => Array.isArray(x) && x[0] === me) as unknown[] | undefined : undefined;
    if (!slot) {
      if (this.status !== 'live') this.status = 'searching';
      return;
    }
    if (slot[1] === -1) {
      this.status = 'full';
      return;
    }
    this.team = slot[1] === 1 ? 1 : 0;
    this.ctl = Math.round(num(slot[3], -1));
    const ack = num(slot[2], -1);
    this.ack = ack;
    this.locked = slot[4] === 1;
    this.meIndex = (st.sl as unknown[]).filter((x) => Array.isArray(x) && x[1] !== -1).indexOf(slot) + 1;
    const sentAt = this.sent.get(ack);
    if (sentAt !== undefined) {
      this.rtt = this.rtt ? this.rtt * 0.8 + (now - sentAt) * 0.2 : now - sentAt;
      for (const k of this.sent.keys()) if (k <= ack) this.sent.delete(k);
    }
    this.hu = Array.isArray(st.hu)
      ? (st.hu as unknown[]).filter(Array.isArray).slice(0, MAX_HUMANS).map((x) => {
          const a = x as unknown[];
          return [a[0] === 1 ? 1 : 0, Math.round(num(a[1], -1)), cleanName(a[2]), a[3] === 1] as [TeamId, number, string, boolean];
        })
      : [];

    const epoch = num(st.live);
    if (epoch !== this.epoch) {
      this.epoch = epoch;
      this.buf.clear();
      this.pending = [];
      this.newMatch++;
    }
    this.status = epoch > 0 ? 'live' : 'lobby';
    const snap = epoch > 0 ? decodeSnapshot(st.s) : null;
    if (snap) this.buf.push(snap, now);
    if (Array.isArray(st.ev)) {
      const evs = (st.ev as unknown[]).map((e) => decodeEvent(e)).filter((e): e is NetEvent => !!e);
      // Joining mid-match: don't replay what already happened.
      if (this.lastEvSeq === -2) this.lastEvSeq = Math.max(-1, ...evs.map((e) => e.seq));
      for (const e of evs) if (e.seq > this.lastEvSeq) {
        this.pending.push(e);
        this.lastEvSeq = e.seq;
      }
    }
  }

  /** Events whose moment has come on screen. */
  takeEvents(): SimEvent[] {
    const out: SimEvent[] = [];
    while (this.pending.length && this.pending[0].tick <= this.buf.renderTick + 1) out.push(this.pending.shift()!.event);
    return out;
  }

  /** Who I control, as far as I know (a switch I just asked for shows straight away). */
  controlled(now: number): number {
    return now - this.rqAt < 500 && this.rqWant >= 0 ? this.rqWant : this.ctl;
  }

  requestSwitch(id: number, now: number): void {
    if (id < 0) return;
    this.rq++;
    this.rqWant = id;
    this.rqAt = now;
    this.ctl = id;
  }

  knock(x: number, z: number): void {
    this.kn++;
    this.knDir = [Math.round(x * 100), Math.round(z * 100)];
  }

  /** Send my buttons (about 30 times a second). */
  send(cmd: PlayerCommand, now: number, force = false): void {
    if (!force && now - this.lastSend < 30) return;
    this.lastSend = now;
    this.seq++;
    this.sent.set(this.seq, now);
    if (this.sent.size > 120) this.sent.delete(this.sent.keys().next().value!);
    this.ch.set({
      v: NET_VERSION,
      role: 'guest',
      code: this.code,
      name: this.name,
      c: encodeCommand(cmd),
      seq: this.seq,
      kn: [this.kn, this.knDir[0], this.knDir[1]],
      rq: [this.rq, this.rqWant],
      uid: this.uid,
      tm: this.wantTeam,
      rd: this.ready ? 1 : 0,
    });
  }

  get hostPeer(): string {
    return this.hostId;
  }

  leave(): void {
    this.ch.leave();
  }
}
