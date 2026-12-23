# Field Hockey 3D: Master Plan

Working title: **DRAGFLICK** (placeholder, change anytime)

A polished 3D field hockey game in the browser that plays like a modern football sim (broadcast camera, fluid player control, smart AI, set-piece drama) but is built around hockey: stick skills, drag flicks, short corners and the backboard *thwack*. The game is original: its own name, fictional teams and its own art.

## Decisions so far

| Topic | Decision |
|---|---|
| Engine | **Three.js + TypeScript + Vite**, **Rapier** physics (WASM) |
| Platform | Browser, installable as a **PWA** (fullscreen, landscape). **Mobile touch first**, then keyboard and gamepad |
| First milestone | **11v11 vs AI**, one full match with real rules |
| Multiplayer | **Play with and against friends online** (co-op and versus). Built into the architecture from day 1 |
| Goal | Personal passion project, polished to a high standard |

---

## 1. Design pillars

1. **Feel first.** The stick-to-ball contact has to feel great before anything else. If dribbling and hitting aren't fun with grey capsules, no amount of art fixes it.
2. **Readable on a phone.** You should always know who you control, where the ball is and where you can pass.
3. **Hockey, not football with sticks.** Use the flat side only, no feet, the shooting circle, short corners, reverse-stick skills and aerial lifts.
4. **Fair online play.** The server decides what happens, and your own player still responds instantly.
5. **Juice everywhere.** Hit-stop on big shots, camera shake on the backboard, crowd swells, slow-mo replays.

---

## 2. Architecture (the most important section)

Everything hangs on one rule: **the game simulation is pure TypeScript with no rendering code, and it runs on fixed ticks with input commands.**

```
packages/
  sim/        Pure game logic: physics, rules, match state, AI. No Three.js, no DOM.
              Runs identically in the browser AND on the server.
  client/     Three.js rendering, animation, camera, UI, audio, touch/keyboard/gamepad input.
  server/     Multiplayer server (Node + Colyseus). Runs the same sim authoritatively.
  shared/     Types, constants (pitch sizes, rules), network message schemas.
```

- **Fixed timestep sim**: 60 Hz. Rendering interpolates between sim states, so it looks smooth at any frame rate (30, 60 or 120 fps).
- **Everything is a command**: a human thumb, a keyboard, a gamepad, the AI and a remote player all produce the same `PlayerCommand { move, aim, action, power }`. That gives us AI, multiplayer, replays and ghost recordings from one system.
- **Replays come free**: store the commands plus a seed, then re-run them.
- **Single player runs the sim locally**, with no server needed and offline play through the PWA.

### Multiplayer design

| Mode | How it works |
|---|---|
| **Online 1v1** | Each player controls a whole team (switching players like FC). The main versus mode |
| **Online co-op vs AI** | 2–4 friends on the same team against the CPU |
| **Online 2v2 / 3v3 team-up** | Each human controls a team's players together; the rest are AI |
| **Pro / "Be a player" mode** (later) | Each human locks to one player, up to 11v11 humans, with AI filling the gaps |
| **Local couch** (PC) | 2 gamepads on one screen, once PC controls exist |

**Netcode model:** server-authoritative.
- **Colyseus** (Node/TypeScript) rooms that run the shared `sim` package at 60 Hz and send state snapshots at ~20–30 Hz.
- **Client-side prediction** for the player you control (instant response) with reconciliation when the server disagrees.
- **Interpolation** (~100 ms buffer) for everyone else and for the ball when you don't control it.
- **Ball possession is server-decided**, so there are no "I touched it first" arguments.
- **Rooms by invite code** ("join game: K7QX") plus a simple quick-match queue later.
- **Friends**: a nickname to start, with optional accounts later (e.g. Supabase auth) for friends lists and stats.
- **Hosting**: one small Node server (Fly.io, Railway or Render, free or cheap tier) close to you and your friends. The static client sits on GitHub Pages or Cloudflare Pages.
- **Lag targets**: playable up to ~150 ms ping. Show a ping indicator and adjust the interpolation delay to fit.

---

## 3. Rules to model (FIH outdoor)

**Pitch & equipment**
- Pitch 91.4 × 55 m, 23 m lines, centre line, **shooting circle** (D) radius 14.63 m, penalty spot 6.4 m.
- Goal 3.66 m wide × 2.14 m high, with a **backboard** 460 mm high and side boards.
- 11 per side (10 + GK), rolling unlimited substitutions.
- 4 × 15 min quarters (scaled for games: e.g. 4 × 3 min default and configurable), with a half-time break.

