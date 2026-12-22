// Online match logic. The host runs the real match (sim + AI) and publishes snapshots;
// guests publish their buttons and watch. All state travels as presence on a Channel.

import {
  EVENT_KEEP_TICKS,
  MAX_HUMANS,
  NET_VERSION,
  SnapshotBuffer,
  cleanName,
  decodeCommand,
  decodeEvent,
  decodeSnapshot,
  emptyCommand,
  encodeCommand,
  encodeEvent,
  encodeSnapshot,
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
}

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
  };
  h.sw = new Switcher(
    team,
    () => humans.filter((o) => o !== h && o.team === team).map((o) => o.sw.controlled),
    () => humans.find((o) => o.team === team) === h,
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

  constructor(
    readonly ch: Channel,
    readonly code: string,
    readonly mode: GameMode,
    readonly name: string,
    readonly humans: Human[],
  ) {}

  private teamForNewcomer(): TeamId {
    if (this.mode === 'coop') return 0;
    const n = [0, 0];
    for (const h of this.humans) n[h.team]++;
    return n[1] <= n[0] ? 1 : 0;
  }

  /** Read every guest's latest state. Returns what changed, for messages on screen. */
  poll(s: SimSnapshot): { joined: Human[]; left: Human[] } {
    const joined: Human[] = [];
    const left: Human[] = [];
    const peers = this.ch.peers();
    const guests = new Map<string, NetPeer>();
    for (const p of peers) if (!p.isMe && p.state.v === NET_VERSION && p.state.role === 'guest' && p.state.code === this.code) guests.set(p.id, p);

    for (let i = this.humans.length - 1; i >= 1; i--) {
      if (!guests.has(this.humans[i].id)) left.push(...this.humans.splice(i, 1));
    }
    for (const id of this.full) if (!guests.has(id)) this.full.delete(id);

    for (const [id, p] of guests) {
      let h = this.humans.find((x) => x.id === id);
      if (!h) {
        if (this.humans.length >= MAX_HUMANS) {
          this.full.add(id);
          continue;
        }
        h = makeHuman(id, cleanName(p.state.name), this.teamForNewcomer(), this.humans);
        this.humans.push(h);
        const free = h.sw.nearest(s);
        h.sw.controlled = this.epoch > 0 && free >= 0 ? free : h.sw.controlled;
        if (!h.sw.canTake(h.sw.controlled)) h.sw.controlled = free;
        joined.push(h);
      }
      const st = p.state;
      h.name = cleanName(st.name);
      h.cmd = decodeCommand(st.c);
      h.seq = num(st.seq);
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
      // [peer, team, ack, controlled, name] for each guest; team -1 = game full.
      sl: [
        ...this.humans.slice(1).map((h) => [h.id, h.team, h.seq, h.sw.controlled]),
        ...[...this.full].map((id) => [id, -1, 0, -1]),
      ],
      // [team, controlled, name] for everyone playing (host first).
      hu: this.humans.map((h) => [h.team, h.sw.controlled, h.name]),
    };
  }

  /** Send the match. Call every tick; it sends at the snapshot rate. */
  publish(s: SimSnapshot | null, now: number): void {
    if (s && this.epoch > 0) {
      if (s.tick % 2 !== 0) return;
      this.ch.set({ ...this.base(), s: encodeSnapshot(s), ev: this.events.map(encodeEvent) });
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
  /** [team, controlled, name] for everyone in the match. */
  hu: [TeamId, number, string][] = [];
  rtt = 0;
  private epoch = -1;
  private hostState: unknown = null;
  private hostId = '';
  private lastEvSeq = -1;
  private pending: NetEvent[] = [];
  private seq = 0;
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
    const sentAt = this.sent.get(ack);
    if (sentAt !== undefined) {
      this.rtt = this.rtt ? this.rtt * 0.8 + (now - sentAt) * 0.2 : now - sentAt;
      for (const k of this.sent.keys()) if (k <= ack) this.sent.delete(k);
    }
    this.hu = Array.isArray(st.hu)
      ? (st.hu as unknown[]).filter(Array.isArray).slice(0, MAX_HUMANS).map((x) => {
          const a = x as unknown[];
          return [a[0] === 1 ? 1 : 0, Math.round(num(a[1], -1)), cleanName(a[2])] as [TeamId, number, string];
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
      if (this.lastEvSeq < 0 && evs.length) this.lastEvSeq = Math.max(...evs.map((e) => e.seq));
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
    });
  }

  get hostPeer(): string {
    return this.hostId;
  }

  leave(): void {
    this.ch.leave();
  }
}
