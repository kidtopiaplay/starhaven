// The heads-up display: one 2D canvas over the 3D view, redrawn every frame, plus the
// touch buttons, the ⏸ 🗺 👁 corner, the pilot-school lesson card and — in the view from
// behind the ship, where the cockpit's switches are out of reach — a row of switches.
//
// Everything is drawn inside a safe area. In the cockpit view that is the window above the
// dashboard (the cockpit says where its top edge is on screen), so a marker, an arrow or a
// message never lands on the switches. `paintInstruments` draws the instrument screen —
// radar, speed and gauges. The cockpit shows it on its dashboard and the chase view in the
// top-left corner, so both views read alike.

import { STATIONS, findBody } from '../content';
import type { Input } from '../input';
import { SWITCHES } from '../sim/events';
import { LESSONS, currentLesson } from '../sim/school';
import { distanceBetween, dotProduct, shipAxes, subtractVectors, vectorLength } from '../math';
import type { SceneRenderer } from '../render/scene';
import { DRONE_STATS, PLAYER_BOLT_SPEED, droneInCone, leadPoint } from '../sim/combat';
import type { GameEvent, Reason } from '../sim/events';
import type { Action } from '../sim/ship';
import type { World } from '../sim/world';
import { language, nameOf, text, type TextKey } from '../text';
import { howTo, howToAll } from './controls';
import { make } from './dom';

const CYAN = '#7fe8ff';
const AMBER = '#ffc04a';
const RED = '#ff5a4a';
const GREEN = '#6dff9a';
type Point = { x: number; y: number; behind: boolean };

/** Touch buttons: a translated label or a symbol, the CSS class that places it, and what it does (held, or pressed once). */
const TOUCH_BUTTONS: { key?: TextKey; symbol?: string; className: string; hold?: keyof Input['held']; press?: Action }[] = [
  { key: 'touch.fire', className: 'fire', hold: 'fire' },
  { key: 'touch.boost', className: 'boost', hold: 'boost' },
  { key: 'touch.brake', className: 'brake', hold: 'brake' },
  { key: 'touch.drive', className: 'drive', press: 'drive' },
  { key: 'touch.dock', className: 'dock', press: 'dock' },
  { key: 'switch.thrusters', className: 'thrusters', press: 'thrusters' },
  { symbol: '⟲', className: 'roll roll-left', hold: 'rollLeft' },
  { symbol: '⟳', className: 'roll roll-right', hold: 'rollRight' },
  { symbol: '⇡', className: 'puff puff-forward', hold: 'forward' },
  { symbol: '⇣', className: 'puff puff-back', hold: 'back' },
];


/** Distance as a short readable string: 850 m, 12.4 km, 180 km. */
export function formatDistance(units: number): string {
  if (units < 1000) return `${Math.round(units)} m`;
  return units < 20000 ? `${(units / 1000).toFixed(1)} km` : `${Math.round(units / 1000)} km`;
}

export class Hud {
  private readonly canvas = document.createElement('canvas');
  private readonly context = this.canvas.getContext('2d')!;
  private readonly touchLayer = document.createElement('div');
  private readonly corner = document.createElement('div');
  private readonly throttleSlider = document.createElement('input');
  /** Top centre: the switch row (view from behind) and the lesson card, stacked. */
  private readonly topStack = make('div', 'hud-top');
  private readonly switchBar = make('div', 'switchbar');
  private readonly switchButtons = new Map<string, HTMLButtonElement>();
  private readonly lessonCard = make('div', 'lesson');
  /** What the lesson card shows now, so it is rebuilt only when that changes. */
  private lessonShown = '';
  private passedUntil = 0;
  /** Every button and how to label it again after a language change. */
  private readonly labelled: { button: HTMLButtonElement; caption: () => string; ariaKey?: TextKey }[] = [];
  private notes: { message: string; until: number; color: string }[] = [];
  private hint: { message: string; until: number } | null = null;
  private seconds = 0;
  private world: World | null = null;

