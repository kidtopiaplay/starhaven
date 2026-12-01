// Saving and loading, through localStorage only.
//
// The settings (view, sound, language, detail and the pilot played last) live under one
// key, and each of the three pilots under its own: `starhaven:slot-1` to `-3`. A browser
// writes a single key atomically, so there is never a half-written save; one that will
// not parse is ignored.
//
// Older saves move into pilot slot 1 the first time this version starts (no settings key
// yet): the simulator's single save (`starhaven:game`) and a pilot of the first Starhaven
// (`starhaven:save-a/-b`, who keeps credits, ship, upgrades, paint and cargo). The old
// keys are left alone, so nothing a kid had is ever deleted.

import { HOME_STATION, type GoodId, type HullId } from './content';
import type { WorldSave } from './sim/world';
import { newPilot } from './sim/world';
import { isLanguage, type Language } from './text';

export interface Settings {
  view: 'cockpit' | 'chase';
  sound: boolean;
  language: Language | null;
  quality: 'auto' | 'low' | 'high';
  /** The pilot slot played last: "Continue" on the title screen. */
  lastSlot: number | null;
}

export const SLOT_COUNT = 3;
export const SETTINGS_KEY = 'starhaven:settings';
export const slotKey = (slot: number): string => `starhaven:slot-${slot + 1}`;
const SINGLE_SAVE_KEY = 'starhaven:game';
const OLD_SAVE_KEYS = ['starhaven:save-active', 'starhaven:save-a', 'starhaven:save-b'];

export function defaultSettings(): Settings {
  return { view: 'cockpit', sound: true, language: null, quality: 'auto', lastSlot: null };
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // sandboxed or private windows can refuse storage entirely
  }
}

function read<T>(storage: Storage | null, key: string): T | null {
  try {
    const raw = storage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(storage: Storage | null, key: string, value: unknown): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: keep playing, the game just will not remember.
  }
}

export function loadSettings(storage: Storage | null = browserStorage()): Settings {
  const saved = read<Partial<Settings>>(storage, SETTINGS_KEY);
  if (saved) return { ...defaultSettings(), ...saved };
  const settings = { ...defaultSettings(), ...moveOldSave(storage) };
  saveSettings(settings, storage);
  return settings;
}

export const saveSettings = (settings: Settings, storage: Storage | null = browserStorage()): void => write(storage, SETTINGS_KEY, settings);

export const loadSlot = (slot: number, storage: Storage | null = browserStorage()): Partial<WorldSave> | null =>
  read<{ world?: Partial<WorldSave> }>(storage, slotKey(slot))?.world ?? null;

export const saveSlot = (slot: number, world: WorldSave, storage: Storage | null = browserStorage()): void => write(storage, slotKey(slot), { version: 3, world });

export function deleteSlot(slot: number, storage: Storage | null = browserStorage()): void {
  try {
    storage?.removeItem(slotKey(slot));
  } catch {
    // Blocked storage: there was nothing saved to delete anyway.
  }
}

/** Puts an older save into slot 1 and returns the settings it carried. */
function moveOldSave(storage: Storage | null): Partial<Settings> {
  const single = read<{ settings?: Partial<Settings>; world?: Partial<WorldSave> }>(storage, SINGLE_SAVE_KEY);
  const old = single?.world ? { settings: single.settings ?? {}, world: single.world } : convertOldSave(storage);
  if (!old) return {};
  saveSlot(0, old.world as WorldSave, storage);
  const { view, sound, language, quality } = { ...defaultSettings(), ...old.settings };
  return { view, sound, language, quality, lastSlot: 0 };
}

/** Reads the first game's save (if any) and turns it into a world and settings. */
export function convertOldSave(storage: Storage | null): { settings: Partial<Settings>; world: Partial<WorldSave> } | null {
  const active = storage?.getItem(OLD_SAVE_KEYS[0]!) === 'b' ? 2 : 1;
  for (const key of [OLD_SAVE_KEYS[active]!, OLD_SAVE_KEYS[3 - active]!]) {
    try {
      const wrapper = JSON.parse(storage?.getItem(key) ?? 'null') as { payload?: string } | null;
      if (!wrapper?.payload) continue;
      const old = JSON.parse(wrapper.payload) as {
        pilot?: { credits?: number; hull?: HullId; paint?: number; upgrades?: Record<string, number>; cargo?: { good: string; count: number }[] };
        settings?: { lang?: string; muted?: boolean; quality?: string };
      };
      const pilot = newPilot();
      pilot.credits = old.pilot?.credits ?? pilot.credits;
      pilot.hull = old.pilot?.hull ?? pilot.hull;
      pilot.paint = old.pilot?.paint ?? 0;
      pilot.upgrades = { ...pilot.upgrades, ...old.pilot?.upgrades };
      for (const lot of old.pilot?.cargo ?? []) {
        if (lot.good === 'salvage') pilot.salvage += lot.count;
        else pilot.cargo[lot.good as GoodId] = (pilot.cargo[lot.good as GoodId] ?? 0) + lot.count;
      }
      const oldQuality = old.settings?.quality ?? 'auto';
      return {
        settings: {
          sound: !old.settings?.muted,
          language: isLanguage(old.settings?.lang) ? old.settings.lang : null,
          quality: oldQuality === 'auto' ? 'auto' : oldQuality === 'low' || oldQuality === 'medium' ? 'low' : 'high',
        },
        world: { mode: 'simple', pilot, dockedAt: HOME_STATION },
      };
    } catch {
      // That slot was unreadable; try the other one.
    }
  }
  return null;
}
