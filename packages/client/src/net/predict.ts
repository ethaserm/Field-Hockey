// Guests move their own player straight away instead of waiting for the host's answer.
// Each time the host reports, we start from its position, replay the buttons it hadn't seen
// yet, and ease out any difference.

import type { PlayerCommand, PlayerState } from '@dragflick/shared';
import { locomote } from '@dragflick/sim';

/** Never replay more than this much unconfirmed time (ticks). */
const MAX_REPLAY = 30;
/** Differences bigger than this (m) are a real jump, not lag: follow at once. */
const SNAP = 3;

export class Predictor {
  private log: { cmd: PlayerCommand; seq: number }[] = [];
  private state: PlayerState | null = null;
  private before: PlayerState | null = null;
  private corrX = 0;
  private corrZ = 0;
  private carrying = false;

  get id(): number {
    return this.state?.id ?? -1;
  }

  clear(): void {
    this.log = [];
    this.state = this.before = null;
    this.corrX = this.corrZ = 0;
  }

  /** One tick of my own buttons; `seq` is the message that carries them to the host. */
  step(cmd: PlayerCommand, seq: number): void {
    this.log.push({ cmd, seq });
    if (this.log.length > 120) this.log.shift();
    if (!this.state) return;
    this.before = { ...this.state };
    locomote(this.state, cmd, this.carrying, false);
    this.corrX *= 0.86;
    this.corrZ *= 0.86;
  }

  /** The host's latest word on my player, which had seen my messages up to `ack`. */
  reconcile(server: PlayerState, ack: number, carrying: boolean): void {
    this.log = this.log.filter((l) => l.seq > ack);
    this.carrying = carrying;
    const was = this.state?.id === server.id ? this.state : null;
    const s = { ...server };
    let before = { ...s };
    for (const l of this.log.slice(-MAX_REPLAY)) {
      before = { ...s };
      locomote(s, l.cmd, carrying, false);
    }
    if (was) {
      this.corrX += was.x - s.x;
      this.corrZ += was.z - s.z;
      if (Math.hypot(this.corrX, this.corrZ) > SNAP) this.corrX = this.corrZ = 0;
    } else this.corrX = this.corrZ = 0;
    this.state = s;
    this.before = before;
  }

  /** Where to draw my player, `t` of the way through the current tick. */
  view(t: number): { x: number; z: number; vx: number; vz: number; facing: number } | null {
    const s = this.state;
    const b = this.before;
    if (!s || !b) return null;
    const turn = Math.atan2(Math.sin(s.facing - b.facing), Math.cos(s.facing - b.facing));
    return {
      x: b.x + (s.x - b.x) * t + this.corrX,
      z: b.z + (s.z - b.z) * t + this.corrZ,
      vx: s.vx,
      vz: s.vz,
      facing: b.facing + turn * t,
    };
  }
}
