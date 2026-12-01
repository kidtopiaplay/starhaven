// The cockpit: a small 3D scene drawn on top of the world, fixed to the ship.
//
// Everything is placed in the ship's body frame around the pilot's eye at the origin
// (+Z ahead, +Y up, metres; body +X is the pilot's left). The instrument panel holds the
// screen, eight toggle switches and the star drive button; the throttle lever sits on
// the left console and
// the flight stick between the pilot's knees. Each clickable thing has an invisible,
// generous hit box tagged with its CockpitPart, so a kid's finger does not need to be
// precise. Sunlight is turned into the body frame every frame, so the cockpit is lit
// from wherever the sun really is. `windowBottom` tells the HUD where the dashboard
// starts on screen, so nothing it draws lands on the switches.

import * as THREE from 'three';
import type { CockpitPart } from '../input';
import { SWITCHES, type SwitchId } from '../sim/events';
import type { World } from '../sim/world';
import { text } from '../text';
import { glowMaterial } from './models';

/** Across the panel. Body +X is the pilot's LEFT, so the left-hand group has positive x. */
/** The two groups mirror each other and stay clear of the screen's frame, which would hide the name plates. */
const SWITCH_SPOTS: Record<SwitchId, number> = { power: 0.72, engines: 0.61, lights: 0.5, assist: 0.39, gear: -0.39, guns: -0.5, scoop: -0.61, thrusters: -0.72 };
const DRIVE_SPOT = -0.86;
/** Facing the pilot: turns a camera from looking down -Z to looking along the ship's +Z. */
const FACE_FORWARD = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);

export class Cockpit {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(70, 1, 0.03, 10);
  private readonly hitBoxes: THREE.Mesh[] = [];
  private readonly switches = new Map<SwitchId, { pivot: THREE.Object3D; cap: THREE.MeshStandardMaterial }>();
  private readonly driveButton = glowMaterial(0x3a6cff, 0.4);
  private readonly warningLamp = glowMaterial(0xff2a2a, 0.05);
  private readonly throttlePivot = new THREE.Group();
  private readonly stick = new THREE.Group();
  private readonly sunLight = new THREE.DirectionalLight(0xfff1d6, 2.2);
  private readonly screenCanvas = document.createElement('canvas');
  private readonly screenTexture: THREE.CanvasTexture;
  private readonly labels: { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; id: SwitchId | 'drive' }[] = [];
  private framesUntilScreen = 0;
  /** The middle of the dashboard's top edge, in cockpit coordinates. */
  private readonly dashLip = new THREE.Vector3();

  constructor(private readonly paintScreen: (context: CanvasRenderingContext2D, width: number, height: number) => void) {
    this.screenCanvas.width = 512;
    this.screenCanvas.height = 256;
    this.screenTexture = new THREE.CanvasTexture(this.screenCanvas);
    this.screenTexture.colorSpace = THREE.SRGBColorSpace;
    this.scene.add(new THREE.AmbientLight(0x9aa6c0, 1.6), this.sunLight);
    const instrumentGlow = new THREE.PointLight(0x5ad1ff, 0.6, 1.5, 1);
    instrumentGlow.position.set(0, -0.2, 0.5);
    this.scene.add(instrumentGlow);
    this.build();
  }

