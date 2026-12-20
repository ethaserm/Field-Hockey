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
| Lift | LIFT (tap = chip, hold = aerial) | L | Y |
| Drag / switch player | DRAG with the ball, SWITCH without (hold the stick towards a teammate to pick them) | I / E / Q | X / LB |
| Knock-on | Swipe on the button side | U | Right stick flick |
| Switch in a direction | Swipe without the ball | Q + direction | Right stick flick |
| Help | ? | H | |
| Settings | ⚙ | ` | |

Settings (⚙): opponent difficulty, restart match, assists (Assisted / Semi / Manual), button size and opacity, left-handed layout, vibration, and feel sliders. Sprinting uses stamina, shown as the ring around your player.

On iPhone: Safari → Share → **Add to Home Screen** for fullscreen. Add `?touch` to the URL to see the touch buttons on a PC.

## Layout

```
packages/
  shared/  constants (pitch to FIH scale), types, PlayerCommand
  sim/     pure TS game simulation: fixed 60 Hz ticks, Rapier physics, no rendering
  client/  Three.js rendering, input, HUD, PWA
  server/  headless AI vs AI match runner (becomes the Colyseus multiplayer server in Phase 5)
```

## Commands

```bash
npm install
npm run dev        # http://localhost:5190 (also on your Wi-Fi network)
npm test           # sim tests
npm run typecheck
npm run build
npm run headless -- 90 normal 1   # AI vs AI match in Node: quarter seconds, difficulty, seed
```