**Core rules**
- Goals count **only from a shot taken inside the circle** by an attacker.
- The ball may be played with the **flat side of the stick only**, including the edge in modern rules.
- **No feet / body** (outfield). The GK can kick and use their body inside their circle.
- **Dangerous play**: raised balls into players, high sticks, a raised hit into the circle.
- **Obstruction / third-party obstruction** (simplified to "shielding with the body while being tackled").
- **Ball out over the sideline**: free hit from the spot (self-pass allowed).
- **Over the backline**: off an attacker = defenders' 16-yard hit. Off a defender = attackers' **long corner** at the 23 m line.
- **Free hits**: 5 m distance, **self-pass** allowed, and the ball must travel 5 m before entering the circle from an attacking free hit inside the 23.
- **Penalty corner (short corner)**: for a defender's foul in the circle (or a deliberate one in the 23). Injector on the backline, 5 defenders behind the goal line, the ball must leave the circle before a shot, and a first hit-shot must be under backboard height (drag flicks can go high).
- **Penalty stroke**: for a foul that prevents a probable goal. A flick from the spot vs the GK.
- **Cards**: green (2 min), yellow (5 or 10 min), red (off). Advantage played by the umpire.
- **Shootout** (draws in knockout): 1v1 from the 23 m line, **8 seconds** to score.

These rules start simplified (auto-detect and auto-restart) and gain detail over the phases.

---

## 4. Gameplay systems

### 4.1 Movement
- Acceleration curves, turning radius that depends on speed, sprint with stamina, a lower stance when carrying the ball.
- Player attributes: Pace, Stickwork, Passing, Shooting, Drag flick, Tackling, Stamina, Positioning, GK attributes.

### 4.2 Ball & stick
- Rapier ball with realistic turf friction, a small bounce, and spin as a tunable cosmetic effect.
- **Close control**: in a "possession cone" in front of the stick, the ball is softly steered (not glued) so it feels alive and can be knocked away.
- **Forehand / reverse side**: the ball sits on the right or left of the player, and switching sides takes time. That's the core of the skill game.

### 4.3 Attacking actions
| Action | Notes |
|---|---|
| **Push pass** | Quick, accurate, short |
| **Hit / slap** | Hold to charge, powerful, along the ground |
| **Aerial (overhead lift)** | Lofted over defenders, with a dangerous-play check on landing |
| **Through ball** | Leads a teammate into space |
| **Drag / dummy** | Fake one way, go the other |
| **Indian dribble** | Rapid forehand/reverse taps |
| **3D skills (lift over stick)** | Chip the ball over a tackle |
| **Spin / turn** | Shield and rotate away |
| **Shots** | Hit, slap, **reverse-stick strike**, tomahawk, **drag flick** (short-corner king), deflections and tips at the post |

### 4.4 Defending
- **Jab tackle** (quick poke), **block tackle** (set and hold), reverse tackle.
- **Jockey / channel**: hold to stay goal-side and steer the attacker to their reverse side.
- **Press**: call a teammate to double-team.
- **Switch player**: closest-to-ball by default, or flick a direction to pick.
- Foul risk: tackling through a player's body or from behind gives a free hit or card.

### 4.5 Goalkeeper
- AI-driven by default with manual control optional (PC). Kicking clears, pad saves, glove deflections, dive, slide/smother, and positioning in the angle.
- Short corners: the GK rushes the flick with a defensive "runner".

### 4.6 Set pieces (big drama moments)
- **Short corners**: a dedicated cinematic camera with injector → stopper → shooter. Pick a routine: straight drag flick, slip left/right, deflection at the post, injector-to-top. Defending: choose who runs first.
- **Penalty strokes and shootouts**: their own camera and controls (a 1v1 dribble against the GK with an 8 s timer).
- **Free hits**: quick self-pass or set up a play.

---

## 5. Controls

### 5.1 Mobile (first)
Landscape. Left thumb: a **floating virtual joystick** (appears wherever you touch). Right thumb: context buttons.

```
                                                   [SKILL]
   (  joystick  )                         [LIFT]
   anywhere on                                  [SHOOT]
   left half                              [PASS]     [SPRINT]
```

**Attacking:** Pass (tap = push, hold = hit pass), Shoot (hold = power meter, release), Lift (aerial or through), Sprint (hold), Skill (tap = drag, or swipe on the right half for Indian dribble, 3D lift and spin).
**Defending (same buttons, relabelled):** Switch, Tackle (tap = jab, hold = block), Press, Sprint, Jockey.

- **Gestures**: swipe on the right half = directional skills. Swipe up while shooting = lofted drag flick.
- **Assist levels**: Assisted (auto-aim passes, auto-switch), Semi, Manual.
- Haptics on contact, button glow on context changes, adjustable button size, position and opacity, and left-handed layout mirroring.
- Safe areas (notch), 44 px+ hit targets, multi-touch on everything.

