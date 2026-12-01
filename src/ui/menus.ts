// The menu screens, as plain HTML buttons (so keyboard, gamepad and screen readers work):
//
//   title    — the main menu over the 3D ship: Continue, Pilots, Settings, Controls.
//   slots    — the three pilots (save slots): fly one, start a new one, delete one.
//   academy  — a new pilot's welcome: pilot school, or straight to the license.
//   creator  — make the license (name, look, colours, first ship, flying class) or change it.
//   license  — the signed license, revealed.
//   settings — view, sound, language and detail (and flying mode); then the controls per device.
//   pause    — what to do now: resume, map, school lessons or a tow, settings, main menu.
//   station  — market, jobs, ships, services and the pilot's license. The pre-flight
//              switches and Launch sit in a footer that never scrolls away.
//   map      — the whole system from above. Picking a place sets the course.
//
// Each screen is rebuilt from scratch after every click: the simplest way to keep it
// truthful. Rebuilding the same screen keeps the focused button and skips the entrance
// animation, so a gamepad pilot can press "Buy" three times without the page jumping.
// Some screens leave room for the 3D ship behind them; `showcase` tells the renderer
// where on the screen to put it.

import { BELT, BODIES, GOODS, HULLS, STATIONS, UPGRADES, findStation, type GoodId } from '../content';
import { distanceBetween } from '../math';
import { SLOT_COUNT, loadSlot, type Settings } from '../save';
import type { GameEvent } from '../sim/events';
import { LESSONS } from '../sim/school';
import { flipSwitch, isRunning } from '../sim/ship';
import { newPilot, type World, type WorldSave } from '../sim/world';
import { LANGUAGE_NAMES, TABLES, language, nameOf, text, type Language, type TextKey } from '../text';
import { CONTROL_LIST, DEVICES, howTo, type Device } from './controls';
import { choiceButton, cssColor, make } from './dom';
import { formatDistance } from './hud';
import { creatorOptions, draftFor, draftName, licenseCard, type CreatorTab, type Draft } from './pilot';

export type Screen = 'title' | 'slots' | 'academy' | 'creator' | 'license' | 'settings' | 'pause' | 'station' | 'map';
type StationTab = 'market' | 'missions' | 'ships' | 'services' | 'pilot';

/** Where the 3D ship sits behind each screen: -1..1 across (left to right) and up (bottom to top). */
const SHOWCASE: Partial<Record<Screen, { x: number; y: number }>> = {
  title: { x: 0.38, y: -0.05 },
  slots: { x: 0, y: 0.55 },
  academy: { x: 0.42, y: 0 },
  creator: { x: -0.5, y: -0.45 },
  license: { x: 0.55, y: -0.45 },
  station: { x: -0.45, y: 0 },
};

/** The map draws distance from the sun on a square-root scale, so the crowded inner planets spread out. */
const MAP_SIZE = 560;
const MAP_REACH = 262;
const SYSTEM_RADIUS = 210000;
const mapRadius = (distance: number) => Math.sqrt(distance / SYSTEM_RADIUS) * MAP_REACH;
const toMap = (point: { x: number; z: number }) => {
  const distance = Math.hypot(point.x, point.z);
  const scale = distance === 0 ? 0 : mapRadius(distance) / distance;
  return { x: MAP_SIZE / 2 + point.x * scale, y: MAP_SIZE / 2 + point.z * scale };
};

export interface MenuActions {
  /** A pilot is being played (not just the title screen's preview). */
  playing(): boolean;
  device(): Device;
  playSlot(slot: number): void;
  newPilot(slot: number): void;
  deleteSlot(slot: number): void;
  startSchool(): void;
  /** Leaves (or skips) pilot school for the license screen. */
  leaveSchool(): void;
  skipLesson(): void;
  /** Signs a new license, or saves changes to the current one. */
  signLicense(draft: Draft): void;
  quitToTitle(): void;
  changeSettings(change: Partial<Settings>): void;
  launch(): void;
  tow(): void;
  /** Hands a game event to the HUD, sound and stamps (a job signed at the station, say). */
  emit(event: GameEvent): void;
  /** Called after anything that should be saved. */
  changed(): void;
}

