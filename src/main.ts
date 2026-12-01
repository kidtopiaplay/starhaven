// Starts the game, runs the frame loop, and walks a pilot through the screens:
//
//   title → pilots (three save slots) → academy → pilot school (flown in the real game)
//   → the license (name, look, ship, class) → the station → flying.
//
// The simulation advances in fixed 1/60-second steps, however fast the screen draws, so
// physics behaves the same on a phone and a gaming PC — and it stands still while any
// menu is open, so pause really pauses. Events from each step go to the renderer, the
// HUD, the sound, the license stamps and pilot school. The game saves on docking, every
// few seconds in flight, and when the tab is hidden.

import { Sound } from './audio';
import { Input } from './input';
import { SceneRenderer } from './render/scene';
import { deleteSlot, loadSettings, loadSlot, saveSettings, saveSlot, type Settings } from './save';
import type { GameEvent } from './sim/events';
import { currentLesson, nextLesson } from './sim/school';
import { World } from './sim/world';
import { detectLanguage, nameOf, setLanguage, text } from './text';
import { Hud } from './ui/hud';
import { Menus } from './ui/menus';
import { StampTray, licenseFrom } from './ui/pilot';
import './style.css';

const STEP_SECONDS = 1 / 60;
const AUTOSAVE_SECONDS = 5;

const host = document.querySelector<HTMLElement>('#app')!;
const settings: Settings = loadSettings();
setLanguage(settings.language ?? detectLanguage());
document.title = text('title');

/** The pilot being played, or null on the title screen (which shows the last pilot's ship). */
let slot: number | null = null;
let world = worldFor(settings.lastSlot);
/** What the pilot has done since the current lesson began (see sim/school.ts). */
const seen = new Set<string>();

function worldFor(index: number | null): World {
  const fresh = new World('simple');
  const saved = index === null ? null : loadSlot(index);
  if (saved) fresh.restore(saved);
  return fresh;
}

const canvas = document.createElement('canvas');
host.append(canvas);
// Created before the renderer, which paints the cockpit screen through the HUD.
let hud: Hud;
const scene = new SceneRenderer(canvas, (context, width, height) => hud.paintInstruments(context, width, height));
const sound = new Sound();
const input: Input = new Input(canvas, {
  menuOpen: () => menus.isOpen,
  menuKey: (key) => {
    if (key === 'view') return toggleView();
    if (key === 'sound') return changeSettings({ sound: !settings.sound });
    const screen = menus.screen;
    // On every screen but pause and the map, Escape and B mean "back".
    if (screen !== null && screen !== 'pause' && screen !== 'map') return key === 'pause' || key === 'back' ? menus.back() : undefined;
    if (key === 'back' || screen === key) return menus.close();
    if (key === 'map') seen.add('map');
    menus.show(key === 'map' ? 'map' : 'pause');
  },
  pickCockpit: (x, y) => scene.pickCockpit(x, y, innerWidth, innerHeight),
  currentThrottle: () => world.ship.throttle,
  thrustersOn: () => world.ship.switches.thrusters,
  chaseView: () => scene.view === 'chase',
});
hud = new Hud(host, input, (what) => (what === 'view' ? toggleView() : menus.show(what)), () => advanceLesson(false));
const stamps = new StampTray(host, () => ({ license: world.pilot.license, pilot: world.pilot, mode: world.mode }));
const menus: Menus = new Menus(host, () => world, settings, {
  playing: () => slot !== null,
  device: () => input.device,
  playSlot(index) {
    slot = settings.lastSlot = index;
    world = worldFor(index);
    persist();
    enterGame();
  },
  newPilot(index) {
    slot = settings.lastSlot = index;
    world = new World('simple');
    persist();
    menus.show('academy');
  },
  deleteSlot(index) {
    deleteSlot(index);
    if (settings.lastSlot === index) settings.lastSlot = null;
    saveSettings(settings);
  },
  startSchool() {
    world.startSchool();
    seen.clear();
    persist();
    menus.close();
  },
  leaveSchool: graduate,
  skipLesson: () => advanceLesson(false),
  signLicense(draft) {
    const license = world.pilot.license;
    if (license) world.pilot.license = licenseFrom(draft, license.number);
    else world.issueLicense(licenseFrom(draft), draft.mode, world.pilot.hull);
    persist();
    menus.show(license ? 'station' : 'license', { tab: 'pilot' });
  },
  quitToTitle() {
    persist();
    slot = null;
    menus.show('title');
  },
  changeSettings,
  launch: () => world.undock(dispatch),
  tow: () => world.callTow(dispatch),
  emit: dispatch,
  changed: persist,
});

/** Opens a freshly loaded pilot where they left off: in school, making a license, docked or flying. */
function enterGame(): void {
  seen.clear();
  const lesson = currentLesson(world);
  if (lesson) {
    lesson.begin?.(world); // practice targets are not saved, so they are set up again
    return world.dockedAt && lesson.id === 'dock' ? graduate() : menus.close();
  }
  if (!world.pilot.license) return menus.show('creator');
  if (world.dockedAt) menus.show('station');
  else menus.close();
}

function toggleView(): void {
  seen.add('view');
  changeSettings({ view: settings.view === 'cockpit' ? 'chase' : 'cockpit' });
}

function changeSettings(change: Partial<Settings>): void {
  Object.assign(settings, change);
  if (change.language) {
    setLanguage(change.language);
    document.title = text('title');
    scene.cockpit.relabel();
    hud.relabel();
  }
  scene.view = settings.view;
  scene.setQuality(settings.quality === 'low' ? 'low' : 'high');
  sound.setEnabled(settings.sound);
  menus.render();
  persist();
}

