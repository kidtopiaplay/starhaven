// Everything authored about the Starhaven system lives in this one file: the sun,
// planets, moons and asteroid belt; the ten stations; trade goods; ships; upgrades;
// where the drones gather; and the parts a pilot builds a name from.
//
// Scale: a Hopper is about 14 units long, but the solar system is squeezed so a whole
// trip fits in a kid's 8-minute session. Planets do not move along their orbits — a
// fixed map is easier to learn, and the map still draws every orbit.
//
// Display names are NOT here: each id has a `name.<id>` key in text.ts (English + Spanish).

import { addVectors, hashString, vector, type Vector } from './math';

// ---- the sun, planets and moons --------------------------------------------------

export type BodyKind = 'star' | 'planet' | 'moon';

export interface Body {
  id: string;
  kind: BodyKind;
  radius: number;
  position: Vector;
  /** Two colours the procedural surface texture is painted from. */
  colors: [number, number];
  /** Surface style for the texture painter. */
  look: 'sun' | 'rock' | 'lava' | 'ocean' | 'gas' | 'ice';
  /** Gas giants with a ring system. */
  rings?: boolean;
  /** Credits paid for this body's scan data at any station. */
  scanValue: number;
}

/** A point on a (static) orbit: distance from the sun, angle in degrees, height above the plane. */
function orbitPosition(distance: number, angleDegrees: number, height = 0): Vector {
  const angle = (angleDegrees * Math.PI) / 180;
  return vector(Math.cos(angle) * distance, height, Math.sin(angle) * distance);
}

export const SUN_RADIUS = 6000;

const PLANETS: Body[] = [
  { id: 'hearth', kind: 'star', radius: SUN_RADIUS, position: vector(), colors: [0xfff4c2, 0xffb347], look: 'sun', scanValue: 400 },
  { id: 'emberdeep', kind: 'planet', radius: 900, position: orbitPosition(22000, 30, 600), colors: [0x3a1a10, 0xff6a2a], look: 'lava', scanValue: 220 },
  { id: 'verdance', kind: 'planet', radius: 1300, position: orbitPosition(36000, 150, -900), colors: [0x1d5c8c, 0x5fbf62], look: 'ocean', scanValue: 200 },
  { id: 'starhaven', kind: 'planet', radius: 1500, position: orbitPosition(50000, 260, 400), colors: [0x1b4f9c, 0x5fae5a], look: 'ocean', scanValue: 150 },
  { id: 'foundry', kind: 'planet', radius: 1000, position: orbitPosition(64000, 10, -1200), colors: [0x5c2a22, 0xd9825b], look: 'rock', scanValue: 220 },
  { id: 'aurora', kind: 'planet', radius: 4200, position: orbitPosition(115000, 200, 2000), colors: [0x5b3a9c, 0xd8b4fe], look: 'gas', rings: true, scanValue: 320 },
  { id: 'lattice', kind: 'planet', radius: 3400, position: orbitPosition(145000, 320, -2500), colors: [0x9c6a1b, 0xfde68a], look: 'gas', scanValue: 300 },
  { id: 'frostmere', kind: 'planet', radius: 2600, position: orbitPosition(175000, 90, 1500), colors: [0x9fdcf0, 0x3f7fb8], look: 'ice', scanValue: 380 },
  { id: 'hush', kind: 'planet', radius: 600, position: orbitPosition(205000, 230, 9000), colors: [0x2a2a38, 0x6b6b80], look: 'rock', scanValue: 500 },
];

function moon(id: string, parentId: string, offset: Vector, radius: number, colors: [number, number], scanValue: number): Body {
  const parent = PLANETS.find((planet) => planet.id === parentId)!;
  return { id, kind: 'moon', radius, position: addVectors(parent.position, offset), colors, look: 'rock', scanValue };
}

export const BODIES: Body[] = [
  ...PLANETS,
  moon('pip', 'starhaven', vector(4200, 700, 2600), 380, [0x8c8c96, 0xd6d6de], 120),
  moon('cinder', 'emberdeep', vector(-2400, -300, 1900), 260, [0x2b2420, 0x7a5a48], 140),
  moon('glint', 'aurora', vector(9000, 1500, -6000), 650, [0x7d8bb8, 0xe0e7ff], 180),
  moon('wisp', 'lattice', vector(-7000, -800, 5200), 520, [0xb39a74, 0xf5e6c8], 180),
];

export function findBody(id: string): Body {
  const found = BODIES.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`unknown body ${id}`);
  return found;
}

/** The asteroid belt between Foundry and Aurora: a flat ring of rocks. */
export const BELT = { innerRadius: 80000, outerRadius: 92000, thickness: 2500 };

// ---- stations ------------------------------------------------------------------------

export type GoodId = 'water' | 'food' | 'ore' | 'energy' | 'medicine' | 'tech';
export type StationLook = 'ring' | 'spire' | 'drill' | 'crystal' | 'depot';

