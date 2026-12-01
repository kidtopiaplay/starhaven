// The pilot license: the portrait, the 3D card, the rubber stamps, and the screen where a
// new pilot makes theirs.
//
// The portrait is painted on a canvas from a handful of choices (skin, hair, hair colour,
// flight suit, one extra), so there is no picture file and no photo. The card is plain
// HTML lifted into 3D with CSS: two faces back to back, a holographic foil that shifts
// as it tilts toward the pointer, and a flip to show the stations stamped on the back.
// Every size inside the card is a share of its width, so the same card works as a big
// reveal, a station tab and a little stamp in the corner.
//
// The license is used, not just shown: docking checks it ("ID verified"), and a job is
// signed, delivered and paid with it. `StampTray` shows those moments one at a time.

import { CALLSIGNS, FIRST_NAMES, HULLS, PAINTS, STARTER_HULLS, STATIONS, TRIMS } from '../content';
import type { Mode } from '../sim/ship';
import type { License, Pilot, PilotLook } from '../sim/world';
import { nameOf, text, type TextKey } from '../text';
import { choiceButton, cssColor, make } from './dom';

export const SKIN_TONES = ['#f6d5bd', '#eab894', '#cf9466', '#a8693f', '#7b4a2b', '#52301c'];
export const HAIR_COLORS = ['#1f1a17', '#5a3825', '#a5672f', '#e8c46a', '#c8502a', '#e8e6ee', '#3d7bff', '#ff6fb5'];
export const SUIT_COLORS = ['#ff8a1f', '#2f7bff', '#e8413c', '#2fbf71', '#8b5cf6', '#e9eef5', '#ffd23f', '#18b8b0'];
const HAIR_STYLES = 6;
const EXTRAS = 4;
/** Missions finished to reach each rank: Cadet, Pilot, Captain, Ace, Legend. */
const RANK_STEPS = [0, 3, 8, 15, 25];

export const rankOf = (missionsDone: number): number => RANK_STEPS.filter((step) => missionsDone >= step).length - 1;

// ---- the portrait --------------------------------------------------------------------------

