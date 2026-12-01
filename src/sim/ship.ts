// How the ship flies, and the switches that make it feel like a real ship.
//
// Six degrees of freedom: pitch, yaw and roll turn the ship; the throttle lever and
// the strafe thrusters push it. Two ways to fly:
//
//   Flight Assist ON  — the computer fires thrusters so the ship goes where the nose
//                       points, at the lever's speed, and stops turning when you let go.
//   Flight Assist OFF — Newton only. Thrust changes velocity and nothing slows you
//                       down: turn around and you keep sliding the old way ("drift").
//
// Simple mode: power, engines, guns, scoop and gear take care of themselves, fuel never
// runs out, and the wings level themselves when you are not rolling. Simulator mode:
// the pilot works every switch, fuel burns, and heat and the landing gear matter.
//
// Thruster mode (the THRUSTERS switch) is for fine moves, like an astronaut: the main
// engine idles and the six directions — up, down, left, right, forward, back — each
// fire a short puff that nudges the ship, which then coasts.
//
// The star drive crosses the huge gaps between planets. It charges for a few seconds,
// then flies at a speed proportional to the distance to the nearest surface — fast in
// empty space, slowing down by itself as something gets close.

import {
  addScaledVector,
  applySpin,
  approach,
  clamp,
  dotProduct,
  normalize,
  quaternion,
  scaleVector,
  shipAxes,
  vector,
  vectorLength,
  type Quaternion,
  type Vector,
} from '../math';
import { SUN_RADIUS, type Hull } from '../content';
import type { Drive, GameEvent, SwitchId } from './events';

export type Mode = 'simple' | 'simulator';

/** One frame of pilot intent, filled by whichever device is in use (see input.ts). */
export interface Controls {
  /** -1..1. Positive pitch = nose up, positive yaw = nose right, positive roll = roll right. */
  pitch: number;
  yaw: number;
  roll: number;
  /** -1..1 sideways (positive = right), vertical (positive = up) and, in thruster mode, forward thrusters. */
  strafeSideways: number;
  strafeVertical: number;
  strafeForward: number;
  /** How far to move the throttle lever this frame (keys, mouse wheel, d-pad). */
  throttleChange: number;
  /** Absolute lever position while it is being dragged, otherwise null. */
  throttleTarget: number | null;
  boost: boolean;
  /** "All stop": thrusters fight every motion until the ship is still. */
  brake: boolean;
  fire: boolean;
  /** One-shot requests made this frame. */
  actions: Action[];
}

export type Action = SwitchId | 'drive' | 'dock' | 'next-target';

export function idleControls(): Controls {
  return {
    pitch: 0,
    yaw: 0,
    roll: 0,
    strafeSideways: 0,
    strafeVertical: 0,
    strafeForward: 0,
    throttleChange: 0,
    throttleTarget: null,
    boost: false,
    brake: false,
    fire: false,
    actions: [],
  };
}

export interface Ship {
  position: Vector;
  velocity: Vector;
  /** Turns body directions (+Z nose, +Y roof) into world directions. */
  orientation: Quaternion;
  /** Angular velocity about body X, Y and Z, in radians per second. */
  spin: Vector;
  /** Throttle lever, -0.5 (reverse) to 1 (full ahead). */
  throttle: number;
  /** Boost tank from 0 to 1; refills while not boosting. */
  boostTank: number;
  boosting: boolean;
  switches: Record<SwitchId, boolean>;
  drive: Drive;
  /** Seconds spent charging, or seconds of cooldown left. */
  driveTimer: number;
  /** Fraction of the tank, 0 to 1. */
  fuel: number;
  /** 0.25 when idle; above 1 the ship is overheating. */
  temperature: number;
  /** Seconds until the next thruster puff may fire. */
  puffCooldown: number;
  /** Boost was held last step: a refused boost explains itself once per press, not every frame. */
  boostHeld: boolean;
}

