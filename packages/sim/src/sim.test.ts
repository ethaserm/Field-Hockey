import { describe, expect, it } from 'vitest';
import { BALL, HALF_LENGTH, HALF_WIDTH, PITCH, TICK_RATE, emptyCommand, type PlayerCommand, type SimEvent } from '@dragflick/shared';
import { FIVE_METRES, Sim, TUNING, DEFAULT_TUNING, TeamAI, inCircle, type SimOptions } from './index';

const TAKER = 9; // home centre forward, next to the ball at push-back

const run = (sim: Sim, ticks: number, cmd?: Partial<PlayerCommand>, id = TAKER) => {
  const events: SimEvent[] = [];
  for (let i = 0; i < ticks; i++) {
    sim.step(cmd ? new Map([[id, { ...emptyCommand(), ...cmd }]]) : new Map());
    events.push(...sim.drainEvents());
  }
  return events;
};

/** Hold a button for `ticks`, then release it. */
const press = (sim: Sim, button: 'pass' | 'shoot' | 'lift', ticks: number, extra: Partial<PlayerCommand> = {}, id = TAKER) => [
  ...run(sim, ticks, { ...extra, [button]: true }, id),
  ...run(sim, 1, extra, id),
];

/** Put a player at (x, z) facing `facing` with the ball on their stick, and go live. */
const setUp = async (x: number, z: number, id = TAKER, facing = 0, opts: SimOptions = {}) => {
  const sim = await Sim.create(opts);
  sim.placePlayer(id, x, z, facing);
  const sp = sim.stickPoint(sim.players[id]);
  sim.resetBall(sp.x, sp.z);
  run(sim, 2);
  sim.drainEvents();
  return sim;
};

describe('Sim basics', () => {
  it('starts with 22 players and the ball on the centre spot', async () => {
    const sim = await Sim.create();
    const snap = sim.snapshot();
    expect(snap.players).toHaveLength(22);
    expect(snap.ball.x).toBeCloseTo(0);
    expect(snap.ball.y).toBeCloseTo(BALL.radius, 2);
    expect(snap.score).toEqual([0, 0]);
  });

  it('moves a player from its command and caps speed', async () => {
    const sim = await Sim.create();
    const id = 3;
    const startX = sim.snapshot().players[id].x;
    run(sim, TICK_RATE, { moveX: 1 }, id);
    const p = sim.snapshot().players[id];
    expect(p.x - startX).toBeGreaterThan(4);
    expect(Math.hypot(p.vx, p.vz)).toBeLessThanOrEqual(6.21);
  });

  it('knows the shooting circle', () => {
    expect(inCircle(0, HALF_LENGTH - 10, 0)).toBe(true);
    expect(inCircle(0, HALF_LENGTH - 16, 0)).toBe(false);
    expect(inCircle(0, HALF_LENGTH - 1, 12)).toBe(true);
    expect(inCircle(1, HALF_LENGTH - 10, 0)).toBe(false); // team 1 attacks the other end
  });
});

describe('Close control', () => {
  it('the push-back taker traps the ball', async () => {
    const sim = await Sim.create();
    const events = run(sim, 3);
    expect(sim.possessor).toBe(TAKER);
    expect(events.some((e) => e.type === 'trap')).toBe(true);
  });

  it('keeps the ball while dribbling and sprinting', async () => {
    const sim = await setUp(-30, 0);
    run(sim, TICK_RATE * 2, { moveX: 1, sprint: true });
    run(sim, TICK_RATE, { moveX: 0.6, moveZ: -0.8 });
    expect(sim.possessor).toBe(TAKER);
    const { players, ball } = sim.snapshot();
    const p = players[TAKER];
    expect(Math.hypot(ball.x - p.x, ball.z - p.z)).toBeLessThan(1.6);
    expect(p.x).toBeGreaterThan(-20);
  });

  it('drags the ball to the reverse side', async () => {
    const sim = await setUp(-30, 0);
    const events = [...run(sim, 1, { skill: true }), ...run(sim, 20)];
    expect(events.some((e) => e.type === 'drag')).toBe(true);
    expect(sim.players[TAKER].state.ballSide).toBe(-1);
    expect(sim.possessor).toBe(TAKER);
  });
});

