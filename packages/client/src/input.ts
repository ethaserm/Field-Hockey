// Input: touch (floating joystick + buttons), keyboard and gamepad, merged into
// one PlayerCommand. The broadcast camera looks across the pitch towards -z, so
// screen right = world +x and screen up = world -z.

import { emptyCommand, type ChargeKind, type PlayerCommand } from '@dragflick/shared';

const JOY_RADIUS = 55;

type Button = 'pass' | 'shoot' | 'lift' | 'skill' | 'sprint';

const KEYS: Record<Button, string[]> = {
  pass: ['KeyJ', 'Space'],
  shoot: ['KeyK'],
  lift: ['KeyL'],
  skill: ['KeyI', 'KeyE'],
  sprint: ['ShiftLeft', 'ShiftRight'],
};

/** Standard gamepad mapping: A pass, B shoot, Y lift, X skill/switch, LB switch, RT/RB sprint. */
const PAD: Record<Button, number[]> = {
  pass: [0],
  shoot: [1],
  lift: [3],
  skill: [2, 4],
  sprint: [7, 5],
};

export class Input {
  private joyId: number | null = null;
  private joyOrigin = { x: 0, y: 0 };
  private joyVec = { x: 0, y: 0 };
  private readonly touch: Record<Button, boolean> = { pass: false, shoot: false, lift: false, skill: false, sprint: false };
  private readonly keys = new Set<string>();

  private readonly joystick = document.getElementById('joystick')!;
  private readonly knob = document.getElementById('joystick-knob')!;
  private readonly fills: Record<'pass' | 'shoot' | 'lift', HTMLElement>;
  private readonly skillLabel = document.querySelector<HTMLElement>('#btn-skill .label')!;
  private readonly passLabel = document.querySelector<HTMLElement>('#btn-pass .label')!;

  constructor() {
    this.bindJoystick();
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

  private setKnob(dx: number, dy: number): void {
    this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  private bindButton(id: string, set: (v: boolean) => void): void {
    const el = document.getElementById(id)!;
    const down = (e: PointerEvent) => {
      el.setPointerCapture(e.pointerId);
      el.classList.add('pressed');
      set(true);
      navigator.vibrate?.(8);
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
    const pad: Record<Button, boolean> = { pass: false, shoot: false, lift: false, skill: false, sprint: false };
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
    }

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

  setPassLabel(text: string): void {
    if (this.passLabel.textContent !== text) this.passLabel.textContent = text;
  }
}