export function newShip(): Ship {
  return {
    position: vector(),
    velocity: vector(),
    orientation: quaternion(),
    spin: vector(),
    throttle: 0,
    boostTank: 1,
    boosting: false,
    switches: { power: true, engines: true, gear: false, lights: false, assist: true, guns: false, scoop: false, thrusters: false },
    drive: 'off',
    driveTimer: 0,
    fuel: 1,
    temperature: 0.25,
    puffCooldown: 0,
    boostHeld: false,
  };
}

/** Flight numbers derived from the hull and the engine upgrade level. */
export interface Performance {
  topSpeed: number;
  acceleration: number;
  pitchRate: number;
  yawRate: number;
  rollRate: number;
  tankSize: number;
}

export function performanceOf(hull: Hull, engineLevel: number): Performance {
  const engineBonus = 1 + 0.12 * engineLevel;
  return {
    topSpeed: hull.speed * engineBonus,
    acceleration: hull.acceleration * engineBonus,
    pitchRate: hull.agility * 0.9,
    yawRate: hull.agility * 0.6,
    rollRate: hull.agility * 1.8,
    tankSize: hull.tank,
  };
}

/** What the world tells the ship about its surroundings. */
export interface Surroundings {
  /** Distance to the nearest solid surface: planet, moon, sun or station. */
  clearance: number;
  /** Distance to the sun's centre — for heat and fuel scooping. */
  sunDistance: number;
  /** A station is close enough to stop the star drive from charging. */
  nearStation: boolean;
}

export const IDLE_TEMPERATURE = 0.25;
const BOOST_SPEED_FACTOR = 1.7;
/** Speed change of one thruster puff, for a Hopper (stronger engines puff harder). */
const PUFF_SPEED = 6;
/** Holding a direction repeats the puff this often. */
const PUFF_INTERVAL = 0.35;
const DRIVE_CHARGE_SECONDS: Record<Mode, number> = { simple: 2, simulator: 4 };
/** Inside this many sun radii the open scoop gathers fuel — and the hull heats up. */
const SCOOP_ZONE_RADII = 4;
/** Switches that Simple mode works for the pilot. */
const AUTOMATIC_IN_SIMPLE: SwitchId[] = ['power', 'engines', 'guns', 'scoop', 'gear'];

export const isRunning = (ship: Ship): boolean => ship.switches.power && ship.switches.engines;

/** Star-drive cruising speed for a given clearance: fast in the open, slow near things. */
export const driveSpeedLimit = (clearance: number): number => clamp(clearance * 0.8, 800, 40000);

