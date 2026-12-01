// How to do each action on each device — the one table behind the controls list, the
// pilot-school instructions and prompts like "Press Enter to dock".
//
// Each entry is [keyboard and mouse, gamepad, touch]. Key and button names (Q, Shift, RT,
// 🕹️L for the left stick, ✚ for the d-pad) read the same in every language; anything in
// braces is a text key, so "{word.click}" becomes "click" or "clic".

import type { SwitchId } from '../sim/events';
import { text, type TextKey } from '../text';

export type Device = 'keyboard' | 'gamepad' | 'touch';
export const DEVICES: Device[] = ['keyboard', 'gamepad', 'touch'];

export type Control =
  | 'steer' | 'roll' | 'throttle' | 'fire' | 'boost' | 'brake' | 'drive' | 'dock' | 'target' | 'map'
  | 'look' | 'view' | 'puff' | 'switches' | 'pause' | 'sound' | SwitchId;

/** A switch: its key or a click, a gaze and A on a gamepad, a tap on a touch screen. */
const switchKey = (key: string): [string, string, string] => [`${key} {word.orClick}`, '{word.lookAt}', '{word.tapIt}'];

const HOW_TO: Record<Control, [string, string, string]> = {
  steer: ['{word.mouse} · W A S D · ↑ ↓ ← →', '🕹️L', '{word.dragLeft}'],
  roll: ['Q · E', 'LB · RB', '⟲ ⟳'],
  throttle: ['R · F · {word.wheel}', '✚ ↑ ↓', '{word.slider}'],
  fire: ['{word.click} · Space', 'RT', '{touch.fire}'],
  boost: ['Shift', 'LT', '{touch.boost}'],
  brake: ['Ctrl', 'B', '{touch.brake}'],
  drive: ['J', 'Y', '{touch.drive}'],
  dock: ['Enter', 'A', '{touch.dock}'],
  target: ['T', 'X', '🗺'],
  map: ['M · Tab', 'Back', '🗺'],
  look: ['C + ↑ ↓ ← → · {word.rightDrag}', '🕹️R', '{word.dragRight}'],
  view: ['V', 'L3', '👁'],
  puff: ['W A S D · R F', '🕹️L · ✚ ↑ ↓', '{word.dragLeft} · ⇡ ⇣'],
  switches: ['O I G L Z H K X {word.orClick}', '{word.lookAt}', '{word.tapIt}'],
  pause: ['Esc · P', 'Start', '⏸'],
  sound: ['N', '⏸ ⚙', '⏸ ⚙'],
  power: switchKey('O'),
  engines: switchKey('I'),
  gear: switchKey('G'),
  lights: switchKey('L'),
  assist: switchKey('Z'),
  guns: switchKey('H'),
  scoop: switchKey('K'),
  thrusters: switchKey('X'),
};

/** The order of the controls list in the settings. */
export const CONTROL_LIST: Control[] = ['steer', 'roll', 'throttle', 'fire', 'boost', 'brake', 'drive', 'dock', 'target', 'map', 'look', 'view', 'switches', 'puff', 'pause', 'sound'];

/** How to do `control` on `device`, in the current language. */
export function howTo(control: Control, device: Device): string {
  return HOW_TO[control][DEVICES.indexOf(device)]!.replace(/\{([\w.]+)\}/g, (_, key: string) => text(key as TextKey));
}

/** Every control's how-to, as params for a text with {holes} like "Switch on POWER ({power})". */
export function howToAll(device: Device): Record<Control, string> {
  return Object.fromEntries(Object.keys(HOW_TO).map((control) => [control, howTo(control as Control, device)])) as Record<Control, string>;
}
