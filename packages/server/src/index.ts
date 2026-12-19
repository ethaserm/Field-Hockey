// Phase 0 server stub: proves the shared sim runs headless in Node.
// Phase 5 turns this into the Colyseus multiplayer server (invite-code rooms,
// authoritative 60 Hz sim, ~20-30 Hz snapshots to clients).

import { TICK_RATE, emptyCommand } from '@dragflick/shared';
import { Sim } from '@dragflick/sim';

const sim = await Sim.create();
const seconds = 10;
const start = performance.now();
for (let i = 0; i < TICK_RATE * seconds; i++) {
  // Player 9 dribbles forward and hits every 2 seconds.
  const hit = i % 120 < 40;
  sim.step(new Map([[9, { ...emptyCommand(), moveX: 0.6, hit }]]));
}
const ms = performance.now() - start;
const snap = sim.snapshot();
console.log(`Simulated ${seconds}s (${snap.tick} ticks) in ${ms.toFixed(1)} ms`);
console.log(`Ball at x=${snap.ball.x.toFixed(2)} z=${snap.ball.z.toFixed(2)}`);
sim.dispose();