### 5.2 PC (next, once you're back on your PC)
- **Gamepad** (FC-style mapping): LS move, A pass, B shoot, Y through/aerial, X lift, RT sprint, LB switch, RB skill modifier, RS skill flicks.
- **Keyboard**: WASD/arrows + J/K/L/I + Shift/Space. Rebindable.
- The input layer is abstract from day 1, so adding these is quick.

---

## 6. AI

**Team brain** (each team):
- Formation and roles (e.g. 4-3-3 with a sweeper option or 3-3-3-1) shown as a positional "shape" that slides with the ball.
- Team states: *Build-up → Attack → Circle entry → Shot*, *Defend high press → Mid block → Low block*, *Transition*.
- Mentality slider: defensive, balanced, attacking. Pressing intensity.

**Player brain** (utility AI, scored every few ticks):
- Off-ball: hold shape, make runs into space, offer a passing lane, mark the man, cover space.
- On-ball: dribble, pass (scored by lane openness, progress, receiver pressure), shoot (circle only, angle, distance), shield, skill if pressured.
- Defence: who presses, who covers, channel to the reverse side, avoid fouls.
- **Difficulty** = reaction time + decision noise + execution accuracy. The AI never cheats physics.

**Set-piece AI**: short corner routines (attack and defence) and shootout behaviour.

---

## 7. Camera
- **Broadcast cam** (default): side-on, high, tracking the ball with look-ahead and zoom that adapts to how spread out play is.
- **Tele/End cam** options, with zoom and height sliders.
- **Set-piece cams**: behind the injector for short corners and behind the striker for strokes.
- **Replays**: instant after a goal (auto), multiple angles, slow-mo, scrub through the saved command log.
- **Juice**: subtle shake on big hits and backboard impacts, FOV kick on sprint, brief hit-stop on shot contact.

---

## 8. Art direction

The look is **stylized-realistic and clean**, readable and pretty on a phone at 60 fps. Clean shapes, strong team colours, a lush blue or green water-based turf, dramatic stadium lighting. Not trying to be photoreal.

- **Characters**: one rigged base body with modular kits (shirt, shorts, socks, skirt option, shin pads, a mouthguard look), skin tones, hair and accessories. A GK model with full kit. Colour comes from team palettes through a shader.
- **Animation**: a library of locomotion (idle, jog, run, sprint, strafe, turn), stick actions (push, hit, flick, reverse, jab, block), GK (dives, kicks), celebrations and reactions. Blend trees plus **IK on the stick hands** so the stick meets the ball. Sources: licensed animation packs or Mixamo-style libraries (check the licence) plus custom tweaks in Blender.
- **Stick**: its own model attached to the hands, with flat and curved faces visible. The stick head is the gameplay contact point.
- **Stadium**: modular (club ground → international arena), instanced crowd billboards that animate on goals, floodlights, dugouts, sponsor boards with fictional brands, a big screen showing the score.
- **Turf**: tiling texture, mowing stripes, the line markings drawn exactly to scale, a wet sheen (hockey turf is watered) and ball spray particles on hard hits.
- **Lighting**: day, dusk and night (floodlights). Baked environment lighting plus one real-time shadowed light. Bloom and tone mapping in the post-processing step.
- **Pipeline**: Blender → glTF (Draco/Meshopt compressed) → KTX2 textures.

## 9. Audio
- Stick-on-ball hits (push, hit and slap all distinct), **backboard thud** (the signature sound), post ping, stick clashes, umpire whistle (short and long), crowd bed, murmurs, swells, chants, goal roar.
- Music for the menu and replays.
- Commentary later, possibly generated voice lines (e.g. ElevenLabs) for key events.
- Web Audio with spatial panning by pitch position, and ducking on whistles and goals.

## 10. Presentation & UI
- **HUD**: score, team badges, quarter + clock, possession arrow, controlled-player marker, a mini radar (toggleable), power meter, and stamina ring on sprint.
- **Menus**: main menu, Quick Match, **Play Online (Create / Join code / Quick match)**, Training, Settings, Team select with kits, and match settings (length, difficulty, weather/time, assists).
- **Match flow**: walk-out intro, line-ups, kickoff ("push-back" in hockey), quarter-break cards, half time, full time with stats (possession, shots, circle entries, PCs won, cards).
- **Teams**: 16–24 fictional national and club-style teams with names, badges, kits and ratings. A simple editor later.
- **Settings**: graphics quality (auto-detected), control layout editor, assists, camera, audio, language-ready strings.

## 11. Performance budget (mid-range phone target: 60 fps, accept 30 on low)
- 22 players + 2 umpires: shared skinned mesh, GPU skinning, LOD (3 levels), animation update rate drops with distance.
- Draw calls under ~150. Instanced crowd. Texture atlases.
- One shadow-casting light with a tight frustum on the action.
- Rapier runs only the ball and the goal colliders. Player movement is kinematic and custom, which is cheaper and more controllable.
- Quality tiers: Low, Medium, High, chosen by a quick benchmark on first launch.
- Bundle: code-split, lazy-load stadium art, cache it with the PWA service worker.

