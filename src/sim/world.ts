// The whole game state and its rules: one class the rest of the game drives.
//
//   main.ts calls world.step(controls, seconds) sixty times a second and hands the
//   returned events to the renderer, HUD and audio. The station screens call the
//   trading and mission methods while docked. Nothing in here touches the screen,
//   so every rule can be tested in Node (world.test.ts).
//
// The two modes differ only where losses and chores are concerned:
//   Simple     — switches work themselves, crashes only scratch the shields, docking is
//                one button anywhere near a station, a wrecked ship is towed home for
//                free and only the cargo is lost.
//   Simulator  — crashes and heat hurt the hull, docking needs the gear down and a slow
//                approach, repairs and fuel cost credits, and a wrecked ship costs a
//                rebuy fee (or falls back to the free Hopper) plus cargo and scan data.
//
// Pilot school (`pilot.lesson` not null) flies by Simulator rules, but gently: bumps
// and heat never touch the hull, the tank stays full and no wild drones turn up. The
// lessons themselves live in school.ts.

import {
  BODIES,
  DRONE_POCKETS,
  GOODS,
  HOME_STATION,
  HULLS,
  SALVAGE_PRICE,
  STATIONS,
  UPGRADE_PRICES,
  findBody,
  findHull,
  findStation,
  priceAt,
  type GoodId,
  type HullId,
  type UpgradeId,
} from '../content';
import {
  addScaledVector,
  distanceBetween,
  dotProduct,
  hashString,
  lookRotation,
  normalize,
  scaleVector,
  seededRandom,
  shipAxes,
  subtractVectors,
  vector,
  vectorLength,
  type Vector,
} from '../math';
import { asteroidsNear } from './belt';
import { DRONE_STATS, MAX_DRONES, fireLasers, stepBolts, stepDrones, type Bolt, type Drone } from './combat';
import type { GameEvent, Reason } from './events';
import {
  IDLE_TEMPERATURE,
  dropOutOfDrive,
  flipSwitch,
  isRunning,
  newShip,
  performanceOf,
  pressDriveButton,
  stepShip,
  type Controls,
  type Mode,
  type Performance,
  type Ship,
  type Surroundings,
} from './ship';

/** How the pilot looks on the license: an index into each of the portrait's option lists. */
export interface PilotLook {
  skin: number;
  hair: number;
  hairColor: number;
  suit: number;
  extra: number;
}

export interface License {
  /** Built from FIRST_NAMES and CALLSIGNS in content.ts, never typed. */
  name: string;
  look: PilotLook;
  /** Printed on the card, like "SH-4821-KQ". */
  number: string;
}

export interface Pilot {
  credits: number;
  hull: HullId;
  upgrades: Record<UpgradeId, number>;
  paint: number;
  /** Trim colour index: wing tips, tail fin, engine rings. */
  trim: number;
  /** Null until pilot school (or skipping it) ends with a signed license. */
  license: License | null;
  /** The pilot-school lesson in progress, or null when not in school. */
  lesson: number | null;
  /** Stations docked at, stamped on the back of the license. */
  visited: string[];
  cargo: Partial<Record<GoodId, number>>;
  /** Salvage canisters picked up from wrecked drones. They do not use cargo space. */
  salvage: number;
  /** Bodies scanned but not yet sold to a station. */
  scanData: string[];
  /** Every body ever scanned — each pays only once. */
  scanned: string[];
  missionsDone: number;
}

export type MissionKind = 'courier' | 'salvage' | 'bounty' | 'survey';

export interface Mission {
  kind: MissionKind;
  /** Station that offered it. */
  home: string;
  /** Station where it pays out (the destination, for a courier). */
  payAt: string;
  /** What to fly to: a body to scan, or where drones gather. */
  target?: string;
  needed: number;
  progress: number;
  reward: number;
}

export interface Canister {
  id: number;
  position: Vector;
  /** The pilot already heard "open the scoop" about this one. */
  hinted?: boolean;
}

/** Everything a save needs. Drones, bolts and canisters are left out: they come back on their own. */
export interface WorldSave {
  version: 1;
  mode: Mode;
  clock: number;
  ship: Ship;
  pilot: Pilot;
  shields: number;
  hullIntegrity: number;
  dockedAt: string | null;
  lastStation: string;
  target: string | null;
  mission: Mission | null;
}

