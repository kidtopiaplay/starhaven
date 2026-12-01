// Draws the world. Reads the World every frame and never changes it.
//
// Two passes per frame: first the solar system from the pilot's eye (or from behind
// the ship), then — in the cockpit view — the cockpit on top, after clearing depth so
// the dashboard can never be poked by a planet that is "closer" in world units.
//
// Behind the menus (title, station, license…) the camera instead circles the pilot's
// own ship — the "showcase". The menus say where on the screen the ship should sit, so
// it is never hidden behind a panel; the camera's view offset slides it there.
//
// The near clipping plane follows the distance to the closest surface: tight near
// stations, wide in deep space. That keeps depth precise across a system that is
// hundreds of thousands of units wide, without a logarithmic depth buffer.

import * as THREE from 'three';
import { BELT, BODIES, STATIONS, findBody, findHull, PAINTS, TRIMS } from '../content';
import type { CockpitPart } from '../input';
import { asteroidsNear, BELT_CELL_SIZE } from '../sim/belt';
import { DRONE_STATS } from '../sim/combat';
import type { GameEvent } from '../sim/events';
import type { World } from '../sim/world';
import { Cockpit } from './cockpit';
import {
  buildCanister,
  buildDrone,
  buildPlanet,
  buildShip,
  buildSky,
  buildStation,
  buildSun,
  glowTexture,
  MATERIALS,
  rockGeometry,
  sharedTime,
  type DroneModel,
  type ShipModel,
} from './models';

export type View = 'cockpit' | 'chase';

const FACE_FORWARD = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const ROCK_VARIANTS = 3;
const ROCKS_PER_VARIANT = 200;
const DUST_COUNT = 260;
const DUST_BOX = 500;