export interface Station {
  id: string;
  /** The body it orbits, or 'belt'. Used by the map. */
  near: string;
  position: Vector;
  look: StationLook;
  /** Trim colour — each station is recognisable by colour as well as shape. */
  color: number;
  /** Cheap here (made locally). */
  makes: GoodId[];
  /** Dear here (in demand). */
  needs: GoodId[];
  /** Salvage sells for this multiple here. */
  salvageBonus?: number;
}

/**
 * A point beside a body: on its sunward side (so stations are lit), turned by
 * `angleDegrees` around the body, `altitude` units above the surface.
 */
function besideBody(bodyId: string, angleDegrees: number, altitude: number, height = 0): Vector {
  const target = findBody(bodyId);
  const angle = Math.atan2(-target.position.z, -target.position.x) + (angleDegrees * Math.PI) / 180;
  const distance = target.radius + altitude;
  return vector(target.position.x + Math.cos(angle) * distance, target.position.y + height, target.position.z + Math.sin(angle) * distance);
}

export const STATIONS: Station[] = [
  { id: 'starhaven-station', near: 'starhaven', position: besideBody('starhaven', 25, 1400, 200), look: 'ring', color: 0x8ad9ff, makes: ['energy'], needs: ['food', 'water'] },
  { id: 'forge-foundry', near: 'emberdeep', position: besideBody('emberdeep', -20, 1300), look: 'drill', color: 0xffb35c, makes: ['ore'], needs: ['energy', 'food', 'water'] },
  { id: 'cinder-post', near: 'cinder', position: besideBody('cinder', 40, 700, 150), look: 'depot', color: 0xff8f6b, makes: [], needs: ['medicine'], salvageBonus: 1.25 },
  { id: 'greenmoor-ring', near: 'verdance', position: besideBody('verdance', 30, 1500), look: 'ring', color: 0x9dff9d, makes: ['food'], needs: ['ore', 'energy'] },
  { id: 'bloom-spire', near: 'verdance', position: besideBody('verdance', -50, 1600, -300), look: 'spire', color: 0xc6ff8a, makes: ['medicine'], needs: ['tech'] },
  { id: 'the-foundry', near: 'foundry', position: besideBody('foundry', 0, 1400), look: 'drill', color: 0xff9db4, makes: ['tech'], needs: ['ore', 'energy'] },
  { id: 'driftshore-depot', near: 'belt', position: orbitPosition(86000, 300, 300), look: 'depot', color: 0xbae6fd, makes: ['water'], needs: ['food', 'medicine'], salvageBonus: 1.5 },
  { id: 'aurora-circle', near: 'aurora', position: besideBody('aurora', 20, 3000, 600), look: 'crystal', color: 0xc9a8ff, makes: ['tech'], needs: ['food', 'ore'] },
  { id: 'prism-lab', near: 'glint', position: besideBody('glint', -30, 900), look: 'crystal', color: 0xf0abfc, makes: ['medicine', 'tech'], needs: ['water'] },
  { id: 'the-crown-light', near: 'lattice', position: besideBody('lattice', 15, 2600, -400), look: 'spire', color: 0xfde047, makes: ['energy'], needs: ['food', 'water', 'medicine'] },
];

export const HOME_STATION = 'starhaven-station';

export function findStation(id: string): Station {
  const found = STATIONS.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`unknown station ${id}`);
  return found;
}

// ---- trade ----------------------------------------------------------------------------

export const GOODS: { id: GoodId; price: number; icon: string }[] = [
  { id: 'water', price: 40, icon: '💧' },
  { id: 'food', price: 50, icon: '🌽' },
  { id: 'ore', price: 60, icon: '🪨' },
  { id: 'energy', price: 55, icon: '🔋' },
  { id: 'medicine', price: 90, icon: '💊' },
  { id: 'tech', price: 120, icon: '⚙️' },
];

/** Credits per salvage canister before a station's bonus. */
export const SALVAGE_PRICE = 30;

/**
 * The price of a good at a station. Made here: cheap. Needed here: dear. Prices drift
 * slowly with time (minutes, not seconds), so yesterday's best route may pay a little
 * less today. There is no stock simulation — the map itself is the economy.
 */
export function priceAt(stationId: string, good: GoodId, clockSeconds: number): number {
  const place = findStation(stationId);
  const basePrice = GOODS.find((entry) => entry.id === good)!.price;
  const factor = place.makes.includes(good) ? 0.6 : place.needs.includes(good) ? 1.55 : 1;
  const phase = hashString(stationId + good) % 10;
  const drift = 1 + 0.12 * Math.sin(clockSeconds / 240 + phase);
  return Math.round(basePrice * factor * drift);
}

// ---- ships and upgrades ------------------------------------------------------------

export type HullId = 'hopper' | 'spark' | 'mule' | 'dart' | 'anvil' | 'atlas';

