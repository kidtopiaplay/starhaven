// The rules of the game, checked without a screen. Each test is one promise the game
// makes to the player — if a test here fails, the game broke that promise.

import { describe, expect, it } from 'vitest';
import { BODIES, HOME_STATION, findBody, findStation } from '../content';
import { addScaledVector, distanceBetween, lookRotation, quaternion, shipAxes, subtractVectors, vector, vectorLength } from '../math';
import { PLAYER_BOLT_SPEED, leadPoint, stepDrones, type Drone } from './combat';
import type { GameEvent } from './events';
import { LESSONS, currentLesson, nextLesson } from './school';
import { idleControls, isRunning, type Controls, type Mode } from './ship';
import { World } from './world';

const STEP = 1 / 60;

/** A world already flying in open space, far from everything, facing +Z. */
function flyingWorld(mode: Mode): World {
  const world = new World(mode);
  world.dockedAt = null;
  world.ship.switches.power = world.ship.switches.engines = true;
  world.ship.switches.gear = false;
  world.ship.position = vector(0, 30000, 100000);
  world.ship.orientation = quaternion();
  return world;
}

function run(world: World, seconds: number, controls: Partial<Controls> = {}): GameEvent[] {
  const events: GameEvent[] = [];
  for (let time = 0; time < seconds; time += STEP) {
    events.push(...world.step({ ...idleControls(), ...controls, actions: [] }, STEP));
  }
  return events;
}

function act(world: World, action: Controls['actions'][number]): GameEvent[] {
  return world.step({ ...idleControls(), actions: [action] }, STEP);
}

describe('flying', () => {
  it('with flight assist on, the ship stops turning when the stick is released', () => {
    const world = flyingWorld('simulator');
    run(world, 1, { yaw: 1 });
    expect(Math.abs(world.ship.spin.y)).toBeGreaterThan(0.3);
    run(world, 1);
    expect(vectorLength(world.ship.spin)).toBeLessThan(0.01);
  });

  it('with flight assist on, the throttle lever sets the speed', () => {
    const world = flyingWorld('simulator');
    run(world, 0.1, { throttleTarget: 0.5 });
    run(world, 8);
    expect(world.speed).toBeCloseTo(world.performance.topSpeed * 0.5, 0);
  });

  it('with flight assist off, the ship keeps drifting the old way after turning around', () => {
    const world = flyingWorld('simulator');
    world.ship.velocity = vector(0, 0, 100);
    act(world, 'assist');
    expect(world.ship.switches.assist).toBe(false);
    run(world, 2.5, { yaw: 1 }); // swing the nose round while coasting
    expect(world.ship.velocity.z).toBeGreaterThan(95);
  });

  it('in Simple mode the wings level themselves', () => {
    const world = flyingWorld('simple');
    run(world, 1, { roll: 1 });
    expect(Math.abs(shipAxes(world.ship.orientation).right.y)).toBeGreaterThan(0.3);
    run(world, 4);
    expect(Math.abs(shipAxes(world.ship.orientation).right.y)).toBeLessThan(0.05);
  });

  it('a switched-off ship cannot thrust', () => {
    const world = flyingWorld('simulator');
    act(world, 'power');
    run(world, 3, { throttleTarget: 1 });
    expect(world.speed).toBe(0);
  });
});

describe('thruster mode', () => {
  it('puffs push the ship sideways, and it keeps coasting — even with flight assist on', () => {
    const world = flyingWorld('simulator');
    act(world, 'thrusters');
    run(world, 0.2, { strafeSideways: 1 });
    const right = shipAxes(world.ship.orientation).right;
    const sideways = world.ship.velocity.x * right.x + world.ship.velocity.y * right.y + world.ship.velocity.z * right.z;
    expect(sideways).toBeGreaterThan(4);
    run(world, 3);
    expect(vectorLength(world.ship.velocity)).toBeCloseTo(sideways, 3);
  });

  it('holding a direction repeats the puff; the main engine stays quiet', () => {
    const world = flyingWorld('simple');
    act(world, 'thrusters');
    const events = run(world, 1.2, { strafeVertical: 1, throttleTarget: 1 });
    expect(events.filter((event) => event.type === 'puff').length).toBe(4);
    expect(world.ship.velocity.y).toBeGreaterThan(20);
    expect(Math.abs(world.ship.velocity.z)).toBeLessThan(0.001);
  });
});