/** Advances the ship by one fixed step. */
export function stepShip(
  ship: Ship,
  controls: Controls,
  performance: Performance,
  surroundings: Surroundings,
  mode: Mode,
  deltaSeconds: number,
  emit: (event: GameEvent) => void,
): void {
  const simulator = mode === 'simulator';
  if (!simulator) {
    ship.switches.power = ship.switches.engines = ship.switches.scoop = ship.switches.guns = true;
    ship.fuel = 1;
  }
  const running = isRunning(ship);
  if (!running && ship.drive !== 'off') dropOutOfDrive(ship, performance, emit, false);

  // ---- throttle lever -----------------------------------------------------------------
  if (controls.throttleTarget !== null) ship.throttle = controls.throttleTarget;
  ship.throttle = clamp(ship.throttle + controls.throttleChange, ship.drive === 'on' ? 0 : -0.5, 1);

  // ---- turning ------------------------------------------------------------------------
  const agility = ship.drive === 'on' ? 0.5 : 1;
  const wantedSpin = vector(
    -controls.pitch * performance.pitchRate * agility,
    -controls.yaw * performance.yawRate * agility,
    controls.roll * performance.rollRate * agility,
  );
  if (!simulator && ship.switches.assist && Math.abs(controls.roll) < 0.05) {
    // Wings-level helper: roll gently until the right wing sits on the horizon.
    const rightWingHeight = shipAxes(ship.orientation).right.y;
    wantedSpin.z += clamp(rightWingHeight * 2.5, -1, 1) * performance.rollRate * 0.5;
  }
  if (!running) {
    ship.spin = scaleVector(ship.spin, Math.exp(-0.2 * deltaSeconds)); // dead stick: the spin bleeds away
  } else if (ship.switches.assist || controls.brake) {
    const target = controls.brake ? vector() : wantedSpin;
    const rate = controls.brake && !ship.switches.assist ? 4 : 6;
    ship.spin = vector(
      approach(ship.spin.x, target.x, rate, deltaSeconds),
      approach(ship.spin.y, target.y, rate, deltaSeconds),
      approach(ship.spin.z, target.z, rate, deltaSeconds),
    );
  } else {
    // Assist off: the stick pushes angular acceleration. A little damping stops an
    // eight-year-old from spinning forever, but the ship clearly coasts.
    const coast = (spin: number, stick: number, limit: number): number => {
      const next = Math.abs(stick) > 0.05 ? spin + stick * limit * 2.5 * deltaSeconds : spin * Math.exp(-0.6 * deltaSeconds);
      return clamp(next, -limit * 1.3, limit * 1.3);
    };
    ship.spin = vector(
      coast(ship.spin.x, -controls.pitch, performance.pitchRate),
      coast(ship.spin.y, -controls.yaw, performance.yawRate),
      coast(ship.spin.z, controls.roll, performance.rollRate),
    );
  }
  ship.orientation = applySpin(ship.orientation, ship.spin, deltaSeconds);

  // ---- star drive timers ----------------------------------------------------------------
  if (ship.drive === 'charging') {
    ship.driveTimer += deltaSeconds;
    if (ship.driveTimer >= DRIVE_CHARGE_SECONDS[mode]) {
      ship.drive = 'on';
      emit({ type: 'drive', state: 'on' });
    }
  } else if (ship.drive === 'cooldown') {
    ship.driveTimer -= deltaSeconds;
    if (ship.driveTimer <= 0) ship.drive = 'off';
  }

  // ---- moving ---------------------------------------------------------------------------
  const axes = shipAxes(ship.orientation);
  let thrustUsed = 0;
  if (ship.switches.thrusters && ship.drive !== 'on') {
    thrustUsed = firePuffs(ship, controls, performance, running && !(simulator && ship.fuel <= 0), deltaSeconds, emit);
    if (controls.brake && running) {
      // All stop still works: thrusters fight the motion until the ship is still.
      const speed = vectorLength(ship.velocity);
      const slowed = Math.max(0, speed - performance.acceleration * 1.2 * deltaSeconds);
      ship.velocity = speed > 0 ? scaleVector(ship.velocity, slowed / speed) : ship.velocity;
      thrustUsed += 1;
    }
  } else if (ship.drive === 'on') {
    const targetSpeed = driveSpeedLimit(surroundings.clearance) * Math.max(0.2, ship.throttle);
    const speed = vectorLength(ship.velocity);
    const nextSpeed = approach(speed, targetSpeed, targetSpeed < speed ? 3 : 1.2, deltaSeconds);
    ship.velocity = scaleVector(axes.forward, nextSpeed);
    thrustUsed = 3.3; // the drive is thirsty: a full tank lasts a few minutes of it
  } else {
    updateBoost(ship, controls, running, deltaSeconds, emit);
    const enginePower = !running ? 0 : simulator && ship.fuel <= 0 ? 0.15 : 1; // empty tank: reserve thrusters only
    const boostThrust = ship.boosting ? 1.6 : 1;
    const gearDrag = simulator && ship.switches.gear ? 0.5 : 1;
    const speedLimit = performance.topSpeed * (ship.boosting ? BOOST_SPEED_FACTOR : 1) * gearDrag;
    const acceleration = performance.acceleration;

    if (ship.switches.assist || controls.brake) {
      // The flight computer picks a velocity and fires each thruster toward it, within limits.
      const wantedVelocity = controls.brake
        ? vector()
        : addScaledVector(
            addScaledVector(scaleVector(axes.forward, ship.throttle * speedLimit), axes.right, controls.strafeSideways * speedLimit * 0.4),
            axes.up,
            controls.strafeVertical * speedLimit * 0.4,
          );
      const missing = addScaledVector(wantedVelocity, ship.velocity, -1);
      const brakeBonus = controls.brake ? 1.5 : 1;
      const forwardMissing = dotProduct(missing, axes.forward);
      const forwardLimit = (forwardMissing > 0 ? acceleration * boostThrust : acceleration * 0.8 * brakeBonus) * enginePower * deltaSeconds;
      const sideLimit = acceleration * 0.6 * brakeBonus * enginePower * deltaSeconds;
      const forwardChange = clamp(forwardMissing, -forwardLimit, forwardLimit);
      const sidewaysChange = clamp(dotProduct(missing, axes.right), -sideLimit, sideLimit);
      const verticalChange = clamp(dotProduct(missing, axes.up), -sideLimit, sideLimit);
      ship.velocity = addScaledVector(
        addScaledVector(addScaledVector(ship.velocity, axes.forward, forwardChange), axes.right, sidewaysChange),
        axes.up,
        verticalChange,
      );
      thrustUsed = (Math.abs(forwardChange) + Math.abs(sidewaysChange) + Math.abs(verticalChange)) / Math.max(1e-6, acceleration * deltaSeconds);
    } else {
      // Newton: the lever sets thrust, not speed.
      const mainThrust = ship.throttle * (ship.throttle > 0 ? acceleration * boostThrust : acceleration * 0.8);
      const push = addScaledVector(
        addScaledVector(scaleVector(axes.forward, mainThrust), axes.right, controls.strafeSideways * acceleration * 0.6),
        axes.up,
        controls.strafeVertical * acceleration * 0.6,
      );
      ship.velocity = addScaledVector(ship.velocity, push, enginePower * deltaSeconds);
      thrustUsed = (Math.abs(ship.throttle) + Math.abs(controls.strafeSideways) + Math.abs(controls.strafeVertical)) * enginePower;
      const speed = vectorLength(ship.velocity);
      if (speed > speedLimit) ship.velocity = scaleVector(ship.velocity, approach(speed, speedLimit, 1.5, deltaSeconds) / speed);
    }
  }
  ship.position = addScaledVector(ship.position, ship.velocity, deltaSeconds);

  // ---- fuel and heat --------------------------------------------------------------------
  if (simulator) ship.fuel = clamp(ship.fuel - (0.0012 / performance.tankSize) * thrustUsed * deltaSeconds, 0, 1);
  const sunHeat = 0.25 * ((2.5 * SUN_RADIUS) / Math.max(surroundings.sunDistance, SUN_RADIUS)) ** 2;
  const driveHeat = ship.drive === 'charging' ? 0.06 : ship.drive === 'on' ? 0.02 : 0;
  const heating = sunHeat + driveHeat + (ship.boosting ? 0.12 : 0);
  const cooling = (ship.temperature - IDLE_TEMPERATURE) * 0.15;
  ship.temperature = Math.max(0, ship.temperature + (heating - cooling) * deltaSeconds);
  const scooping = simulator && running && ship.switches.scoop && ship.drive !== 'on';
  if (scooping && surroundings.sunDistance < SCOOP_ZONE_RADII * SUN_RADIUS) {
    const closeness = (SCOOP_ZONE_RADII * SUN_RADIUS) / surroundings.sunDistance;
    ship.fuel = clamp(ship.fuel + 0.06 * closeness ** 2 * deltaSeconds, 0, 1);
  }
}

