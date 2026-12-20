// Player-facing control settings (assists, button layout, vibration), saved on this device.

import { TUNING } from '@dragflick/sim';
import type { Input } from './input';

export type AssistLevel = 'assisted' | 'semi' | 'manual';

export interface ControlSettings {
  assist: AssistLevel;
  buttonSize: number;
  buttonOpacity: number;
  lefty: boolean;
  haptics: boolean;
}

const STORE = 'dragflick.controls.v1';
const DEFAULTS: ControlSettings = { assist: 'assisted', buttonSize: 1, buttonOpacity: 0.95, lefty: false, haptics: true };

const ASSIST: Record<AssistLevel, { aim: number; autoSwitch: boolean; hint: string }> = {
  assisted: { aim: 0.8, autoSwitch: true, hint: 'Passes find a teammate near where you aim. You switch player automatically.' },
  semi: { aim: 0.4, autoSwitch: true, hint: 'Passes need more accurate aiming. Automatic switching stays on.' },
  manual: { aim: 0, autoSwitch: false, hint: 'Passes go exactly where you aim. Switch players yourself.' },
};

function load(): ControlSettings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(STORE) ?? '{}') as Partial<ControlSettings>) };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Wire the Controls section of the settings panel. Returns the live settings object. */
export function initControlSettings(input: Input): ControlSettings & { autoSwitch(): boolean } {
  const s = load();
  const save = () => {
    try {
      localStorage.setItem(STORE, JSON.stringify(s));
    } catch {
      /* storage unavailable */
    }
  };
  const apply = () => {
    const root = document.documentElement.style;
    root.setProperty('--btn-scale', String(s.buttonSize));
    root.setProperty('--btn-opacity', String(s.buttonOpacity));
    document.body.classList.toggle('lefty', s.lefty);
    input.haptics = s.haptics;
    TUNING.assist = ASSIST[s.assist].aim;
    document.getElementById('assist-hint')!.textContent = ASSIST[s.assist].hint;
    document.querySelectorAll<HTMLButtonElement>('[data-assist]').forEach((b) => b.classList.toggle('on', b.dataset.assist === s.assist));
    document.getElementById('o-btnsize')!.textContent = `${Math.round(s.buttonSize * 100)}%`;
    document.getElementById('o-btnop')!.textContent = `${Math.round(s.buttonOpacity * 100)}%`;
  };

  document.querySelectorAll<HTMLButtonElement>('[data-assist]').forEach((b) =>
    b.addEventListener('click', () => {
      s.assist = b.dataset.assist as AssistLevel;
      save();
      apply();
    }),
  );
  const range = (id: string, key: 'buttonSize' | 'buttonOpacity') => {
    const el = document.getElementById(id) as HTMLInputElement;
    el.value = String(s[key]);
    el.addEventListener('input', () => {
      s[key] = Number(el.value);
      save();
      apply();
    });
  };
  range('s-btnsize', 'buttonSize');
  range('s-btnop', 'buttonOpacity');
  const check = (id: string, key: 'lefty' | 'haptics') => {
    const el = document.getElementById(id) as HTMLInputElement;
    el.checked = s[key];
    el.addEventListener('change', () => {
      s[key] = el.checked;
      save();
      apply();
    });
  };
  check('c-lefty', 'lefty');
  check('c-haptics', 'haptics');

  apply();
  return Object.assign(s, { autoSwitch: () => ASSIST[s.assist].autoSwitch });
}