/** Close enough to a station to ask for docking. */
export const DOCK_RANGE = 600;
/** Simulator mode: dock only slower than this, with the gear down. */
export const DOCK_SPEED = 40;
/** Too close to a station for the star drive. */
const STATION_LOCK_RANGE = 1500;
const STATION_SIZE = 160;
/** A docked ship waits this far from the station's centre (the menus show it there). */
const PARKED_DISTANCE = 300;
/** Seconds of steady pointing to scan a body. */
const SCAN_SECONDS = 5;
/** The open scoop pulls salvage in from this far, and swallows it this close. */
export const SCOOP_PULL_RANGE = 250;
const SCOOP_SWALLOW_RANGE = 35;

export class World {
  mode: Mode;
  clock = 0;
  ship: Ship = newShip();
  pilot: Pilot = newPilot();
  /** Fractions 0..1 of the hull's shield and hull points. */
  shields = 1;
  hullIntegrity = 1;
  dockedAt: string | null = HOME_STATION;
  /** Where a wrecked Simulator ship is rebuilt. */
  lastStation = HOME_STATION;
  /** Navigation target: a station or body id. */
  target: string | null = null;
  scanProgress = 0;
  mission: Mission | null = null;
  drones: Drone[] = [];
  bolts: Bolt[] = [];
  canisters: Canister[] = [];

  private nextId = 1;
  private fireTimer = 0;
  /** Fire was held last step: refused fire explains itself once per press. */
  private fireHeld = false;
  private secondsSinceHit = 99;
  private spawnTimer = 0;
  private activeWarnings = new Set<string>();

  constructor(mode: Mode) {
    this.mode = mode;
    this.parkAt(HOME_STATION, PARKED_DISTANCE);
    this.parkColdIfSimulator();
  }

  // ---- reading -------------------------------------------------------------------------

  get performance(): Performance {
    return performanceOf(findHull(this.pilot.hull), this.pilot.upgrades.engine);
  }

  get hullStats() {
    return findHull(this.pilot.hull);
  }

  get shieldCapacity(): number {
    return this.hullStats.shield * (1 + 0.25 * this.pilot.upgrades.shields);
  }

  get holdSize(): number {
    return this.hullStats.hold + 2 * this.pilot.upgrades.hold;
  }

  get holdUsed(): number {
    return Object.values(this.pilot.cargo).reduce((sum, count) => sum + (count ?? 0), 0);
  }

  get training(): boolean {
    return this.pilot.lesson !== null;
  }

  get speed(): number {
    return vectorLength(this.ship.velocity);
  }

  /** Position of any station or body by id. */
  positionOf(id: string): Vector {
    return STATIONS.find((station) => station.id === id)?.position ?? findBody(id).position;
  }

  nearestStation(): { id: string; distance: number } {
    let best = { id: HOME_STATION, distance: Infinity };
    for (const station of STATIONS) {
      const distance = distanceBetween(station.position, this.ship.position);
      if (distance < best.distance) best = { id: station.id, distance };
    }
    return best;
  }

  canDockHere(): boolean {
    return this.dockedAt === null && this.nearestStation().distance < DOCK_RANGE;
  }

  /** Inside the navigation target's arrival zone: dropping out of the drive lands you close by. */
  inArrivalZone(): boolean {
    if (!this.target) return false;
    const distance = distanceBetween(this.positionOf(this.target), this.ship.position);
    const isStation = STATIONS.some((station) => station.id === this.target);
    const radius = isStation ? 0 : findBody(this.target).radius;
    return distance - radius < (isStation ? 6000 : radius * 1.5 + 4000);
  }

  surroundings(): Surroundings {
    let clearance = Infinity;
    for (const each of BODIES) clearance = Math.min(clearance, distanceBetween(each.position, this.ship.position) - each.radius);
    const station = this.nearestStation();
    clearance = Math.min(clearance, station.distance - STATION_SIZE);
    return { clearance, sunDistance: vectorLength(this.ship.position), nearStation: station.distance < STATION_LOCK_RANGE };
  }

  // ---- the frame -------------------------------------------------------------------