/**
 * Thruster mode: every held direction fires a puff now and then. Returns how much
 * thrust was used, for the fuel gauge.
 */
function firePuffs(ship: Ship, controls: Controls, performance: Performance, canPuff: boolean, deltaSeconds: number, emit: (event: GameEvent) => void): number {
  ship.puffCooldown = Math.max(0, ship.puffCooldown - deltaSeconds);
  const wanted = vector(controls.strafeSideways, controls.strafeVertical, controls.strafeForward);
  if (!canPuff || vectorLength(wanted) < 0.3) {
    ship.puffCooldown = Math.min(ship.puffCooldown, 0.05); // a fresh press puffs at once
    return 0;
  }
  if (ship.puffCooldown > 0) return 0;
  ship.puffCooldown = PUFF_INTERVAL;
  const axes = shipAxes(ship.orientation);
  const along = normalize(
    addScaledVector(addScaledVector(scaleVector(axes.right, wanted.x), axes.up, wanted.y), axes.forward, wanted.z),
  );
  ship.velocity = addScaledVector(ship.velocity, along, PUFF_SPEED * (performance.acceleration / 45));
  emit({ type: 'puff', direction: along });
  return 1.5 / deltaSeconds; // one puff costs about a second and a half of main engine
}

/** Boost tank: drains while held, and must refill to half before boost works again. A refused press says why. */
function updateBoost(ship: Ship, controls: Controls, running: boolean, deltaSeconds: number, emit: (event: GameEvent) => void): void {
  if (ship.boosting && (!controls.boost || ship.boostTank <= 0 || !running)) {
    ship.boosting = false;
  } else if (!ship.boosting && controls.boost) {
    const blocker = !running ? 'power' : ship.temperature >= 1 ? 'heat' : ship.boostTank < 0.5 ? 'boost' : null;
    if (blocker === null) {
      ship.boosting = true;
      emit({ type: 'boost' });
    } else if (!ship.boostHeld) emit({ type: 'blocked', why: blocker });
  }
  ship.boostHeld = controls.boost;
  ship.boostTank = clamp(ship.boostTank + (ship.boosting ? -0.35 : 0.18) * deltaSeconds, 0, 1);
}

