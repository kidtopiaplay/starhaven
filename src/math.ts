// Small vector and quaternion helpers for the simulation.
//
// Plain objects ({x, y, z} and {x, y, z, w}) instead of Three.js types, so the
// simulation stays pure and testable in Node. Every function returns a new object:
// the game has only a handful of moving things, so readability wins over avoiding
// allocations.
//
// Ship body frame, used everywhere: +Z is the nose, +Y is the canopy roof, and the
// right wing points along -X. A quaternion turns body directions into world directions.

export interface Vector {
  x: number;
  y: number;
  z: number;
}

export interface Quaternion {
  x: number;
  y: number;
  z: number;
  w: number;
}

export const vector = (x = 0, y = 0, z = 0): Vector => ({ x, y, z });
export const addVectors = (first: Vector, second: Vector): Vector =>
  vector(first.x + second.x, first.y + second.y, first.z + second.z);
export const subtractVectors = (first: Vector, second: Vector): Vector =>
  vector(first.x - second.x, first.y - second.y, first.z - second.z);
export const scaleVector = (value: Vector, factor: number): Vector =>
  vector(value.x * factor, value.y * factor, value.z * factor);
/** base + direction × amount */
export const addScaledVector = (base: Vector, direction: Vector, amount: number): Vector =>
  vector(base.x + direction.x * amount, base.y + direction.y * amount, base.z + direction.z * amount);
export const dotProduct = (first: Vector, second: Vector): number =>
  first.x * second.x + first.y * second.y + first.z * second.z;
export const crossProduct = (first: Vector, second: Vector): Vector =>
  vector(first.y * second.z - first.z * second.y, first.z * second.x - first.x * second.z, first.x * second.y - first.y * second.x);
export const vectorLength = (value: Vector): number => Math.hypot(value.x, value.y, value.z);
export const distanceBetween = (first: Vector, second: Vector): number =>
  Math.hypot(first.x - second.x, first.y - second.y, first.z - second.z);

/** Same direction, length 1. A zero vector becomes "straight ahead" rather than NaN. */
export function normalize(value: Vector): Vector {
  const length = vectorLength(value);
  return length > 1e-9 ? scaleVector(value, 1 / length) : vector(0, 0, 1);
}

export const clamp = (value: number, lowest: number, highest: number): number =>
  value < lowest ? lowest : value > highest ? highest : value;

/** Moves `current` toward `target` smoothly, the same way at any frame rate (`rate` per second). */
export const approach = (current: number, target: number, rate: number, deltaSeconds: number): number =>
  target + (current - target) * Math.exp(-rate * deltaSeconds);

// ---- quaternions -----------------------------------------------------------------

export const quaternion = (x = 0, y = 0, z = 0, w = 1): Quaternion => ({ x, y, z, w });

export function multiplyQuaternions(first: Quaternion, second: Quaternion): Quaternion {
  return quaternion(
    first.w * second.x + first.x * second.w + first.y * second.z - first.z * second.y,
    first.w * second.y - first.x * second.z + first.y * second.w + first.z * second.x,
    first.w * second.z + first.x * second.y - first.y * second.x + first.z * second.w,
    first.w * second.w - first.x * second.x - first.y * second.y - first.z * second.z,
  );
}

export function normalizeQuaternion(value: Quaternion): Quaternion {
  const length = Math.hypot(value.x, value.y, value.z, value.w) || 1;
  return quaternion(value.x / length, value.y / length, value.z / length, value.w / length);
}

export function quaternionFromAxisAngle(axis: Vector, angle: number): Quaternion {
  const sine = Math.sin(angle / 2);
  return quaternion(axis.x * sine, axis.y * sine, axis.z * sine, Math.cos(angle / 2));
}