  /** Advances the game by one fixed step and returns what happened. */
  step(controls: Controls, deltaSeconds: number): GameEvent[] {
    const events: GameEvent[] = [];
    const emit = (event: GameEvent) => events.push(event);
    this.clock += deltaSeconds;
    if (this.dockedAt) {
      if (controls.actions.includes('dock')) this.undock(emit);
      return events;
    }

    for (const action of controls.actions) {
      if (action === 'drive') pressDriveButton(this.ship, this.performance, this.surroundings(), this.mode, emit);
      else if (action === 'dock') this.requestDock(emit);
      else if (action === 'next-target') this.cycleTarget();
      else flipSwitch(this.ship, action, this.mode, emit);
    }
    if (this.dockedAt) return events;

    const driveBefore = this.ship.drive;
    stepShip(this.ship, controls, this.performance, this.surroundings(), this.mode, deltaSeconds, emit);
    if (this.training) this.ship.fuel = 1;
    this.updateDrive(driveBefore, emit);
    if (this.mode === 'simple') {
      this.ship.switches.gear = this.nearestStation().distance < DOCK_RANGE && this.speed < 60;
    }
    this.resolveCollisions(emit);
    this.updateCombat(controls, deltaSeconds, emit);
    this.updateScan(deltaSeconds, emit);
    this.updateHeatAndWarnings(deltaSeconds, emit);
    if (this.hullIntegrity <= 0) this.wreck(emit);
    return events;
  }

  // ---- star drive arrivals -----------------------------------------------------------

  private updateDrive(driveBefore: Ship['drive'], emit: (event: GameEvent) => void): void {
    if (this.ship.drive === 'on') {
      if (this.surroundings().clearance < 300) {
        // Too close to something at drive speed: the drive cuts out hard.
        dropOutOfDrive(this.ship, this.performance, emit, true);
        if (this.mode === 'simulator' && !this.training) {
          this.damage(this.hullStats.hull * 0.15 + this.shields * this.shieldCapacity, this.ship.position, emit);
          this.ship.temperature += 0.3;
        }
      } else if (this.mode === 'simple' && this.inArrivalZone()) {
        dropOutOfDrive(this.ship, this.performance, emit, false);
      }
    }
    if (driveBefore === 'on' && this.ship.drive !== 'on' && this.inArrivalZone()) this.arriveAtTarget();
  }

  /** Dropping out inside the arrival zone puts the ship a short hop from the target, facing it. */
  private arriveAtTarget(): void {
    if (!this.target) return;
    const targetPosition = this.positionOf(this.target);
    const isStation = STATIONS.some((station) => station.id === this.target);
    const standOff = isStation ? 1800 : findBody(this.target).radius + 3000;
    const outward = normalize(subtractVectors(this.ship.position, targetPosition));
    this.ship.position = addScaledVector(targetPosition, outward, standOff);
    const inward = scaleVector(outward, -1);
    this.ship.orientation = lookRotation(inward, shipAxes(this.ship.orientation).up);
    this.ship.velocity = scaleVector(inward, 60);
    this.ship.spin = vector();
  }

  // ---- navigation and scanning ----------------------------------------------------

  /** Cycles the target through every station and body, nearest first. */
  cycleTarget(): void {
    const ids = [...STATIONS.map((station) => station.id), ...BODIES.map((each) => each.id)];
    ids.sort((first, second) => distanceBetween(this.positionOf(first), this.ship.position) - distanceBetween(this.positionOf(second), this.ship.position));
    const index = this.target ? ids.indexOf(this.target) : -1;
    this.setTarget(ids[(index + 1) % ids.length]!);
  }

  setTarget(id: string | null): void {
    if (id !== this.target) this.scanProgress = 0;
    this.target = id;
  }

  /** Scanning: keep a targeted planet, moon or sun in front of the nose, close enough, for a few seconds. */
  private updateScan(deltaSeconds: number, emit: (event: GameEvent) => void): void {
    const scannable = this.target && BODIES.some((each) => each.id === this.target) && !this.pilot.scanned.includes(this.target);
    if (!scannable || !this.target) return;
    const target = findBody(this.target);
    const offset = subtractVectors(target.position, this.ship.position);
    const distance = vectorLength(offset);
    const facing = dotProduct(offset, shipAxes(this.ship.orientation).forward) / distance > Math.cos((25 * Math.PI) / 180);
    const closeEnough = distance - target.radius < target.radius * 2 + 3000;
    if (!facing || !closeEnough || !isRunning(this.ship)) return;
    this.scanProgress += deltaSeconds / SCAN_SECONDS;
    if (this.scanProgress < 1) return;
    this.pilot.scanned.push(target.id);
    this.pilot.scanData.push(target.id);
    emit({ type: 'scanned', body: target.id });
    if (this.mission?.kind === 'survey' && this.mission.target === target.id) this.advanceMission(1, emit);
  }

  // ---- collisions ---------------------------------------------------------------------

