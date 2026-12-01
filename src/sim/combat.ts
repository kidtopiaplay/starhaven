// Lasers, drones and their bolts.
//
// The kid-safety rule of combat lives here: a drone's eye glows for a full "wind-up"
// before every single shot, so a watchful pilot can always see it coming. Drones are
// machines (lost mining drones), never people, and never more than six at once.
// Pilot school's practice targets are drones too: they float still and never shoot.

import {
  addScaledVector,
  crossProduct,
  distanceBetween,
  dotProduct,
  normalize,
  scaleVector,
  subtractVectors,
  vector,
  vectorLength,
  type Vector,
} from '../math';
import type { GameEvent } from './events';

export type DroneKind = 'lost' | 'wild' | 'target';

export interface Drone {
  id: number;
  kind: DroneKind;
  /** Which pocket in content.ts it came from (the director keeps each pocket topped up). */
  pocket: number;
  position: Vector;
  velocity: Vector;
  health: number;
  /** Seconds until the next wind-up starts. */
  cooldown: number;
  /** Seconds into the current wind-up; 0 when not winding up. The renderer glows the eye with it. */
  windup: number;
  /** +1 or -1: which way it circles the player. */
  circleDirection: number;
}

export interface Bolt {
  position: Vector;
  velocity: Vector;
  secondsLeft: number;
  friendly: boolean;
  damage: number;
}

export const MAX_DRONES = 6;
export const DRONE_STATS: Record<DroneKind, { health: number; damage: number; cooldown: number; windup: number; speed: number; circleRadius: number }> = {
  lost: { health: 30, damage: 6, cooldown: 2.5, windup: 0.9, speed: 50, circleRadius: 260 },
  wild: { health: 60, damage: 10, cooldown: 1.8, windup: 0.7, speed: 65, circleRadius: 300 },
  target: { health: 16, damage: 0, cooldown: Infinity, windup: 1, speed: 0, circleRadius: 1 },
};
export const PLAYER_BOLT_SPEED = 900;
const DRONE_BOLT_SPEED = 380;
const DRONE_HIT_RADIUS = 22;
const PLAYER_HIT_RADIUS = 12;
/** Drones only shoot when this close. */
const DRONE_FIRING_RANGE = 1200;

/** Where to aim so a bolt at `boltSpeed` meets a target moving at `targetVelocity` (the HUD's lead pip). */
export function leadPoint(from: Vector, targetPosition: Vector, targetVelocity: Vector, boltSpeed: number): Vector {
  const travelTime = distanceBetween(from, targetPosition) / boltSpeed;
  return addScaledVector(targetPosition, targetVelocity, travelTime);
}

/**
 * Fires one pair of bolts from the wing tips. With aim assist (0..1), bolts bend toward
 * the lead point of the nearest drone inside a 20° cone ahead.
 */
export function fireLasers(
  position: Vector,
  forward: Vector,
  right: Vector,
  drones: Drone[],
  aimAssist: number,
  damage: number,
  bolts: Bolt[],
  emit: (event: GameEvent) => void,
): void {
  let direction = forward;
  const target = droneInCone(position, forward, drones, 20, 1500);
  if (target && aimAssist > 0) {
    const toLead = normalize(subtractVectors(leadPoint(position, target.position, target.velocity, PLAYER_BOLT_SPEED), position));
    direction = normalize(addScaledVector(scaleVector(forward, 1 - aimAssist), toLead, aimAssist));
  }
  for (const side of [-4, 4]) {
    const muzzle = addScaledVector(position, right, side);
    bolts.push({ position: muzzle, velocity: scaleVector(direction, PLAYER_BOLT_SPEED), secondsLeft: 1.6, friendly: true, damage });
  }
  emit({ type: 'shot', position, friendly: true });
}