/** Rotates a vector by a quaternion. */
export function rotateVector(rotation: Quaternion, value: Vector): Vector {
  // twice = 2 · (rotation.xyz × value);  result = value + w · twice + rotation.xyz × twice
  const twiceX = 2 * (rotation.y * value.z - rotation.z * value.y);
  const twiceY = 2 * (rotation.z * value.x - rotation.x * value.z);
  const twiceZ = 2 * (rotation.x * value.y - rotation.y * value.x);
  return vector(
    value.x + rotation.w * twiceX + (rotation.y * twiceZ - rotation.z * twiceY),
    value.y + rotation.w * twiceY + (rotation.z * twiceX - rotation.x * twiceZ),
    value.z + rotation.w * twiceZ + (rotation.x * twiceY - rotation.y * twiceX),
  );
}

/** Turns an orientation by a body-frame angular velocity (rad/s about body X, Y, Z). */
export function applySpin(orientation: Quaternion, spin: Vector, deltaSeconds: number): Quaternion {
  const rate = vectorLength(spin);
  if (rate < 1e-9) return orientation;
  const turn = quaternionFromAxisAngle(scaleVector(spin, 1 / rate), rate * deltaSeconds);
  return normalizeQuaternion(multiplyQuaternions(orientation, turn));
}

/** The orientation whose nose points along `forward`, with the roof as close to `up` as possible. */
export function lookRotation(forward: Vector, up: Vector = vector(0, 1, 0)): Quaternion {
  const noseAxis = normalize(forward);
  let sideAxis = crossProduct(up, noseAxis);
  if (vectorLength(sideAxis) < 1e-6) sideAxis = crossProduct(vector(1, 0, 0), noseAxis);
  sideAxis = normalize(sideAxis);
  const roofAxis = crossProduct(noseAxis, sideAxis);
  // The three axes are the columns of a rotation matrix; convert it to a quaternion.
  const trace = sideAxis.x + roofAxis.y + noseAxis.z;
  if (trace > 0) {
    const size = Math.sqrt(trace + 1) * 2;
    return normalizeQuaternion(
      quaternion((roofAxis.z - noseAxis.y) / size, (noseAxis.x - sideAxis.z) / size, (sideAxis.y - roofAxis.x) / size, size / 4),
    );
  }
  if (sideAxis.x > roofAxis.y && sideAxis.x > noseAxis.z) {
    const size = Math.sqrt(1 + sideAxis.x - roofAxis.y - noseAxis.z) * 2;
    return normalizeQuaternion(
      quaternion(size / 4, (roofAxis.x + sideAxis.y) / size, (noseAxis.x + sideAxis.z) / size, (roofAxis.z - noseAxis.y) / size),
    );
  }
  if (roofAxis.y > noseAxis.z) {
    const size = Math.sqrt(1 + roofAxis.y - sideAxis.x - noseAxis.z) * 2;
    return normalizeQuaternion(
      quaternion((roofAxis.x + sideAxis.y) / size, size / 4, (noseAxis.y + roofAxis.z) / size, (noseAxis.x - sideAxis.z) / size),
    );
  }
  const size = Math.sqrt(1 + noseAxis.z - sideAxis.x - roofAxis.y) * 2;
  return normalizeQuaternion(
    quaternion((noseAxis.x + sideAxis.z) / size, (noseAxis.y + roofAxis.z) / size, size / 4, (sideAxis.y - roofAxis.x) / size),
  );
}

/** World-space directions of the nose, the roof and the right wing. */
export function shipAxes(orientation: Quaternion): { forward: Vector; up: Vector; right: Vector } {
  return {
    forward: rotateVector(orientation, vector(0, 0, 1)),
    up: rotateVector(orientation, vector(0, 1, 0)),
    right: rotateVector(orientation, vector(-1, 0, 0)),
  };
}

/** Deterministic random numbers in [0, 1) (mulberry32): same seed, same universe, same tests. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable 32-bit number from a string (FNV-1a) — seeds per-station and per-planet randomness. */
export function hashString(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return hash >>> 0;
}
