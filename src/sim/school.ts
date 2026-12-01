// Pilot school: nineteen short lessons, flown in the real game, that teach every control.
//
// Each lesson is an instruction (`school.<id>.do` in text.ts, whose {holes} name controls:
// the HUD fills "{power}" with "O", "tap it" or "🕹️R + A" for the device in use) and a
// test that says when it is done. Most tests read the world; the rest read `seen` — what
// the pilot has done since the lesson began, gathered by main.ts from the game's events
// and the controls ("boost", "roll", "assist-off", "drive-on", "look", "view"…). A
// lesson can always be skipped: school teaches, it never blocks.
//
// The last lesson is docking at Starhaven Station; docking there graduates the pilot,
// and the license screen opens.

import { HOME_STATION, findBody } from '../content';
import { dotProduct, normalize, shipAxes, subtractVectors } from '../math';
import { isRunning } from './ship';
import type { World } from './world';

export interface Lesson {
  /** Its title and instruction are the `school.<id>` and `school.<id>.do` texts. */
  id: string;
  /** Runs once when the lesson starts. */
  begin?: (world: World) => void;
  done: (world: World, seen: Set<string>) => boolean;
}

/** The nose points within `degrees` of a planet or moon. */
function facing(world: World, bodyId: string, degrees: number): boolean {
  const toBody = normalize(subtractVectors(findBody(bodyId).position, world.ship.position));
  return dotProduct(toBody, shipAxes(world.ship.orientation).forward) > Math.cos((degrees * Math.PI) / 180);
}

const PRACTICE_TARGETS = 3;

export const LESSONS: Lesson[] = [
  { id: 'power', done: (world) => world.ship.switches.power },
  { id: 'engines', done: (world) => isRunning(world.ship) },
  { id: 'look', done: (_, seen) => seen.has('look') },
  { id: 'throttle', done: (world) => world.ship.throttle > 0.4 && world.speed > 30 },
  { id: 'steer', begin: (world) => world.setTarget('starhaven'), done: (world) => facing(world, 'starhaven', 12) },
  { id: 'roll', done: (_, seen) => seen.has('roll') },
  { id: 'boost', done: (_, seen) => seen.has('boost') },
  { id: 'brake', done: (world, seen) => seen.has('brake') && world.speed < 3 },
  { id: 'assist', done: (world, seen) => seen.has('assist-off') && world.ship.switches.assist },
  { id: 'thrusters', done: (world, seen) => seen.has('puff') && !world.ship.switches.thrusters },
  { id: 'view', done: (_, seen) => seen.has('view') },
  { id: 'guns', begin: (world) => world.addTrainingTargets(PRACTICE_TARGETS), done: (world) => !world.drones.some((drone) => drone.kind === 'target') },
  { id: 'scoop', done: (world, seen) => seen.has('pickup') && world.canisters.length === 0 },
  { id: 'map', done: (world) => world.target === 'pip' },
  { id: 'drive', done: (world, seen) => seen.has('drive-on') && world.ship.drive !== 'on' && world.inArrivalZone() },
  { id: 'scan', done: (_, seen) => seen.has('scanned') },
  { id: 'return', done: (world, seen) => world.target === HOME_STATION && seen.has('drive-on') && world.ship.drive !== 'on' && world.inArrivalZone() },
  { id: 'gear', done: (world) => world.ship.switches.gear },
  { id: 'dock', done: (world) => world.dockedAt !== null },
];

/** The lesson the pilot is on, or null outside school. */
export function currentLesson(world: World): Lesson | null {
  return world.pilot.lesson === null ? null : (LESSONS[world.pilot.lesson] ?? null);
}

/**
 * Moves to the next lesson (after passing or skipping one) and starts it. Returns true
 * when that was the last lesson — the caller then hands out the license.
 */
export function nextLesson(world: World): boolean {
  if (world.pilot.lesson === null) return false;
  world.pilot.lesson++;
  const lesson = currentLesson(world);
  if (!lesson) return true;
  lesson.begin?.(world);
  return false;
}