  /** Bounces the ship off planets, moons, the sun, stations and asteroids. */
  private resolveCollisions(emit: (event: GameEvent) => void): void {
    const solids: { center: Vector; radius: number; isSun?: boolean }[] = [
      ...BODIES.map((each) => ({ center: each.position, radius: each.radius, isSun: each.kind === 'star' })),
      ...STATIONS.map((station) => ({ center: station.position, radius: STATION_SIZE })),
      ...asteroidsNear(this.ship.position).map((rock) => ({ center: rock.position, radius: rock.radius })),
    ];
    for (const solid of solids) {
      const offset = subtractVectors(this.ship.position, solid.center);
      const distance = vectorLength(offset);
      const skin = solid.radius + 12;
      if (distance >= skin) continue;
      const outward = scaleVector(offset, 1 / Math.max(distance, 1e-6));
      this.ship.position = addScaledVector(solid.center, outward, skin);
      const impact = -dotProduct(this.ship.velocity, outward);
      if (impact <= 0) continue;
      this.ship.velocity = addScaledVector(this.ship.velocity, outward, impact * 1.3);
      if (this.ship.drive !== 'off') dropOutOfDrive(this.ship, this.performance, emit, true);
      if (impact < 10) continue;
      emit({ type: 'bump', speed: impact });
      const gentle = this.mode === 'simple' || this.training;
      const points = gentle ? Math.min(impact * 0.2, this.shields * this.shieldCapacity) : impact * (solid.isSun ? 3 : 0.6);
      this.damage(points, solid.center, emit);
    }
  }

  // ---- combat ---------------------------------------------------------------------------

  /** Shields soak damage first, then the hull. */
  private damage(points: number, from: Vector, emit: (event: GameEvent) => void): void {
    if (points <= 0) return;
    this.secondsSinceHit = 0;
    const direction = normalize(subtractVectors(from, this.ship.position));
    const shieldPoints = this.shields * this.shieldCapacity;
    if (shieldPoints >= points) {
      this.shields -= points / this.shieldCapacity;
      emit({ type: 'hit', shield: true, direction });
      return;
    }
    this.shields = 0;
    this.hullIntegrity = Math.max(0, this.hullIntegrity - (points - shieldPoints) / this.hullStats.hull);
    emit({ type: 'hit', shield: false, direction });
  }

  /** Why the lasers cannot fire right now, or null when they can. */
  gunsBlocker(): Reason | null {
    const ship = this.ship;
    if (!isRunning(ship)) return 'power';
    if (ship.drive === 'cooldown') return 'cooldown';
    if (ship.drive !== 'off') return 'drive';
    if (!ship.switches.guns) return 'gunsStowed';
    return ship.temperature >= 1 ? 'heat' : null;
  }

  private updateCombat(controls: Controls, deltaSeconds: number, emit: (event: GameEvent) => void): void {
    const ship = this.ship;
    const axes = shipAxes(ship.orientation);
    const gunsBlocker = this.gunsBlocker();
    if (controls.fire && !this.fireHeld && gunsBlocker) emit({ type: 'blocked', why: gunsBlocker });
    this.fireHeld = controls.fire;
    const gunsReady = gunsBlocker === null;
    const shotsPerSecond = 3 * (1 + 0.1 * this.pilot.upgrades.lasers);
    this.fireTimer = controls.fire && gunsReady ? this.fireTimer + deltaSeconds : 1 / shotsPerSecond;
    while (controls.fire && gunsReady && this.fireTimer >= 1 / shotsPerSecond) {
      this.fireTimer -= 1 / shotsPerSecond;
      const aimAssist = this.mode === 'simple' ? 0.85 : 0.35;
      const damage = this.hullStats.gun * (1 + 0.2 * this.pilot.upgrades.lasers);
      fireLasers(ship.position, axes.forward, axes.right, this.drones, aimAssist, damage, this.bolts, emit);
      ship.temperature += 0.012;
    }

    stepDrones(this.drones, ship.position, ship.velocity, this.bolts, deltaSeconds, emit);
    stepBolts(
      this.bolts,
      this.drones,
      ship.position,
      deltaSeconds,
      (points, from) => this.damage(points, from, emit),
      (drone) => {
        emit({ type: 'boom', position: drone.position, size: drone.kind === 'wild' ? 1.6 : 1 });
        this.canisters.push({ id: this.nextId++, position: drone.position });
        this.pilot.credits += 15;
        if (this.mission?.kind === 'bounty') this.advanceMission(1, emit);
      },
    );

    // Shields come back after three quiet seconds.
    this.secondsSinceHit += deltaSeconds;
    if (this.secondsSinceHit > 3) this.shields = Math.min(1, this.shields + 0.1 * deltaSeconds);

    // Salvage: the open scoop pulls nearby canisters in (always faster than the ship, so
    // they catch up) and swallows them. Flying through one with the scoop shut says why.
    for (const canister of [...this.canisters]) {
      const toShip = subtractVectors(ship.position, canister.position);
      const distance = vectorLength(toShip);
      if (!ship.switches.scoop) {
        if (distance < SCOOP_SWALLOW_RANGE * 2 && !canister.hinted) {
          canister.hinted = true;
          emit({ type: 'blocked', why: 'scoop' });
        }
        continue;
      }
      if (distance > SCOOP_PULL_RANGE) continue;
      if (distance > SCOOP_SWALLOW_RANGE) {
        canister.position = addScaledVector(canister.position, toShip, Math.min(1, ((this.speed + 150) * deltaSeconds) / distance));
        continue;
      }
      this.canisters.splice(this.canisters.indexOf(canister), 1);
      this.pilot.salvage++;
      emit({ type: 'pickup' });
      if (this.mission?.kind === 'salvage') this.advanceMission(1, emit);
    }
    if (this.canisters.length > 30) this.canisters.shift();
    this.directDrones(deltaSeconds);
  }

