// Every 3D model in the game, built from code: no model, texture or image files.
//
// Planets, the sun and the sky are shaders (noise painted on the GPU, so they stay
// sharp at any distance and cost no download). Ships, stations and drones are built
// from Three.js primitives with a few shared materials. Parts that move are tagged in
// `userData` and animated by scene.ts:
//   userData.spin  = radians per second around the part's local Z axis
//   userData.blink = seconds per blink cycle (navigation lights)

import * as THREE from 'three';
import type { Body, Hull, StationLook } from '../content';
import type { DroneKind } from '../sim/combat';
import { seededRandom } from '../math';

// ---- shared shader code -----------------------------------------------------------------

/** 3D value noise and its fractal sum, used by the planet, sun and sky shaders. */
const NOISE_GLSL = /* glsl */ `
  float hashPoint(vec3 point) {
    point = fract(point * 0.3183099 + 0.1);
    point *= 17.0;
    return fract(point.x * point.y * point.z * (point.x + point.y + point.z));
  }
  float valueNoise(vec3 point) {
    vec3 cell = floor(point);
    vec3 inside = fract(point);
    inside = inside * inside * (3.0 - 2.0 * inside);
    return mix(
      mix(mix(hashPoint(cell), hashPoint(cell + vec3(1, 0, 0)), inside.x),
          mix(hashPoint(cell + vec3(0, 1, 0)), hashPoint(cell + vec3(1, 1, 0)), inside.x), inside.y),
      mix(mix(hashPoint(cell + vec3(0, 0, 1)), hashPoint(cell + vec3(1, 0, 1)), inside.x),
          mix(hashPoint(cell + vec3(0, 1, 1)), hashPoint(cell + vec3(1, 1, 1)), inside.x), inside.y),
      inside.z);
  }
  float fractalNoise(vec3 point) {
    float total = 0.0;
    float strength = 0.5;
    for (int octave = 0; octave < 5; octave++) {
      total += strength * valueNoise(point);
      point *= 2.03;
      strength *= 0.5;
    }
    return total;
  }
`;