function persist(): void {
  saveSettings(settings);
  if (slot !== null) saveSlot(slot, world.serialize());
}

// ---- pilot school ----------------------------------------------------------------------------

/** Moves on to the next lesson, passed or skipped. After the last one comes the license. */
function advanceLesson(passed: boolean): void {
  seen.clear();
  if (passed) hud.lessonPassed();
  if (nextLesson(world)) graduate();
  persist();
}

/** School is over (passed, or skipped): back at the home station to make the license. */
function graduate(): void {
  world.finishSchool();
  persist();
  menus.show('creator');
}

/** Remembers what the pilot did, for the lesson tests ("boost", "assist-off", "drive-on"…). */
function notice(event: GameEvent): void {
  if (event.type === 'switch') seen.add(`${event.id}-${event.on ? 'on' : 'off'}`);
  else if (event.type === 'drive') seen.add(`drive-${event.state}`);
  else seen.add(event.type);
}

// ---- events ----------------------------------------------------------------------------------

function dispatch(event: GameEvent): void {
  scene.handle(event);
  hud.handle(event, world);
  sound.handle(event);
  if (world.training) notice(event);
  // The license at work: shown at the station gate, on a signed job and on a finished one.
  if (event.type === 'docked' && !world.training) stamps.show(text('stamp.id'), text('stamp.welcome', { station: nameOf(event.station) }));
  if (event.type === 'mission' && event.state === 'started') {
    stamps.show(text(world.mission?.kind === 'courier' ? 'stamp.delivery' : 'stamp.signed'), text('mission.reward', { reward: world.mission?.reward ?? 0 }));
  }
  if (event.type === 'mission' && event.state === 'done') stamps.show(text(event.delivery ? 'stamp.delivered' : 'stamp.done'), text('stamp.paid', { reward: event.reward ?? 0 }));
  if (event.type === 'docked') {
    // Pilot school's last lesson ends at the dock, and the license screen opens instead.
    if (!(world.training && currentLesson(world)?.id === 'dock')) menus.show('station');
    persist();
  }
  if (event.type === 'undocked') {
    menus.close();
    persist();
  }
}

// ---- start-up --------------------------------------------------------------------------

changeSettings({});
menus.show('title');

const resize = () => {
  scene.resize(innerWidth, innerHeight);
  hud.resize(innerWidth, innerHeight);
};
addEventListener('resize', resize);
resize();
for (const gesture of ['pointerdown', 'keydown']) addEventListener(gesture, () => sound.unlock());
document.addEventListener('visibilitychange', () => document.hidden && persist());
addEventListener('pagehide', persist);

// ---- the frame loop -----------------------------------------------------------------------

let last = performance.now();
let leftover = 0;
let sinceCollect = 0;
let controls = input.collect(0);
let sinceSave = 0;
let slowSeconds = 0;

function frame(now: number): void {
  requestAnimationFrame(frame);
  const seconds = Math.min((now - last) / 1000, 0.25);
  last = now;
  // Menus stop the clock: nothing moves, and nothing shoots, while a kid reads a screen.
  leftover = menus.isOpen ? 0 : leftover + seconds;
  sinceCollect += seconds;
  // Read the devices only when a step will run: on a 144 Hz screen many frames run no
  // step at all, and a key press read on such a frame would be lost.
  if (leftover >= STEP_SECONDS) {
    controls = input.collect(sinceCollect);
    sinceCollect = 0;
  }
  let steps = 0;
  while (leftover >= STEP_SECONDS && steps < 5) {
    for (const event of world.step(controls, STEP_SECONDS)) dispatch(event);
    if (controls.roll) seen.add('roll');
    if (controls.brake) seen.add('brake');
    // One-shot requests and lever nudges happen once, not once per step.
    controls.actions = [];
    controls.throttleChange = 0;
    controls.throttleTarget = null;
    leftover -= STEP_SECONDS;
    steps++;
  }
  if (steps === 5) leftover = 0; // a slow device skips time rather than falling behind forever

  if (world.training && !menus.isOpen) {
    if (Math.abs(input.look.yaw) + Math.abs(input.look.pitch) > 0.5) seen.add('look');
    if (currentLesson(world)?.done(world, seen)) advanceLesson(true);
  }

  const warning = world.ship.temperature > 0.9 || world.hullIntegrity < 0.3 || (world.mode === 'simulator' && world.ship.fuel < 0.15);
  scene.showcase = menus.showcase;
  scene.frame(world, input.look, controls, input.hovered, warning, seconds);
  hud.draw(world, scene, seconds, menus.isOpen);
  sound.frame(world, menus.isOpen);

  sinceSave += seconds;
  if (sinceSave > AUTOSAVE_SECONDS && !world.dockedAt && !menus.isOpen) {
    sinceSave = 0;
    persist();
  }
  // Automatic detail: drop the resolution if frames stay slow for three seconds.
  slowSeconds = seconds > 1 / 35 ? slowSeconds + seconds : Math.max(0, slowSeconds - seconds);
  if (settings.quality === 'auto' && slowSeconds > 3) scene.setQuality('low');
}
requestAnimationFrame(frame);

// For the browser test scripts in scripts/: read-only peeks at the running game.
Object.assign(window, { starhaven: { world: () => world, scene, input, menus, settings } });