/** Paints a cheerful pilot in a flight suit on a 240×300 canvas. */
export function paintPortrait(canvas: HTMLCanvasElement, look: PilotLook): void {
  canvas.width = 240;
  canvas.height = 300;
  const context = canvas.getContext('2d')!;
  const skin = SKIN_TONES[look.skin] ?? SKIN_TONES[0]!;
  const hair = HAIR_COLORS[look.hairColor] ?? HAIR_COLORS[0]!;
  const suit = SUIT_COLORS[look.suit] ?? SUIT_COLORS[0]!;
  const ellipse = (x: number, y: number, radiusX: number, radiusY: number, color: string, from = 0, to = Math.PI * 2) => {
    context.fillStyle = color;
    context.beginPath();
    context.ellipse(x, y, radiusX, radiusY, 0, from, to);
    context.fill();
  };

  const sky = context.createLinearGradient(0, 0, 0, 300);
  sky.addColorStop(0, '#1d3466');
  sky.addColorStop(1, '#070b1c');
  context.fillStyle = sky;
  context.fillRect(0, 0, 240, 300);
  for (let star = 0; star < 24; star++) ellipse((star * 97) % 240, (star * 53) % 170, 1.4, 1.4, 'rgba(255,255,255,0.7)');

  // Long hair falls behind the head and shoulders.
  if (look.hair === 1) {
    context.fillStyle = hair;
    context.beginPath();
    context.roundRect(62, 100, 116, 150, 40);
    context.fill();
  }
  // Flight suit, collar ring and a badge.
  context.fillStyle = suit;
  context.beginPath();
  context.moveTo(14, 300);
  context.bezierCurveTo(18, 236, 60, 222, 120, 222);
  context.bezierCurveTo(180, 222, 222, 236, 226, 300);
  context.fill();
  context.fillStyle = 'rgba(0,0,0,0.18)';
  context.fillRect(116, 236, 8, 64);
  ellipse(120, 228, 46, 13, '#b8c2d4');
  ellipse(120, 226, 36, 8, skin);
  ellipse(64, 262, 13, 13, '#ffffff');
  ellipse(64, 262, 9, 9, suit);
  ellipse(64, 262, 3.5, 3.5, '#ffffff');
  // Neck, ears, head.
  context.fillStyle = skin;
  context.fillRect(104, 186, 32, 42);
  ellipse(70, 146, 10, 14, skin);
  ellipse(170, 146, 10, 14, skin);
  ellipse(120, 140, 52, 60, skin);

  // Hair on top.
  if (look.hair === 2) {
    for (let curl = 0; curl <= 10; curl++) {
      const angle = Math.PI + (curl / 10) * Math.PI;
      ellipse(120 + Math.cos(angle) * 54, 122 + Math.sin(angle) * 46, 19, 19, hair);
    }
  } else if (look.hair === 3) {
    context.fillStyle = hair;
    context.beginPath();
    context.moveTo(64, 128);
    for (let spike = 0; spike <= 6; spike++) {
      const x = 64 + spike * 18.6;
      context.lineTo(x + 9, 58 + (spike % 2) * 14);
      context.lineTo(x + 18.6, 112);
    }
    context.lineTo(176, 128);
    context.fill();
  } else if (look.hair === 4) {
    ellipse(76, 82, 22, 22, hair);
    ellipse(164, 82, 22, 22, hair);
  }
  if (look.hair !== 2 && look.hair !== 3) {
    const top = look.hair === 5 ? 0.55 : 1;
    ellipse(120, 118, 55, 44 * top + 6, hair, Math.PI, Math.PI * 2);
    if (look.hair !== 5) ellipse(98, 104, 30, 14, hair); // the fringe
  }

  // Face: eyes, brows, nose, smile, cheeks.
  for (const side of [-1, 1]) {
    const x = 120 + side * 21;
    ellipse(x, 144, 10, 12, '#ffffff');
    ellipse(x + 1, 146, 6, 7, '#2a1d14');
    ellipse(x + 3, 142, 2.2, 2.2, '#ffffff');
    ellipse(x + side * 4, 170, 9, 6, 'rgba(255,120,120,0.28)');
    context.strokeStyle = hair;
    context.lineWidth = 4;
    context.lineCap = 'round';
    context.beginPath();
    context.moveTo(x - 10, 124);
    context.quadraticCurveTo(x, 118, x + 10, 124);
    context.stroke();
  }
  context.strokeStyle = 'rgba(0,0,0,0.22)';
  context.lineWidth = 3;
  context.beginPath();
  context.arc(120, 158, 6, 0.2 * Math.PI, 0.8 * Math.PI);
  context.stroke();
  context.strokeStyle = '#7a2e2e';
  context.lineWidth = 4;
  context.beginPath();
  context.arc(120, 168, 15, 0.15 * Math.PI, 0.85 * Math.PI);
  context.stroke();

  // One extra: glasses, freckles or a radio headset.
  context.strokeStyle = '#1c2230';
  if (look.extra === 1) {
    context.lineWidth = 4;
    for (const side of [-1, 1]) {
      context.beginPath();
      context.arc(120 + side * 21, 145, 15, 0, Math.PI * 2);
      context.stroke();
    }
    context.beginPath();
    context.moveTo(114, 145);
    context.lineTo(126, 145);
    context.stroke();
  } else if (look.extra === 2) {
    for (let freckle = 0; freckle < 10; freckle++) ellipse(120 + (freckle < 5 ? -1 : 1) * (14 + (freckle % 5) * 5), 162 + (freckle % 3) * 4, 1.8, 1.8, 'rgba(110,60,30,0.6)');
  } else if (look.extra === 3) {
    context.lineWidth = 7;
    context.beginPath();
    context.arc(120, 140, 62, Math.PI * 1.05, Math.PI * 1.95);
    context.stroke();
    ellipse(60, 148, 9, 16, '#1c2230');
    ellipse(180, 148, 9, 16, '#1c2230');
    context.lineWidth = 4;
    context.beginPath();
    context.moveTo(62, 160);
    context.quadraticCurveTo(70, 190, 100, 186);
    context.stroke();
    ellipse(102, 186, 5, 5, '#ff5a4a');
  }
}