export class Menus {
  screen: Screen | null = null;
  private readonly panel = make('div', 'panel');
  private shownScreen: Screen | null = null;
  private stationTab: StationTab = 'market';
  private settingsTab: 'settings' | 'controls' = 'settings';
  private controlsDevice: Device | null = null;
  private returnTo: Screen | null = null;
  private framing: { x: number; y: number } | null = null;
  private confirmDelete: number | null = null;
  private draft: Draft | null = null;
  private creatorTab: CreatorTab = 'pilot';

  constructor(host: HTMLElement, private readonly world: () => World, private readonly settings: Settings, private readonly actions: MenuActions) {
    this.panel.hidden = true;
    this.panel.setAttribute('role', 'dialog');
    host.append(this.panel);
  }

  get isOpen(): boolean {
    return this.screen !== null;
  }

  /** Where the renderer should show the 3D ship, or null to fly as usual. */
  get showcase(): { x: number; y: number } | null {
    return this.screen === null ? null : this.framing;
  }

  /** Opens a screen with its next step focused (Continue, Launch, the pre-flight switch). */
  show(screen: Screen, options: { tab?: StationTab | CreatorTab | 'controls' } = {}): void {
    if (screen === 'settings') {
      if (this.screen !== 'settings') this.returnTo = this.screen;
      this.settingsTab = options.tab === 'controls' ? 'controls' : 'settings';
    }
    if (screen === 'station' && options.tab) this.stationTab = options.tab as StationTab;
    if (screen === 'creator' && this.screen !== 'creator') {
      this.draft = draftFor(this.world().pilot, this.world().mode);
      this.creatorTab = (options.tab as CreatorTab | undefined) ?? 'pilot';
    }
    // Settings keep whatever is behind them; pause and the map show the ship only at a station.
    if (screen === 'pause' || screen === 'map') this.framing = this.world().dockedAt ? SHOWCASE.station! : null;
    else if (screen !== 'settings') this.framing = SHOWCASE[screen] ?? null;
    this.confirmDelete = null;
    this.screen = screen;
    this.render();
    const find = (selector: string) => this.panel.querySelector<HTMLElement>(selector);
    (find('.primary:not([disabled])') ?? find('.footer button:not([disabled])') ?? find('button:not([disabled])'))?.focus();
  }

  /** Closes the open screen. While docked, closing anything returns to the station. */
  close(): void {
    if (this.world().dockedAt && this.actions.playing() && this.screen !== 'station' && this.screen !== null) return this.show('station');
    this.screen = this.shownScreen = null;
    this.panel.hidden = true;
  }

  /** Escape / B: one step back, where there is somewhere to go back to. */
  back(): void {
    const screen = this.screen;
    if (screen === 'slots') this.show('title');
    else if (screen === 'academy') this.show('slots');
    else if (screen === 'settings') this.returnTo ? this.show(this.returnTo) : this.close();
    else if (screen === 'pause' || screen === 'map') this.close();
    else if (screen === 'station') this.show('pause');
    else if (screen === 'license' || (screen === 'creator' && this.world().pilot.license)) this.show('station', { tab: 'pilot' });
  }

  render(): void {
    const buttons = () => [...this.panel.querySelectorAll<HTMLElement>('button')];
    const sameScreen = this.shownScreen === this.screen;
    const focused = sameScreen ? buttons().indexOf(document.activeElement as HTMLElement) : -1;
    this.panel.hidden = this.screen === null;
    this.panel.replaceChildren();
    this.panel.className = `panel ${this.screen ?? ''}${sameScreen ? ' still' : ''}`;
    this.shownScreen = this.screen;
    const screens: Record<Screen, () => void> = {
      title: () => this.renderTitle(),
      slots: () => this.renderSlots(),
      academy: () => this.renderAcademy(),
      creator: () => this.renderCreator(),
      license: () => this.renderLicense(),
      settings: () => this.renderSettings(),
      pause: () => this.renderPause(),
      station: () => this.renderStation(),
      map: () => this.renderMap(),
    };
    if (this.screen) screens[this.screen]();
    // Entrance animations play one after another down the screen.
    this.panel.querySelectorAll<HTMLElement>('.enter').forEach((element, index) => element.style.setProperty('--order', String(index)));
    if (focused >= 0) buttons()[focused]?.focus();
    // The button that had focus may be gone or disabled now (the pre-flight once the
    // engines run): move on to the obvious next step rather than dropping focus.
    if (focused >= 0 && !this.panel.contains(document.activeElement)) this.panel.querySelector<HTMLElement>('.primary:not([disabled])')?.focus();
  }