  /** Keeps each drone pocket near the player topped up, and forgets drones left far behind. */
  private directDrones(deltaSeconds: number): void {
    this.drones = this.drones.filter((drone) => distanceBetween(drone.position, this.ship.position) < 10000);
    if (this.training) return;
    this.spawnTimer -= deltaSeconds;
    if (this.spawnTimer > 0 || this.drones.length >= MAX_DRONES || this.ship.drive === 'on') return;
    this.spawnTimer = 2.5;
    DRONE_POCKETS.forEach((pocket, index) => {
      const playerDistance = distanceBetween(pocket.center, this.ship.position);
      const fromPocket = this.drones.filter((drone) => drone.pocket === index).length;
      if (playerDistance > pocket.radius || fromPocket >= pocket.most || this.drones.length >= MAX_DRONES) return;
      // Appear on the far side of the pocket, never on top of the pilot.
      const away = normalize(subtractVectors(pocket.center, this.ship.position));
      const kind = pocket.kind;
      this.drones.push({
        id: this.nextId++,
        kind,
        pocket: index,
        position: addScaledVector(this.ship.position, away, 1800),
        velocity: vector(),
        health: DRONE_STATS[kind].health,
        cooldown: DRONE_STATS[kind].cooldown,
        windup: 0,
        circleDirection: this.nextId % 2 ? 1 : -1,
      });
    });
  }

  // ---- heat and warnings ----------------------------------------------------------------

  private updateHeatAndWarnings(deltaSeconds: number, emit: (event: GameEvent) => void): void {
    const overheat = this.ship.temperature - 1;
    if (overheat > 0 && this.mode === 'simulator' && !this.training) {
      this.hullIntegrity = Math.max(0, this.hullIntegrity - overheat * 0.4 * deltaSeconds);
    }
    const warn = (what: 'heat' | 'fuel' | 'hull', active: boolean) => {
      if (active && !this.activeWarnings.has(what)) emit({ type: 'warn', what });
      if (active) this.activeWarnings.add(what);
      else this.activeWarnings.delete(what);
    };
    warn('heat', this.ship.temperature > 0.9);
    warn('fuel', this.mode === 'simulator' && this.ship.fuel < 0.15);
    warn('hull', this.hullIntegrity < 0.3);
  }

  // ---- docking ------------------------------------------------------------------------------

  /** Why docking is refused right now, or null when it is allowed. */
  dockBlocker(): Reason | null {
    if (this.nearestStation().distance > DOCK_RANGE) return 'range';
    if (this.mode === 'simulator' && this.speed > DOCK_SPEED) return 'speed';
    if (this.mode === 'simulator' && !this.ship.switches.gear) return 'gear';
    return null;
  }

  requestDock(emit: (event: GameEvent) => void): void {
    const blocker = this.dockBlocker();
    if (blocker) return emit({ type: 'blocked', why: blocker });
    this.dockAt(this.nearestStation().id, emit);
  }