  private build(): void {
    const metal = new THREE.MeshStandardMaterial({ color: 0x5a6272, metalness: 0.55, roughness: 0.45 });
    const panel = new THREE.MeshStandardMaterial({ color: 0x2c3340, metalness: 0.3, roughness: 0.65 });
    const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, position: [number, number, number]) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(...position);
      parent.add(mesh);
      return mesh;
    };
    /** Lays a flat picture (screen, name plate) on the panel face, readable by the pilot. */
    const onPanelFace = (mesh: THREE.Mesh) => mesh.rotation.set(-Math.PI / 2, 0, Math.PI);

    // Instrument panel: almost upright in front of the pilot, like a real cockpit, and low
    // enough that the window above it is most of the view.
    // In its own coordinates, +Y comes out of the panel toward the pilot and +Z runs up it.
    // A row of switches across the top (where the eye can reach it), the screen below.
    const dash = new THREE.Group();
    dash.position.set(0, -0.37, 0.9);
    dash.rotation.x = -Math.PI / 2 + 0.35;
    this.scene.add(dash);
    dash.updateMatrixWorld();
    this.dashLip.set(0, 0.045, 0.23).applyMatrix4(dash.matrixWorld);
    this.hitBox(dash, 'dash', [2.2, 0.08, 0.42], [0, 0, 0]);
    add(dash, new THREE.BoxGeometry(2.2, 0.06, 0.42), panel, [0, 0, 0]);
    add(dash, new THREE.BoxGeometry(2.24, 0.05, 0.04), metal, [0, 0.02, 0.21]);
    // The screen floats 2 mm above its frame: level with the frame's face, the two fought
    // for the same depth and the frame swallowed the screen's lower half.
    onPanelFace(add(dash, new THREE.PlaneGeometry(0.56, 0.22), new THREE.MeshBasicMaterial({ map: this.screenTexture, toneMapped: false }), [0, 0.038, -0.065]));
    add(dash, new THREE.BoxGeometry(0.6, 0.02, 0.26), metal, [0, 0.026, -0.065]);
    add(dash, new THREE.SphereGeometry(0.02, 12, 8), this.warningLamp, [0.36, 0.04, -0.065]);

    for (const id of SWITCHES) {
      const x = SWITCH_SPOTS[id];
      add(dash, new THREE.BoxGeometry(0.08, 0.014, 0.07), metal, [x, 0.035, 0.12]);
      const pivot = new THREE.Group();
      pivot.position.set(x, 0.04, 0.12);
      const cap = glowMaterial(0x40ff80, 0);
      cap.color.set(0x555b66);
      add(pivot, new THREE.CylinderGeometry(0.008, 0.01, 0.07, 8), metal, [0, 0.035, 0]);
      add(pivot, new THREE.SphereGeometry(0.017, 12, 8), cap, [0, 0.07, 0]);
      dash.add(pivot);
      this.switches.set(id, { pivot, cap });
      this.label(dash, id, x, 0.05, onPanelFace);
      this.hitBox(dash, id, [0.11, 0.14, 0.16], [x, 0.06, 0.1]);
    }
    add(dash, new THREE.CylinderGeometry(0.04, 0.045, 0.03, 20), this.driveButton, [DRIVE_SPOT, 0.04, 0.12]);
    this.label(dash, 'drive', DRIVE_SPOT, 0.05, onPanelFace);
    this.hitBox(dash, 'drive', [0.13, 0.12, 0.16], [DRIVE_SPOT, 0.05, 0.1]);

    // Left console with the throttle lever, under the pilot's left hand (body +X is left).
    const leftConsole = new THREE.Group();
    leftConsole.position.set(0.58, -0.5, 0.52);
    leftConsole.rotation.x = -0.25;
    this.scene.add(leftConsole);
    add(leftConsole, new THREE.BoxGeometry(0.2, 0.12, 0.45), panel, [0, 0, 0]);
    add(leftConsole, new THREE.BoxGeometry(0.03, 0.01, 0.3), metal, [0, 0.065, 0]);
    this.throttlePivot.position.set(0, 0.06, 0);
    add(this.throttlePivot, new THREE.CylinderGeometry(0.012, 0.014, 0.2, 10), metal, [0, 0.1, 0]);
    add(this.throttlePivot, new THREE.SphereGeometry(0.035, 16, 12), new THREE.MeshStandardMaterial({ color: 0xe0a030, metalness: 0.2, roughness: 0.4 }), [0, 0.21, 0]);
    leftConsole.add(this.throttlePivot);
    this.hitBox(leftConsole, 'throttle', [0.18, 0.34, 0.45], [0, 0.18, 0]);

    // Right console: a few idle lights, because real consoles are never dark.
    const rightConsole = new THREE.Group();
    rightConsole.position.set(-0.58, -0.5, 0.52);
    rightConsole.rotation.x = -0.25;
    this.scene.add(rightConsole);
    add(rightConsole, new THREE.BoxGeometry(0.2, 0.12, 0.45), panel, [0, 0, 0]);
    for (let light = 0; light < 6; light++) {
      add(rightConsole, new THREE.SphereGeometry(0.009, 6, 4), glowMaterial([0x40ff80, 0xffc040, 0x40c0ff][light % 3]!, 2), [-0.05 + (light % 3) * 0.05, 0.065, -0.1 + Math.floor(light / 3) * 0.1]);
    }
    this.hitBox(rightConsole, 'dash', [0.22, 0.14, 0.47], [0, 0, 0]);

    // Floor and side walls, so looking down shows a cockpit and not open space.
    add(this.scene, new THREE.BoxGeometry(1.9, 0.04, 1.8), panel, [0, -0.85, 0.2]);
    for (const side of [-1, 1]) add(this.scene, new THREE.BoxGeometry(0.04, 0.55, 1.8), panel, [side * 0.96, -0.6, 0.2]);

    // Flight stick between the knees.
    this.stick.position.set(0, -0.8, 0.35);
    add(this.stick, new THREE.CylinderGeometry(0.012, 0.016, 0.22, 10), metal, [0, 0.11, 0]);
    add(this.stick, new THREE.CapsuleGeometry(0.025, 0.06, 4, 10), panel, [0, 0.25, 0]);
    this.scene.add(this.stick);

    // Canopy frame: the struts around the window.
    const strut = (from: [number, number, number], to: [number, number, number], thickness: number) => {
      const start = new THREE.Vector3(...from);
      const end = new THREE.Vector3(...to);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(thickness, thickness, start.distanceTo(end)), metal);
      mesh.position.copy(start).add(end).multiplyScalar(0.5);
      mesh.lookAt(end);
      this.scene.add(mesh);
    };
    for (const side of [-1, 1]) {
      strut([side * 0.92, -0.2, 0.85], [side * 0.55, 0.55, 1.0], 0.05);
      strut([side * 0.55, 0.55, 1.0], [side * 0.62, 0.62, -0.3], 0.04);
      strut([side * 0.95, -0.3, 0.85], [side * 1.0, -0.25, -0.4], 0.06);
    }
    strut([-0.55, 0.55, 1.0], [0.55, 0.55, 1.0], 0.04);
    strut([0, 0.57, 1.0], [0, 0.66, -0.3], 0.035);
  }

  /** An invisible, generous box that the pointer or a finger can hit. */
  private hitBox(parent: THREE.Object3D, part: CockpitPart, size: [number, number, number], position: [number, number, number]): void {
    const box = new THREE.Mesh(new THREE.BoxGeometry(...size));
    box.position.set(...position);
    box.visible = false;
    box.userData.part = part;
    parent.add(box);
    this.hitBoxes.push(box);
  }

  /** A painted name plate in front of a switch. */
  private label(dash: THREE.Object3D, id: SwitchId | 'drive', x: number, z: number, onPanelFace: (mesh: THREE.Mesh) => void): void {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 52;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.106, 0.034), new THREE.MeshBasicMaterial({ map: texture, transparent: true, toneMapped: false }));
    plate.position.set(x, 0.034, z);
    onPanelFace(plate);
    dash.add(plate);
    this.labels.push({ canvas, texture, id });
    this.paintLabel(this.labels[this.labels.length - 1]!);
  }

  private paintLabel(label: { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; id: SwitchId | 'drive' }): void {
    const context = label.canvas.getContext('2d')!;
    context.clearRect(0, 0, 160, 52); // the plate is see-through: a relabel must not paint over the old word
    context.fillStyle = 'rgba(10,14,22,0.9)';
    context.fillRect(0, 0, 160, 52);
    context.fillStyle = '#d8e6ff';
    context.font = 'bold 27px system-ui, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(text(`switch.${label.id}`), 80, 27, 154);
    label.texture.needsUpdate = true;
  }

  /** Repaints the switch name plates (after a language change). */
  relabel(): void {
    for (const label of this.labels) this.paintLabel(label);
  }

  /** Where the dashboard's top edge is on screen (CSS pixels from the top); the screen height when it is out of sight. */
  windowBottom(height: number): number {
    const lip = this.dashLip.clone().project(this.camera);
    return lip.z > 1 || lip.y < -1 ? height : Math.max(height * 0.3, ((1 - lip.y) / 2) * height);
  }

  /** Which part is under a screen point (normalised device coordinates, -1..1). */
  pick(deviceX: number, deviceY: number): CockpitPart | null {
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(deviceX, deviceY), this.camera);
    const hits = raycaster.intersectObjects(this.hitBoxes, false);
    // A switch beats the dash it sits on.
    const best = hits.find((hit) => hit.object.userData.part !== 'dash') ?? hits[0];
    return (best?.object.userData.part as CockpitPart | undefined) ?? null;
  }

  /** Moves every lever, light and screen to match the world. */
  update(world: World, headRotation: THREE.Quaternion, stick: { pitch: number; yaw: number }, hovered: CockpitPart | null, warning: boolean, seconds: number): void {
    const ship = world.ship;
    this.camera.quaternion.copy(FACE_FORWARD).multiply(headRotation);
    const powered = ship.switches.power;
    for (const [id, { pivot, cap }] of this.switches) {
      const on = ship.switches[id];
      pivot.rotation.x += ((on ? -0.5 : 0.5) - pivot.rotation.x) * 0.3;
      cap.emissive.set(on ? 0x40ff80 : 0xff5040);
      cap.emissiveIntensity = (powered || id === 'power' ? (on ? 2.2 : 0.5) : 0.05) + (hovered === id ? 1.5 : 0);
    }
    const drive = ship.drive;
    this.driveButton.emissiveIntensity = !powered ? 0.05 : drive === 'on' ? 3 : drive === 'charging' ? 1 + Math.sin(seconds * 12) : 0.5;
    this.driveButton.emissiveIntensity += hovered === 'drive' ? 1.5 : 0;
    this.throttlePivot.rotation.x = ship.throttle * 0.8;
    this.stick.rotation.set(-stick.pitch * 0.35, 0, -stick.yaw * 0.35);
    this.warningLamp.emissiveIntensity = warning && Math.sin(seconds * 8) > 0 ? 4 : 0.05;

    // Sunlight comes from the sun's real direction, expressed in the ship's frame.
    const toSun = new THREE.Vector3(-ship.position.x, -ship.position.y, -ship.position.z).normalize();
    const shipRotation = new THREE.Quaternion(ship.orientation.x, ship.orientation.y, ship.orientation.z, ship.orientation.w);
    this.sunLight.position.copy(toSun.applyQuaternion(shipRotation.invert()));

    // Repaint the instrument screen about ten times a second (it is a canvas texture).
    if (--this.framesUntilScreen <= 0) {
      this.framesUntilScreen = 6;
      const context = this.screenCanvas.getContext('2d')!;
      if (powered) this.paintScreen(context, 512, 256);
      else {
        context.fillStyle = '#05070b';
        context.fillRect(0, 0, 512, 256);
      }
      this.screenTexture.needsUpdate = true;
    }
  }
}