describe('Passing and shooting', () => {
  it('a push pass auto-aims at a teammate who traps it', async () => {
    const sim = await Sim.create();
    run(sim, 3);
    // Teammate 10 is ahead and to the side; aim roughly at them.
    const t = sim.players[10].state;
    const p = sim.players[TAKER].state;
    const ax = t.x - p.x;
    const az = t.z - p.z;
    const m = Math.hypot(ax, az);
    const events = press(sim, 'pass', 3, { moveX: ax / m + 0.2, moveZ: az / m });
    const strike = events.find((e) => e.type === 'strike');
    expect(strike && strike.type === 'strike' && strike.target).toBe(10);
    run(sim, TICK_RATE * 4);
    expect(sim.possessor).toBe(10);
  });

  it('a hard hit pass to a teammate is still trappable', async () => {
    const sim = await Sim.create();
    run(sim, 3);
    const t = sim.players[10].state;
    const p = sim.players[TAKER].state;
    const m = Math.hypot(t.x - p.x, t.z - p.z);
    press(sim, 'pass', 45, { moveX: (t.x - p.x) / m, moveZ: (t.z - p.z) / m });
    run(sim, TICK_RATE * 3);
    expect(sim.possessor).toBe(10);
  });

  it('a charged shot from inside the circle scores', async () => {
    const sim = await setUp(HALF_LENGTH - 9, 0);
    sim.placePlayer(11, 0, 20); // keeper out of the way: this tests the rules, not the keeper
    const events = [...press(sim, 'shoot', 25), ...run(sim, TICK_RATE * 2)];
    expect(events.some((e) => e.type === 'goal')).toBe(true);
    expect(sim.score).toEqual([1, 0]);
    expect(sim.phase).toBe('goal');
    run(sim, TICK_RATE * 4);
    // The team that conceded pushes back.
    expect(sim.phase).toBe('setPiece');
    expect(sim.setPiece).toMatchObject({ kind: 'pushBack', team: 1, x: 0, z: 0 });
    expect(sim.players[sim.possessor].state.team).toBe(1);
  });

  it('a shot from outside the circle does not count', async () => {
    const sim = await setUp(HALF_LENGTH - 20, 0);
    sim.placePlayer(11, 0, 20); // keeper out of the way: this tests the rules, not the keeper
    const events = [...press(sim, 'shoot', 30), ...run(sim, TICK_RATE * 2)];
    expect(events.some((e) => e.type === 'goal')).toBe(false);
    expect(events.some((e) => e.type === 'noGoal')).toBe(true);
    expect(sim.score).toEqual([0, 0]);
  });

  it('an aerial lifts the ball over players', async () => {
    const sim = await setUp(-30, 0);
    press(sim, 'lift', 30, { moveX: 1 });
    let maxY = 0;
    for (let i = 0; i < 60; i++) {
      run(sim, 1);
      maxY = Math.max(maxY, sim.snapshot().ball.y);
    }
    expect(maxY).toBeGreaterThan(3);
  });
});