  /** Runs an action, saves, and redraws the screen. */
  private act(action: () => void): () => void {
    return () => {
      action();
      this.actions.changed();
      this.render();
    };
  }

  /** A big menu entry: a title and a line saying what it does. */
  private entry(title: string, about: string, onClick: () => void, primary = false): HTMLButtonElement {
    const button = make('button', `entry enter${primary ? ' primary' : ''}`, '', onClick);
    button.append(make('strong', '', title), make('span', '', about));
    return button;
  }

  // ---- title -------------------------------------------------------------------------------

  private renderTitle(): void {
    const logo = make('div', 'logo enter');
    logo.append(make('span', 'logo-ring'), make('strong', '', text('title')), make('span', 'tagline', text('tagline')));
    const entries = make('nav', 'entries');
    const last = this.settings.lastSlot;
    const saved = last === null ? null : loadSlot(last);
    if (last !== null && saved?.pilot) entries.append(this.entry(text('menu.continue'), this.slotLine(saved), () => this.actions.playSlot(last), true));
    entries.append(
      this.entry(text('menu.pilots'), text('menu.pilotsAbout'), () => this.show('slots'), !saved?.pilot),
      this.entry(text('menu.settings'), text('menu.settingsAbout'), () => this.show('settings')),
      this.entry(text('menu.controls'), text('menu.controlsAbout'), () => this.show('settings', { tab: 'controls' })),
    );
    this.panel.append(logo, entries, make('p', 'hint enter', text('menu.hint')));
  }

  /** One line about a saved pilot: "Nova Comet · 420 credits · Starhaven Station", or where they are in school. */
  private slotLine(saved: Partial<WorldSave>): string {
    const pilot = { ...newPilot(), ...saved.pilot };
    if (pilot.lesson !== null) return text('slots.school', { lesson: pilot.lesson + 1, total: LESSONS.length });
    if (!pilot.license) return text('slots.noLicense');
    return `${pilot.license.name} · ${pilot.credits} ${text('gauge.credits')}${saved.dockedAt ? ` · ${nameOf(saved.dockedAt)}` : ''}`;
  }

  // ---- slots -------------------------------------------------------------------------------