export class SceneRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera = new THREE.PerspectiveCamera(70, 1, 1, 1500000);
  readonly cockpit: Cockpit;
  view: View = 'cockpit';
  /** Where to show the ship behind a menu (-1..1 across and up), or null to fly as usual. */
  showcase: { x: number; y: number } | null = null;
  private showcaseAngle = 0.6;
  /** Vertical field of view on a 16:9 screen; it widens with boost and the star drive. */
  private landscapeFov = 70;

  private readonly scene = new THREE.Scene();
  private readonly sky = buildSky(5000);
  private readonly animated: THREE.Object3D[] = [];
  private readonly planets: THREE.Object3D[] = [];
  private shipModel: ShipModel | null = null;
  private shipLook = '';
  private readonly headlight = new THREE.SpotLight(0xfff4d6, 60, 1500, 0.42, 0.55, 1);
  /** A soft light from the camera behind the menus, so the ship never sits in its own shadow. */
  private readonly studioLight = new THREE.DirectionalLight(0xdfe9ff, 1.4);
  private readonly drones = new Map<number, DroneModel>();
  private readonly canisters = new Map<number, THREE.Group>();
  private readonly bolts: THREE.InstancedMesh;
  private readonly rocks: THREE.InstancedMesh[] = [];
  private rockCellKey = '';
  private readonly dust: THREE.LineSegments;
  private readonly dustOffsets: THREE.Vector3[] = [];
  private readonly explosions: { sprite: THREE.Sprite; age: number; size: number }[] = [];
  private readonly smoothRotation = new THREE.Quaternion();
  private shake = 0;
  private readonly lastShipPosition = new THREE.Vector3();
  private seconds = 0;

  constructor(canvas: HTMLCanvasElement, paintScreen: (context: CanvasRenderingContext2D, width: number, height: number) => void) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.autoClear = false;
    this.cockpit = new Cockpit(paintScreen);

    const sunlight = new THREE.PointLight(0xfff1d6, 3.2, 0, 0);
    this.scene.add(sunlight, new THREE.HemisphereLight(0x5a74a8, 0x1c1610, 0.9), this.headlight, this.headlight.target, this.studioLight, this.studioLight.target, this.sky);

    for (const body of BODIES) {
      const model = body.kind === 'star' ? buildSun(body) : buildPlanet(body);
      model.position.set(body.position.x, body.position.y, body.position.z);
      this.scene.add(model);
      this.planets.push(model);
    }
    for (const station of STATIONS) {
      const model = buildStation(station.look, station.color);
      const planet = station.near === 'belt' ? new THREE.Vector3() : new THREE.Vector3(findBody(station.near).position.x, findBody(station.near).position.y, findBody(station.near).position.z);
      model.position.set(station.position.x, station.position.y, station.position.z);
      model.lookAt(model.position.clone().multiplyScalar(2).sub(planet)); // +Z faces away from the planet
      this.scene.add(model);
    }
    this.scene.add(this.farBelt());

    for (let variant = 0; variant < ROCK_VARIANTS; variant++) {
      const rocks = new THREE.InstancedMesh(rockGeometry(variant + 3), MATERIALS.rock, ROCKS_PER_VARIANT);
      rocks.count = 0;
      rocks.frustumCulled = false;
      this.rocks.push(rocks);
      this.scene.add(rocks);
    }

    this.bolts = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.5, 0.5, 14),
      new THREE.MeshBasicMaterial({ color: 0xffffff, blending: THREE.AdditiveBlending, toneMapped: false, depthWrite: false }),
      160,
    );
    this.bolts.frustumCulled = false;
    this.scene.add(this.bolts);

    const dustGeometry = new THREE.BufferGeometry();
    dustGeometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(DUST_COUNT * 6), 3));
    this.dust = new THREE.LineSegments(dustGeometry, new THREE.LineBasicMaterial({ color: 0x9fb4d8, transparent: true, opacity: 0.55 }));
    this.dust.frustumCulled = false;
    for (let index = 0; index < DUST_COUNT; index++) this.dustOffsets.push(new THREE.Vector3(Math.random(), Math.random(), Math.random()).multiplyScalar(DUST_BOX));
    this.scene.add(this.dust);

    const fire = new THREE.SpriteMaterial({ map: glowTexture('255,255,255'), blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    for (let index = 0; index < 10; index++) {
      const sprite = new THREE.Sprite(fire.clone());
      sprite.visible = false;
      this.scene.add(sprite);
      this.explosions.push({ sprite, age: 99, size: 1 });
    }
    this.scene.traverse((object) => {
      if (object.userData.spin || object.userData.blink) this.animated.push(object);
    });
  }

  /** The belt seen from afar: thousands of specks in a flat ring. Close rocks are real meshes. */
  private farBelt(): THREE.Points {
    const positions: number[] = [];
    for (let index = 0; index < 9000; index++) {
      const angle = Math.random() * Math.PI * 2;
      const radius = BELT.innerRadius + Math.random() * (BELT.outerRadius - BELT.innerRadius);
      positions.push(Math.cos(angle) * radius, (Math.random() - 0.5) * BELT.thickness * 2, Math.sin(angle) * radius);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    return new THREE.Points(geometry, new THREE.PointsMaterial({ color: 0x8a7a6c, size: 2, sizeAttenuation: false, transparent: true, opacity: 0.7, depthWrite: false }));
  }

  setQuality(quality: 'low' | 'high'): void {
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, quality === 'high' ? 2 : 1) * (quality === 'high' ? 1 : 0.75));
  }

  resize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
    this.camera.aspect = this.cockpit.camera.aspect = width / Math.max(1, height);
  }

  /** Visual reactions to game events: explosions and camera shake. */
  handle(event: GameEvent): void {
    if (event.type === 'boom') {
      const slot = this.explosions.reduce((oldest, entry) => (entry.age > oldest.age ? entry : oldest));
      slot.age = 0;
      slot.size = event.size;
      slot.sprite.position.set(event.position.x, event.position.y, event.position.z);
      slot.sprite.material.color.set(0xffa050);
      slot.sprite.visible = true;
    }
    if (event.type === 'hit') this.shake = Math.min(1, this.shake + (event.shield ? 0.25 : 0.6));
    if (event.type === 'bump') this.shake = Math.min(1, this.shake + Math.min(0.8, event.speed / 80));
    if (event.type === 'drive' && event.emergency) this.shake = 1;
    if (event.type === 'puff') {
      // A small gas jet on the far side: the ship is pushed away from it.
      const slot = this.explosions.reduce((oldest, entry) => (entry.age > oldest.age ? entry : oldest));
      slot.age = 0.75;
      slot.size = 0.08;
      slot.sprite.position.copy(this.camera.position).lerp(this.lastShipPosition, this.view === 'cockpit' ? 0 : 1).addScaledVector(new THREE.Vector3(event.direction.x, event.direction.y, event.direction.z), -6);
      slot.sprite.material.color.set(0xdde8ff);
      slot.sprite.visible = true;
      this.shake = Math.min(1, this.shake + 0.06);
    }
  }

  /** Screen position (CSS pixels) of a world point; `behind` is true when it is behind the camera. */
  project(point: { x: number; y: number; z: number }, width: number, height: number): { x: number; y: number; behind: boolean } {
    const inCamera = new THREE.Vector3(point.x, point.y, point.z).applyMatrix4(this.camera.matrixWorldInverse);
    const behind = inCamera.z > 0;
    inCamera.applyMatrix4(this.camera.projectionMatrix);
    const flip = behind ? -1 : 1; // behind the camera the projection mirrors; flip it back for edge arrows
    return { x: (inCamera.x * flip * 0.5 + 0.5) * width, y: (-inCamera.y * flip * 0.5 + 0.5) * height, behind };
  }

  /** Cockpit part under a screen point (only in the cockpit view). */
  pickCockpit(screenX: number, screenY: number, width: number, height: number): CockpitPart | null {
    if (this.view !== 'cockpit') return null;
    return this.cockpit.pick((screenX / width) * 2 - 1, -(screenY / height) * 2 + 1);
  }

  frame(world: World, look: { yaw: number; pitch: number }, stick: { pitch: number; yaw: number }, hovered: CockpitPart | null, warning: boolean, deltaSeconds: number): void {
    this.seconds += deltaSeconds;
    sharedTime.value = this.seconds;
    const ship = world.ship;
    const shipPosition = new THREE.Vector3(ship.position.x, ship.position.y, ship.position.z);
    this.lastShipPosition.copy(shipPosition);
    const shipRotation = new THREE.Quaternion(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);
    const head = new THREE.Quaternion().setFromEuler(new THREE.Euler(look.pitch, -look.yaw, 0, 'YXZ'));

    if (this.showcase) this.placeShowcaseCamera(world, shipPosition, shipRotation, deltaSeconds);
    else this.placeCamera(world, shipPosition, shipRotation, head, deltaSeconds);
    this.studioLight.visible = this.showcase !== null;
    this.updateShip(world, shipPosition, shipRotation);
    this.updateDrones(world, shipPosition);
    this.updateBolts(world);
    this.updateCanisters(world, deltaSeconds);
    this.updateRocks();
    this.updateDust(world, deltaSeconds);
    this.updateExplosions(deltaSeconds);
    for (const planet of this.planets) planet.rotation.y += deltaSeconds * 0.004;
    for (const object of this.animated) {
      if (object.userData.spin) object.rotation.z += object.userData.spin * deltaSeconds;
      if (object.userData.blink) object.visible = this.seconds % object.userData.blink < object.userData.blink * 0.35;
    }
    this.sky.position.copy(this.camera.position);

    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    if (this.view === 'cockpit' && !this.showcase) {
      this.cockpit.camera.fov = this.camera.fov;
      this.cockpit.camera.updateProjectionMatrix();
      this.cockpit.update(world, head, stick, hovered, warning, this.seconds);
      this.renderer.clearDepth();
      this.renderer.render(this.cockpit.scene, this.cockpit.camera);
    }
  }

  /** Slowly circles the ship, framed where the open menu leaves room for it. */
  private placeShowcaseCamera(world: World, shipPosition: THREE.Vector3, shipRotation: THREE.Quaternion, deltaSeconds: number): void {
    this.showcaseAngle += deltaSeconds * 0.15;
    const length = world.hullStats.model.length;
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(shipRotation);
    const offset = new THREE.Vector3(Math.sin(this.showcaseAngle) * length * 2.4, length * 0.7, Math.cos(this.showcaseAngle) * length * 2.4).applyQuaternion(shipRotation);
    this.camera.position.copy(shipPosition).add(offset);
    this.studioLight.position.copy(this.camera.position);
    this.studioLight.target.position.copy(shipPosition);
    this.camera.up.copy(up);
    this.camera.lookAt(shipPosition);
    this.camera.fov = 50;
    this.camera.near = 1;
    const width = this.renderer.domElement.width;
    const height = this.renderer.domElement.height;
    this.camera.setViewOffset(width, height, (-this.showcase!.x * width) / 2, (this.showcase!.y * height) / 2, width, height);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  private placeCamera(world: World, shipPosition: THREE.Vector3, shipRotation: THREE.Quaternion, head: THREE.Quaternion, deltaSeconds: number): void {
    const ship = world.ship;
    this.camera.clearViewOffset();
    const wanted = shipRotation.clone().multiply(FACE_FORWARD).multiply(head);
    if (this.view === 'cockpit') {
      this.camera.quaternion.copy(wanted);
      this.camera.position.copy(shipPosition);
      this.smoothRotation.copy(wanted);
    } else {
      // Chase: trail behind and above, the rotation smoothed so turns swing the view.
      wanted.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.12));
      this.smoothRotation.slerp(wanted, 1 - Math.exp(-6 * deltaSeconds));
      const length = world.hullStats.model.length;
      const behind = new THREE.Vector3(0, length * 0.5, length * (ship.drive === 'on' ? 3.4 : 2.7)).applyQuaternion(this.smoothRotation);
      this.camera.quaternion.copy(this.smoothRotation);
      this.camera.position.copy(shipPosition).add(behind);
    }
    if (this.shake > 0.01) {
      this.camera.position.add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(this.shake * 1.2));
      this.shake *= Math.exp(-6 * deltaSeconds);
    }
    const fov = 70 + (ship.boosting ? 8 : 0) + (ship.drive === 'on' ? 14 : 0);
    this.landscapeFov += (fov - this.landscapeFov) * (1 - Math.exp(-4 * deltaSeconds));
    // A screen narrower than 16:9 (a phone held upright) keeps the 16:9 width of view and
    // grows taller instead, so the whole dashboard and its switches stay on screen.
    const narrowness = Math.max(1, 16 / 9 / this.camera.aspect);
    this.camera.fov = Math.min(125, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(this.landscapeFov / 2)) * narrowness)));
    // Near plane: as far out as possible for depth precision, but never past the closest
    // thing worth seeing — a surface, a drone, or (in the chase view) our own ship.
    let closest = world.surroundings().clearance;
    for (const drone of world.drones) closest = Math.min(closest, shipPosition.distanceTo(new THREE.Vector3(drone.position.x, drone.position.y, drone.position.z)));
    const nearest = this.view === 'cockpit' ? Math.min(closest * 0.25, 50) : Math.min(closest * 0.25, 4);
    this.camera.near = Math.max(nearest, 0.3);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  private updateShip(world: World, shipPosition: THREE.Vector3, shipRotation: THREE.Quaternion): void {
    const ship = world.ship;
    const look = `${world.pilot.hull}:${world.pilot.paint}:${world.pilot.trim}`;
    if (look !== this.shipLook) {
      if (this.shipModel) this.scene.remove(this.shipModel.group);
      this.shipModel = buildShip(findHull(world.pilot.hull), PAINTS[world.pilot.paint] ?? PAINTS[0]!, TRIMS[world.pilot.trim] ?? TRIMS[0]!);
      this.scene.add(this.shipModel.group);
      this.shipModel.group.traverse((object) => object.userData.blink && this.animated.push(object));
      this.shipLook = look;
    }
    const model = this.shipModel!;
    model.group.visible = this.showcase !== null || (this.view === 'chase' && !world.dockedAt);
    model.group.position.copy(shipPosition);
    model.group.quaternion.copy(shipRotation);
    model.gear.visible = ship.switches.gear;
    model.guns.scale.set(1, ship.switches.guns ? 1 : 0.3, 1);
    model.lamps.visible = ship.switches.lights;
    const running = ship.switches.power && ship.switches.engines;
    const flame = !running ? 0 : ship.drive === 'on' ? 3 : Math.max(0.15, ship.throttle) * (ship.boosting ? 2 : 1);
    for (const sprite of model.flames) sprite.scale.setScalar(flame * world.hullStats.model.length * 0.25 + 0.01);

    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(shipRotation);
    this.headlight.visible = ship.switches.lights && ship.switches.power;
    this.headlight.position.copy(shipPosition);
    this.headlight.target.position.copy(shipPosition).addScaledVector(forward, 200);
  }

  private updateDrones(world: World, shipPosition: THREE.Vector3): void {
    const alive = new Set(world.drones.map((drone) => drone.id));
    for (const [id, model] of this.drones) {
      if (alive.has(id)) continue;
      this.scene.remove(model.group);
      this.drones.delete(id);
    }
    for (const drone of world.drones) {
      let model = this.drones.get(drone.id);
      if (!model) {
        model = buildDrone(drone.kind);
        model.group.traverse((object) => object.userData.spin && this.animated.push(object));
        this.drones.set(drone.id, model);
        this.scene.add(model.group);
      }
      model.group.position.set(drone.position.x, drone.position.y, drone.position.z);
      model.group.lookAt(shipPosition);
      // The telegraph: the eye brightens all through the wind-up before a shot.
      model.eye.emissiveIntensity = 1 + (drone.windup / DRONE_STATS[drone.kind].windup) * 8;
    }
  }

  private updateBolts(world: World): void {
    const matrix = new THREE.Matrix4();
    const rotation = new THREE.Quaternion();
    const along = new THREE.Vector3();
    const count = Math.min(world.bolts.length, this.bolts.instanceMatrix.count);
    for (let index = 0; index < count; index++) {
      const bolt = world.bolts[index]!;
      along.set(bolt.velocity.x, bolt.velocity.y, bolt.velocity.z).normalize();
      rotation.setFromUnitVectors(new THREE.Vector3(0, 0, 1), along);
      matrix.compose(new THREE.Vector3(bolt.position.x, bolt.position.y, bolt.position.z), rotation, new THREE.Vector3(1, 1, 1));
      this.bolts.setMatrixAt(index, matrix);
      this.bolts.setColorAt(index, new THREE.Color(bolt.friendly ? 0x7fe8ff : 0xff8a3a).multiplyScalar(3));
    }
    this.bolts.count = count;
    this.bolts.instanceMatrix.needsUpdate = true;
    if (this.bolts.instanceColor) this.bolts.instanceColor.needsUpdate = true;
  }

  private updateCanisters(world: World, deltaSeconds: number): void {
    const present = new Set(world.canisters.map((canister) => canister.id));
    for (const [id, model] of this.canisters) {
      if (present.has(id)) {
        model.rotation.x += deltaSeconds;
        model.rotation.y += deltaSeconds * 0.7;
        continue;
      }
      this.scene.remove(model);
      this.canisters.delete(id);
    }
    // Every frame, not just at birth: the open scoop drags canisters toward the ship.
    for (const canister of world.canisters) {
      let model = this.canisters.get(canister.id);
      if (!model) {
        model = buildCanister();
        this.canisters.set(canister.id, model);
        this.scene.add(model);
      }
      model.position.set(canister.position.x, canister.position.y, canister.position.z);
    }
  }

  /** Real rock meshes in the belt cells around the camera; rebuilt only when the camera changes cell. */
  private updateRocks(): void {
    const position = this.camera.position;
    const key = [position.x, position.y, position.z].map((value) => Math.floor(value / BELT_CELL_SIZE)).join(',');
    if (key === this.rockCellKey) return;
    this.rockCellKey = key;
    const rocks = asteroidsNear({ x: position.x, y: position.y, z: position.z }, 2);
    const matrix = new THREE.Matrix4();
    for (const mesh of this.rocks) mesh.count = 0;
    for (const rock of rocks) {
      const mesh = this.rocks[rock.seed % ROCK_VARIANTS]!;
      if (mesh.count >= ROCKS_PER_VARIANT) continue;
      const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(rock.seed % 7, rock.seed % 5, rock.seed % 3));
      matrix.compose(new THREE.Vector3(rock.position.x, rock.position.y, rock.position.z), turn, new THREE.Vector3().setScalar(rock.radius));
      mesh.setMatrixAt(mesh.count++, matrix);
    }
    for (const mesh of this.rocks) mesh.instanceMatrix.needsUpdate = true;
  }

  /** Space dust around the camera: specks at low speed, streaks at speed, a tunnel in the star drive. */
  private updateDust(world: World, deltaSeconds: number): void {
    const velocity = new THREE.Vector3(world.ship.velocity.x, world.ship.velocity.y, world.ship.velocity.z);
    const speed = velocity.length();
    const streak = Math.min(speed * 0.05, world.ship.drive === 'on' ? 120 : 30) + 0.3;
    const direction = speed > 0.01 ? velocity.clone().divideScalar(speed) : new THREE.Vector3(0, 0, 1);
    const travel = velocity.clone().multiplyScalar(deltaSeconds);
    if (world.ship.drive === 'on') travel.setLength(Math.min(travel.length(), DUST_BOX * 0.3));
    const positions = this.dust.geometry.getAttribute('position') as THREE.BufferAttribute;
    const half = DUST_BOX / 2;
    this.dustOffsets.forEach((offset, index) => {
      offset.sub(travel);
      offset.set(((((offset.x + half) % DUST_BOX) + DUST_BOX) % DUST_BOX) - half, ((((offset.y + half) % DUST_BOX) + DUST_BOX) % DUST_BOX) - half, ((((offset.z + half) % DUST_BOX) + DUST_BOX) % DUST_BOX) - half);
      const head = this.camera.position.clone().add(offset);
      const tail = head.clone().addScaledVector(direction, -streak);
      positions.setXYZ(index * 2, head.x, head.y, head.z);
      positions.setXYZ(index * 2 + 1, tail.x, tail.y, tail.z);
    });
    positions.needsUpdate = true;
    this.dust.visible = !world.dockedAt;
  }

  private updateExplosions(deltaSeconds: number): void {
    for (const explosion of this.explosions) {
      if (!explosion.sprite.visible) continue;
      explosion.age += deltaSeconds;
      const life = explosion.age / 1.1;
      explosion.sprite.scale.setScalar(explosion.size * (14 + explosion.age * 90));
      explosion.sprite.material.opacity = Math.max(0, 1 - life);
      explosion.sprite.visible = life < 1;
    }
  }
}