  constructor(host: HTMLElement, private readonly input: Input, menuButton: (what: 'pause' | 'map' | 'view') => void, private readonly skipLesson: () => void) {
    this.canvas.className = 'hud';
    this.touchLayer.className = 'touch';
    this.corner.className = 'corner';
    this.topStack.append(this.switchBar, this.lessonCard);
    host.append(this.canvas, this.touchLayer, this.corner, this.topStack);
    for (const id of SWITCHES) {
      const button = make('button', '', '', () => this.input.press(id));
      this.switchBar.append(button);
      this.switchButtons.set(id, button);
      this.labelled.push({ button, caption: () => text(`switch.${id}`) });
    }

    for (const { key, symbol, className, hold, press } of TOUCH_BUTTONS) {
      const button = document.createElement('button');
      button.className = className;
      if (hold) {
        const set = (down: boolean) => (event: Event) => {
          event.preventDefault();
          this.input.held[hold] = down;
        };
        button.addEventListener('pointerdown', set(true));
        for (const end of ['pointerup', 'pointercancel', 'pointerleave']) button.addEventListener(end, set(false));
      } else button.addEventListener('pointerdown', () => this.input.press(press!));
      this.touchLayer.append(button);
      this.labelled.push({ button, caption: () => symbol ?? text(key!) });
    }
    Object.assign(this.throttleSlider, { type: 'range', min: '-0.5', max: '1', step: '0.05', className: 'throttle' });
    this.throttleSlider.addEventListener('input', () => this.input.setThrottle(Number(this.throttleSlider.value)));
    this.touchLayer.append(this.throttleSlider);

    for (const [symbol, what, ariaKey] of [['⏸', 'pause', 'hud.pause'], ['🗺', 'map', 'pause.map'], ['👁', 'view', 'pause.view']] as const) {
      const button = document.createElement('button');
      button.addEventListener('click', () => menuButton(what));
      this.corner.append(button);
      this.labelled.push({ button, caption: () => symbol, ariaKey });
    }
    this.relabel();
  }

  relabel(): void {
    for (const { button, caption, ariaKey } of this.labelled) {
      button.textContent = caption();
      if (ariaKey) button.setAttribute('aria-label', text(ariaKey));
    }
    this.throttleSlider.setAttribute('aria-label', text('gauge.throttle'));
    this.lessonShown = '';
  }

  /** A lesson was passed: the card flashes "Well done!" before showing the next one. */
  lessonPassed(): void {
    this.passedUntil = this.seconds + 1.4;
    this.lessonShown = '';
  }

  /** The pilot-school card: which lesson, what to do (with this device's keys), and Skip. */
  private updateLessonCard(world: World, flying: boolean): void {
    const lesson = currentLesson(world);
    this.lessonCard.hidden = !lesson || !flying;
    if (!lesson || !flying) return;
    const passed = this.seconds < this.passedUntil;
    const shown = `${lesson.id}:${this.input.device}:${language()}:${passed}`;
    if (shown === this.lessonShown) return;
    this.lessonShown = shown;
    const number = LESSONS.indexOf(lesson) + 1;
    const progress = make('div', 'lesson-progress');
    LESSONS.forEach((_, index) => progress.append(make('span', index < number - 1 ? 'done' : index === number - 1 ? 'now' : '')));
    const instruction = text(`school.${lesson.id}.do` as TextKey, howToAll(this.input.device));
    this.lessonCard.className = passed ? 'lesson passed' : 'lesson';
    this.lessonCard.replaceChildren(
      make('span', 'lesson-label', text('school.label', { lesson: number, total: LESSONS.length })),
      progress,
      make('strong', '', passed ? `✓ ${text('school.passed')}` : text(`school.${lesson.id}` as TextKey)),
      make('p', '', instruction),
      make('button', 'lesson-skip', `${text('school.skip')} ⏭`, this.skipLesson),
    );
  }