/** Why the star drive cannot start right now, or null when it can. */
function driveBlocker(ship: Ship, surroundings: Surroundings, mode: Mode) {
  const simulator = mode === 'simulator';
  if (!isRunning(ship)) return 'power' as const;
  if (ship.drive === 'cooldown') return 'cooldown' as const;
  if (surroundings.nearStation) return 'station' as const;
  if (ship.temperature > 1) return 'heat' as const;
  if (simulator && ship.fuel <= 0.01) return 'fuel' as const;
  if (simulator && ship.switches.guns) return 'guns' as const;
  if (simulator && ship.switches.gear) return 'gear' as const;
  return null;
}

/** The star drive button: start charging, cancel a charge, or drop out of the drive. */
export function pressDriveButton(ship: Ship, performance: Performance, surroundings: Surroundings, mode: Mode, emit: (event: GameEvent) => void): void {
  if (ship.drive === 'on' || ship.drive === 'charging') return dropOutOfDrive(ship, performance, emit, false);
  const blocker = driveBlocker(ship, surroundings, mode);
  if (blocker) return emit({ type: 'blocked', why: blocker });
  if (mode === 'simple') ship.switches.gear = false;
  ship.switches.thrusters = false; // the star drive needs the main engine
  ship.drive = 'charging';
  ship.driveTimer = 0;
  emit({ type: 'drive', state: 'charging' });
}

/** Falls out of the star drive (or cancels a charge) at a normal-space speed. */
export function dropOutOfDrive(ship: Ship, performance: Performance, emit: (event: GameEvent) => void, emergency: boolean): void {
  if (ship.drive !== 'on' && ship.drive !== 'charging') return;
  const wasOn = ship.drive === 'on';
  ship.drive = wasOn ? 'cooldown' : 'off';
  ship.driveTimer = wasOn ? 3 : 0;
  const speed = Math.min(vectorLength(ship.velocity), performance.topSpeed * 0.8);
  ship.velocity = scaleVector(shipAxes(ship.orientation).forward, speed);
  ship.throttle = Math.min(ship.throttle, 0.6);
  emit({ type: 'drive', state: 'off', emergency });
}

/** Flips a cockpit switch, if the rules allow it. */
export function flipSwitch(ship: Ship, id: SwitchId, mode: Mode, emit: (event: GameEvent) => void): void {
  if (mode === 'simple' && AUTOMATIC_IN_SIMPLE.includes(id)) return emit({ type: 'blocked', why: 'simple' });
  if (ship.drive === 'on' && (id === 'gear' || id === 'guns')) return emit({ type: 'blocked', why: 'drive' });
  if (id === 'engines' && !ship.switches.power) return emit({ type: 'blocked', why: 'power' });
  const on = !ship.switches[id];
  ship.switches[id] = on;
  if (id === 'power' && !on) ship.switches.engines = false; // no power, no engines
  emit({ type: 'switch', id, on });
}