describe('Match engine', () => {
  it('starts with a push-back: opponents 5 m away, live once the ball is played', async () => {
    const sim = await Sim.create();
    expect(sim.phase).toBe('setPiece');
    expect(sim.possessor).toBe(TAKER);
    run(sim, 2);
    for (const p of sim.players) {
      if (p.state.team === 1) expect(Math.hypot(p.state.x, p.state.z)).toBeGreaterThanOrEqual(FIVE_METRES - 1e-6);
    }
    expect(sim.clock).toBe(sim.quarterSeconds); // clock waits for the push-back
    const events = press(sim, 'pass', 3, { moveZ: -1 });
    expect(events.some((e) => e.type === 'restart')).toBe(true);
    expect(sim.phase).toBe('play');
    run(sim, 30);
    expect(sim.clock).toBeLessThan(sim.quarterSeconds);
  });

  it('ball over the sideline gives the other team a free hit on the line', async () => {
    const sim = await setUp(0, HALF_WIDTH - 4, TAKER, -Math.PI / 2); // facing +z, towards the sideline
    const events = [...press(sim, 'pass', 2, { moveZ: 1 }), ...run(sim, TICK_RATE * 3)];
    const out = events.find((e) => e.type === 'out');
    expect(out).toMatchObject({ award: 'freeHit', awardTeam: 1 });
    expect(sim.phase).toBe('setPiece');
    expect(sim.setPiece!.kind).toBe('freeHit');
    expect(sim.setPiece!.z).toBeCloseTo(HALF_WIDTH - 0.25);
    expect(sim.players[sim.possessor].state.team).toBe(1);
    for (const p of sim.players) {
      if (p.state.team === 0) {
        expect(Math.hypot(p.state.x - sim.setPiece!.x, p.state.z - sim.setPiece!.z)).toBeGreaterThanOrEqual(FIVE_METRES - 1e-6);
      }
    }
  });

  it('attacker over the back-line: defenders get a 16-yard hit', async () => {
    const sim = await setUp(HALF_LENGTH - 6, 12);
    const events = [...press(sim, 'pass', 40, { moveX: 1 }), ...run(sim, TICK_RATE * 3)];
    expect(events.find((e) => e.type === 'out')).toMatchObject({ award: 'sixteen', awardTeam: 1 });
    expect(sim.setPiece).toMatchObject({ kind: 'sixteen', team: 1 });
    expect(sim.setPiece!.x).toBeCloseTo(HALF_LENGTH - 14.63);
  });

  it('defender over their own back-line: attackers get a long corner', async () => {
    // A away player (team 1, defends the +x goal) plays it over their own back-line.
    const sim = await setUp(HALF_LENGTH - 6, 12, 14, 0);
    const events = [...press(sim, 'pass', 40, { moveX: 1 }, 14), ...run(sim, TICK_RATE * 3)];
    expect(events.find((e) => e.type === 'out')).toMatchObject({ award: 'longCorner', awardTeam: 0 });
    expect(sim.setPiece!.x).toBeCloseTo(HALF_LENGTH - PITCH.line23);
    expect(sim.players[sim.possessor].state.team).toBe(0);
  });

  it('an own goal without an attacking touch in the circle does not count', async () => {
    const sim = await setUp(HALF_LENGTH - 9, 0, 14, 0);
    sim.placePlayer(11, 0, 20); // move their keeper out of the way
    const events = [...press(sim, 'pass', 40, { moveX: 1 }, 14), ...run(sim, TICK_RATE * 2)];
    expect(events.some((e) => e.type === 'goal')).toBe(false);
    expect(events.find((e) => e.type === 'noGoal')).toMatchObject({ award: 'longCorner', awardTeam: 0 });
  });

  it('runs four quarters with push-backs and blows for full time', async () => {
    const sim = await setUp(-20, 0, TAKER, 0, { quarterSeconds: 2 });
    const all: SimEvent[] = [];
    for (let q = 1; q <= 4; q++) {
      expect(sim.quarter).toBe(q);
      // Take the push-back (if any) and let the clock run.
      if (sim.phase === 'setPiece') {
        const taker = sim.setPiece!.taker;
        all.push(...press(sim, 'pass', 2, { moveZ: 1 }, taker));
      }
      all.push(...run(sim, TICK_RATE * 2.2));
      if (q < 4) {
        expect(sim.phase).toBe('break');
        all.push(...run(sim, TICK_RATE * 4));
        expect(sim.setPiece!.kind).toBe('pushBack');
      }
    }
    expect(sim.phase).toBe('fullTime');
    expect(all.filter((e) => e.type === 'quarterEnd')).toHaveLength(4);
    expect(all.some((e) => e.type === 'fullTime')).toBe(true);
    // Push-backs alternate: Q2 and Q3 away, Q4 home.
    const pushBacks = all.filter((e) => e.type === 'setPiece' && e.kind === 'pushBack').map((e) => (e as { team: number }).team);
    expect(pushBacks).toEqual([1, 1, 0]);
    sim.resetMatch();
    expect([sim.quarter, sim.score[0], sim.phase]).toEqual([1, 0, 'setPiece']);
  });

  it('a team without control takes its set pieces automatically', async () => {
    const sim = await setUp(HALF_LENGTH - 9, 0, TAKER, 0, { possessTeams: [0] });
    press(sim, 'shoot', 25);
    let ticks = 0;
    while (sim.phase !== 'setPiece' && ticks++ < TICK_RATE * 6) run(sim, 1);
    expect(sim.setPiece).toMatchObject({ kind: 'pushBack', team: 1 });
    const events = run(sim, TICK_RATE * 2);
    expect(events.some((e) => e.type === 'restart')).toBe(true);
    expect(sim.phase).toBe('play');
  });
});