describe('the star drive', () => {
  it('refuses to start next to a station', () => {
    const world = new World('simple');
    world.undock(() => {});
    expect(act(world, 'drive')).toContainEqual({ type: 'blocked', why: 'station' });
  });

  it('in Simulator mode it refuses while the gear is down', () => {
    const world = flyingWorld('simulator');
    world.ship.switches.gear = true;
    expect(act(world, 'drive')).toContainEqual({ type: 'blocked', why: 'gear' });
  });

  it('charges, then flies far faster than the engines can', () => {
    const world = flyingWorld('simple');
    act(world, 'drive');
    run(world, 2.5, { throttleTarget: 1 });
    expect(world.ship.drive).toBe('on');
    run(world, 3);
    expect(world.speed).toBeGreaterThan(5000);
  });

  it('drops out by itself before hitting a planet', () => {
    const world = flyingWorld('simulator');
    const planet = findBody('frostmere');
    world.ship.position = addScaledVector(planet.position, vector(0, 0, -1), planet.radius + 30000);
    world.ship.orientation = lookRotation(vector(0, 0, 1));
    act(world, 'drive');
    const events = run(world, 30, { throttleTarget: 1 });
    expect(events).toContainEqual(expect.objectContaining({ type: 'drive', state: 'off' }));
    expect(distanceBetween(world.ship.position, planet.position)).toBeGreaterThan(planet.radius);
  });
});

describe('docking', () => {
  function besideHome(world: World): void {
    const home = findStation(HOME_STATION);
    world.ship.position = addScaledVector(home.position, vector(0, 1, 0), 400);
  }

  it('Simulator mode needs the gear down and a slow approach', () => {
    const world = flyingWorld('simulator');
    besideHome(world);
    expect(act(world, 'dock')).toContainEqual({ type: 'blocked', why: 'gear' });
    world.ship.switches.gear = true;
    world.ship.velocity = vector(0, 0, 80);
    expect(act(world, 'dock')).toContainEqual({ type: 'blocked', why: 'speed' });
    world.ship.velocity = vector();
    act(world, 'dock');
    expect(world.dockedAt).toBe(HOME_STATION);
  });

  it('Simple mode docks with one button', () => {
    const world = flyingWorld('simple');
    besideHome(world);
    act(world, 'dock');
    expect(world.dockedAt).toBe(HOME_STATION);
  });

  it('a new Simulator pilot must switch the ship on before launching', () => {
    const world = new World('simulator');
    const events: GameEvent[] = [];
    world.undock((event) => events.push(event));
    expect(events).toContainEqual({ type: 'blocked', why: 'power' });
    world.ship.switches.power = world.ship.switches.engines = true;
    world.undock(() => {});
    expect(world.dockedAt).toBeNull();
  });
});

describe('fuel and heat', () => {
  it('fuel burns in Simulator mode only, and stations sell it', () => {
    const simulator = flyingWorld('simulator');
    const simple = flyingWorld('simple');
    for (const world of [simulator, simple]) run(world, 20, { throttleTarget: 1, boost: true });
    expect(simulator.ship.fuel).toBeLessThan(1);
    expect(simple.ship.fuel).toBe(1);
    simulator.dockedAt = HOME_STATION;
    simulator.pilot.credits = 1000;
    simulator.refuel();
    expect(simulator.ship.fuel).toBe(1);
  });

  it('flying close to the sun heats the ship, and in Simulator mode that hurts', () => {
    const world = flyingWorld('simulator');
    world.ship.position = vector(0, 0, 12000);
    run(world, 5);
    expect(world.ship.temperature).toBeGreaterThan(1);
    expect(world.hullIntegrity).toBeLessThan(1);
  });

  it('the open scoop gathers fuel near the sun', () => {
    const world = flyingWorld('simulator');
    world.ship.position = vector(0, 0, 20000);
    world.ship.fuel = 0.2;
    world.ship.switches.scoop = true;
    run(world, 5);
    expect(world.ship.fuel).toBeGreaterThan(0.3);
  });
});

describe('exploring', () => {
  it('holding a planet ahead for a few seconds scans it, and stations buy the data', () => {
    const world = flyingWorld('simple');
    const planet = findBody('hush');
    world.ship.position = addScaledVector(planet.position, vector(0, 0, -1), planet.radius + 2000);
    world.ship.orientation = lookRotation(subtractVectors(planet.position, world.ship.position));
    world.setTarget('hush');
    const events = run(world, 6);
    expect(events).toContainEqual({ type: 'scanned', body: 'hush' });
    world.dockedAt = HOME_STATION;
    const credits = world.pilot.credits;
    world.sellScanData();
    expect(world.pilot.credits).toBe(credits + planet.scanValue);
  });

  it('every body has a scan value', () => {
    expect(BODIES.every((each) => each.scanValue > 0)).toBe(true);
  });
});

