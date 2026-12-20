// Input: touch (floating joystick + buttons), keyboard and gamepad, merged into
// one PlayerCommand. The broadcast camera looks across the pitch towards -z, so
// screen right = world +x and screen up = world -z.

import { emptyCommand, type ChargeKind, type PlayerCommand } from '@dragflick/shared';

const JOY_RADIUS = 55;

type Button = 'pass' | 'shoot' | 'lift' | 'skill' | 'sprint' | 'knock';

export const KEYS: Record<Button, string[]> = {
  pass: ['KeyJ', 'Space'],
  shoot: ['KeyK'],
  lift: ['KeyL'],
  skill: ['KeyI', 'KeyE', 'KeyQ'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  knock: ['KeyU'],
};

/** Standard gamepad mapping: A pass, B shoot, Y lift, X skill/switch, LB switch, RT/RB sprint.
 *  The right stick flicks: knock-on with the ball, switch player without. */
const PAD: Record<Button, number[]> = {
  pass: [0],
  shoot: [1],
  lift: [3],
  skill: [2, 4],
  sprint: [7, 5],
  knock: [],
};

/** A directional flick (swipe or right stick), in world x/z. */
export interface Flick {
  x: number;
  z: number;
}

export class Input {
  private joyId: number | null = null;
  private joyOrigin = { x: 0, y: 0 };
  private joyVec = { x: 0, y: 0 };
  private readonly touch: Record<Button, boolean> = { pass: false, shoot: false, lift: false, skill: false, sprint: false, knock: false };
  private readonly keys = new Set<string>();
  private flick: Flick | null = null;
  private rsWasOut = false;
  /** Vibrate on button presses (Android; iPhones don't support it). */
  haptics = true;
  /** Called on key presses that aren't game controls (e.g. H for help). */
  onKey: ((code: string) => void) | null = null;

  private readonly joystick = document.getElementById('joystick')!;
  private readonly knob = document.getElementById('joystick-knob')!;
  private readonly fills: Record<'pass' | 'shoot' | 'lift', HTMLElement>;
  private readonly skillLabel = document.querySelector<HTMLElement>('#btn-skill .label')!;
  private readonly passLabel = document.querySelector<HTMLElement>('#btn-pass .label')!;

  constructor() {
    this.bindJoystick();
    this.bindSwipe();
    for (const b of ['pass', 'shoot', 'lift', 'skill', 'sprint'] as Button[]) {
      this.bindButton(`btn-${b}`, (v) => (this.touch[b] = v));
    }
    this.fills = {
      pass: document.querySelector('#btn-pass .charge')!,
      shoot: document.querySelector('#btn-shoot .charge')!,
      lift: document.querySelector('#btn-lift .charge')!,
    };

    window.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (!e.repeat) this.onKey?.(e.code);
      this.keys.add(e.code);
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  private bindJoystick(): void {
    const zone = document.getElementById('stick-zone')!;
    zone.addEventListener('pointerdown', (e) => {
      if (this.joyId !== null) return;
      this.joyId = e.pointerId;
      zone.setPointerCapture(e.pointerId);
      // Floating joystick: it appears wherever the thumb lands.
      this.joyOrigin = { x: e.clientX, y: e.clientY };
      this.joystick.style.left = `${e.clientX}px`;
      this.joystick.style.top = `${e.clientY}px`;
      this.joystick.classList.add('active');
      this.setKnob(0, 0);
    });
    const move = (e: PointerEvent) => {
      if (e.pointerId !== this.joyId) return;
      let dx = e.clientX - this.joyOrigin.x;
      let dy = e.clientY - this.joyOrigin.y;
      const d = Math.hypot(dx, dy);
      if (d > JOY_RADIUS) {
        // Drag the base along so the thumb never "runs off" the stick.
        const over = d - JOY_RADIUS;
        this.joyOrigin.x += (dx / d) * over;
        this.joyOrigin.y += (dy / d) * over;
        this.joystick.style.left = `${this.joyOrigin.x}px`;
        this.joystick.style.top = `${this.joyOrigin.y}px`;
        dx = e.clientX - this.joyOrigin.x;
        dy = e.clientY - this.joyOrigin.y;
      }
      this.joyVec = { x: dx / JOY_RADIUS, y: dy / JOY_RADIUS };
      this.setKnob(dx, dy);
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== this.joyId) return;
      this.joyId = null;
      this.joyVec = { x: 0, y: 0 };
      this.joystick.classList.remove('active');
      this.joystick.style.left = '';
      this.joystick.style.top = '';
      this.setKnob(0, 0);
    };
    zone.addEventListener('pointermove', move);
    zone.addEventListener('pointerup', end);
    zone.addEventListener('pointercancel', end);
  }

  /** Swipe on the button side of the screen: a flick (knock-on with the ball, switch without). */
  private bindSwipe(): void {
    const zone = document.getElementById('swipe-zone')!;
    const starts = new Map<number, { x: number; y: number; t: number; done: boolean }>();
    zone.addEventListener('pointerdown', (e) => {
      try {
        zone.setPointerCapture(e.pointerId);
      } catch {
        /* not a live pointer (synthetic event) */
      }
      starts.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), done: false });
    });
    // Fires as soon as the finger has travelled far enough, quickly enough.
    zone.addEventListener('pointermove', (e) => {
      const s = starts.get(e.pointerId);
      if (!s || s.done) return;
      const dx = e.clientX - s.x;
      const dy = e.clientY - s.y;
      const d = Math.hypot(dx, dy);
      if (d < 40) return;
      s.done = true;
      if (performance.now() - s.t < 500) this.flick = { x: dx / d, z: dy / d };
    });
    const end = (e: PointerEvent) => starts.delete(e.pointerId);
    zone.addEventListener('pointerup', end);
    zone.addEventListener('pointercancel', end);
  }

  /** The flick since the last call, if any. */
  takeFlick(): Flick | null {
    const f = this.flick;
    this.flick = null;
    return f;
  }

  private setKnob(dx: number, dy: number): void {
    this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  private bindButton(id: string, set: (v: boolean) => void): void {
    const el = document.getElementById(id)!;
    const down = (e: PointerEvent) => {
      el.setPointerCapture(e.pointerId);
      el.classList.add('pressed');
      set(true);
      if (this.haptics) navigator.vibrate?.(8);
    };
    const up = () => {
      el.classList.remove('pressed');
      set(false);
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /** Read every device and merge into one command for this tick. */
  read(): PlayerCommand {
    const cmd = emptyCommand();
    const k = this.keys;

    let kx = 0;
    let kz = 0;
    if (k.has('KeyA') || k.has('ArrowLeft')) kx -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) kx += 1;
    if (k.has('KeyW') || k.has('ArrowUp')) kz -= 1;
    if (k.has('KeyS') || k.has('ArrowDown')) kz += 1;

    const jm = Math.hypot(this.joyVec.x, this.joyVec.y);
    const jx = jm > 0.12 ? this.joyVec.x : 0;
    const jz = jm > 0.12 ? this.joyVec.y : 0;

    let gx = 0;
    let gz = 0;
    const pad: Record<Button, boolean> = { pass: false, shoot: false, lift: false, skill: false, sprint: false, knock: false };
    let rsOut = false;
    for (const gp of navigator.getGamepads?.() ?? []) {
      if (!gp) continue;
      const ax = gp.axes[0] ?? 0;
      const ay = gp.axes[1] ?? 0;
      if (Math.hypot(ax, ay) > 0.18) {
        gx = ax;
        gz = ay;
      }
      for (const b of Object.keys(PAD) as Button[]) {
        pad[b] ||= PAD[b].some((i) => !!gp.buttons[i]?.pressed);
      }
      const rx = gp.axes[2] ?? 0;
      const ry = gp.axes[3] ?? 0;
      const rm = Math.hypot(rx, ry);
      if (rm > 0.7) {
        rsOut = true;
        if (!this.rsWasOut) this.flick = { x: rx / rm, z: ry / rm };
      }
    }
    this.rsWasOut = rsOut;

    cmd.moveX = kx + jx + gx;
    cmd.moveZ = kz + jz + gz;
    const m = Math.hypot(cmd.moveX, cmd.moveZ);
    if (m > 1) {
      cmd.moveX /= m;
      cmd.moveZ /= m;
    }
    for (const b of Object.keys(KEYS) as Button[]) {
      cmd[b] = this.touch[b] || pad[b] || KEYS[b].some((c) => k.has(c));
    }
    return cmd;
  }

  showCharge(kind: ChargeKind, charge: number): void {
    for (const key of Object.keys(this.fills) as Array<keyof typeof this.fills>) {
      this.fills[key].style.height = key === kind ? `${Math.round(charge * 100)}%` : '0%';
    }
  }

  setSkillLabel(text: string): void {
    if (this.skillLabel.textContent !== text) this.skillLabel.textContent = text;
  }

  /** Buzz the phone (big moments). */
  buzz(ms: number): void {
    if (this.haptics) navigator.vibrate?.(ms);
  }

  setPassLabel(text: string): void {
    if (this.passLabel.textContent !== text) this.passLabel.textContent = text;
  }
}