describe('Knock-on and stamina', () => {
  it('knocks the ball ahead and the carrier runs onto it', async () => {
    const sim = await setUp(-35, 20); // open grass
    run(sim, 30, { moveX: 1 });
    const events = run(sim, 2, { moveX: 1, knock: true });
    expect(events.some((e) => e.type === 'knock')).toBe(true);
    expect(sim.possessor).toBe(-1);
    const b0 = sim.snapshot().ball.x;
    run(sim, TICK_RATE * 1.5, { moveX: 1, sprint: true });
    expect(sim.snapshot().ball.x - b0).toBeGreaterThan(4);
    expect(sim.possessor).toBe(TAKER); // caught up with it
  });

  it('sprinting tires you out and you slow down', async () => {
    const sim = await Sim.create();
    const id = 3;
    run(sim, TICK_RATE * 12, { moveX: 1, sprint: true }, id);
    const p = sim.players[id].state;
    expect(p.stamina).toBeLessThan(0.05);
    expect(Math.hypot(p.vx, p.vz)).toBeLessThan(7);
    run(sim, TICK_RATE * 5, {}, id);
    expect(p.stamina).toBeGreaterThan(0.3);
  });
});

describe('Tackling, keepers and AI', () => {
  it('a front-on tackle can win the ball', async () => {
    const sim = await setUp(-20, 0); // home taker carrying, facing +x
    const b = sim.snapshot().ball;
    sim.placePlayer(20, b.x + 1.4, b.z, Math.PI); // away player facing him
    run(sim, 60); // past the new-carrier grace
    TUNING.tackleChance = 1;
    try {
      // Even a perfect tackle isn't certain: allow a few tries (each after the cooldown).
      const events: SimEvent[] = [];
      for (let i = 0; i < 4 && sim.possessor === TAKER; i++) events.push(...run(sim, 2, { pass: true }, 20), ...run(sim, 40));
      expect(events.some((e) => e.type === 'tackle' && e.won)).toBe(true);
      expect(sim.possessor).toBe(20);
    } finally {
      Object.assign(TUNING, DEFAULT_TUNING);
    }
  });

  it('the keeper saves a shot struck straight at them', async () => {
    let saves = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const sim = await setUp(HALF_LENGTH - 9, 0, TAKER, 0, { seed });
      sim.placePlayer(11, HALF_LENGTH - 1.2, -0.9, Math.PI); // keeper on the near post side the shot goes to
      const events = [...press(sim, 'shoot', 20), ...run(sim, TICK_RATE)];
      if (events.some((e) => e.type === 'save')) saves++;
      sim.dispose();
    }
    expect(saves).toBeGreaterThan(0);
  });

  it('the AI shoots when it has the ball in the circle', async () => {
    const sim = await setUp(-(HALF_LENGTH - 9), 2, 20, Math.PI); // away player near the home goal
    const ai = new TeamAI(1, 'hard');
    const events: SimEvent[] = [];
    for (let i = 0; i < TICK_RATE * 2; i++) {
      const cmds = new Map<number, PlayerCommand>();
      ai.update(sim, cmds);
      sim.step(cmds);
      events.push(...sim.drainEvents());
    }
    expect(events.some((e) => e.type === 'strike' && e.kind === 'shot' && e.player === 20)).toBe(true);
  });

  it('AI vs AI plays a whole match without getting stuck', async () => {
    const sim = await Sim.create({ quarterSeconds: 25, seed: 5 });
    const ai = [new TeamAI(0, 'normal', 1), new TeamAI(1, 'normal', 2)];
    const strikes = [0, 0];
    let stuck = 0;
    let maxStuck = 0;
    for (let i = 0; i < TICK_RATE * 200 && sim.phase !== 'fullTime'; i++) {
      const cmds = new Map<number, PlayerCommand>();
      ai[0].update(sim, cmds);
      ai[1].update(sim, cmds);
      sim.step(cmds);
      for (const e of sim.drainEvents()) if (e.type === 'strike') strikes[sim.players[e.player].state.team]++;
      stuck = sim.phase === 'setPiece' ? stuck + 1 : 0;
      maxStuck = Math.max(maxStuck, stuck);
    }
    expect(sim.phase).toBe('fullTime');
    expect(maxStuck).toBeLessThan(TICK_RATE * 3);
    expect(strikes[0]).toBeGreaterThan(10);
    expect(strikes[1]).toBeGreaterThan(10);
    for (const p of sim.players) expect(Number.isFinite(p.state.x) && Number.isFinite(p.state.z)).toBe(true);
  });
});