// ---- the card ----------------------------------------------------------------------------------

/** What the card shows besides the license itself. */
export interface CardFacts {
  pilot: Pilot;
  mode: Mode;
}

/** The 3D license card. Tilts toward the pointer, flips on a click, Enter or A. */
export function licenseCard(license: License, { pilot, mode }: CardFacts, small = false): HTMLElement {
  const card = make('button', small ? 'pilot-card small' : 'pilot-card');
  card.setAttribute('aria-label', text('license.flip'));
  card.style.setProperty('--paint', cssColor(PAINTS[pilot.paint] ?? PAINTS[0]!));
  card.style.setProperty('--trim', cssColor(TRIMS[pilot.trim] ?? TRIMS[0]!));
  card.style.setProperty('--suit', SUIT_COLORS[license.look.suit] ?? SUIT_COLORS[0]!);
  const body = make('div', 'card-body');
  card.append(body);

  const front = make('div', 'face card-front');
  const band = make('div', 'band');
  band.append(make('span', 'emblem'), make('span', 'issuer', text('license.academy')), make('strong', '', text('license.title')));
  const photo = make('div', 'photo');
  const portrait = make('canvas');
  paintPortrait(portrait, license.look);
  photo.append(portrait);
  const fields = make('dl', 'fields');
  const rank = rankOf(pilot.missionsDone);
  const rankLine = make('dd', '', text(`rank.${rank}` as TextKey));
  rankLine.prepend(make('span', 'stars', `${'★'.repeat(rank + 1)}${'☆'.repeat(4 - rank)}`));
  fields.append(
    make('dt', '', text('license.class')), make('dd', '', text(`mode.${mode}`)),
    make('dt', '', text('license.ship')), make('dd', '', nameOf(pilot.hull)),
    make('dt', '', text('license.rank')), rankLine,
  );
  front.append(band, photo, make('strong', 'name', license.name), fields, make('span', 'chip'), make('span', 'number', license.number), make('span', 'barcode'), make('span', 'foil'));

  const back = make('div', 'face card-back');
  const stamps = make('div', 'stamps');
  STATIONS.forEach((station, index) => {
    const visited = pilot.visited.includes(station.id);
    const initials = nameOf(station.id).split(/\s+/).map((word) => [...word][0]).join('').slice(0, 3);
    const stamp = make('span', visited ? 'stamp inked' : 'stamp', initials);
    stamp.style.setProperty('--ink', cssColor(station.color));
    stamp.style.setProperty('--turn', `${((index * 37) % 30) - 15}deg`);
    stamp.title = nameOf(station.id);
    stamps.append(stamp);
  });
  back.append(make('span', 'stripe'), make('span', 'heading', `${text('license.visited')} · ${pilot.visited.length}/${STATIONS.length}`), stamps, make('span', 'signature', license.name), make('span', 'foil'));
  body.append(front, back);

  // Tilt toward the pointer; the foil and glare follow it.
  card.addEventListener('pointermove', (event) => {
    const box = card.getBoundingClientRect();
    const across = (event.clientX - box.left) / box.width;
    const down = (event.clientY - box.top) / box.height;
    card.style.setProperty('--tilt-y', `${(across - 0.5) * 24}deg`);
    card.style.setProperty('--tilt-x', `${(0.5 - down) * 18}deg`);
    card.style.setProperty('--glare-x', `${across * 100}%`);
    card.style.setProperty('--glare-y', `${down * 100}%`);
  });
  card.addEventListener('pointerleave', () => ['--tilt-x', '--tilt-y'].forEach((name) => card.style.removeProperty(name)));
  card.addEventListener('click', () => card.classList.toggle('flipped'));
  return card;
}

// ---- stamps: the license at work ---------------------------------------------------------------

/** Shows the license being used — "ID verified", "Job signed", "Delivered" — one moment at a time. */
export class StampTray {
  private readonly tray = make('div', 'stamp-tray');
  private queue: { title: string; detail: string }[] = [];
  private busy = false;