const SURFACE_VERTEX = /* glsl */ `
  varying vec3 surfacePoint;
  varying vec3 worldNormal;
  varying vec3 worldPosition;
  void main() {
    surfacePoint = normalize(position);
    worldNormal = normalize(mat3(modelMatrix) * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    worldPosition = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const STYLE_NUMBER: Record<Body['look'], number> = { rock: 0, lava: 1, ocean: 2, gas: 3, ice: 4, sun: 5 };

/** Shader uniforms that change every frame (time) are shared by every planet. */
export const sharedTime = { value: 0 };

// ---- planets, moons, the sun ---------------------------------------------------------

/** A planet or moon: noise-painted surface lit by the sun at the origin, plus an atmosphere glow. */
export function buildPlanet(body: Body): THREE.Group {
  const group = new THREE.Group();
  const surface = new THREE.ShaderMaterial({
    uniforms: {
      colorLow: { value: new THREE.Color(body.colors[0]) },
      colorHigh: { value: new THREE.Color(body.colors[1]) },
      surfaceStyle: { value: STYLE_NUMBER[body.look] },
      seed: { value: (body.radius % 97) / 7 },
      time: sharedTime,
    },
    vertexShader: SURFACE_VERTEX,
    fragmentShader: /* glsl */ `
      uniform vec3 colorLow;
      uniform vec3 colorHigh;
      uniform float surfaceStyle;
      uniform float seed;
      uniform float time;
      varying vec3 surfacePoint;
      varying vec3 worldNormal;
      varying vec3 worldPosition;
      ${NOISE_GLSL}
      void main() {
        vec3 point = surfacePoint * 3.0 + seed;
        float height = fractalNoise(point);
        vec3 color;
        float glow = 0.0;
        float shine = 0.0;
        if (surfaceStyle < 0.5) {
          // Rock: plains and highlands with fine grit.
          color = mix(colorLow, colorHigh, smoothstep(0.3, 0.7, height)) * (0.7 + 0.6 * fractalNoise(point * 5.0));
        } else if (surfaceStyle < 1.5) {
          // Lava: a dark crust split by glowing cracks that shine on the night side too.
          float crack = pow(1.0 - abs(fractalNoise(point * 2.0) * 2.0 - 1.0), 10.0);
          color = colorLow * (0.5 + 0.8 * height);
          glow = crack * 2.0;
        } else if (surfaceStyle < 2.5) {
          // Ocean world: seas, continents, ice caps and drifting clouds.
          float land = smoothstep(0.5, 0.53, height);
          vec3 sea = colorLow * (0.6 + 0.7 * fractalNoise(point * 2.0));
          vec3 ground = mix(colorHigh, vec3(0.55, 0.45, 0.3), fractalNoise(point * 3.0));
          color = mix(sea, ground, land);
          float ice = smoothstep(0.78, 0.86, abs(surfacePoint.y) + height * 0.15);
          color = mix(color, vec3(0.95), ice);
          shine = (1.0 - land) * (1.0 - ice);
          float cloud = smoothstep(0.55, 0.78, fractalNoise(point * 1.6 + vec3(time * 0.004, 0.0, 0.0)));
          color = mix(color, vec3(1.0), cloud * 0.9);
          shine *= 1.0 - cloud;
        } else if (surfaceStyle < 3.5) {
          // Gas giant: swirling bands.
          float swirl = fractalNoise(point * 1.5 + vec3(0.0, 0.0, time * 0.003));
          float band = sin(surfacePoint.y * 16.0 + swirl * 5.0 + seed);
          color = mix(colorLow, colorHigh, band * 0.5 + 0.5) * (0.8 + 0.4 * fractalNoise(point * 6.0));
        } else {
          // Ice: pale plains crossed by bright cracks.
          float crack = pow(1.0 - abs(fractalNoise(point * 3.0) * 2.0 - 1.0), 14.0);
          color = mix(colorLow, colorHigh, height) + crack * 0.35;
          shine = 0.4;
        }
        vec3 normal = normalize(worldNormal);
        vec3 toSun = normalize(-worldPosition);
        float daylight = smoothstep(-0.12, 0.3, dot(normal, toSun));
        vec3 toEye = normalize(cameraPosition - worldPosition);
        float glint = pow(max(dot(reflect(-toSun, normal), toEye), 0.0), 40.0) * shine * daylight;
        gl_FragColor = vec4(color * (0.025 + daylight * 1.15) + glint * 0.7 + colorHigh * glow, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  group.add(new THREE.Mesh(new THREE.SphereGeometry(body.radius, 96, 64), surface));

  if (body.look !== 'rock') {
    const glowColor = body.look === 'lava' ? 0xff7a3a : body.look === 'gas' ? body.colors[1] : 0x7cc8ff;
    group.add(atmosphere(body.radius * (body.look === 'gas' ? 1.03 : 1.05), glowColor));
  }
  if (body.rings) group.add(planetRings(body.radius, body.colors));
  return group;
}

/** A soft rim of light around a planet, brighter on its sunny side. */
function atmosphere(radius: number, color: number): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    uniforms: { glowColor: { value: new THREE.Color(color) } },
    vertexShader: SURFACE_VERTEX,
    fragmentShader: /* glsl */ `
      uniform vec3 glowColor;
      varying vec3 worldNormal;
      varying vec3 worldPosition;
      void main() {
        vec3 normal = normalize(worldNormal);
        vec3 toEye = normalize(cameraPosition - worldPosition);
        float rim = pow(1.0 - abs(dot(normal, toEye)), 3.0);
        float sunny = 0.25 + 0.75 * smoothstep(-0.3, 0.4, dot(normal, normalize(-worldPosition)));
        gl_FragColor = vec4(glowColor * rim * sunny * 1.6, rim * sunny);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
  });
  return new THREE.Mesh(new THREE.SphereGeometry(radius, 64, 48), material);
}

/** A flat, banded ring system, tilted a little so it reads as a ring from the orbital plane. */
function planetRings(radius: number, colors: [number, number]): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    uniforms: { colorLow: { value: new THREE.Color(colors[0]) }, colorHigh: { value: new THREE.Color(colors[1]) }, innerRadius: { value: radius * 1.35 } },
    vertexShader: /* glsl */ `
      varying vec3 localPosition;
      varying vec3 worldPosition;
      void main() {
        localPosition = position;
        worldPosition = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * viewMatrix * vec4(worldPosition, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 colorLow;
      uniform vec3 colorHigh;
      uniform float innerRadius;
      varying vec3 localPosition;
      varying vec3 worldPosition;
      ${NOISE_GLSL}
      void main() {
        float across = length(localPosition.xy) / innerRadius;
        float bands = valueNoise(vec3(across * 40.0, 0.0, 0.0)) * 0.7 + valueNoise(vec3(across * 9.0, 3.0, 0.0)) * 0.6;
        float edges = smoothstep(1.0, 1.06, across) * (1.0 - smoothstep(1.62, 1.7, across));
        vec3 color = mix(colorLow, colorHigh, bands);
        gl_FragColor = vec4(color * 1.1, edges * bands * 0.8);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(radius * 1.35, radius * 2.3, 160, 1), material);
  ring.rotation.set(-Math.PI / 2 + 0.35, 0.2, 0);
  return ring;
}

/** The sun: a boiling surface and a wide corona glow. */
export function buildSun(body: Body): THREE.Group {
  const group = new THREE.Group();
  const surface = new THREE.ShaderMaterial({
    uniforms: { time: sharedTime },
    vertexShader: SURFACE_VERTEX,
    fragmentShader: /* glsl */ `
      uniform float time;
      varying vec3 surfacePoint;
      varying vec3 worldNormal;
      varying vec3 worldPosition;
      ${NOISE_GLSL}
      void main() {
        float boil = fractalNoise(surfacePoint * 7.0 + vec3(time * 0.05));
        float edge = abs(dot(normalize(worldNormal), normalize(cameraPosition - worldPosition)));
        vec3 color = mix(vec3(2.0, 0.75, 0.15), vec3(2.6, 2.0, 0.8), boil) * (0.6 + 0.4 * edge);
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  group.add(new THREE.Mesh(new THREE.SphereGeometry(body.radius, 64, 48), surface));
  const corona = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture('255,200,120'), blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
  corona.scale.setScalar(body.radius * 5);
  group.add(corona);
  return group;
}

// ---- the sky ----------------------------------------------------------------------------

/** Faint nebulae, a milky band and a few thousand stars. Follows the camera so it is always "infinitely" far. */
export function buildSky(starCount: number): THREE.Group {
  const group = new THREE.Group();
  const nebula = new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      varying vec3 direction;
      void main() {
        direction = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 direction;
      ${NOISE_GLSL}
      void main() {
        float band = exp(-pow(dot(direction, normalize(vec3(0.3, 1.0, 0.2))) * 3.2, 2.0));
        float clouds = fractalNoise(direction * 3.0);
        float wisps = fractalNoise(direction * 9.0 + 4.0);
        vec3 color = mix(vec3(0.02, 0.05, 0.12), vec3(0.18, 0.07, 0.22), clouds);
        color += vec3(0.25, 0.22, 0.3) * band * wisps * 0.55;
        color += vec3(0.0, 0.12, 0.14) * smoothstep(0.55, 0.8, clouds) * 0.6;
        gl_FragColor = vec4(color * 0.6, 1.0);
        #include <colorspace_fragment>
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
  });
  group.add(new THREE.Mesh(new THREE.SphereGeometry(900000, 48, 32), nebula));

  const random = seededRandom(7);
  const positions: number[] = [];
  const colors: number[] = [];
  for (let index = 0; index < starCount; index++) {
    // Uniform over the sphere, with extra stars along the milky band.
    let direction = new THREE.Vector3(random() * 2 - 1, random() * 2 - 1, random() * 2 - 1).normalize();
    if (random() < 0.35) direction = new THREE.Vector3(direction.x, direction.y * 0.15, direction.z).applyAxisAngle(new THREE.Vector3(1, 0, 0.6).normalize(), 0.28).normalize();
    positions.push(direction.x * 850000, direction.y * 850000, direction.z * 850000);
    const warmth = random();
    const brightness = 0.4 + random() ** 3 * 1.6;
    colors.push(brightness * (0.8 + warmth * 0.2), brightness * 0.9, brightness * (1 - warmth * 0.3));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const stars = new THREE.Points(geometry, new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, depthWrite: false, toneMapped: false }));
  group.add(stars);
  group.renderOrder = -1;
  return group;
}

// ---- shared materials and little helpers ------------------------------------------------

export const MATERIALS = {
  hull: new THREE.MeshStandardMaterial({ color: 0xc9d1dd, metalness: 0.55, roughness: 0.42 }),
  dark: new THREE.MeshStandardMaterial({ color: 0x2b303b, metalness: 0.6, roughness: 0.55 }),
  glass: new THREE.MeshStandardMaterial({ color: 0x12324a, metalness: 0.9, roughness: 0.08, emissive: 0x0a2236, emissiveIntensity: 0.6 }),
  panel: new THREE.MeshStandardMaterial({ color: 0x1b2a55, metalness: 0.3, roughness: 0.35, emissive: 0x13306e, emissiveIntensity: 0.35 }),
  rock: new THREE.MeshStandardMaterial({ color: 0x7d7068, roughness: 0.95, metalness: 0.05, flatShading: true }),
};

/** A material that glows in `color` (lights, trims, engines). */
export function glowMaterial(color: number, strength = 2): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: 0x000000, emissive: color, emissiveIntensity: strength, toneMapped: false });
}

/** A soft round glow (radial gradient) — corona, engine flames, explosions. `rgb` is "r,g,b". */
export function glowTexture(rgb: string): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d')!;
  const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, `rgba(${rgb},1)`);
  gradient.addColorStop(0.25, `rgba(${rgb},0.45)`);
  gradient.addColorStop(1, `rgba(${rgb},0)`);
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Adds a mesh to `parent` at a position (and optional rotation) in one line. */
function part(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, position: [number, number, number], rotation: [number, number, number] = [0, 0, 0]): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...position);
  mesh.rotation.set(...rotation);
  parent.add(mesh);
  return mesh;
}

/** A small blinking navigation light. */
function navigationLight(parent: THREE.Object3D, color: number, position: [number, number, number], size: number, cycleSeconds: number): void {
  part(parent, new THREE.SphereGeometry(size, 8, 6), glowMaterial(color, 4), position).userData.blink = cycleSeconds;
}

// ---- stations ---------------------------------------------------------------------------

/**
 * A station, about 300 units across. Local +Z points away from the planet: that is
 * where the docking bay is and where ships launch.
 */
export function buildStation(look: StationLook, trimColor: number): THREE.Group {
  const station = new THREE.Group();
  const trim = glowMaterial(trimColor, 2.2);
  const { hull, dark, panel, glass } = MATERIALS;

  // Every station has a lit docking bay on its outward face.
  const bay = new THREE.Group();
  bay.position.z = 120;
  part(bay, new THREE.BoxGeometry(70, 40, 30), dark, [0, 0, 0]);
  part(bay, new THREE.TorusGeometry(26, 2.5, 8, 4), trim, [0, 0, 16], [0, 0, Math.PI / 4]);
  navigationLight(bay, 0x7cff9a, [-40, 0, 16], 3, 1.2);
  navigationLight(bay, 0x7cff9a, [40, 0, 16], 3, 1.2);
  station.add(bay);

  if (look === 'ring') {
    part(station, new THREE.SphereGeometry(34, 32, 24), hull, [0, 0, 0]);
    part(station, new THREE.CylinderGeometry(9, 9, 260, 16), dark, [0, 0, 0], [Math.PI / 2, 0, 0]);
    const wheel = new THREE.Group();
    wheel.userData.spin = 0.12;
    part(wheel, new THREE.TorusGeometry(130, 14, 16, 64), hull, [0, 0, 0]);
    part(wheel, new THREE.TorusGeometry(130, 3, 6, 64), trim, [0, 0, 12]);
    for (let spoke = 0; spoke < 4; spoke++) part(wheel, new THREE.BoxGeometry(250, 7, 7), dark, [0, 0, 0], [0, 0, (spoke * Math.PI) / 4]);
    for (let window = 0; window < 12; window++) {
      const angle = (window / 12) * Math.PI * 2;
      part(wheel, new THREE.BoxGeometry(8, 8, 30), glass, [Math.cos(angle) * 130, Math.sin(angle) * 130, 0]);
    }
    station.add(wheel);
    for (const side of [-1, 1]) part(station, new THREE.BoxGeometry(150, 1.5, 50), panel, [side * 110, 0, -120]);
  } else if (look === 'spire') {
    part(station, new THREE.CylinderGeometry(16, 28, 340, 20), hull, [0, 0, 0]);
    for (const height of [-100, 0, 100]) {
      const deck = part(station, new THREE.TorusGeometry(60 - Math.abs(height) * 0.15, 8, 12, 40), hull, [0, height, 0], [Math.PI / 2, 0, 0]);
      deck.userData.spin = height === 0 ? 0.2 : -0.1;
      part(station, new THREE.TorusGeometry(62 - Math.abs(height) * 0.15, 2, 6, 40), trim, [0, height + 6, 0], [Math.PI / 2, 0, 0]);
    }
    for (let dome = 0; dome < 5; dome++) {
      const angle = (dome / 5) * Math.PI * 2;
      part(station, new THREE.SphereGeometry(26, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), glowMaterial(0x6dff9a, 0.5), [Math.cos(angle) * 70, -150, Math.sin(angle) * 70]);
    }
    navigationLight(station, 0xffffff, [0, 178, 0], 6, 1.6);
    part(station, new THREE.BoxGeometry(14, 14, 110), dark, [0, 0, 60]);
  } else if (look === 'drill') {
    part(station, new THREE.BoxGeometry(150, 80, 110), hull, [0, 0, 0]);
    part(station, new THREE.BoxGeometry(152, 6, 112), trim, [0, 20, 0]);
    const drill = part(station, new THREE.ConeGeometry(45, 140, 12), dark, [0, 0, -125], [-Math.PI / 2, 0, 0]);
    drill.userData.spin = 1.5;
    for (const side of [-1, 1]) {
      part(station, new THREE.BoxGeometry(12, 180, 12), dark, [side * 85, 30, -10]);
      part(station, new THREE.CylinderGeometry(10, 12, 70, 12), dark, [side * 40, 75, 30]);
      navigationLight(station, 0xffa040, [side * 85, 122, -10], 5, 1.0);
    }
    for (let tank = 0; tank < 3; tank++) part(station, new THREE.SphereGeometry(22, 16, 12), hull, [-50 + tank * 50, -55, 20]);
  } else if (look === 'crystal') {
    part(station, new THREE.TorusGeometry(90, 10, 12, 48), hull, [0, 0, 0]);
    const crystals = new THREE.Group();
    crystals.userData.spin = 0.15;
    const random = seededRandom(trimColor);
    for (let crystal = 0; crystal < 9; crystal++) {
      const size = 25 + random() * 40;
      const mesh = part(crystals, new THREE.OctahedronGeometry(size, 0), glowMaterial(trimColor, 0.9), [(random() - 0.5) * 120, (random() - 0.5) * 120, (random() - 0.5) * 60]);
      mesh.scale.set(0.5, 1.6, 0.5);
      mesh.rotation.set(random() * 3, random() * 3, random() * 3);
    }
    station.add(crystals);
    part(station, new THREE.SphereGeometry(30, 24, 16), glass, [0, 0, 0]);
  } else {
    // depot: a truss frame carrying stacked containers and fuel tanks
    for (const x of [-90, 0, 90]) part(station, new THREE.CylinderGeometry(5, 5, 260, 8), dark, [x, 0, 0], [Math.PI / 2, 0, 0]);
    part(station, new THREE.BoxGeometry(200, 8, 8), dark, [0, 0, -100]);
    part(station, new THREE.BoxGeometry(200, 8, 8), dark, [0, 0, 100]);
    const containerColors = [0xd96a6a, 0x6ac3d9, 0xd9b46a, 0x74c78a, 0x8f7ad9];
    for (let index = 0; index < 14; index++) {
      const material = new THREE.MeshStandardMaterial({ color: containerColors[index % 5]!, metalness: 0.3, roughness: 0.6 });
      part(station, new THREE.BoxGeometry(40, 26, 26), material, [-60 + (index % 4) * 40, -30 + Math.floor(index / 4) * 28, -40 + (index % 3) * 30]);
    }
    for (const side of [-1, 1]) part(station, new THREE.SphereGeometry(32, 20, 14), hull, [side * 120, 40, 40]);
    navigationLight(station, 0xff4040, [0, 70, -100], 5, 1.4);
  }
  return station;
}

// ---- ships ------------------------------------------------------------------------------

export interface ShipModel {
  group: THREE.Group;
  /** Landing legs: shown when the gear is down. */
  gear: THREE.Group;
  /** Gun barrels: slide out when the guns are deployed. */
  guns: THREE.Group;
  /** Engine flames: scaled with the throttle. */
  flames: THREE.Sprite[];
  /** Headlight cones' mount (lights switch). */
  lamps: THREE.Group;
}

/**
 * A ship built to a hull's proportions. Nose along +Z. The paint colour covers the
 * main hull and the trim colour the wing tips, tail fin and engine rings; every ship
 * shares the glass canopy, glowing engines and the red (left) / green (right) wing-tip
 * lights real aircraft carry.
 */
export function buildShip(hull: Hull, paintColor: number, trimColor: number): ShipModel {
  const group = new THREE.Group();
  const { length, wingspan } = hull.model;
  const paint = new THREE.MeshStandardMaterial({ color: paintColor, metalness: 0.45, roughness: 0.38 });
  const trim = new THREE.MeshStandardMaterial({ color: trimColor, metalness: 0.5, roughness: 0.35 });
  const { dark, glass } = MATERIALS;
  const bulk = { hopper: 1, spark: 0.75, mule: 1.25, dart: 0.8, anvil: 1.35, atlas: 1.2 }[hull.id];

  // Fuselage: a lathe profile, tapering to the nose.
  const profile: THREE.Vector2[] = [];
  for (let step = 0; step <= 12; step++) {
    const along = step / 12;
    const radius = (length * 0.11 * bulk) * Math.sin(Math.min(1, (1 - along) * 1.25) * Math.PI * 0.5) ** 0.6 * (0.75 + 0.25 * along);
    profile.push(new THREE.Vector2(Math.max(radius, 0.05), (along - 0.45) * length));
  }
  const fuselage = part(group, new THREE.LatheGeometry(profile, 20), paint, [0, 0, 0], [Math.PI / 2, 0, 0]);
  fuselage.scale.set(1, 1, 0.8);
  part(group, new THREE.SphereGeometry(length * 0.08 * bulk, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), glass, [0, length * 0.06, length * 0.18]).scale.set(1, 0.7, 2.2);

  // Wings: a swept trapezoid, extruded thin, mirrored.
  const sweep = hull.id === 'dart' ? 0.45 : hull.id === 'spark' ? 0.35 : 0.2;
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, length * 0.15);
  wingShape.lineTo(wingspan * 0.5, length * (0.05 - sweep));
  wingShape.lineTo(wingspan * 0.5, length * (-0.08 - sweep));
  wingShape.lineTo(0, -length * 0.3);
  const wingGeometry = new THREE.ExtrudeGeometry(wingShape, { depth: 0.5 * bulk, bevelEnabled: false });
  for (const side of [1, -1]) {
    const wing = part(group, wingGeometry, paint, [0, -length * 0.02, 0], [Math.PI / 2, 0, 0]);
    wing.scale.x = side;
    const tip: [number, number, number] = [side * wingspan * 0.5, -length * 0.02, length * (-0.02 - sweep)];
    part(group, new THREE.BoxGeometry(0.35, 0.6, length * 0.2), trim, tip);
    // Port (left, +X) is red, starboard (right, -X) is green.
    part(group, new THREE.SphereGeometry(0.28, 8, 6), glowMaterial(side > 0 ? 0xff3030 : 0x30ff60, 4), [tip[0], tip[1] + 0.4, tip[2]]);
  }
  navigationLight(group, 0xffffff, [0, length * 0.12, -length * 0.42], 0.25, 1.1);

  // Tail fin.
  part(group, new THREE.BoxGeometry(0.4, length * 0.16, length * 0.18), trim, [0, length * 0.12, -length * 0.36], [-0.35, 0, 0]);

  // Engines: a single central one on the light starters, one per side on the rest.
  const engineSides = hull.id === 'hopper' || hull.id === 'spark' ? [0] : [-1, 1];
  const flames: THREE.Sprite[] = [];
  const flameMaterial = new THREE.SpriteMaterial({ map: glowTexture('120,220,255'), blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  for (const side of engineSides) {
    const x = side * wingspan * 0.16;
    part(group, new THREE.CylinderGeometry(length * 0.055, length * 0.07, length * 0.28, 16), dark, [x, 0, -length * 0.4], [Math.PI / 2, 0, 0]);
    part(group, new THREE.CircleGeometry(length * 0.05, 16), glowMaterial(0x66ccff, 3), [x, 0, -length * 0.545], [0, Math.PI, 0]);
    part(group, new THREE.TorusGeometry(length * 0.066, length * 0.012, 6, 20), trim, [x, 0, -length * 0.53]);
    const flame = new THREE.Sprite(flameMaterial);
    flame.position.set(x, 0, -length * 0.6);
    group.add(flame);
    flames.push(flame);
  }
  if (hull.id === 'atlas' || hull.id === 'mule') {
    const pod = hull.id === 'mule' ? 0.7 : 1;
    for (const side of [-1, 1]) part(group, new THREE.BoxGeometry(length * 0.14 * pod, length * 0.12 * pod, length * 0.5 * pod), paint, [side * length * 0.17, -length * 0.03, -length * 0.05]);
  }
  if (hull.id === 'anvil') part(group, new THREE.BoxGeometry(length * 0.3, length * 0.05, length * 0.45), dark, [0, length * 0.09, -length * 0.08]);

  const gear = new THREE.Group();
  for (const [x, z] of [[0, length * 0.25], [wingspan * 0.18, -length * 0.15], [-wingspan * 0.18, -length * 0.15]] as [number, number][]) {
    part(gear, new THREE.CylinderGeometry(0.15, 0.15, length * 0.13, 6), dark, [x, -length * 0.13, z]);
    part(gear, new THREE.CylinderGeometry(0.5, 0.5, 0.15, 10), dark, [x, -length * 0.2, z]);
  }
  group.add(gear);

  const guns = new THREE.Group();
  for (const side of [-1, 1]) part(guns, new THREE.CylinderGeometry(0.18, 0.22, length * 0.3, 8), dark, [side * wingspan * 0.28, -length * 0.05, length * 0.05], [Math.PI / 2, 0, 0]);
  group.add(guns);

  const lamps = new THREE.Group();
  for (const side of [-1, 1]) part(lamps, new THREE.SphereGeometry(0.3, 8, 6), glowMaterial(0xfff4d6, 5), [side * length * 0.06, -length * 0.03, length * 0.52]);
  group.add(lamps);
  return { group, gear, guns, flames, lamps };
}

// ---- drones, rocks, canisters ------------------------------------------------------------

export interface DroneModel {
  group: THREE.Group;
  /** The eye's material: scene.ts brightens it through the wind-up before each shot. */
  eye: THREE.MeshStandardMaterial;
}

/** A lost (orange, rounded) or wild (red, spiky) mining drone with one big eye; a school target is a green buoy. */
export function buildDrone(kind: DroneKind): DroneModel {
  const group = new THREE.Group();
  const color = kind === 'wild' ? 0xff3b3b : kind === 'target' ? 0x6dff9a : 0xffa040;
  part(group, new THREE.IcosahedronGeometry(6, kind === 'wild' ? 0 : 1), kind === 'target' ? MATERIALS.hull : MATERIALS.dark, [0, 0, 0]);
  const eye = glowMaterial(color, 1);
  part(group, new THREE.SphereGeometry(2.4, 16, 12), eye, [0, 0, 5]);
  const halo = part(group, new THREE.TorusGeometry(8.5, 0.6, 6, 28), glowMaterial(color, 1.2), [0, 0, 0]);
  halo.userData.spin = 2;
  if (kind === 'wild') {
    for (let spike = 0; spike < 6; spike++) {
      const angle = (spike / 6) * Math.PI * 2;
      part(group, new THREE.ConeGeometry(1.2, 6, 6), MATERIALS.dark, [Math.cos(angle) * 6, Math.sin(angle) * 6, -1], [0, 0, angle - Math.PI / 2]);
    }
  } else {
    part(group, new THREE.CylinderGeometry(0.2, 0.2, 7, 4), MATERIALS.dark, [0, 7, -1]);
    navigationLight(group, color, [0, 10.5, -1], 0.7, 0.8);
  }
  return { group, eye };
}

/** A lumpy rock: an icosphere pushed in and out by noise. A few variants are enough for the whole belt. */
export function rockGeometry(seed: number): THREE.BufferGeometry {
  const geometry = new THREE.IcosahedronGeometry(1, 2);
  const random = seededRandom(seed);
  const bumps = Array.from({ length: 6 }, () => new THREE.Vector3(random() * 2 - 1, random() * 2 - 1, random() * 2 - 1).normalize());
  const positions = geometry.getAttribute('position');
  const point = new THREE.Vector3();
  for (let index = 0; index < positions.count; index++) {
    point.fromBufferAttribute(positions, index).normalize();
    let height = 1;
    for (const bump of bumps) height += Math.max(0, point.dot(bump)) ** 3 * (random() * 0.05 + 0.18) - 0.06;
    point.multiplyScalar(height);
    positions.setXYZ(index, point.x * 1.15, point.y * 0.85, point.z);
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** A salvage canister: a small crate with a glowing band, so it is easy to spot. */
export function buildCanister(): THREE.Group {
  const group = new THREE.Group();
  part(group, new THREE.BoxGeometry(4, 4, 6), MATERIALS.hull, [0, 0, 0]);
  part(group, new THREE.BoxGeometry(4.3, 4.3, 1), glowMaterial(0xffc04a, 2.5), [0, 0, 0]);
  return group;
}
