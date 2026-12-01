// Plays the BUILT game in a real (headless) browser and fails on anything broken: the
// main menu, a new pilot in slot 1, pilot school (lessons that pass by doing them, Skip,
// practice targets), the license, the Simulator pre-flight, a job signed with the license,
// keyboard-only flying, pause and map, the switch row in the view from behind, docking
// with the "ID verified" stamp, a reload that must bring the pilot back, and an older
// save moving into slot 1. Any console error fails the run too.
//
//   npm run build && npm run smoke            (serves dist/ itself)
//   node scripts/smoke.mjs http://host/path/  (or check a page that is already served)
//
// Run npx playwright install chromium once before running this test.

import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const given = process.argv[2];
const preview = given ? null : spawn('npx', ['vite', 'preview', '--port', '4317', '--strictPort'], { cwd: new URL('..', import.meta.url).pathname });
const url = given ?? 'http://localhost:4317/';
const failures = [];
const check = (ok, what) => (ok ? console.log(`  ok  ${what}`) : failures.push(what) && console.log(`  FAIL ${what}`));

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  await new Promise((resolve) => setTimeout(resolve, given ? 0 : 2500));
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('console', (message) => message.type() === 'error' && failures.push(`console: ${message.text()}`));
  page.on('pageerror', (error) => failures.push(`page error: ${error}`));
  await page.goto(url);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForTimeout(2000);
  const game = (read) => page.evaluate(read);
  const wait = (milliseconds) => page.waitForTimeout(milliseconds);
  // A deadline with polling, never a sleep: a slow software-rendered frame can outlast any fixed wait.
  const lessonReaches = (number) => page.waitForFunction((wanted) => window.starhaven.world().pilot.lesson === wanted, number, { timeout: 5000 }).then(() => true, () => false);

  check(await page.isVisible('.panel.title .logo'), 'the main menu opens first');
  await page.keyboard.press('Enter');
  check(await page.isVisible('.panel.slots'), 'Enter on Pilots shows the three slots');
  await page.click('.slot >> nth=0 >> button.primary');
  check(await page.isVisible('.panel.academy'), 'a new pilot is welcomed by the flight academy');
  await page.keyboard.press('Enter');
  await wait(400);
  check(await page.isVisible('.lesson'), 'pilot school starts in the cockpit with a lesson card');
  await page.keyboard.press('KeyO');
  check(await lessonReaches(1), 'switching on POWER passes the first lesson');
  await page.keyboard.press('KeyI');
  check(await lessonReaches(2), 'switching on the ENGINES passes the second');
  for (let skips = 0; skips < 9; skips++) await page.click('.lesson-skip');
  const targets = await game(() => window.starhaven.world().drones.filter((drone) => drone.kind === 'target').length);
  check(targets === 3, 'Skip moves on, and the laser lesson floats three practice targets');
  await page.keyboard.press('Escape');
  check(await page.isVisible('.panel.pause button:has-text("Leave pilot school")'), 'the pause menu can leave pilot school');
  await page.click('.panel.pause button:has-text("Leave pilot school")');
  check(await page.isVisible('.panel.creator'), 'leaving school opens the license screen');

  await page.click('.creator-options .tabs button >> nth=2');
  await page.click('.creator-options .card >> nth=1');
  await page.click('.panel.creator .footer .primary');
  await wait(300);
  check(await page.isVisible('.panel.license .pilot-card'), 'signing reveals the license card');
  const license = await game(() => window.starhaven.world().pilot.license);
  check(/^SH-\d{4}-[A-Z]{2}$/.test(license?.number ?? '') && license.name.includes(' '), 'the license has a name and a number');
  await page.click('.panel.license > button');
  check(await page.$eval('.footer .launch', (button) => button.disabled), 'a cold Simulator ship cannot launch');
  for (const label of ['POWER', 'ENGINES']) await page.click(`.footer button:has-text("${label}")`);
  await page.click('.tabs button:has-text("Jobs")');
  await page.click('.item button.primary >> nth=0');
  check(await page.isVisible('.stamp-toast'), 'accepting a job is signed with the license');
  await page.click('.footer .launch');
  await wait(300);
  check((await game(() => window.starhaven.world().dockedAt)) === null, 'pre-flight done, the ship launches');

  await page.keyboard.press('KeyG');
  await page.keyboard.down('KeyR');
  await wait(1200);
  await page.keyboard.up('KeyR');
  await wait(1500);
  check((await game(() => window.starhaven.world().speed)) > 1, 'keyboard alone raises the gear and flies');
  await page.keyboard.press('KeyT');
  await wait(300);
  check((await game(() => window.starhaven.world().target)) !== null, 'T picks a navigation target');
  await page.keyboard.press('Escape');
  check(await page.isVisible('.panel.pause'), 'Escape opens the pause menu');
  const before = await game(() => window.starhaven.world().clock);
  await wait(600);
  check((await game(() => window.starhaven.world().clock)) === before, 'pause really stops the clock');
  await page.keyboard.press('Escape');
  await page.keyboard.press('KeyM');
  check(await page.isVisible('.panel.map'), 'M opens the system map');
  await page.keyboard.press('KeyM');
  await page.keyboard.press('KeyV');
  await wait(200);
  check(await page.isVisible('.switchbar'), 'the view from behind shows the switch row');
  const gearBefore = await game(() => window.starhaven.world().ship.switches.gear);
  await page.click('.switchbar button:has-text("GEAR")');
  await wait(200);
  check((await game(() => window.starhaven.world().ship.switches.gear)) !== gearBefore, 'a switch can be flipped from the row');
  // A gamepad pilot in the same view: the right stick walks the switch row and A flips the lit switch.
  await page.evaluate(() => {
    const pad = { connected: true, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
    window.fakePad = pad;
    navigator.getGamepads = () => [pad];
  });
  // Two animation frames, not a sleep: under software rendering one frame can outlast any fixed wait.
  const twoFrames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const tapPad = async (press, release) => {
    await page.evaluate(press);
    await twoFrames();
    await page.evaluate(release);
    await twoFrames();
  };
  for (let push = 0; push < 3; push++) await tapPad(() => (window.fakePad.axes[2] = 1), () => (window.fakePad.axes[2] = 0));
  check((await page.textContent('.switchbar button.gazed'))?.includes('GEAR'), 'three pushes of the right stick light GEAR in the row');
  const gearBeforePad = await game(() => window.starhaven.world().ship.switches.gear);
  await tapPad(() => (window.fakePad.buttons[0].pressed = true), () => (window.fakePad.buttons[0].pressed = false));
  check((await game(() => window.starhaven.world().ship.switches.gear)) !== gearBeforePad, 'A on the gamepad flips the lit switch');
  await page.evaluate(() => (navigator.getGamepads = () => []));
  await page.keyboard.press('KeyV');

  await page.evaluate(() => {
    const world = window.starhaven.world();
    const home = world.positionOf('starhaven-station');
    world.ship.position = { x: home.x, y: home.y + 400, z: home.z };
    world.ship.velocity = { x: 0, y: 0, z: 0 };
    world.ship.throttle = 0;
    world.ship.switches.gear = true;
  });
  await page.keyboard.press('Enter');
  await wait(400);
  check(await page.isVisible('.panel.station'), 'Enter docks with the gear down and the station screen opens');
  check(await page.isVisible('.stamp-toast'), 'docking checks the license ("ID verified")');

  await page.reload();
  await wait(2000);
  check(await page.isVisible('.entry:has-text("Continue")'), 'after a reload the main menu offers Continue');
  await page.keyboard.press('Enter');
  await wait(300);
  const restored = await game(() => ({ docked: window.starhaven.world().dockedAt, mode: window.starhaven.world().mode, name: window.starhaven.world().pilot.license?.name }));
  check(restored.docked === 'starhaven-station' && restored.mode === 'simulator' && restored.name === license.name, 'Continue brings the pilot back where they were');

  // A pilot from the first simulator build: their single save moves into slot 1. A fresh
  // tab seeds it before the game runs (the running game would save over it on reload).
  const older = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  older.on('pageerror', (error) => failures.push(`page error: ${error}`));
  await older.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', 'yes');
    localStorage.clear();
    const pilot = { credits: 999, hull: 'dart', upgrades: { engine: 1, shields: 0, lasers: 0, hold: 0 }, paint: 2, cargo: {}, salvage: 0, scanData: [], scanned: [], missionsDone: 4 };
    localStorage.setItem('starhaven:game', JSON.stringify({ version: 2, settings: { mode: 'simple', view: 'cockpit', sound: true, language: null, quality: 'auto' }, world: { version: 1, mode: 'simple', pilot, dockedAt: 'prism-lab' } }));
  });
  await older.goto(url);
  await older.waitForTimeout(2000);
  await older.keyboard.press('Enter');
  await older.waitForTimeout(300);
  check(await older.isVisible('.panel.creator'), 'an older pilot is offered a license');
  const carried = await older.evaluate(() => ({ credits: window.starhaven.world().pilot.credits, hull: window.starhaven.world().pilot.hull }));
  check(carried.credits === 999 && carried.hull === 'dart', 'their credits and ship carry over');
} finally {
  await browser.close();
  preview?.kill();
}

if (failures.length) {
  console.log(`\nsmoke: FAILED\n${failures.join('\n')}`);
  process.exit(1);
}
console.log('\nsmoke: OK');