/** The nearest drone within `coneDegrees` of `forward` and `range` units. */
export function droneInCone(position: Vector, forward: Vector, drones: Drone[], coneDegrees: number, range: number): Drone | null {
  const minimumCosine = Math.cos((coneDegrees * Math.PI) / 180);
  let best: Drone | null = null;
  let bestDistance = range;
  for (const drone of drones) {
    const offset = subtractVectors(drone.position, position);
    const distance = vectorLength(offset);
    if (distance < bestDistance && dotProduct(offset, forward) / distance > minimumCosine) {
      best = drone;
      bestDistance = distance;
    }
  }
  return best;
}

/** Drones circle the player and run their cooldown → wind-up → shot cycle. */
export function stepDrones(drones: Drone[], playerPosition: Vector, playerVelocity: Vector, bolts: Bolt[], deltaSeconds: number, emit: (event: GameEvent) => void): void {
  for (const drone of drones) {
    const stats = DRONE_STATS[drone.kind];
    const toPlayer = subtractVectors(playerPosition, drone.position);
    const distance = vectorLength(toPlayer);
    const towardPlayer = scaleVector(toPlayer, 1 / Math.max(distance, 1));
    // Far away: fly in. Close: circle around, holding the circle's radius.
    const around = normalize(crossProduct(towardPlayer, vector(0, 1, 0)));
    const radiusError = (distance - stats.circleRadius) / stats.circleRadius;
    const wanted =
      distance > stats.circleRadius * 2
        ? scaleVector(towardPlayer, stats.speed * 2)
        : addScaledVector(scaleVector(around, stats.speed * drone.circleDirection), towardPlayer, stats.speed * radiusError);
    const wantedVelocity = addScaledVector(wanted, playerVelocity, distance < stats.circleRadius * 2 ? 1 : 0);
    const blend = 1 - Math.exp(-2 * deltaSeconds);
    drone.velocity = addScaledVector(drone.velocity, subtractVectors(wantedVelocity, drone.velocity), blend);
    drone.position = addScaledVector(drone.position, drone.velocity, deltaSeconds);

    // The telegraphed firing cycle. Wind-up only starts in range, and always finishes before the shot.
    if (drone.windup > 0) {
      drone.windup += deltaSeconds;
      if (drone.windup >= stats.windup) {
        const aim = normalize(subtractVectors(leadPoint(drone.position, playerPosition, playerVelocity, DRONE_BOLT_SPEED), drone.position));
        bolts.push({ position: drone.position, velocity: scaleVector(aim, DRONE_BOLT_SPEED), secondsLeft: 3.5, friendly: false, damage: stats.damage });
        emit({ type: 'shot', position: drone.position, friendly: false });
        drone.windup = 0;
        drone.cooldown = stats.cooldown;
      }
    } else {
      drone.cooldown -= deltaSeconds;
      if (drone.cooldown <= 0 && distance < DRONE_FIRING_RANGE) drone.windup = 0.0001;
    }
  }
}

/**
 * Moves bolts and resolves hits. Friendly bolts damage drones; drone bolts call
 * `hitPlayer`. Destroyed drones are removed and reported through `droneDestroyed`.
 */
export function stepBolts(
  bolts: Bolt[],
  drones: Drone[],
  playerPosition: Vector,
  deltaSeconds: number,
  hitPlayer: (damage: number, from: Vector) => void,
  droneDestroyed: (drone: Drone) => void,
): void {
  for (let index = bolts.length - 1; index >= 0; index--) {
    const bolt = bolts[index]!;
    bolt.position = addScaledVector(bolt.position, bolt.velocity, deltaSeconds);
    bolt.secondsLeft -= deltaSeconds;
    let spent = bolt.secondsLeft <= 0;
    if (!spent && bolt.friendly) {
      const victim = drones.find((drone) => distanceBetween(drone.position, bolt.position) < DRONE_HIT_RADIUS);
      if (victim) {
        spent = true;
        victim.health -= bolt.damage;
        if (victim.health <= 0) {
          drones.splice(drones.indexOf(victim), 1);
          droneDestroyed(victim);
        }
      }
    } else if (!spent && distanceBetween(playerPosition, bolt.position) < PLAYER_HIT_RADIUS) {
      spent = true;
      hitPlayer(bolt.damage, bolt.position);
    }
    if (spent) bolts.splice(index, 1);
  }
}