  constructor(host: HTMLElement, private readonly facts: () => (CardFacts & { license: License | null }) | null) {
    this.tray.setAttribute('aria-live', 'polite');
    host.append(this.tray);
  }

  show(title: string, detail: string): void {
    this.queue.push({ title, detail });
    if (!this.busy) this.next();
  }

  private next(): void {
    const moment = this.queue.shift();
    const facts = this.facts();
    this.busy = Boolean(moment && facts?.license);
    if (!moment || !facts?.license) return void this.tray.replaceChildren();
    const toast = make('div', 'stamp-toast');
    const mark = make('strong', 'mark', moment.title);
    toast.append(licenseCard(facts.license, facts, true), mark, make('span', 'detail', moment.detail));
    this.tray.replaceChildren(toast);
    setTimeout(() => this.next(), 2300);
  }
}

// ---- making the license ----------------------------------------------------------------------

/**
 * The name, look and class picked so far, turned into a License when the pilot signs.
 * Ship choices (starter hull, paint, trim) go straight onto the pilot, so the 3D ship
 * behind the screen changes as they are picked.
 */
export interface Draft {
  first: number;
  last: number;
  look: PilotLook;
  mode: Mode;
}

const randomIndex = (length: number) => Math.floor(Math.random() * length);

/** A draft from the pilot's current license, or a random one for a new pilot. */
export function draftFor(pilot: Pilot, mode: Mode): Draft {
  const license = pilot.license;
  if (license) {
    const [first = '', last = ''] = license.name.split(' ');
    return { first: Math.max(0, FIRST_NAMES.indexOf(first)), last: Math.max(0, CALLSIGNS.indexOf(last)), look: { ...license.look }, mode };
  }
  return {
    first: randomIndex(FIRST_NAMES.length),
    last: randomIndex(CALLSIGNS.length),
    look: { skin: randomIndex(SKIN_TONES.length), hair: randomIndex(HAIR_STYLES), hairColor: randomIndex(HAIR_COLORS.length), suit: 0, extra: 0 },
    mode,
  };
}

/** The name a draft spells, like "Nova Starling". */
export const draftName = (draft: Draft): string => `${FIRST_NAMES[draft.first]} ${CALLSIGNS[draft.last]}`;

/** The license a draft would print, keeping an existing license number. */
export function licenseFrom(draft: Draft, number?: string): License {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return {
    name: draftName(draft),
    look: { ...draft.look },
    number: number ?? `SH-${1000 + randomIndex(9000)}-${letters[randomIndex(letters.length)]}${letters[randomIndex(letters.length)]}`,
  };
}

export type CreatorTab = 'pilot' | 'ship' | 'class';

/** A brand-new pilot picks a free starter ship; one carried over from an older save keeps theirs. */
export const offersStarter = (pilot: Pilot): boolean => !pilot.license && pilot.missionsDone === 0 && STARTER_HULLS.includes(pilot.hull);

/**
 * The options side of the license screen. A new license also picks the flying class (and,
 * for a brand-new pilot, the starter ship); changing it later only touches the name, the
 * look and the colours.
 */