export interface Hull {
  id: HullId;
  price: number;
  /** Top speed in normal space, units per second (boost goes 1.7× higher). */
  speed: number;
  /** Main-engine acceleration, units per second². */
  acceleration: number;
  /** Turn agility, roughly radians per second of pitch. */
  agility: number;
  shield: number;
  hull: number;
  /** Damage per laser bolt. */
  gun: number;
  /** Cargo crates. */
  hold: number;
  /** Fuel tank size relative to the Hopper's (a bigger tank burns a smaller fraction). */
  tank: number;
  /** Chase-view model proportions and default colour. */
  model: { length: number; wingspan: number };
}

export const HULLS: Hull[] = [
  { id: 'hopper', price: 0, speed: 120, acceleration: 45, agility: 1.0, shield: 60, hull: 100, gun: 8, hold: 8, tank: 1.0, model: { length: 14, wingspan: 9 } },
  { id: 'spark', price: 900, speed: 135, acceleration: 52, agility: 1.2, shield: 50, hull: 80, gun: 7, hold: 6, tank: 0.9, model: { length: 12, wingspan: 8 } },
  { id: 'mule', price: 900, speed: 105, acceleration: 40, agility: 0.85, shield: 70, hull: 120, gun: 8, hold: 12, tank: 1.2, model: { length: 16, wingspan: 11 } },
  { id: 'dart', price: 2500, speed: 150, acceleration: 60, agility: 1.35, shield: 45, hull: 70, gun: 7, hold: 6, tank: 0.9, model: { length: 16, wingspan: 7 } },
  { id: 'anvil', price: 4000, speed: 105, acceleration: 38, agility: 0.85, shield: 110, hull: 160, gun: 12, hold: 10, tank: 1.1, model: { length: 17, wingspan: 12 } },
  { id: 'atlas', price: 6500, speed: 95, acceleration: 32, agility: 0.7, shield: 80, hull: 140, gun: 9, hold: 18, tank: 1.4, model: { length: 22, wingspan: 13 } },
];

/** A new pilot picks one of these for free when the license is signed. */
export const STARTER_HULLS: HullId[] = ['hopper', 'spark', 'mule'];

export function findHull(id: string): Hull {
  return HULLS.find((candidate) => candidate.id === id) ?? HULLS[0]!;
}

export type UpgradeId = 'engine' | 'shields' | 'lasers' | 'hold';
export const UPGRADES: UpgradeId[] = ['engine', 'shields', 'lasers', 'hold'];
/** Price of upgrade levels 1..4 on any track. */
export const UPGRADE_PRICES = [300, 700, 1400, 2600];

/** Ship paints and trims (wing tips, fin, engine rings). Saves store the index, so only ever append. */
export const PAINTS = [0x9aa7c8, 0xd96a6a, 0x6ac3d9, 0xd9b46a, 0x8f7ad9, 0x74c78a, 0xf0f0f4, 0x3a3f4c, 0xff9a3c, 0xff7ac8];
export const TRIMS = [0x1d2230, 0xffd24a, 0x7fe8ff, 0xff5a4a, 0x6dff9a, 0xffffff, 0xb07cff];

// ---- pilot names -----------------------------------------------------------------------

/**
 * A pilot's name is built from these two lists, never typed: no keyboard on a phone, and
 * no way for a kid to put a real name or anything unkind on the license. The words read
 * the same in every language. Saves store the finished name, so the lists may change.
 */
export const FIRST_NAMES = ['Nova', 'Orion', 'Luna', 'Kai', 'Vega', 'Zara', 'Rio', 'Juno', 'Pax', 'Iris', 'Leo', 'Mira', 'Taro', 'Skye', 'Nico', 'Lyra', 'Bo', 'Ada', 'Rex', 'Sol', 'Indi', 'Max', 'Tess', 'Ziggy'];
export const CALLSIGNS = ['Starling', 'Comet', 'Quasar', 'Rocket', 'Nebula', 'Falcon', 'Meteor', 'Pulsar', 'Zephyr', 'Photon', 'Cosmo', 'Orbit', 'Sparks', 'Blaze', 'Halley', 'Kepler', 'Aurora', 'Galaxy', 'Jetstream', 'Moonbeam', 'Stardust', 'Voyager', 'Nimbus', 'Atlas'];

// ---- where the drones are ------------------------------------------------------------

/**
 * Drone pockets. "Lost" drones (orange) are confused mining machines; "wild" ones (red)
 * are tougher. The inner planets stay safe on purpose, so a new pilot can learn in peace.
 */
/** `near` is the body or station a bounty mission points the pilot at. */
export const DRONE_POCKETS: { center: Vector; radius: number; kind: 'lost' | 'wild'; most: number; near: string }[] = [
  { center: besideBody('foundry', 40, 3500), radius: 4000, kind: 'lost', most: 3, near: 'foundry' },
  { center: orbitPosition(86000, 290, 0), radius: 6000, kind: 'wild', most: 3, near: 'driftshore-depot' },
  { center: besideBody('hush', 0, 2500), radius: 4000, kind: 'wild', most: 4, near: 'hush' },
  { center: besideBody('emberdeep', 120, 2500), radius: 3000, kind: 'lost', most: 2, near: 'emberdeep' },
];