  private dockAt(stationId: string, emit: (event: GameEvent) => void): void {
    this.dockedAt = this.lastStation = stationId;
    if (!this.pilot.visited.includes(stationId)) this.pilot.visited.push(stationId);
    this.parkAt(stationId, PARKED_DISTANCE);
    this.ship.drive = 'off';
    this.ship.boosting = false;
    this.shields = 1;
    this.drones = [];
    this.bolts = [];
    if (this.mode === 'simple') {
      this.hullIntegrity = 1;
      this.ship.temperature = IDLE_TEMPERATURE;
    }
    if (this.target === stationId) this.target = null;
    emit({ type: 'docked', station: stationId });
    if (this.mission && this.mission.payAt === stationId && this.mission.progress >= this.mission.needed) {
      this.pilot.credits += this.mission.reward;
      this.pilot.missionsDone++;
      emit({ type: 'mission', state: 'done', reward: this.mission.reward, delivery: this.mission.kind === 'courier' });
      this.mission = null;
    }
  }

  /** Leaves the station, pointing away from the planet it orbits. */
  undock(emit: (event: GameEvent) => void): void {
    if (!this.dockedAt) return;
    if (!isRunning(this.ship)) return emit({ type: 'blocked', why: 'power' });
    this.parkAt(this.dockedAt, DOCK_RANGE + 100); // just outside docking range
    this.ship.throttle = 0;
    this.dockedAt = null;
    emit({ type: 'undocked' });
  }

  /** Puts the ship still beside a station, nose away from the planet it orbits. */
  private parkAt(stationId: string, distance: number): void {
    const station = findStation(stationId);
    const planet = station.near === 'belt' ? vector() : findBody(station.near).position;
    const outward = normalize(subtractVectors(station.position, planet));
    this.ship.position = addScaledVector(station.position, outward, distance);
    this.ship.orientation = lookRotation(outward);
    this.ship.velocity = vector();
    this.ship.spin = vector();
  }

  // ---- pilot school and the license ----------------------------------------------------

  /** Pilot school starts with a cold Simulator ship floating outside the home station, nose to open space. */
  startSchool(): void {
    this.mode = 'simulator';
    this.pilot.lesson = 0;
    this.parkAt(HOME_STATION, DOCK_RANGE + 400);
    this.dockedAt = null;
    this.ship.switches = { ...newShip().switches, power: false, engines: false };
    this.ship.throttle = 0;
    this.ship.drive = 'off';
    this.target = null;
    this.mission = null;
    this.drones = [];
    this.canisters = [];
  }

  /** Leaves school (graduated or skipped), docked at home with the practice targets cleared away. */
  finishSchool(): void {
    this.pilot.lesson = null;
    this.drones = [];
    this.canisters = [];
    this.target = null;
    if (!this.dockedAt) this.dockAt(HOME_STATION, () => {});
  }

  /** Signs the license: the pilot's name and look, how they want to fly, and their free starter ship. */
  issueLicense(license: License, mode: Mode, starter: HullId): void {
    this.pilot.license = license;
    this.pilot.hull = starter;
    this.hullIntegrity = 1;
    this.mode = mode;
    this.parkColdIfSimulator();
  }

  /**
   * Pilot school: practice targets floating in a row ahead of the ship. They never shoot.
   * The middle one sits right on the nose, so the first shot hits; the others need aiming.
   */
  addTrainingTargets(count: number): void {
    const axes = shipAxes(this.ship.orientation);
    for (let index = 0; index < count; index++) {
      const across = index - (count - 1) / 2;
      const ahead = addScaledVector(this.ship.position, axes.forward, 450);
      const position = addScaledVector(addScaledVector(ahead, axes.right, across * 90), axes.up, Math.abs(across) * 30);
      this.drones.push({ id: this.nextId++, kind: 'target', pocket: -1, position, velocity: vector(), health: DRONE_STATS.target.health, cooldown: Infinity, windup: 0, circleDirection: 1 });
    }
  }

  /** Simulator pilots start a docked ship cold: power and engines off, gear down. */
  parkColdIfSimulator(): void {
    if (this.mode !== 'simulator' || !this.dockedAt) return;
    this.ship.switches.power = false;
    this.ship.switches.engines = false;
    this.ship.switches.gear = true;
  }

  setMode(mode: Mode): void {
    this.mode = mode;
  }

  // ---- trading and services (docked only) -----------------------------------------------

  price(good: GoodId): number {
    return this.dockedAt ? priceAt(this.dockedAt, good, this.clock) : 0;
  }

  buy(good: GoodId): boolean {
    const price = this.price(good);
    if (!this.dockedAt || price > this.pilot.credits || this.holdUsed >= this.holdSize) return false;
    this.pilot.credits -= price;
    this.pilot.cargo[good] = (this.pilot.cargo[good] ?? 0) + 1;
    return true;
  }

  sell(good: GoodId): boolean {
    if (!this.dockedAt || !this.pilot.cargo[good]) return false;
    this.pilot.credits += this.price(good);
    this.pilot.cargo[good]!--;
    return true;
  }