describe('missions', () => {
  it('each station offers three different jobs, the same ones until a job is finished', () => {
    const world = new World('simple');
    const offers = world.offersAt(HOME_STATION);
    expect(new Set(offers.map((offer) => offer.kind)).size).toBe(3);
    expect(world.offersAt(HOME_STATION)).toEqual(offers);
  });

  it('a courier job pays on docking at the destination', () => {
    const world = new World('simple');
    const courier = { kind: 'courier' as const, home: HOME_STATION, payAt: 'prism-lab', needed: 0, progress: 0, reward: 300 };
    world.acceptMission(courier);
    const before = world.pilot.credits;
    world.dockedAt = null;
    world.ship.position = addScaledVector(findStation('prism-lab').position, vector(0, 1, 0), 400);
    act(world, 'dock');
    expect(world.pilot.credits).toBe(before + 300);
    expect(world.mission).toBeNull();
  });
});

describe('losing the ship', () => {
  it('Simple mode tows the ship home for free; only the cargo is lost', () => {
    const world = flyingWorld('simple');
    world.pilot.cargo = { food: 3 };
    world.pilot.credits = 500;
    world.hullIntegrity = 0;
    run(world, STEP);
    expect(world.dockedAt).not.toBeNull();
    expect(world.pilot.cargo).toEqual({});
    expect(world.pilot.credits).toBe(500);
  });

  it('Simulator mode charges a rebuy fee, or hands back the free Hopper', () => {
    const rich = flyingWorld('simulator');
    rich.pilot.hull = 'anvil';
    rich.pilot.credits = 1000;
    rich.hullIntegrity = 0;
    run(rich, STEP);
    expect(rich.pilot.hull).toBe('anvil');
    expect(rich.pilot.credits).toBe(600);

    const broke = flyingWorld('simulator');
    broke.pilot.hull = 'anvil';
    broke.pilot.credits = 10;
    broke.hullIntegrity = 0;
    run(broke, STEP);
    expect(broke.pilot.hull).toBe('hopper');
  });
});

describe('drones', () => {
  it('lasers pop a drone sitting in front of the nose, leaving salvage behind', () => {
    const world = flyingWorld('simulator');
    world.ship.switches.guns = true;
    const ahead = addScaledVector(world.ship.position, vector(0, 0, 1), 400);
    world.drones.push({ id: 99, kind: 'lost', pocket: 0, position: ahead, velocity: vector(), health: 30, cooldown: 9, windup: 0, circleDirection: 1 });
    // A good pilot keeps the reticle on the lead pip while firing.
    for (let time = 0; time < 3 && world.drones.length > 0; time += STEP) {
      const drone = world.drones[0]!;
      world.ship.orientation = lookRotation(subtractVectors(leadPoint(world.ship.position, drone.position, drone.velocity, PLAYER_BOLT_SPEED), world.ship.position));
      world.step({ ...idleControls(), fire: true }, STEP);
    }
    expect(world.drones.find((drone) => drone.id === 99)).toBeUndefined();
    expect(world.canisters.length).toBe(1);
  });


  it('never shoot without a full glowing wind-up first', () => {
    const drone: Drone = { id: 1, kind: 'wild', pocket: 0, position: vector(0, 0, 300), velocity: vector(), health: 60, cooldown: 0, windup: 0, circleDirection: 1 };
    const bolts: never[] = [];
    const shots: number[] = [];
    let time = 0;
    let windupStarted = -1;
    while (time < 3) {
      stepDrones([drone], vector(), vector(), bolts, STEP, (event) => event.type === 'shot' && shots.push(time));
      if (drone.windup > 0 && windupStarted < 0) windupStarted = time;
      time += STEP;
    }
    expect(shots.length).toBeGreaterThan(0);
    expect(shots[0]! - windupStarted).toBeGreaterThanOrEqual(0.7 - STEP);
  });
});

