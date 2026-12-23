# DRAGFLICK

A polished 3D field hockey game for the browser (mobile first). See [PLAN.md](PLAN.md) for the full plan.

**Play:** https://ethaserm.github.io/Field-Hockey/ (auto-deploys on every push)

## Controls

| | Phone | Keyboard | Gamepad |
|---|---|---|---|
| Move / aim | Joystick (touch anywhere on the left half) | WASD / arrows | Left stick |
| Sprint | SPRINT | Shift | RT / RB |
| Pass | PASS (tap = push, hold = hit) | Space / J | A |
| Tackle (they have the ball) | TACKLE (same button) | Space / J | A |
| Shoot | SHOOT (hold for power, release) | K | B |
| Lift | LIFT (tap = chip, hold = aerial; hold in the circle = drag flick) | L | Y |
| Drag / switch player | DRAG with the ball, SWITCH without (hold the stick towards a teammate to pick them) | I / E / Q | X / LB |
| Knock-on | Swipe on the button side | U | Right stick flick |
| Switch in a direction | Swipe without the ball | Q + direction | Right stick flick |
| Help | ? | H | |
| Settings | ⚙ | ` | |

Settings (⚙): opponent difficulty, restart match, camera (Broadcast / Close / High), time of day, graphics quality (Auto steps down if the device can't keep up), goal replays, volumes (Effects / Crowd / Music), assists (Assisted / Semi / Manual), button size and opacity, left-handed layout, vibration, and feel sliders. Sprinting uses stamina, shown as the ring around your player.

Goal replays and the opening sweep can be skipped with a tap or key (offline). Add `?nointro` to the URL to turn the sweep off.

Modes: single match (16 made-up clubs), an eight-club cup, training drills and online play. `?nointro` skips the menu and goes straight onto the pitch.

Online: quick match, versus (up to 3 v 3) or co-op (up to 4). To test on one computer, open two tabs of the dev build; `?lag=80` adds 80 ms of delay to incoming messages.

On iPhone: Safari → Share → **Add to Home Screen** for fullscreen. Add `?touch` to the URL to see the touch buttons on a PC.

## Fouls and set pieces

- **Fouls:** missed tackles (much likelier from behind), the ball hitting feet, and raised balls at someone within 5 m. If the fouled team keeps the ball, the umpire plays advantage.
- **Cards:** a bad tackle from behind can be a green (2 min), yellow (5 min) or red (rest of the match). Times scale with the quarter length.
- **Short corner:** for a foul in the circle. Push it out, then hit it (below the backboard) or drag flick it. The ball must leave the circle first.
- **Penalty stroke:** for a foul from behind close to goal, or a foot stopping a shot on the line. You play the keeper when defending one.
- **Shootout:** settles a draw. Five one-on-ones each, 8 seconds a go, then sudden death.

## Online play

Tap **ONLINE** → *Versus* or *Co-op* to host; you get a 4-letter code. A friend taps ONLINE, types the code (or taps your game in the list) and you press **Start match**. Up to 4 people; the AI plays everyone else.

- The host's device runs the match and sends snapshots ~30 times a second; guests send their buttons and see the match ~100 ms behind, smoothed. Away-team guests see the pitch from the other side.
- In the Claude artifact it uses the platform's `room` presence, so players must be signed in to Claude with the page shared to them (public-link visitors can't connect). Anywhere else it links tabs of the same browser, for testing.

## Layout

```
packages/
  shared/  constants (pitch to FIH scale), types, PlayerCommand, online wire format (net.ts)
  sim/     pure TS game simulation: fixed 60 Hz ticks, Rapier physics, no rendering
  client/  Three.js rendering, input, HUD, PWA, online play (src/net, src/online.ts),
           stadium (src/stadium.ts), sound (src/audio.ts, sounds made by tools/render-sounds.py), cameras (src/camera.ts), replays (src/replay.ts),
           player model (src/character-mesh.ts) and animation (src/character.ts)
  server/  headless AI vs AI match runner
```

## Commands

```bash
npm install
npm run dev        # http://localhost:5190 (also on your Wi-Fi network); /lab.html poses the player model up close
npm test           # sim tests
npm run typecheck
npm run build
npm run headless -- 90 normal 1   # AI vs AI match in Node: quarter seconds, difficulty, seed
npx tsx packages/server/src/rates.ts normal   # how often corners, strokes and shootouts go in
```
