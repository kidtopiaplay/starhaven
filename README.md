# Starhaven

A small space simulator for KidtopiaPlay: sit in a cockpit, flip the switches and fly a whole
solar system — trade between stations, scan planets, skim the sun for fuel and stop runaway
mining drones. **Simple** mode does the chores; **Simulator** mode makes you do them.

A new pilot starts at the flight academy: nineteen lessons, flown in the real game, teach
every control. Then they make a 3D pilot license (a name built from two word lists, a painted
portrait, a free starter ship, colours, Simple or Simulator) that the game uses: docking checks
it, jobs and deliveries are signed and paid with it. Three save slots, eight languages.

[Play Starhaven in your browser](https://kidtopiaplay.com/play/starhaven/).

## Run it

```bash
npm ci
npm run dev      # http://localhost:5175
npm test         # the rules of the game, in Node
npm run build    # type-check, bundle, and the licence / zero-asset / zero-network gates
npm run smoke    # plays the built game in a headless browser (after build)
```

Run `npx playwright install chromium` once before using `npm run smoke`.

## How the code is laid out

Every file starts with a comment saying what it is for. Read them in this order:

| File | What it does |
|---|---|
| `src/content.ts` | Everything authored: sun, planets, moons, belt, stations, goods, prices, ships, upgrades, drone pockets |
| `src/math.ts` | Vectors and quaternions (plain objects, so the simulation runs in Node) |
| `src/sim/ship.ts` | How the ship flies: six degrees of freedom, Flight Assist, thruster mode, star drive, fuel, heat, switches |
| `src/sim/world.ts` | The whole game state and its rules: docking, collisions, combat, scanning, jobs, trading, losing the ship, saving |
| `src/sim/combat.ts` | Lasers, drones (always telegraphing their shots), practice targets and bolts |
| `src/sim/school.ts` | Pilot school: the nineteen lessons, each an instruction and a test of when it is done |
| `src/sim/belt.ts` | Asteroid belt rocks, generated from their position so nothing is stored |
| `src/sim/events.ts` | What the simulation announces; switches and the reasons something was refused |
| `src/render/models.ts` | Every 3D model and shader: planets, sun, sky, stations, ships, drones, rocks |
| `src/render/cockpit.ts` | The 3D cockpit with its clickable switches, lever and instrument screen |
| `src/render/scene.ts` | Draws the world each frame from the cockpit or behind the ship |
| `src/ui/hud.ts` | The heads-up display, the instrument screen drawing, touch buttons, the lesson card, the switch row in the view from behind |
| `src/ui/menus.ts` | Main menu, pilot slots, academy, license screens, settings and controls, pause, station (market, jobs, ships, services, pilot), system map |
| `src/ui/pilot.ts` | The pilot license: painted portrait, the CSS 3D card, the stamps that show it at work, the license maker |
| `src/ui/controls.ts` | How to do every action on keyboard, gamepad and touch — one table for the controls list, the lessons and the prompts |
| `src/ui/dom.ts` | Two tiny helpers for building buttons |
| `src/style.css` | The whole look: glass panels, animations, the license card, HUD buttons |
| `src/input.ts` | Keyboard, mouse, touch and gamepad → one set of controls per frame |
| `src/audio.ts` | Synthesized sound |
| `src/save.ts` | Settings and three pilot slots in localStorage; older saves move into slot 1 |
| `src/text.ts` | The translator and the language choice |
| `src/strings/*.ts` | Every word, one table per language (English is the master; es, de, pt, fr, no, ko, zh) |
| `src/main.ts` | Starts everything, walks a pilot through the screens, runs the frame loop |

`src/sim/` never imports Three.js or touches the page: the tests in
`src/sim/world.test.ts` play the game's rules directly.

## History

The first Starhaven (2026-08/09) was a third-person arcade game across seven sectors with a
story, about 15,600 lines. In November 2026 the owner asked for a simulator instead; this is
that rebuild, about a third of the size. The main menu, pilot school, the license and the
save slots came on 2026-11-18: about 5,800 lines of code, 520 of tests and 2,650 of translations.