describe('the scoop, and saying why', () => {
  const blocked = (events: GameEvent[], why: string) => events.filter((event) => event.type === 'blocked' && event.why === why);

  it('the open scoop pulls nearby salvage in, even while the ship flies on', () => {
    const world = flyingWorld('simulator');
    world.ship.switches.scoop = true;
    world.canisters.push({ id: 1, position: addScaledVector(world.ship.position, vector(1, 0, 0), 200) });
    run(world, 3, { throttleTarget: 0.8 });
    expect(world.canisters).toHaveLength(0);
    expect(world.pilot.salvage).toBe(1);
  });

  it('with the scoop shut, salvage stays where it is and the pilot hears why — once', () => {
    const world = flyingWorld('simulator');
    world.canisters.push({ id: 1, position: { ...world.ship.position } });
    expect(blocked(run(world, 1), 'scoop')).toHaveLength(1);
    expect(world.canisters).toHaveLength(1);
  });

  it('fire with the guns away, or boost with the tank low, says why once per press', () => {
    const world = flyingWorld('simulator');
    expect(blocked(run(world, 0.5, { fire: true }), 'gunsStowed')).toHaveLength(1);
    world.ship.boostTank = 0.2;
    expect(blocked(run(world, 0.5, { boost: true }), 'boost')).toHaveLength(1);
    expect(world.ship.boosting).toBe(false);
  });
});

describe('saving', () => {
  it('a save restores the same game', () => {
    const world = flyingWorld('simulator');
    world.pilot.credits = 1234;
    world.pilot.upgrades.engine = 2;
    run(world, 1, { throttleTarget: 0.7, pitch: 0.4 });
    const copy = new World('simple');
    copy.restore(JSON.parse(JSON.stringify(world.serialize())));
    expect(copy.serialize()).toEqual(world.serialize());
  });
});

describe('pilot school', () => {
  it('starts with a cold Simulator ship in open space beside the home station', () => {
    const world = new World('simple');
    world.startSchool();
    expect(world.mode).toBe('simulator');
    expect(world.dockedAt).toBeNull();
    expect(isRunning(world.ship)).toBe(false);
    expect(distanceBetween(world.ship.position, findStation(HOME_STATION).position)).toBeLessThan(1500);
    expect(currentLesson(world)?.id).toBe('power');
  });

  it('the first lessons pass by doing what they say', () => {
    const world = new World('simple');
    world.startSchool();
    const seen = new Set<string>();
    act(world, 'power');
    expect(currentLesson(world)!.done(world, seen)).toBe(true);
    nextLesson(world);
    act(world, 'engines');
    expect(currentLesson(world)!.done(world, seen)).toBe(true);
  });

  it('practice targets float still and never shoot back', () => {
    const world = new World('simple');
    world.startSchool();
    while (currentLesson(world)?.id !== 'guns') nextLesson(world);
    const targets = world.drones.filter((drone) => drone.kind === 'target');
    expect(targets).toHaveLength(3);
    const before = targets[0]!.position;
    const events = run(world, 20);
    expect(events.some((event) => event.type === 'shot' && !event.friendly)).toBe(false);
    expect(world.drones[0]!.position).toEqual(before);
  });

  it('school is gentle: a crash never touches the hull, and the tank stays full', () => {
    const world = new World('simple');
    world.startSchool();
    act(world, 'power');
    act(world, 'engines');
    const home = findStation(HOME_STATION).position;
    world.ship.position = addScaledVector(home, vector(0, 1, 0), 300);
    world.ship.velocity = vector(0, -150, 0);
    run(world, 2);
    expect(world.hullIntegrity).toBe(1);
    expect(world.ship.fuel).toBe(1);
  });

  it('every lesson can be skipped, and the last one ends school', () => {
    const world = new World('simple');
    world.startSchool();
    const finished = LESSONS.map(() => nextLesson(world));
    expect(finished.slice(0, -1).every((done) => !done)).toBe(true);
    expect(finished[finished.length - 1]).toBe(true);
    world.finishSchool();
    expect(world.training).toBe(false);
    expect(world.dockedAt).toBe(HOME_STATION);
    expect(world.drones).toHaveLength(0);
  });
});

describe('the license', () => {
  it('signing it sets the name, the class and the free starter ship', () => {
    const world = new World('simple');
    world.issueLicense({ name: 'Vega Comet', look: { skin: 0, hair: 0, hairColor: 0, suit: 0, extra: 0 }, number: 'SH-1000-AA' }, 'simulator', 'mule');
    expect(world.pilot.license?.name).toBe('Vega Comet');
    expect(world.pilot.hull).toBe('mule');
    expect(world.mode).toBe('simulator');
    expect(isRunning(world.ship)).toBe(false); // a Simulator pilot starts with the pre-flight
  });

  it('every station docked at is stamped on the back', () => {
    const world = flyingWorld('simple');
    expect(world.pilot.visited).toEqual([HOME_STATION]);
    world.ship.position = addScaledVector(findStation('prism-lab').position, vector(0, 1, 0), 400);
    act(world, 'dock');
    act(world, 'dock');
    expect(world.pilot.visited).toEqual([HOME_STATION, 'prism-lab']);
  });
});