export function creatorOptions(draft: Draft, pilot: Pilot, tab: CreatorTab, changed: (tab?: CreatorTab) => void): HTMLElement {
  const box = make('div', 'creator-options');
  const tabs = make('div', 'tabs');
  const tabList: CreatorTab[] = pilot.license ? ['pilot', 'ship'] : ['pilot', 'ship', 'class'];
  for (const each of tabList) tabs.append(choiceButton(text(`creator.${each}`), each === tab, () => changed(each)));
  const body = make('div', 'scroll');
  const row = (label: TextKey, ...content: HTMLElement[]) => {
    const line = make('div', 'option-row');
    line.append(make('span', 'option-label', text(label)), ...content);
    body.append(line);
  };
  /** ◀ value ▶, wrapping round, for lists too long for swatches. */
  const stepper = (value: string, step: (by: number) => void) => {
    const group = make('div', 'stepper');
    const previous = make('button', '', '◀', () => (step(-1), changed()));
    const next = make('button', '', '▶', () => (step(1), changed()));
    previous.setAttribute('aria-label', '−');
    next.setAttribute('aria-label', '+');
    group.append(previous, make('output', '', value), next);
    return group;
  };
  const wrap = (value: number, by: number, length: number) => (value + by + length) % length;
  const swatches = (colors: string[], chosen: number, choose: (index: number) => void) => {
    const group = make('div', 'swatches');
    colors.forEach((color, index) => {
      const swatch = choiceButton('', index === chosen, () => (choose(index), changed()), 'swatch');
      swatch.style.setProperty('--swatch', color);
      swatch.setAttribute('aria-label', `${index + 1}`);
      group.append(swatch);
    });
    return group;
  };

  if (tab === 'pilot') {
    const names = make('div', 'name-pick');
    names.append(stepper(FIRST_NAMES[draft.first]!, (by) => (draft.first = wrap(draft.first, by, FIRST_NAMES.length))), stepper(CALLSIGNS[draft.last]!, (by) => (draft.last = wrap(draft.last, by, CALLSIGNS.length))));
    row('creator.name', names);
    body.append(make('button', 'dice', `🎲 ${text('creator.random')}`, () => {
      draft.first = randomIndex(FIRST_NAMES.length);
      draft.last = randomIndex(CALLSIGNS.length);
      changed();
    }));
    row('creator.skin', swatches(SKIN_TONES, draft.look.skin, (index) => (draft.look.skin = index)));
    row('creator.hair', stepper(`${draft.look.hair + 1}/${HAIR_STYLES}`, (by) => (draft.look.hair = wrap(draft.look.hair, by, HAIR_STYLES))));
    row('creator.hairColor', swatches(HAIR_COLORS, draft.look.hairColor, (index) => (draft.look.hairColor = index)));
    row('creator.suit', swatches(SUIT_COLORS, draft.look.suit, (index) => (draft.look.suit = index)));
    row('creator.extra', stepper(`${draft.look.extra + 1}/${EXTRAS}`, (by) => (draft.look.extra = wrap(draft.look.extra, by, EXTRAS))));
  }
  if (tab === 'ship') {
    if (offersStarter(pilot)) {
      body.append(make('h3', '', text('creator.starter')));
      const cards = make('div', 'cards');
      const fastest = Math.max(...HULLS.map((hull) => hull.speed));
      for (const id of STARTER_HULLS) {
        const hull = HULLS.find((each) => each.id === id)!;
        const card = choiceButton('', id === pilot.hull, () => ((pilot.hull = id), changed()), 'card');
        const stats = make('span', 'stats');
        for (const [label, value] of [['stat.speed', hull.speed / fastest], ['stat.shield', hull.shield / 110], ['stat.hold', hull.hold / 18]] as const) {
          const meter = make('meter');
          meter.value = value;
          stats.append(make('span', '', text(label)), meter);
        }
        card.append(make('strong', '', nameOf(id)), make('span', 'small', text(`starter.${id}` as TextKey)), stats);
        cards.append(card);
      }
      body.append(cards);
    }
    row('ships.paint', swatches(PAINTS.map(cssColor), pilot.paint, (index) => (pilot.paint = index)));
    row('creator.trim', swatches(TRIMS.map(cssColor), pilot.trim, (index) => (pilot.trim = index)));
  }
  if (tab === 'class') {
    body.append(make('p', 'lead', text('mode.question')));
    const cards = make('div', 'cards');
    for (const [mode, icon] of [['simple', '🚀'], ['simulator', '🎛️']] as const) {
      const card = choiceButton('', mode === draft.mode, () => ((draft.mode = mode), changed()), 'card');
      card.append(make('span', 'icon', icon), make('strong', '', text(`mode.${mode}`)), make('span', 'small', text(`mode.${mode}.about`)));
      cards.append(card);
    }
    body.append(cards, make('p', 'small', text('mode.later')));
  }
  box.append(tabs, body);
  return box;
}