---

## 12. Roadmap (phases)

Each phase ends with a **playable build deployed to a URL you can open on your phone**.

| # | Phase | What you get |
|---|---|---|
| **0** | **Foundation** | Monorepo (sim/client/server/shared), Vite + TS + Three + Rapier, to-scale pitch, fixed-tick loop, touch joystick moving a capsule, auto-deploy to GitHub Pages, PWA install |
| **1** | **Ball & stick feel** | 1 player, ball physics, close control, forehand/reverse, push/hit/shoot, a goal with a backboard. **Tune until it's fun.** |
| **2** | **Match engine** | 11v11 placeholders, match state machine (push-back, quarters, clock), goals only from the circle, out-of-bounds restarts, long corners, 16-yard hits |
| **3** | **AI v1** | Team shape, off-ball runs, passing/shooting decisions, defending and pressing, basic GK. **11v11 vs AI is playable** (first milestone) |
| **4** | **Controls polish + PC input** | Full mobile layout, gestures, assists, player switching, button editor. **Keyboard + gamepad** |
| **5** | **Online multiplayer v1** ✅ | Host-authoritative online play over the Claude artifact's `room` (presence) channel: invite codes, open-games list, **versus and co-op for up to 4 people**, interpolation, ping display, join/leave mid-match. (A hosted server for public-link players is still to do; artifacts can't open WebSockets) |
| **6** | **Set pieces & fouls** ✅ | Short corners, drag flicks, penalty strokes, shootouts, fouls, advantage, green/yellow/red cards, umpires. (Still to do: a choice of corner routines, a full cinematic camera) |
| **7** | **Characters & animation** ✅ | Skinned player model built in code (one draw call each), kits with numbers, hair and skin variety, full keeper gear, foot/hand/stick IK, swings, dives, celebrations, umpire signals. (Still to do: skirt kits, more celebrations) |
| **8** | **Stadium, lighting & camera** ✅ | Stadium with a reacting crowd, LED boards, floodlights, big screens, wet turf, day/dusk/night, three match cameras, opening sweep, goal close-ups and slow-motion replays, graphics tiers. (Still to do: end-to-end camera, bloom) |
| **9** | **Audio** ✅ | Full sound set rendered by our own script, crowd that follows the play (tension, oohs, roars, chants), theme music, positional sound, volume sliders. (Still to do: commentary) |
| **10** | **Online multiplayer v2** ✅ | Teams up to 3 v 3 with side picking, quick match, who's online + invites, instant movement for guests (prediction), rejoin after a drop-out, name tags, quick chat, win record on the device. (Still to do: a hosted server so public-link players can connect, accounts, carrying on when the host leaves) |
| **11** | **Presentation & modes** ✅ | Main menu over a live AI match, 16 fictional clubs with kits, badges, ratings and squads, line-ups, match stats, an 8-club Cup, five skill games and free practice, pause menu, club choice online. (Left for later: a kit/team editor, a radar, longer seasons) |
| **12** | **Polish pass** | Performance tuning per device tier, juice, bugs, accessibility, onboarding tutorial |
| **13+** | **Stretch** | Pro mode (1 human = 1 player, up to 11v11 online), indoor hockey (6v6 variant), career/season mode, commentary, weather, replay sharing as clips for social |

Multiplayer lands right after the core game works (phase 5), because the architecture is ready for it from phase 0.

## 13. Testing & quality
- **Sim unit tests** (Vitest): rules (circle goals, restarts, card timers), physics edge cases, determinism (same commands give the same result).
- **Bot vs bot soak tests**: run hundreds of AI matches headless on the server to catch stuck states and balance problems (e.g. drag flicks scoring 60%).
- **Playwright** screenshots and smoke tests on a phone viewport for every build.
- **Netcode testing**: simulated lag, jitter and packet loss.
- **In-game debug overlay**: FPS, tick, ping, AI intent arrows, possession cones.

## 14. Risks & mitigations
| Risk | Mitigation |
|---|---|
| Ball control feels floaty or sticky | Phase 1 is all about feel, with tuning sliders in a debug panel |
| Mobile performance with 22 animated players | LOD, GPU skinning, quality tiers, frequent device testing |
| Online desync or lag | Server-authoritative sim, a shared sim package, lag simulation from day one of phase 5 |
| Getting characters and animation to look good | Stay stylized, use a good animation pack, put IK on the stick |
| Scope creep | Hit each phase's playable goal before adding extras |

## 15. Next step

Start **Phase 0**: scaffold the monorepo, draw the to-scale pitch, add a touch joystick and set up auto-deploy, so you have a link to open on your phone within the first session.