  salvageValue(): number {
    if (!this.dockedAt) return 0;
    return Math.round(this.pilot.salvage * SALVAGE_PRICE * (findStation(this.dockedAt).salvageBonus ?? 1));
  }

  sellSalvage(): void {
    this.pilot.credits += this.salvageValue();
    this.pilot.salvage = 0;
  }

  scanDataValue(): number {
    return this.pilot.scanData.reduce((sum, id) => sum + findBody(id).scanValue, 0);
  }

  sellScanData(): void {
    if (!this.dockedAt) return;
    this.pilot.credits += this.scanDataValue();
    this.pilot.scanData = [];
  }

  upgradePrice(id: UpgradeId): number | null {
    return UPGRADE_PRICES[this.pilot.upgrades[id]] ?? null;
  }

  buyUpgrade(id: UpgradeId): boolean {
    const price = this.upgradePrice(id);
    if (!this.dockedAt || price === null || price > this.pilot.credits) return false;
    this.pilot.credits -= price;
    this.pilot.upgrades[id]++;
    return true;
  }

  /** A new hull replaces the old one (no trade-in); upgrades move across. */
  buyHull(id: HullId): boolean {
    const hull = findHull(id);
    if (!this.dockedAt || id === this.pilot.hull || hull.price > this.pilot.credits) return false;
    this.pilot.credits -= hull.price;
    this.pilot.hull = id;
    this.hullIntegrity = 1;
    return true;
  }

  refuelPrice(): number {
    return Math.ceil((1 - this.ship.fuel) * 80 * this.hullStats.tank);
  }

  repairPrice(): number {
    return Math.ceil((1 - this.hullIntegrity) * this.hullStats.hull * 2);
  }

  /** Fills the tank, or as much of it as the pilot can afford. */
  refuel(): void {
    const affordable = Math.min(this.refuelPrice(), this.pilot.credits);
    if (!this.dockedAt || affordable <= 0) return;
    this.ship.fuel = Math.min(1, this.ship.fuel + affordable / (80 * this.hullStats.tank));
    this.pilot.credits -= affordable;
  }

  repair(): void {
    const affordable = Math.min(this.repairPrice(), this.pilot.credits);
    if (!this.dockedAt || affordable <= 0) return;
    this.hullIntegrity = Math.min(1, this.hullIntegrity + affordable / (this.hullStats.hull * 2));
    this.pilot.credits -= affordable;
  }

  // ---- missions ---------------------------------------------------------------------------

  /** Three jobs at a station. They change after each finished mission, never on a timer. */
  offersAt(stationId: string): Mission[] {
    const random = seededRandom(hashString(stationId) + this.pilot.missionsDone * 7919);
    const kinds: MissionKind[] = ['courier', 'salvage', 'bounty', 'survey'];
    kinds.splice(Math.floor(random() * kinds.length), 1);
    return kinds.map((kind) => {
      const base = { kind, home: stationId, payAt: stationId, progress: 0 };
      if (kind === 'courier') {
        const others = STATIONS.filter((station) => station.id !== stationId);
        const destination = others[Math.floor(random() * others.length)]!;
        const distance = distanceBetween(destination.position, findStation(stationId).position);
        return { ...base, payAt: destination.id, needed: 0, reward: Math.round(120 + distance / 350) };
      }
      if (kind === 'salvage') {
        const needed = 4 + Math.floor(random() * 5);
        return { ...base, target: DRONE_POCKETS[Math.floor(random() * DRONE_POCKETS.length)]!.near, needed, reward: 40 * needed + 60 };
      }
      if (kind === 'bounty') {
        const needed = 3 + Math.floor(random() * 3);
        return { ...base, target: DRONE_POCKETS[Math.floor(random() * DRONE_POCKETS.length)]!.near, needed, reward: 70 * needed };
      }
      const unscanned = BODIES.filter((each) => !this.pilot.scanned.includes(each.id));
      const pool = unscanned.length > 0 ? unscanned : BODIES;
      const choice = pool[Math.floor(random() * pool.length)]!;
      return { ...base, target: choice.id, needed: 1, reward: 150 + Math.round(choice.scanValue / 2) };
    });
  }

  acceptMission(mission: Mission, emit: (event: GameEvent) => void = () => {}): void {
    this.mission = { ...mission };
    // A survey of a body already scanned still needs a fresh pass.
    if (mission.kind === 'survey' && mission.target) this.pilot.scanned = this.pilot.scanned.filter((id) => id !== mission.target);
    this.setTarget(mission.target ?? mission.payAt);
    emit({ type: 'mission', state: 'started' });
  }

