// Everything the simulation announces. The sim never touches the screen or the
// speakers: renderer, HUD and audio listen to these and react.

import type { Vector } from '../math';

/**
 * Cockpit switches. `true` means on / down (gear) / open (scoop) / deployed (guns).
 * `thrusters` is manoeuvring mode: the main engine idles and the ship moves in short
 * puffs in any of six directions, like an astronaut with a jet pack.
 */
export type SwitchId = 'power' | 'engines' | 'gear' | 'lights' | 'assist' | 'guns' | 'scoop' | 'thrusters';
export const SWITCHES: SwitchId[] = ['power', 'engines', 'gear', 'lights', 'assist', 'guns', 'scoop', 'thrusters'];

/** Star drive: off → charging (a few seconds) → on → cooldown → off. */
export type Drive = 'off' | 'charging' | 'on' | 'cooldown';

/** Why something the pilot asked for did not happen — the HUD shows this as a hint. */
export type Reason =
  | 'power' // the ship is switched off
  | 'station' // too close to a station for the star drive
  | 'heat' // too hot
  | 'fuel' // tank empty
  | 'guns' // weapons deployed
  | 'gunsStowed' // fire pressed with the weapons put away
  | 'boost' // boost tank still refilling
  | 'scoop' // flew through salvage with the scoop closed
  | 'gear' // landing gear down
  | 'cooldown' // star drive still cooling
  | 'speed' // too fast to dock
  | 'range' // not near a station
  | 'drive' // locked while the star drive runs
  | 'simple'; // Simple mode works this switch for you

export type GameEvent =
  | { type: 'switch'; id: SwitchId; on: boolean }
  | { type: 'blocked'; why: Reason }
  | { type: 'drive'; state: Drive; emergency?: boolean }
  | { type: 'boost' }
  /** A thruster puff; `direction` is the way the ship was pushed (world space). */
  | { type: 'puff'; direction: Vector }
  | { type: 'shot'; position: Vector; friendly: boolean }
  | { type: 'hit'; shield: boolean; direction: Vector }
  | { type: 'boom'; position: Vector; size: number }
  | { type: 'bump'; speed: number }
  | { type: 'pickup' }
  | { type: 'scanned'; body: string }
  | { type: 'docked'; station: string }
  | { type: 'undocked' }
  /** `delivery` marks a finished courier job, which the license stamps as "Delivered". */
  | { type: 'mission'; state: 'started' | 'ready' | 'done' | 'dropped'; reward?: number; delivery?: boolean }
  | { type: 'credits' }
  | { type: 'towed'; station: string; fee: number }
  | { type: 'lost'; station: string; fee: number; downgraded: boolean }
  | { type: 'warn'; what: 'heat' | 'fuel' | 'hull' };
