// Look-and-feel settings: time of day, camera, graphics quality and replays. Saved on this device.

import type { CameraMode } from './camera';
import type { Quality, TimeOfDay } from './stadium';

export interface DisplaySettings {
  time: TimeOfDay | 'auto';
  camera: CameraMode;
  graphics: Quality | 'auto';
  replays: boolean;
}

const STORE = 'dragflick.display.v1';
const DEFAULTS: DisplaySettings = { time: 'auto', camera: 'broadcast', graphics: 'auto', replays: true };
const TIERS: Quality[] = ['low', 'medium', 'high'];

export function initDisplay(changed: (s: DisplaySettings, key: keyof DisplaySettings | 'all') => void): DisplaySettings {
  const s = { ...DEFAULTS };
  try {
    Object.assign(s, JSON.parse(localStorage.getItem(STORE) ?? '{}'));
  } catch {
    /* storage unavailable */
  }
  const sync = () => {
    for (const key of ['time', 'camera', 'graphics'] as const) {
      document.querySelectorAll<HTMLButtonElement>(`[data-${key}]`).forEach((b) => b.classList.toggle('on', b.dataset[key] === s[key]));
    }
  };
  const set = (key: keyof DisplaySettings) => {
    try {
      localStorage.setItem(STORE, JSON.stringify(s));
    } catch {
      /* storage unavailable */
    }
    sync();
    changed(s, key);
  };
  for (const key of ['time', 'camera', 'graphics'] as const) {
    document.querySelectorAll<HTMLButtonElement>(`[data-${key}]`).forEach((b) =>
      b.addEventListener('click', () => {
        (s as unknown as Record<string, string>)[key] = b.dataset[key]!;
        set(key);
      }),
    );
  }
  const rep = document.getElementById('c-replays') as HTMLInputElement;
  rep.checked = s.replays;
  rep.addEventListener('change', () => {
    s.replays = rep.checked;
    set('replays');
  });
  sync();
  return s;
}

/** Automatic graphics: start sensibly for the device, then step down if it can't keep up. */
export class AutoQuality {
  tier: Quality = matchMedia('(pointer: coarse)').matches ? 'medium' : 'high';
  private time = -3; // ignore the first seconds while everything warms up
  private frames = 0;

  /** Returns true when the tier has just dropped. */
  sample(dt: number): boolean {
    if (document.hidden) return false;
    this.time += dt;
    if (this.time > 0) this.frames++;
    if (this.time < 4) return false;
    const fps = this.frames / this.time;
    this.time = 0;
    this.frames = 0;
    const i = TIERS.indexOf(this.tier);
    if (fps >= 40 || i === 0) return false;
    this.tier = TIERS[i - 1];
    this.time = -1;
    return true;
  }
}