  abandonMission(emit: (event: GameEvent) => void = () => {}): void {
    if (!this.mission) return;
    this.mission = null;
    emit({ type: 'mission', state: 'dropped' });
  }

  private advanceMission(amount: number, emit: (event: GameEvent) => void): void {
    const mission = this.mission!;
    const wasReady = mission.progress >= mission.needed;
    mission.progress = Math.min(mission.needed, mission.progress + amount);
    if (!wasReady && mission.progress >= mission.needed) {
      this.setTarget(mission.payAt);
      emit({ type: 'mission', state: 'ready' });
    }
  }

  // ---- trouble ------------------------------------------------------------------------------

  /** "Call for help": a tug drags the ship to the nearest station. Free in Simple, up to 100 credits in Simulator. */
  callTow(emit: (event: GameEvent) => void = () => {}): void {
    if (this.dockedAt) return;
    const fee = this.mode === 'simulator' ? Math.min(100, this.pilot.credits) : 0;
    this.pilot.credits -= fee;
    const station = this.nearestStation().id;
    if (this.mode === 'simulator') this.ship.fuel = Math.max(this.ship.fuel, 0.25);
    this.dockAt(station, emit);
    emit({ type: 'towed', station, fee });
  }

  /** The hull gave out. Simple: towed home, cargo lost. Simulator: rebuilt at the last station for a fee. */
  private wreck(emit: (event: GameEvent) => void): void {
    emit({ type: 'boom', position: this.ship.position, size: 2.5 });
    this.pilot.cargo = {};
    this.pilot.salvage = 0;
    this.hullIntegrity = 1;
    this.ship.temperature = IDLE_TEMPERATURE;
    if (this.mode === 'simple') {
      const station = this.nearestStation().id;
      this.dockAt(station, emit);
      return emit({ type: 'towed', station, fee: 0 });
    }
    const fee = Math.round(this.hullStats.price * 0.1);
    const downgraded = fee > this.pilot.credits;
    if (downgraded) this.pilot.hull = HULLS[0]!.id;
    else this.pilot.credits -= fee;
    this.pilot.scanData = [];
    this.abandonMission(emit);
    this.ship = newShip();
    this.parkColdIfSimulator();
    this.dockAt(this.lastStation, emit);
    emit({ type: 'lost', station: this.lastStation, fee: downgraded ? 0 : fee, downgraded });
  }

  // ---- saving ---------------------------------------------------------------------------------

  serialize(): WorldSave {
    const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
    return {
      version: 1,
      mode: this.mode,
      clock: this.clock,
      ship: copy(this.ship),
      pilot: copy(this.pilot),
      shields: this.shields,
      hullIntegrity: this.hullIntegrity,
      dockedAt: this.dockedAt,
      lastStation: this.lastStation,
      target: this.target,
      mission: copy(this.mission),
    };
  }

  /** Loads a save. Missing fields keep their fresh-game values, so older saves still load. */
  restore(save: Partial<WorldSave>): void {
    if (save.mode) this.mode = save.mode;
    this.clock = save.clock ?? 0;
    this.ship = { ...newShip(), ...save.ship, switches: { ...newShip().switches, ...save.ship?.switches } };
    if (this.ship.drive !== 'off') this.ship.drive = 'off';
    this.pilot = { ...newPilot(), ...save.pilot, upgrades: { ...newPilot().upgrades, ...save.pilot?.upgrades } };
    this.shields = save.shields ?? 1;
    this.hullIntegrity = save.hullIntegrity ?? 1;
    this.dockedAt = save.dockedAt === undefined ? HOME_STATION : save.dockedAt;
    if (this.dockedAt) this.parkAt(this.dockedAt, PARKED_DISTANCE); // older saves left a docked ship anywhere
    this.lastStation = save.lastStation ?? HOME_STATION;
    this.target = save.target ?? null;
    this.mission = save.mission ?? null;
  }
}

export function newPilot(): Pilot {
  return {
    credits: 150,
    hull: 'hopper',
    upgrades: { engine: 0, shields: 0, lasers: 0, hold: 0 },
    paint: 0,
    trim: 0,
    license: null,
    lesson: null,
    visited: [HOME_STATION],
    cargo: {},
    salvage: 0,
    scanData: [],
    scanned: [],
    missionsDone: 0,
  };
}

/** Every good id, for screens that list the market. */
export const GOOD_IDS: GoodId[] = GOODS.map((good) => good.id);
