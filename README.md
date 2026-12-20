# DRAGFLICK

A polished 3D field hockey game for the browser (mobile first). See [PLAN.md](PLAN.md) for the full plan.

**Play:** https://ethaserm.github.io/Field-Hockey/ (auto-deploys on every push)

## Controls (Phase 0)

| | Phone | Keyboard | Gamepad |
|---|---|---|---|
| Move | Joystick (touch anywhere on the left half) | WASD / arrows | Left stick |
| Sprint | SPRINT | Shift | RT / RB |
| Hit | HIT (tap = push, hold = power) | Space / J | A |

On iPhone: Safari → Share → **Add to Home Screen** for fullscreen. Add `?touch` to the URL to see the touch buttons on a PC.

## Layout

```
packages/
  shared/  constants (pitch to FIH scale), types, PlayerCommand
  sim/     pure TS game simulation: fixed 60 Hz ticks, Rapier physics, no rendering
  client/  Three.js rendering, input, HUD, PWA
  server/  headless sim runner (becomes the Colyseus multiplayer server in Phase 5)
```

## Commands

```bash
npm install
npm run dev        # http://localhost:5190 (also on your Wi-Fi network)
npm test           # sim tests
npm run typecheck
npm run build
npm run headless   # run the sim in Node with no graphics
```