describe('Determinism', () => {
  it('gives the same result for the same commands', async () => {
    const script = (sim: Sim) => {
      for (let i = 0; i < 300; i++) {
        const t = i / 60;
        sim.step(
          new Map([
            [TAKER, { ...emptyCommand(), moveX: Math.cos(t), moveZ: Math.sin(t), sprint: i % 50 < 25, shoot: i % 90 < 30, skill: i % 37 === 0 }],
          ]),
        );
      }
      return sim.snapshot();
    };
    const a = await Sim.create();
    const b = await Sim.create();
    expect(script(a)).toEqual(script(b));
  });
});

describe('Fouls, corners, strokes and shootouts', () => {
  const D = { ...DEFAULT_TUNING };
  const withTuning = async (t: Partial<typeof D>, fn: () => Promise<void>) => {
    Object.assign(TUNING, t);
    try {
      await fn();
    } finally {
      Object.assign(TUNING, D);
    }
  };
  /** Home carrier at (x, z) facing +x; away player 14 lunges in from behind. */
  const hackFromBehind = async (x: number, z: number) => {
    const sim = await setUp(x, z);
    run(sim, 60);
    const b = sim.snapshot().ball;
    sim.placePlayer(14, b.x - 1.7, b.z - 0.5, 0);
    const events = [...run(sim, 1, { pass: true }, 14), ...run(sim, 1)];
    return { sim, events };
  };

  it('a foul from behind in midfield with a card is a free hit and a suspension', () =>
    withTuning({ tackleChance: -5, foulBehind: 1.1, cardChance: 1.1 }, async () => {
      let done = false;
      for (let i = 0; i < 5 && !done; i++) {
        const { sim, events } = await hackFromBehind(-20, 5 + i);
        if (!events.some((e) => e.type === 'foul')) continue; // a tackle always has a small chance
        done = true;
        expect(events.find((e) => e.type === 'foul')).toMatchObject({ player: 14, award: 'freeHit', awardTeam: 0 });
        expect(events.find((e) => e.type === 'card')).toMatchObject({ player: 14, card: 1 });
        run(sim, TICK_RATE * 2.2);
        expect(sim.setPiece).toMatchObject({ kind: 'freeHit', team: 0 });
        expect(sim.players[14].state.off).toBeCloseTo(24, 0); // 2 of 15 minutes, scaled to 180 s
        expect(sim.players[14].state.z).toBeGreaterThan(HALF_WIDTH);
        press(sim, 'pass', 2, { moveX: -1 }, sim.setPiece!.taker);
        sim.players[14].state.off = 0.05;
        run(sim, 10);
        expect(sim.players[14].state.off).toBe(0);
      }
      expect(done).toBe(true);
    }));

  it('without a card, play goes on while the fouled team keeps the ball', () =>
    withTuning({ tackleChance: -5, foulBehind: 1.1, cardChance: 0 }, async () => {
      const { sim, events } = await hackFromBehind(-20, 5);
      expect(events.some((e) => e.type === 'advantage')).toBe(true);
      const after = run(sim, TICK_RATE * 2);
      expect(after.some((e) => e.type === 'foul')).toBe(false);
      expect(sim.phase).toBe('play');
    }));

  it('a foul in the circle is a short corner; from behind near goal, a stroke', () =>
    withTuning({ tackleChance: -5, foulBehind: 1.1, cardChance: 0 }, async () => {
      const far = await hackFromBehind(HALF_LENGTH - 13, 0);
      expect(far.events.find((e) => e.type === 'foul')).toMatchObject({ award: 'shortCorner', awardTeam: 0 });
      const near = await hackFromBehind(HALF_LENGTH - 8, 0);
      expect(near.events.find((e) => e.type === 'foul')).toMatchObject({ award: 'stroke', awardTeam: 0 });
    }));

  it('short corner: everyone waits, and the push reaches the stopper outside the circle', async () => {
    const sim = await Sim.create();
    sim.startRestart('shortCorner', 0);
    const defenders = sim.players.filter((p) => p.state.team === 1 && p.state.x > HALF_LENGTH);
    expect(defenders).toHaveLength(4);
    const id = defenders[0].state.id;
    const x0 = defenders[0].state.x;
    run(sim, 30, { moveX: -1, sprint: true }, id);
    expect(defenders[0].state.x).toBeCloseTo(x0); // no breaking early
    const taker = sim.setPiece!.taker;
    const events = press(sim, 'pass', 3, {}, taker);
    const target = events.find((e) => e.type === 'strike');
    expect(target && target.type === 'strike' && target.target).toBe(TAKER);
    run(sim, TICK_RATE * 2);
    expect(sim.possessor).toBe(TAKER);
    expect(sim.corner?.out).toBe(true);
    expect(inCircle(0, sim.snapshot().ball.x, sim.snapshot().ball.z)).toBe(false);
  });

  it('a corner goal does not count if the ball never left the circle', async () => {
    const sim = await setUp(HALF_LENGTH - 9, 0);
    sim.placePlayer(11, 0, 20);
    sim.corner = { team: 0, out: false, shots: 0, age: 0 };
    const events = [...press(sim, 'shoot', 25), ...run(sim, TICK_RATE)];
    expect(events.some((e) => e.type === 'goal')).toBe(false);
    expect(events.find((e) => e.type === 'noGoal')).toMatchObject({ reason: 'The ball must leave the circle first' });
  });

  it('a drag flick rises to the chosen height and stays under the bar', async () => {
    const sim = await setUp(HALF_LENGTH - 12, 0);
    sim.placePlayer(11, 0, 20);
    const events = press(sim, 'lift', 30, { moveX: 0.5, moveZ: 0.8 });
    expect(events.find((e) => e.type === 'strike')).toMatchObject({ kind: 'flick' });
    let y = 0;
    for (let i = 0; i < 90 && sim.phase === 'play'; i++) {
      run(sim, 1);
      if ((sim.phase as string) === 'goal') break;
      y = sim.snapshot().ball.y;
    }
    expect(sim.phase).toBe('goal');
    expect(y).toBeGreaterThan(0.7);
    expect(y).toBeLessThan(PITCH.goalHeight);
  });

  it('penalty stroke: only the taker and keeper are involved, and a miss is a 16-yard hit', async () => {
    const sim = await Sim.create();
    sim.startRestart('stroke', 0);
    sim.placePlayer(11, HALF_LENGTH - 0.2, 0, Math.PI);
    press(sim, 'shoot', 20, { moveZ: 1 }, sim.setPiece!.taker);
    expect(sim.isFrozen(TAKER)).toBe(true);
    expect(sim.isFrozen(11)).toBe(false);
    run(sim, TICK_RATE);
    expect(['goal', 'noGoal']).toContain(sim.phase);
    if (sim.phase === 'noGoal') {
      run(sim, TICK_RATE * 2.4);
      expect(sim.setPiece).toMatchObject({ kind: 'sixteen', team: 1 });
    }
  });

  it('a drawn match goes to a shootout that ends with a winner', async () => {
    const sim = await Sim.create({ quarterSeconds: 1, shootouts: true, seed: 3 });
    const ai = [new TeamAI(0, 'hard', 1), new TeamAI(1, 'hard', 2)];
    const all: SimEvent[] = [];
    for (let i = 0; i < TICK_RATE * 400 && sim.phase !== 'fullTime'; i++) {
      const cmds = new Map<number, PlayerCommand>();
      ai[0].update(sim, cmds);
      ai[1].update(sim, cmds);
      sim.step(cmds);
      all.push(...sim.drainEvents());
    }
    expect(sim.phase).toBe('fullTime');
    expect(sim.score).toEqual([0, 0]);
    const end = all.find((e) => e.type === 'fullTime');
    expect(end && end.type === 'fullTime' && end.shootout![0] !== end.shootout![1]).toBe(true);
    sim.resetMatch();
    expect(sim.shootout).toBeNull();
    expect(sim.setPiece!.kind).toBe('pushBack');
  });
});