  resize(width: number, height: number): void {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    this.canvas.width = width * ratio;
    this.canvas.height = height * ratio;
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  /** A message that floats at the top for a few seconds. */
  note(message: string, color = CYAN): void {
    this.notes.push({ message, until: this.seconds + 3.5, color });
    if (this.notes.length > 3) this.notes.shift();
  }

  /** Turns game events into short messages. */
  handle(event: GameEvent, world: World): void {
    const show = (key: TextKey, color = CYAN, params: Record<string, string | number> = {}) => this.note(text(key, params), color);
    if (event.type === 'blocked') this.hint = { message: text(`why.${event.why}` as `why.${Reason}`), until: this.seconds + 2.5 };
    else if (event.type === 'warn') show(`warn.${event.what}`, RED);
    else if (event.type === 'docked') show('note.docked', CYAN, { station: nameOf(event.station) });
    else if (event.type === 'towed') {
      show('note.towed', AMBER, { station: nameOf(event.station) });
      if (event.fee > 0) show('note.towFee', AMBER, { fee: event.fee });
    } else if (event.type === 'lost') {
      if (event.downgraded) show('note.lostHopper', RED, { station: nameOf(event.station) });
      else show('note.lost', RED, { station: nameOf(event.station), fee: event.fee });
    } else if (event.type === 'scanned') show('note.scanned', GREEN, { body: nameOf(event.body) });
    else if (event.type === 'pickup') show('note.pickup', AMBER);
    else if (event.type === 'mission' && event.state === 'ready' && world.mission) show('note.missionReady', GREEN, { station: nameOf(world.mission.payAt) });
    else if (event.type === 'mission' && event.state === 'done') show('note.missionDone', GREEN, { reward: event.reward ?? 0 });
  }

  draw(world: World, scene: SceneRenderer, deltaSeconds: number, menuOpen: boolean): void {
    this.world = world;
    this.seconds += deltaSeconds;
    const width = innerWidth;
    const height = innerHeight;
    const context = this.context;
    const ship = world.ship;
    const flying = !menuOpen && world.dockedAt === null;
    context.clearRect(0, 0, width, height);
    this.corner.hidden = menuOpen;
    this.touchLayer.hidden = this.input.device !== 'touch' || !flying;
    this.touchLayer.className = `touch ${world.mode} ${scene.view} ${ship.switches.thrusters ? 'thrusters-on' : ''} ${world.canDockHere() ? 'can-dock' : ''}`;
    this.switchBar.hidden = !flying || scene.view !== 'chase';
    for (const [id, button] of this.switchButtons) {
      button.classList.toggle('on', ship.switches[id as keyof typeof ship.switches]);
      button.classList.toggle('gazed', this.input.hovered === id);
    }
    this.updateLessonCard(world, flying);
    if (document.activeElement !== this.throttleSlider) this.throttleSlider.value = String(ship.throttle);
    // A dark halo behind every line and letter keeps the HUD readable over the sun or a planet.
    context.shadowColor = 'rgba(0,0,0,0.85)';
    context.shadowBlur = 4;
    context.lineWidth = 2;
    context.textAlign = 'center';

    // The chase view shows the instrument screen in the top-left corner, under the corner
    // buttons — or under the switch row and lesson card when a narrow screen puts them there.
    const panelWidth = Math.min(300, width * 0.4);
    const stackBottom = this.topStack.offsetTop + this.topStack.offsetHeight;
    const stackLeft = this.topStack.offsetLeft - this.topStack.offsetWidth / 2;
    const panelTop = stackLeft < panelWidth + 16 ? stackBottom + 8 : 60;
    if (flying && scene.view === 'chase') {
      context.save();
      context.translate(8, panelTop);
      context.scale(panelWidth / 512, panelWidth / 512);
      context.globalAlpha = 0.9;
      this.paintInstruments(context, 512, 256);
      context.restore();
    }
    // Messages go under whatever the top stack shows, and under the chase view's instruments.
    this.drawNotes(width, Math.max(88, flying ? stackBottom + 22 : 0, scene.view === 'chase' && flying ? panelTop + 28 + panelWidth / 2 : 0));
    if (!flying) return;
    this.drawTopBar(world, width);

    // Above the dashboard in the cockpit; above the thumb buttons on a touch screen.
    const safeBottom = scene.view === 'cockpit' ? scene.cockpit.windowBottom(height) : height - (this.input.device === 'touch' ? 180 : 0);
    const project = (point: { x: number; y: number; z: number }) => scene.project(point, width, height);
    const onScreen = (point: Point, margin: number) => !point.behind && point.x > margin && point.y > margin && point.x < width - margin && point.y < safeBottom - margin;
    const along = (direction: { x: number; y: number; z: number }, distance: number) =>
      project({ x: ship.position.x + direction.x * distance, y: ship.position.y + direction.y * distance, z: ship.position.z + direction.z * distance });

    // Where the nose points, and where the ship is really going (they differ when drifting).
    const axes = shipAxes(ship.orientation);
    const nose = along(axes.forward, 1000);
    if (onScreen(nose, 0)) this.reticle(nose.x, nose.y);
    const going = world.speed > 3 ? along(ship.velocity, 1000 / world.speed) : null;
    if (going && onScreen(going, 0)) {
      context.strokeStyle = GREEN;
      context.beginPath();
      context.arc(going.x, going.y, 7, 0, Math.PI * 2);
      for (const angle of [-Math.PI / 2, 0, Math.PI]) {
        context.moveTo(going.x + Math.cos(angle) * 7, going.y + Math.sin(angle) * 7);
        context.lineTo(going.x + Math.cos(angle) * 13, going.y + Math.sin(angle) * 13);
      }
      context.stroke();
    }

    // Nearby stations, the navigation target, drones.
    context.font = '600 14px system-ui, sans-serif';
    for (const station of STATIONS) {
      if (station.id === world.target || distanceBetween(station.position, ship.position) > 15000) continue;
      const point = project(station.position);
      if (!onScreen(point, 0)) continue;
      context.fillStyle = 'rgba(160,220,255,0.8)';
      context.fillRect(point.x - 3, point.y - 3, 6, 6);
      context.fillText(nameOf(station.id), point.x, point.y - 10);
    }
    // Status lines sit at the bottom of the safe area and edge arrows keep above them. When
    // the window is too short for that (a phone on its side), the lines go above the reticle.
    const lines = this.statusLines(world);
    const roomBelowReticle = height / 2 + 30 + lines.length * 26 < safeBottom;
    const lowest = roomBelowReticle ? safeBottom - 18 : height / 2 - 34;
    const arrowBottom = roomBelowReticle ? lowest - lines.length * 26 : safeBottom;
    if (world.target) this.targetMarker(world, project(world.positionOf(world.target)), onScreen, width, arrowBottom);
    // Lead pip: where to put the reticle so bolts meet the drone nearest the nose.
    const aimed = droneInCone(ship.position, axes.forward, world.drones, 30, 1600);
    if (aimed) {
      const lead = project(leadPoint(ship.position, aimed.position, aimed.velocity, PLAYER_BOLT_SPEED));
      const at = project(aimed.position);
      if (onScreen(lead, 0) && onScreen(at, 0)) {
        context.strokeStyle = 'rgba(255,240,160,0.9)';
        context.beginPath();
        context.moveTo(at.x, at.y);
        context.lineTo(lead.x, lead.y);
        context.moveTo(lead.x + 8, lead.y);
        context.arc(lead.x, lead.y, 8, 0, Math.PI * 2);
        context.stroke();
      }
    }
    for (const drone of world.drones) {
      const point = project(drone.position);
      const color = drone.kind === 'wild' ? RED : drone.kind === 'target' ? GREEN : AMBER;
      if (!onScreen(point, 0)) {
        this.edgeArrow(point, width, arrowBottom, color);
        continue;
      }
      const warming = drone.windup / DRONE_STATS[drone.kind].windup;
      const size = 12 + warming * 6;
      context.strokeStyle = color;
      context.lineWidth = 2 + warming * 3;
      context.beginPath();
      context.moveTo(point.x, point.y - size);
      context.lineTo(point.x + size, point.y);
      context.lineTo(point.x, point.y + size);
      context.lineTo(point.x - size, point.y);
      context.closePath();
      context.stroke();
      context.lineWidth = 2;
      // Health bar once it has been hit, so the pilot sees each shot count.
      const health = drone.health / DRONE_STATS[drone.kind].health;
      if (health < 1) {
        context.fillStyle = 'rgba(255,255,255,0.25)';
        context.fillRect(point.x - 16, point.y + size + 6, 32, 4);
        context.fillStyle = color;
        context.fillRect(point.x - 16, point.y + size + 6, 32 * health, 4);
      }
    }
    context.font = '700 18px system-ui, sans-serif';
    lines.forEach((line, index) => {
      context.fillStyle = line.color;
      context.fillText(line.message, width / 2, lowest - (lines.length - 1 - index) * 26, width - 32);
    });
  }

  /** Whatever matters most right now, one short line each. */
  private statusLines(world: World): { message: string; color: string }[] {
    const ship = world.ship;
    const press = (action: 'dock' | 'drive') => howTo(action, this.input.device);
    const lines: { message: string; color: string }[] = [];
    if (ship.drive === 'charging') lines.push({ message: text('hud.charging'), color: CYAN });
    if (ship.drive === 'on') {
      const arriving = world.inArrivalZone();
      lines.push(arriving && world.mode === 'simulator' ? { message: text('hud.arrival', { key: press('drive') }), color: GREEN } : { message: text('hud.driveOn'), color: arriving ? GREEN : CYAN });
    }
    if (!ship.switches.assist) lines.push({ message: text('hud.assistOff'), color: AMBER });
    if (ship.switches.thrusters) lines.push({ message: text('hud.thrusters'), color: CYAN });
    // Near a station, say what docking still needs before the pilot has to ask.
    if (world.canDockHere()) {
      const blocker = world.dockBlocker();
      lines.push(blocker === null ? { message: text('hud.dock', { key: press('dock') }), color: GREEN } : { message: text(`why.${blocker}` as `why.${Reason}`), color: AMBER });
    }
    if (ship.temperature > 0.9 && Math.sin(this.seconds * 8) > -0.2) lines.push({ message: text('warn.heat'), color: RED });
    const hint = this.hint;
    if (hint && hint.until > this.seconds && !lines.some((line) => line.message === hint.message)) lines.push({ message: hint.message, color: AMBER });
    return lines;
  }

  private reticle(x: number, y: number): void {
    const context = this.context;
    context.strokeStyle = 'rgba(200,240,255,0.85)';
    context.beginPath();
    for (const [stepX, stepY] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      context.moveTo(x + stepX * 6, y + stepY * 6);
      context.lineTo(x + stepX * 16, y + stepY * 16);
    }
    context.stroke();
  }

  /** Corner brackets round the target with its name and distance beside them, or an edge arrow when it is out of the window. */
  private targetMarker(world: World, point: Point, onScreen: (point: Point, margin: number) => boolean, width: number, arrowBottom: number): void {
    const context = this.context;
    const id = world.target!;
    const isStation = STATIONS.some((station) => station.id === id);
    const distance = distanceBetween(world.positionOf(id), world.ship.position) - (isStation ? 0 : findBody(id).radius);
    const color = world.inArrivalZone() ? GREEN : CYAN;
    if (!onScreen(point, 20)) return this.edgeArrow(point, width, arrowBottom, color, `${nameOf(id)} · ${formatDistance(distance)}`);
    const size = 22;
    context.strokeStyle = context.fillStyle = color;
    context.beginPath();
    for (const [stepX, stepY] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      context.moveTo(point.x + stepX * size, point.y + stepY * (size - 8));
      context.lineTo(point.x + stepX * size, point.y + stepY * size);
      context.lineTo(point.x + stepX * (size - 8), point.y + stepY * size);
    }
    context.stroke();
    // Beside the brackets, not above them, so the label never sits on the nose reticle.
    context.textAlign = 'left';
    context.font = '700 16px system-ui, sans-serif';
    context.fillText(nameOf(id), point.x + size + 8, point.y - 2);
    context.font = '600 14px system-ui, sans-serif';
    context.fillText(formatDistance(distance), point.x + size + 8, point.y + 16);
    context.textAlign = 'center';
    if (world.scanProgress > 0 && !world.pilot.scanned.includes(id)) {
      context.beginPath();
      context.arc(point.x, point.y, size + 8, -Math.PI / 2, -Math.PI / 2 + world.scanProgress * Math.PI * 2);
      context.stroke();
      context.fillText(`${text('hud.scanning')} ${Math.round(world.scanProgress * 100)}%`, point.x, point.y + size + 22);
    }
  }

  /** An arrow round the edge of the window pointing at something out of view, its label beside it on the inside. */
  private edgeArrow(point: Point, width: number, bottom: number, color: string, label?: string): void {
    const context = this.context;
    const angle = Math.atan2(point.y - bottom / 2, point.x - width / 2);
    const across = Math.cos(angle);
    const down = Math.sin(angle);
    const x = width / 2 + across * (width / 2 - 40);
    const y = bottom / 2 + down * (bottom / 2 - 40);
    context.fillStyle = color;
    context.beginPath();
    context.moveTo(x + across * 14, y + down * 14);
    context.lineTo(x + Math.cos(angle + 2.4) * 10, y + Math.sin(angle + 2.4) * 10);
    context.lineTo(x + Math.cos(angle - 2.4) * 10, y + Math.sin(angle - 2.4) * 10);
    context.fill();
    if (!label) return;
    context.font = '700 15px system-ui, sans-serif';
    // Beside the arrow, never above or below it: toward the middle from a side arrow, away
    // from the reticle from a top or bottom one.
    const onLeft = Math.abs(across) > 0.4 ? across > 0 : across < 0;
    context.textAlign = onLeft ? 'right' : 'left';
    context.fillText(label, x + (onLeft ? -22 : 22), y + 5);
    context.textAlign = 'center';
  }

  /** Top-right: what the ship carries and the credits. Below it, centred: the current job. */
  private drawTopBar(world: World, width: number): void {
    const context = this.context;
    const pilot = world.pilot;
    context.font = '700 16px system-ui, sans-serif';
    context.textAlign = 'right';
    context.fillStyle = AMBER;
    context.fillText(`📦 ${world.holdUsed}/${world.holdSize}   🔩 ${pilot.salvage}   🛰️ ${pilot.scanData.length}   ${pilot.credits} ${text('gauge.credits')}`, width - 16, 28, width - 180);
    context.textAlign = 'center';
    const mission = world.mission;
    if (!mission) return;
    const ready = mission.progress >= mission.needed;
    const params = { station: nameOf(mission.payAt), place: nameOf(mission.target ?? ''), needed: mission.needed };
    const goal = ready ? text(mission.kind === 'courier' ? 'mission.courier' : 'mission.return', params) : text(`mission.${mission.kind}`, params);
    context.fillStyle = 'rgba(220,235,255,0.95)';
    context.fillText(mission.needed > 1 && !ready ? `${goal}  ${mission.progress}/${mission.needed}` : goal, width / 2, 56, width - 120);
  }

  private drawNotes(width: number, top: number): void {
    this.notes = this.notes.filter((entry) => entry.until > this.seconds);
    const context = this.context;
    context.font = '700 17px system-ui, sans-serif';
    this.notes.forEach((entry, index) => {
      context.globalAlpha = Math.min(1, entry.until - this.seconds);
      context.fillStyle = entry.color;
      context.fillText(entry.message, width / 2, top + index * 24, width - 32);
    });
    context.globalAlpha = 1;
  }

  /**
   * The instrument screen, on a 512×256 surface: radar on the left; speed and flight state
   * top right; under them one bar per gauge, each with an icon instead of a tiny word.
   */
  paintInstruments(context: CanvasRenderingContext2D, width: number, height: number): void {
    const world = this.world;
    if (!world) return;
    const ship = world.ship;
    context.fillStyle = '#06101c';
    context.fillRect(0, 0, width, height);
    context.strokeStyle = 'rgba(127,232,255,0.35)';
    context.lineWidth = 2;
    context.strokeRect(1, 1, width - 2, height - 2);

    // Radar: a top-down view around the ship (forward is up), 3 km across.
    const radarX = 116;
    const radarY = 128;
    const radarRadius = 104;
    context.strokeStyle = 'rgba(127,232,255,0.5)';
    for (const ring of [1, 0.5]) {
      context.beginPath();
      context.arc(radarX, radarY, radarRadius * ring, 0, Math.PI * 2);
      context.stroke();
    }
    const axes = shipAxes(ship.orientation);
    const blip = (position: { x: number; y: number; z: number }, color: string, size: number) => {
      const offset = subtractVectors(position, ship.position);
      const across = dotProduct(offset, axes.right);
      const ahead = dotProduct(offset, axes.forward);
      const flat = Math.hypot(across, ahead);
      const scale = (Math.min(1, flat / 3000) * radarRadius) / Math.max(flat, 1);
      context.fillStyle = color;
      context.beginPath();
      context.arc(radarX + across * scale, radarY - ahead * scale, size, 0, Math.PI * 2);
      context.fill();
    };
    for (const station of STATIONS) if (distanceBetween(station.position, ship.position) < 20000) blip(station.position, CYAN, 6);
    for (const canister of world.canisters) blip(canister.position, AMBER, 4);
    for (const drone of world.drones) blip(drone.position, drone.kind === 'wild' ? RED : drone.kind === 'target' ? GREEN : AMBER, 6);
    if (world.target) blip(world.positionOf(world.target), GREEN, 5);
    context.fillStyle = '#ffffff';
    context.beginPath();
    context.moveTo(radarX, radarY - 8);
    context.lineTo(radarX + 6, radarY + 6);
    context.lineTo(radarX - 6, radarY + 6);
    context.fill();

    // Speed, big, and what the ship is doing.
    const speed = vectorLength(ship.velocity);
    context.textAlign = 'left';
    context.fillStyle = CYAN;
    context.font = '700 48px system-ui, sans-serif';
    context.fillText(speed < 2000 ? `${Math.round(speed)}` : `${(speed / 1000).toFixed(1)}k`, 244, 56);
    context.font = '700 16px system-ui, sans-serif';
    const status = ship.drive === 'on' ? text('hud.driveOn') : ship.drive === 'charging' ? text('hud.charging') : !ship.switches.assist ? text('hud.assistOff') : text('gauge.speed');
    context.fillStyle = ship.drive !== 'off' ? GREEN : ship.switches.assist ? 'rgba(200,225,255,0.8)' : AMBER;
    context.fillText(status, 244, 80, 256);

    // Gauges. Boost reads dim until it has refilled enough to work again; fuel only matters in Simulator.
    const boostReady = ship.boosting || ship.boostTank >= 0.5;
    const bars: [string, number, string][] = [
      ['🛡️', world.shields, '#7fb8ff'],
      ['🔧', world.hullIntegrity, world.hullIntegrity < 0.3 ? RED : GREEN],
      ['🔥', Math.min(1, ship.temperature / 1.2), ship.temperature > 0.9 ? RED : '#ff9a5a'],
      ['⚡', ship.boostTank, boostReady ? '#ffe066' : 'rgba(255,224,102,0.35)'],
      ['🚀', (ship.throttle + 0.5) / 1.5, CYAN],
    ];
    if (world.mode === 'simulator') bars.push(['⛽', ship.fuel, ship.fuel < 0.15 ? RED : AMBER]);
    context.font = '22px system-ui, sans-serif';
    bars.forEach(([icon, value, color], index) => {
      const y = 104 + index * 25;
      context.fillText(icon, 244, y + 8);
      context.fillStyle = 'rgba(255,255,255,0.12)';
      context.fillRect(278, y - 7, 220, 14);
      context.fillStyle = color;
      context.fillRect(278, y - 7, 220 * value, 14);
    });
    context.textAlign = 'center';
  }
}
