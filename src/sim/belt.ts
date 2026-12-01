// The asteroid belt's rocks, generated on demand.
//
// Space is cut into cubes ("cells"). Each cell's rocks come from a random generator
// seeded by the cell's coordinates, so the same place always holds the same rocks —
// with nothing stored and nothing saved. The simulation asks for the rocks next to the
// ship (to bump into them); the renderer asks for a wider neighbourhood (to draw them).

import { BELT } from '../content';
import { seededRandom, vector, type Vector } from '../math';

export interface Asteroid {
  position: Vector;
  radius: number;
  /** Lets the renderer give every rock its own lumpy shape and spin. */
  seed: number;
}

export const BELT_CELL_SIZE = 2500;

/** True when `position` is inside the belt (plus a margin of `margin` units). */
export function isInBelt(position: Vector, margin = 0): boolean {
  const distanceFromSun = Math.hypot(position.x, position.z);
  return (
    distanceFromSun > BELT.innerRadius - margin &&
    distanceFromSun < BELT.outerRadius + margin &&
    Math.abs(position.y) < BELT.thickness + margin
  );
}

/** Every rock in the cells within `reach` cells of `position`. */
export function asteroidsNear(position: Vector, reach = 1): Asteroid[] {
  if (!isInBelt(position, BELT_CELL_SIZE * (reach + 1))) return [];
  const rocks: Asteroid[] = [];
  const cellX = Math.floor(position.x / BELT_CELL_SIZE);
  const cellY = Math.floor(position.y / BELT_CELL_SIZE);
  const cellZ = Math.floor(position.z / BELT_CELL_SIZE);
  for (let x = cellX - reach; x <= cellX + reach; x++) {
    for (let y = cellY - reach; y <= cellY + reach; y++) {
      for (let z = cellZ - reach; z <= cellZ + reach; z++) {
        const seed = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
        const random = seededRandom(seed);
        const count = Math.floor(random() * 5);
        for (let rock = 0; rock < count; rock++) {
          const rockPosition = vector((x + random()) * BELT_CELL_SIZE, (y + random()) * BELT_CELL_SIZE, (z + random()) * BELT_CELL_SIZE);
          const radius = 25 + random() ** 3 * 180;
          if (isInBelt(rockPosition)) rocks.push({ position: rockPosition, radius, seed: seed + rock });
        }
      }
    }
  }
  return rocks;
}
