// On-screen sliders for the feel numbers in TUNING, saved on this device.

import { DEFAULT_TUNING, TUNING, type Tuning } from '@dragflick/sim';

const STORE = 'dragflick.tuning.v1';

const ROWS: Array<[keyof Tuning, string, number, number, number]> = [
  ['dribbleDistance', 'Ball distance from body (m)', 0.5, 1.2, 0.01],
  ['dribbleSide', 'Ball distance to the side (m)', 0.1, 0.5, 0.01],
  ['dribbleLead', 'Knock-on when running', 0, 0.15, 0.005],
  ['controlSpring', 'Stick grip', 4, 25, 0.5],
  ['controlRadius', 'Trap reach (m)', 0.4, 1.4, 0.05],
  ['trapSpeed', 'Max ball speed you can trap', 8, 30, 0.5],
  ['dribbleSpeed', 'Speed with the ball', 0.7, 1, 0.01],
  ['turnRate', 'Turn speed', 5, 20, 0.5],
  ['dribbleTurnRate', 'Turn speed with the ball', 4, 18, 0.5],
  ['chargeTime', 'Seconds to full power', 0.3, 1.5, 0.05],
  ['pushMax', 'Push pass max speed', 10, 25, 0.5],
  ['hitPassMax', 'Hit pass max speed', 18, 40, 0.5],
  ['shotMax', 'Shot max speed', 25, 50, 0.5],
  ['tackleChance', 'Tackle success', 0.1, 0.9, 0.05],
  ['tackleReach', 'Tackle reach (m)', 0.8, 2, 0.05],
  ['shotLift', 'Shot rise at full power', 0, 10, 0.25],
  ['shotSpread', 'Shot inaccuracy (deg)', 0, 6, 0.25],
  ['ballDamping', 'Ball slow-down (air + turf)', 0.05, 1, 0.01],
  ['rollResistance', 'Turf drag', 0, 3, 0.05],
];

export function loadTuning(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Partial<Tuning>;
    for (const [k, v] of Object.entries(saved)) {
      if (k in TUNING && typeof v === 'number' && Number.isFinite(v)) (TUNING as Record<string, number>)[k] = v;
    }
  } catch {
    /* storage unavailable or bad JSON: keep defaults */
  }
}

function save(): void {
  try {
    localStorage.setItem(STORE, JSON.stringify(TUNING));
  } catch {
    /* storage unavailable */
  }
}

export function initTuningPanel(onOpenChange: (open: boolean) => void): void {
  const panel = document.getElementById('tuning')!;
  const rows = document.getElementById('tune-rows')!;
  const fmt = (v: number, step: number) => (step >= 1 ? v.toFixed(0) : step >= 0.1 ? v.toFixed(1) : v.toFixed(2));

  const render = () => {
    rows.innerHTML = ROWS.map(
      ([key, label, min, max, step]) =>
        `<div class="row"><label for="t-${key}">${label}</label><output id="o-${key}">${fmt(TUNING[key], step)}</output>` +
        `<input id="t-${key}" type="range" min="${min}" max="${max}" step="${step}" value="${TUNING[key]}"></div>`,
    ).join('');
    for (const [key, , , , step] of ROWS) {
      const input = document.getElementById(`t-${key}`) as HTMLInputElement;
      input.addEventListener('input', () => {
        TUNING[key] = Number(input.value);
        document.getElementById(`o-${key}`)!.textContent = fmt(TUNING[key], step);
        save();
      });
    }
  };

  let isOpen = false;
  const setOpen = (open: boolean) => {
    isOpen = open;
    panel.hidden = !open;
    if (open) render();
    onOpenChange(open);
  };
  document.getElementById('btn-tune')!.addEventListener('click', () => setOpen(!isOpen));
  document.getElementById('tune-close')!.addEventListener('click', () => setOpen(false));
  document.getElementById('tune-reset')!.addEventListener('click', () => {
    const assist = TUNING.assist; // owned by the Assists setting
    Object.assign(TUNING, DEFAULT_TUNING, { assist });
    save();
    render();
  });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Backquote') setOpen(!isOpen);
  });
}