  private renderSlots(): void {
    const slots = make('div', 'slot-list');
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const saved = loadSlot(slot);
      const card = make('div', 'slot enter');
      card.append(make('span', 'slot-number', text('slots.slot', { number: slot + 1 })));
      if (saved?.pilot) {
        const pilot = { ...newPilot(), ...saved.pilot };
        card.append(pilot.license ? licenseCard(pilot.license, { pilot, mode: saved.mode ?? 'simple' }, true) : make('span', 'slot-face', '🧑‍🚀'));
        card.append(make('span', 'slot-line', this.slotLine(saved)), make('button', 'primary', text('slots.play'), () => this.actions.playSlot(slot)));
        const confirming = this.confirmDelete === slot;
        card.append(make('button', confirming ? 'danger' : 'quiet', text(confirming ? 'slots.confirm' : 'slots.delete'), () => {
          if (confirming) this.actions.deleteSlot(slot);
          this.confirmDelete = confirming ? null : slot;
          this.render();
        }));
      } else {
        card.append(make('span', 'slot-face', '✨'), make('span', 'slot-line', text('slots.empty')), make('button', 'primary', text('slots.new'), () => this.actions.newPilot(slot)));
      }
      slots.append(card);
    }
    this.panel.append(make('h2', 'enter', text('slots.title')), slots, make('button', 'quiet go-back enter', `← ${text('menu.back')}`, () => this.back()));
  }

  // ---- academy -------------------------------------------------------------------------------

  private renderAcademy(): void {
    this.panel.append(
      make('span', 'badge enter', '🎓'),
      make('h2', 'enter', text('academy.title')),
      make('p', 'lead enter', text('academy.welcome')),
      make('p', 'enter', text('academy.after')),
      this.entry(text('academy.start'), text('academy.startAbout'), () => this.actions.startSchool(), true),
      this.entry(text('academy.skip'), text('academy.skipAbout'), () => this.actions.leaveSchool()),
      make('button', 'quiet go-back enter', `← ${text('menu.back')}`, () => this.back()),
    );
  }

  // ---- the license -------------------------------------------------------------------------

  private renderCreator(): void {
    const world = this.world();
    const pilot = world.pilot;
    const draft = (this.draft ??= draftFor(pilot, world.mode));
    const lead = pilot.license ? 'creator.edit' : pilot.missionsDone > 0 ? 'creator.veteran' : 'creator.graduated';
    const header = make('header', 'enter');
    header.append(make('h2', '', text('creator.title')), make('p', 'small', text(lead)));
    const layout = make('div', 'creator-layout');
    const cardSide = make('div', 'creator-card enter');
    const preview = { name: draftName(draft), look: draft.look, number: pilot.license?.number ?? 'SH-0000-??' };
    cardSide.append(licenseCard(preview, { pilot, mode: draft.mode }));
    layout.append(cardSide, creatorOptions(draft, pilot, this.creatorTab, (tab) => {
      if (tab) this.creatorTab = tab;
      this.actions.changed();
      this.render();
    }));
    const footer = make('div', 'footer');
    if (pilot.license) footer.append(make('button', 'quiet', `← ${text('menu.back')}`, () => this.back()));
    footer.append(make('button', 'primary grow', pilot.license ? text('creator.save') : `✍️ ${text('creator.sign')}`, () => this.actions.signLicense(draft)));
    this.panel.append(header, layout, footer);
  }

  private renderLicense(): void {
    const world = this.world();
    const license = world.pilot.license!;
    const reveal = make('div', 'reveal');
    reveal.append(licenseCard(license, { pilot: world.pilot, mode: world.mode }));
    this.panel.append(
      make('h1', 'enter', text('license.ready', { name: license.name })),
      reveal,
      make('p', 'lead enter', text('license.readyAbout')),
      make('button', 'wide primary enter', `🚀 ${text('license.go')}`, () => this.show('station')),
    );
  }

  // ---- settings and controls ---------------------------------------------------------------

  private renderSettings(): void {
    const tabs = make('div', 'tabs enter');
    tabs.append(
      choiceButton(`⚙ ${text('menu.settings')}`, this.settingsTab === 'settings', () => ((this.settingsTab = 'settings'), this.render())),
      choiceButton(`🎮 ${text('menu.controls')}`, this.settingsTab === 'controls', () => ((this.settingsTab = 'controls'), this.render())),
    );
    const body = make('div', 'scroll');
    if (this.settingsTab === 'settings') this.settingRows(body);
    else this.controlsList(body);
    this.panel.append(make('h2', 'enter', text(this.settingsTab === 'settings' ? 'menu.settings' : 'menu.controls')), tabs, body, make('button', 'wide primary', text('menu.back'), () => this.back()));
  }

  private settingRows(body: HTMLElement): void {
    const world = this.world();
    const choice = <T extends string>(label: TextKey, options: [T, string][], current: T, choose: (value: T) => void) => {
      const row = make('div', 'row enter');
      const group = make('div', 'choices');
      for (const [value, caption] of options) group.append(choiceButton(caption, value === current, this.act(() => choose(value))));
      row.append(make('span', 'option-label', text(label)), group);
      body.append(row);
    };
    if (this.actions.playing() && world.pilot.license && !world.training) {
      choice('pause.mode', [['simple', text('mode.simple')], ['simulator', text('mode.simulator')]], world.mode, (mode) => world.setMode(mode));
    }
    choice('pause.view', [['cockpit', text('view.cockpit')], ['chase', text('view.chase')]], this.settings.view, (view) => this.actions.changeSettings({ view }));
    choice('pause.sound', [['on', text('setting.on')], ['off', text('setting.off')]], this.settings.sound ? 'on' : 'off', (value) => this.actions.changeSettings({ sound: value === 'on' }));
    choice('pause.language', (Object.keys(TABLES) as Language[]).map((code) => [code, LANGUAGE_NAMES[code]]), language(), (value) => this.actions.changeSettings({ language: value }));
    choice('pause.quality', [['auto', text('quality.auto')], ['low', text('quality.low')], ['high', text('quality.high')]], this.settings.quality, (quality) => this.actions.changeSettings({ quality }));
  }

  /** Every control, for one device at a time: the one in use, unless another is picked. */
  private controlsList(body: HTMLElement): void {
    const device = this.controlsDevice ?? this.actions.device();
    const devices = make('div', 'choices enter');
    for (const each of DEVICES) devices.append(choiceButton(text(`device.${each}`), each === device, () => ((this.controlsDevice = each), this.render())));
    const list = make('dl', 'controls-list');
    for (const control of CONTROL_LIST) list.append(make('dt', 'enter', text(`control.${control}` as TextKey)), make('dd', 'enter', howTo(control, device)));
    body.append(devices, list);
  }

  // ---- pause ---------------------------------------------------------------------------------

  private renderPause(): void {
    const world = this.world();
    const entries = make('div', 'stack');
    const button = (caption: string, onClick: () => void, className = 'wide') => entries.append(make('button', `${className} enter`, caption, onClick));
    button(`▶ ${text('pause.resume')}`, () => this.close(), 'wide primary');
    button(`🗺 ${text('pause.map')}`, () => this.show('map'));
    if (world.training) {
      button(`⏭ ${text('school.skipLesson')}`, () => (this.close(), this.actions.skipLesson()));
      button(`🎓 ${text('school.leave')}`, () => this.actions.leaveSchool());
    } else {
      if (!world.dockedAt) button(`🛟 ${text('pause.tow')}`, () => (this.actions.tow(), this.close()));
      if (world.mission) button(`✖ ${text('pause.abandon')}`, this.act(() => world.abandonMission(this.actions.emit)));
    }
    button(`⚙ ${text('menu.settings')} · ${text('menu.controls')}`, () => this.show('settings'));
    button(`⌂ ${text('menu.main')}`, () => this.actions.quitToTitle(), 'wide quiet');
    this.panel.append(make('h2', 'enter', text('pause.title')), entries);
  }

  // ---- station ---------------------------------------------------------------------------------

  private renderStation(): void {
    const world = this.world();
    const stationId = world.dockedAt!;
    const header = make('header');
    const menu = make('button', 'icon-button', '☰', () => this.show('pause'));
    menu.setAttribute('aria-label', text('hud.pause'));
    const title = make('div', 'station-title');
    title.style.setProperty('--station', cssColor(findStation(stationId).color));
    title.append(make('h2', '', nameOf(stationId)), make('span', 'verified', `🪪 ${text('stamp.id')}`));
    header.append(title, make('span', 'credits', `${world.pilot.credits} ${text('gauge.credits')}`), menu);
    const tabs = make('div', 'tabs');
    const icons: Record<StationTab, string> = { market: '🛒', missions: '📋', ships: '🚀', services: '🔧', pilot: '🪪' };
    for (const tab of ['market', 'missions', 'ships', 'services', 'pilot'] as const) {
      tabs.append(choiceButton(`${icons[tab]} ${text(`station.${tab}`)}`, tab === this.stationTab, () => ((this.stationTab = tab), this.render())));
    }
    const body = make('div', 'scroll');
    const tabBodies: Record<StationTab, () => void> = {
      market: () => this.marketTab(world, stationId, body),
      missions: () => this.missionsTab(world, stationId, body),
      ships: () => this.shipsTab(world, body),
      services: () => this.servicesTab(world, body),
      pilot: () => this.pilotTab(world, body),
    };
    tabBodies[this.stationTab]();

    const footer = make('div', 'footer');
    if (!isRunning(world.ship)) {
      // Simulator pre-flight: the two switches a cold ship needs, right here.
      footer.append(make('p', 'small', text('station.preflight')));
      for (const id of ['power', 'engines'] as const) {
        const on = world.ship.switches[id];
        footer.append(choiceButton(`${text(`switch.${id}`)} ${on ? '●' : '○'}`, on, this.act(() => flipSwitch(world.ship, id, world.mode, (event) => this.actions.emit(event))), 'switch'));
      }
    }
    const launch = make('button', 'primary grow launch', `🚀 ${text('station.launch')}`, () => this.actions.launch());
    launch.disabled = !isRunning(world.ship);
    footer.append(launch);
    this.panel.append(header, tabs, body, footer);
  }

  /** One grid for every good, so prices, counts and buttons line up down the page. */
  private marketTab(world: World, stationId: string, body: HTMLElement): void {
    const station = findStation(stationId);
    const grid = make('div', 'goods enter');
    grid.append(make('span', 'icon', '📦'), make('span', 'heading', `${world.holdUsed}/${world.holdSize}`), make('span', 'heading', text('market.price')), make('span', 'heading', text('market.have')), make('span'), make('span'));
    for (const good of GOODS) {
      const name = make('span', 'good-name', nameOf(good.id));
      const tag = station.makes.includes(good.id) ? 'market.cheap' : station.needs.includes(good.id) ? 'market.wanted' : null;
      if (tag) name.append(make('small', tag === 'market.cheap' ? 'cheap' : 'wanted', text(tag)));
      const have = world.pilot.cargo[good.id as GoodId] ?? 0;
      const buy = make('button', '', text('market.buy'), this.act(() => world.buy(good.id)));
      buy.disabled = world.price(good.id) > world.pilot.credits || world.holdUsed >= world.holdSize;
      const sell = make('button', '', text('market.sell'), this.act(() => world.sell(good.id)));
      sell.disabled = have === 0;
      grid.append(make('span', 'icon', good.icon), name, make('span', 'number gold', `${world.price(good.id)}`), make('span', 'number', `${have}`), buy, sell);
    }
    const extra = (icon: string, label: TextKey, count: number, value: number, sell: () => void) => {
      const button = make('button', 'span', text('market.sellAll'), this.act(sell));
      button.disabled = count === 0;
      grid.append(make('span', 'icon', icon), make('span', 'good-name', text(label)), make('span', 'number gold', `${value}`), make('span', 'number', `${count}`), button);
    };
    extra('🔩', 'market.salvage', world.pilot.salvage, world.salvageValue(), () => world.sellSalvage());
    extra('🛰️', 'market.scanData', world.pilot.scanData.length, world.scanDataValue(), () => world.sellScanData());
    body.append(grid);
  }

  private missionsTab(world: World, stationId: string, body: HTMLElement): void {
    const icons = { courier: '📦', salvage: '🔩', bounty: '🎯', survey: '🛰️' };
    const card = (mission: NonNullable<World['mission']>, className: string, button: HTMLButtonElement) => {
      const item = make('div', `item enter ${className}`);
      const about = text(`mission.${mission.kind}`, { station: nameOf(mission.payAt), place: nameOf(mission.target ?? ''), needed: mission.needed });
      item.append(make('span', 'icon', icons[mission.kind]), make('span', 'grow', about), make('span', 'gold', text('mission.reward', { reward: mission.reward })), button);
      body.append(item);
    };
    const emit = (event: GameEvent) => this.actions.emit(event);
    if (world.mission) {
      body.append(make('h3', 'enter', text('mission.current')));
      card(world.mission, 'current', make('button', 'quiet', text('mission.abandon'), this.act(() => world.abandonMission(emit))));
    }
    for (const offer of world.offersAt(stationId)) card(offer, '', make('button', 'primary', `✍️ ${text('mission.accept')}`, this.act(() => world.acceptMission(offer, emit))));
  }

  private shipsTab(world: World, body: HTMLElement): void {
    const fastest = Math.max(...HULLS.map((hull) => hull.speed));
    for (const hull of HULLS) {
      const yours = hull.id === world.pilot.hull;
      const item = make('div', `item enter${yours ? ' current' : ''}`);
      const stats = make('span', 'stats grow');
      for (const [label, value] of [['stat.speed', hull.speed / fastest], ['stat.agility', hull.agility / 1.35], ['stat.shield', hull.shield / 110], ['stat.hold', hull.hold / 18]] as const) {
        const meter = make('meter');
        meter.value = value;
        stats.append(make('span', '', text(label)), meter);
      }
      item.append(make('strong', 'hull-name', nameOf(hull.id)), stats);
      if (yours) item.append(make('span', 'gold', text('ships.yours')));
      else {
        const buy = make('button', '', `${text('ships.buy')} · ${hull.price}`, this.act(() => world.buyHull(hull.id)));
        buy.disabled = hull.price > world.pilot.credits;
        item.append(buy);
      }
      body.append(item);
    }
    body.append(make('h3', 'enter', text('ships.upgrades')));
    for (const id of UPGRADES) {
      const row = make('div', 'row enter');
      const level = world.pilot.upgrades[id];
      const price = world.upgradePrice(id);
      const buy = make('button', '', price === null ? text('ships.max') : `${text('ships.buy')} · ${price}`, this.act(() => world.buyUpgrade(id)));
      buy.disabled = price === null || price > world.pilot.credits;
      row.append(make('span', 'option-label', nameOf(id)), make('span', 'pips', '●'.repeat(level) + '○'.repeat(4 - level)), buy);
      body.append(row);
    }
    body.append(make('button', 'wide enter', `🎨 ${text('ships.paint')} · ${text('creator.trim')}`, () => this.show('creator', { tab: 'ship' })));
  }

  private servicesTab(world: World, body: HTMLElement): void {
    if (world.mode === 'simple') return body.append(make('p', 'lead enter', text('services.free')));
    const service = (label: TextKey, done: TextKey, price: number, run: () => void) => {
      const button = make('button', 'wide enter', price > 0 ? `${text(label)} · ${price}` : text(done), this.act(run));
      button.disabled = price === 0 || world.pilot.credits === 0;
      body.append(button);
    };
    service('services.refuel', 'services.full', world.refuelPrice(), () => world.refuel());
    service('services.repair', 'services.fixed', world.repairPrice(), () => world.repair());
  }

  private pilotTab(world: World, body: HTMLElement): void {
    const license = world.pilot.license;
    if (!license) return;
    const holder = make('div', 'reveal enter');
    holder.append(licenseCard(license, { pilot: world.pilot, mode: world.mode }));
    body.append(holder, make('button', 'wide enter', `✏️ ${text('creator.edit')}`, () => this.show('creator')));
  }

  // ---- map ---------------------------------------------------------------------------------------

  /** Sets the course and goes back to flying (or to the station). */
  private chooseTarget(id: string): void {
    this.world().setTarget(id);
    this.actions.changed();
    this.close();
  }

  private renderMap(): void {
    const world = this.world();
    const layout = make('div', 'map-layout');
    layout.append(this.mapCanvas(world), this.placeList(world));
    this.panel.append(make('h2', '', text('map.title')), layout, make('button', 'wide primary', text('menu.back'), () => this.close()));
  }

  private mapCanvas(world: World): HTMLCanvasElement {
    const canvas = make('canvas');
    canvas.width = canvas.height = MAP_SIZE;
    const center = MAP_SIZE / 2;
    const context = canvas.getContext('2d')!;
    const backdrop = context.createRadialGradient(center, center, 0, center, center, center);
    backdrop.addColorStop(0, '#0c1830');
    backdrop.addColorStop(1, '#040812');
    context.fillStyle = backdrop;
    context.fillRect(0, 0, MAP_SIZE, MAP_SIZE);
    const ring = (radius: number, color: string, width: number) => {
      context.strokeStyle = color;
      context.lineWidth = width;
      context.beginPath();
      context.arc(center, center, radius, 0, Math.PI * 2);
      context.stroke();
    };
    for (const body of BODIES) if (body.kind === 'planet') ring(mapRadius(Math.hypot(body.position.x, body.position.z)), 'rgba(120,160,220,0.25)', 1);
    ring((mapRadius(BELT.innerRadius) + mapRadius(BELT.outerRadius)) / 2, 'rgba(160,140,120,0.35)', mapRadius(BELT.outerRadius) - mapRadius(BELT.innerRadius));
    context.font = '600 14px system-ui, sans-serif';
    context.textAlign = 'center';
    for (const body of BODIES) {
      const point = toMap(body.position);
      context.fillStyle = cssColor(body.colors[1]);
      context.shadowColor = context.fillStyle;
      context.shadowBlur = body.kind === 'star' ? 24 : 8;
      context.beginPath();
      context.arc(point.x, point.y, body.kind === 'star' ? 10 : body.kind === 'moon' ? 3 : 4 + body.radius / 900, 0, Math.PI * 2);
      context.fill();
      context.shadowBlur = 0;
      if (body.kind !== 'moon') context.fillText(nameOf(body.id), point.x, point.y - 12);
    }
    context.fillStyle = '#8ad9ff';
    for (const station of STATIONS) {
      const point = toMap(station.position);
      context.fillRect(point.x - 3, point.y - 3, 6, 6);
    }
    const here = toMap(world.ship.position);
    context.fillStyle = '#ffffff';
    context.beginPath();
    context.arc(here.x, here.y, 6, 0, Math.PI * 2);
    context.fill();
    if (world.target) {
      const target = toMap(world.positionOf(world.target));
      context.strokeStyle = '#6dff9a';
      context.lineWidth = 2;
      context.setLineDash([6, 6]);
      context.beginPath();
      context.moveTo(here.x, here.y);
      context.lineTo(target.x, target.y);
      context.stroke();
      context.setLineDash([]);
      context.beginPath();
      context.arc(target.x, target.y, 10, 0, Math.PI * 2);
      context.stroke();
    }
    canvas.addEventListener('click', (event) => {
      const box = canvas.getBoundingClientRect();
      const clicked = { x: ((event.clientX - box.left) / box.width) * MAP_SIZE, y: ((event.clientY - box.top) / box.height) * MAP_SIZE };
      const places = [...STATIONS, ...BODIES].map((place) => ({ id: place.id, point: toMap(place.position) }));
      const nearest = places.reduce((best, place) => {
        const distance = Math.hypot(place.point.x - clicked.x, place.point.y - clicked.y);
        return distance < best.distance ? { id: place.id, distance } : best;
      }, { id: '', distance: 24 });
      if (nearest.id) this.chooseTarget(nearest.id);
    });
    return canvas;
  }

  /** The current job's destination first, then stations and then planets and moons, nearest first. */
  private placeList(world: World): HTMLElement {
    const list = make('div', 'scroll');
    const distanceTo = (id: string) => distanceBetween(world.positionOf(id), world.ship.position);
    const nearestFirst = (ids: string[]) => ids.sort((first, second) => distanceTo(first) - distanceTo(second));
    const group = (heading: TextKey, ids: string[]) => {
      if (ids.length > 0) list.append(make('h3', '', text(heading)));
      for (const id of ids) list.append(choiceButton(`${nameOf(id)} · ${formatDistance(distanceTo(id))}`, id === world.target, () => this.chooseTarget(id)));
    };
    const mission = world.mission;
    group('mission.current', mission ? [mission.progress >= mission.needed ? mission.payAt : mission.target ?? mission.payAt] : []);
    group('map.stations', nearestFirst(STATIONS.map((station) => station.id)));
    group('map.bodies', nearestFirst(BODIES.map((body) => body.id)));
    return list;
  }
}
