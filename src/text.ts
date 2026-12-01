// Every word the player reads goes through `text()`. The tables, one per language, are in
// src/strings/: English is the master and every other table is typed by its keys, so the
// build fails if a language misses one. Translations are written by hand, never fetched.
//
// The game picks the site's language first (KidtopiaPlay stores it under `kidtopia:lang`;
// the game only reads that key), then the browser's, then English. `{name}` holes are
// filled from the params object.

import { GERMAN } from './strings/de';
import { ENGLISH } from './strings/en';
import { SPANISH } from './strings/es';
import { FRENCH } from './strings/fr';
import { KOREAN } from './strings/ko';
import { NORWEGIAN } from './strings/no';
import { PORTUGUESE } from './strings/pt';
import { CHINESE } from './strings/zh';

export type TextKey = keyof typeof ENGLISH;
export type Table = Record<TextKey, string>;

/** The site's eight languages, in the site's order. */
export const TABLES = { en: ENGLISH, es: SPANISH, de: GERMAN, pt: PORTUGUESE, fr: FRENCH, no: NORWEGIAN, ko: KOREAN, zh: CHINESE } satisfies Record<string, Table>;
export type Language = keyof typeof TABLES;

/** Each language's own name, for the language setting. */
export const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', es: 'Español', de: 'Deutsch', pt: 'Português', fr: 'Français', no: 'Norsk', ko: '한국어', zh: '中文' };

/** Norwegian browsers say nb or nn; the site calls Bokmål "no". */
const ALIASES: Record<string, string> = { nb: 'no', nn: 'no' };

export const isLanguage = (code: unknown): code is Language => typeof code === 'string' && code in TABLES;

let currentLanguage: Language = 'en';

export const language = (): Language => currentLanguage;
export const setLanguage = (next: Language): void => {
  currentLanguage = next;
  if (typeof document !== 'undefined') document.documentElement.lang = next;
};

/** Translates a key, filling `{holes}` from `params`. */
export function text(key: TextKey, params: Record<string, string | number> = {}): string {
  return TABLES[currentLanguage][key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ''));
}

/** Display name of any station, body, good, hull or upgrade id. */
export function nameOf(id: string): string {
  const key = `name.${id}` as TextKey;
  return key in ENGLISH ? text(key) : id;
}

/** The site's language choice, then the browser's, then English. */
export function detectLanguage(): Language {
  const asLanguage = (tag: string | null | undefined) => {
    const base = (tag ?? '').toLowerCase().split('-')[0]!;
    const code = ALIASES[base] ?? base;
    return isLanguage(code) ? code : null;
  };
  try {
    const stored = asLanguage(localStorage.getItem('kidtopia:lang'));
    if (stored) return stored;
  } catch {
    // Storage can be blocked in private windows; fall through.
  }
  const browser = typeof navigator === 'undefined' ? [] : (navigator.languages ?? []);
  return browser.map(asLanguage).find((code) => code !== null) ?? 'en';
}
