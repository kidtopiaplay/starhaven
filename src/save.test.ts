// Saves are a promise to the player: a deploy must never take a kid's ship away.

import { describe, expect, it } from 'vitest';
import { SETTINGS_KEY, deleteSlot, loadSettings, loadSlot, saveSlot, slotKey } from './save';
import { World } from './sim/world';
import { TABLES } from './text';

function memoryStorage(entries: Record<string, string> = {}) {
  return {
    entries,
    getItem: (key: string) => entries[key] ?? null,
    setItem: (key: string, value: string) => void (entries[key] = value),
    removeItem: (key: string) => void delete entries[key],
  };
}

describe('saving', () => {
  it('three pilots save and load on their own', () => {
    const storage = memoryStorage();
    for (const [slot, credits] of [[0, 100], [2, 4321]] as const) {
      const world = new World('simulator');
      world.pilot.credits = credits;
      saveSlot(slot, world.serialize(), storage);
    }
    expect(loadSlot(0, storage)?.pilot?.credits).toBe(100);
    expect(loadSlot(1, storage)).toBeNull();
    expect(loadSlot(2, storage)?.pilot?.credits).toBe(4321);
    deleteSlot(0, storage);
    expect(loadSlot(0, storage)).toBeNull();
    expect(loadSlot(2, storage)?.mode).toBe('simulator');
  });

  it('a license and school progress come back after a reload', () => {
    const storage = memoryStorage();
    const world = new World('simple');
    world.issueLicense({ name: 'Nova Comet', look: { skin: 1, hair: 2, hairColor: 3, suit: 4, extra: 1 }, number: 'SH-1234-AB' }, 'simulator', 'spark');
    saveSlot(1, world.serialize(), storage);
    const loaded = new World('simple');
    loaded.restore(loadSlot(1, storage)!);
    expect(loaded.pilot.license?.name).toBe('Nova Comet');
    expect(loaded.pilot.hull).toBe('spark');
    expect(loaded.mode).toBe('simulator');
  });

  it('the single save of the first simulator build becomes pilot 1', () => {
    const old = new World('simulator');
    old.pilot.credits = 777;
    const storage = memoryStorage({ 'starhaven:game': JSON.stringify({ version: 2, settings: { mode: 'simulator', view: 'chase', sound: false, language: 'es', quality: 'low' }, world: old.serialize() }) });
    const settings = loadSettings(storage);
    expect(settings).toMatchObject({ view: 'chase', sound: false, language: 'es', quality: 'low', lastSlot: 0 });
    expect(loadSlot(0, storage)?.pilot?.credits).toBe(777);
    expect(storage.entries['starhaven:game']).toBeDefined(); // the old save is never deleted
    expect(storage.entries[SETTINGS_KEY]).toBeDefined(); // and it moves only once
  });

  it('a pilot from the first Starhaven keeps credits, ship, upgrades, paint and cargo', () => {
    const payload = JSON.stringify({
      version: 3,
      pilot: {
        credits: 3200,
        hull: 'dart',
        paint: 2,
        upgrades: { engine: 2, shields: 1, lasers: 0, hold: 3 },
        cargo: [{ good: 'tech', count: 2 }, { good: 'salvage', count: 5 }],
      },
      settings: { lang: 'es', muted: true, quality: 'medium' },
    });
    const storage = memoryStorage({ 'starhaven:save-active': 'a', 'starhaven:save-a': JSON.stringify({ v: 3, sum: 'x', payload }) });
    const settings = loadSettings(storage);
    const world = new World('simple');
    world.restore(loadSlot(0, storage)!);
    expect(world.pilot).toMatchObject({ credits: 3200, hull: 'dart', paint: 2, salvage: 5, cargo: { tech: 2 }, license: null });
    expect(world.pilot.upgrades).toEqual({ engine: 2, shields: 1, lasers: 0, hold: 3 });
    expect(settings).toMatchObject({ sound: false, language: 'es', quality: 'low', lastSlot: 0 });
  });

  it('a broken save is ignored instead of crashing the game', () => {
    const storage = memoryStorage({ [slotKey(0)]: '{not json', [SETTINGS_KEY]: '{also not json' });
    expect(loadSlot(0, storage)).toBeNull();
    expect(loadSettings(storage).lastSlot).toBeNull();
  });
});

describe('text', () => {
  it('every language has exactly the English keys, none of them empty, with the same {holes}', () => {
    const holes = (value: string) => (value.match(/\{\w+\}/g) ?? []).sort().join();
    for (const table of Object.values(TABLES)) {
      expect(Object.keys(table).sort()).toEqual(Object.keys(TABLES.en).sort());
      for (const [key, value] of Object.entries(table)) {
        expect(value.trim().length, key).toBeGreaterThan(0);
        expect(holes(value), key).toBe(holes(TABLES.en[key as keyof typeof TABLES.en]));
      }
    }
  });
});
