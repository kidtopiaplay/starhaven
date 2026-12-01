// Keyboard, mouse, touch and gamepad, turned into one Controls object per frame.
//
//   Mouse    — the cursor's offset from the screen centre steers (like Freelancer).
//              Over the cockpit dashboard the hands leave the stick: a click there
//              flips the switch under the cursor or grabs the throttle lever.
//              Right-drag looks around; a right click without dragging looks ahead again.
//   Keyboard — see ui/controls.ts; every action has a key. Hold C and the arrows turn
//              the pilot's head instead of the ship; a tap of C looks ahead again.
//              In menus the arrows move between buttons.
//   Touch    — left half: a virtual stick. Right half: drag to look around. Tap a
//              cockpit switch to flip it. Buttons (fire, boost, dock…) are in ui/hud.ts.
//   Gamepad  — standard layout; look at a switch with the right stick and press A. The
//              view from behind has no dashboard, so there the right stick walks the
//              switch row instead, and A flips the switch it lit.
//
// While a menu is open, the ship gets no input and the gamepad moves between buttons.

import { clamp } from './math';
import { idleControls, type Action, type Controls } from './sim/ship';
import { SWITCHES, type SwitchId } from './sim/events';

/** What lies under a screen point in the cockpit. */
export type CockpitPart = SwitchId | 'drive' | 'throttle' | 'dash';

export interface InputHooks {
  menuOpen(): boolean;
  menuKey(key: 'pause' | 'map' | 'view' | 'sound' | 'back'): void;
  /** Cockpit part under the given screen point, or null (always null in the chase view). */
  pickCockpit(screenX: number, screenY: number): CockpitPart | null;
  currentThrottle(): number;
  /** Thruster mode: the direction keys and sticks push the ship instead of turning it. */
  thrustersOn(): boolean;
  /** The camera is behind the ship, where the switches are a row of buttons on screen. */
  chaseView(): boolean;
}

const SWITCH_KEYS: Record<string, Action> = {
  KeyO: 'power',
  KeyI: 'engines',
  KeyG: 'gear',
  KeyL: 'lights',
  KeyZ: 'assist',
  KeyH: 'guns',
  KeyK: 'scoop',
  KeyX: 'thrusters',
  KeyJ: 'drive',
  Enter: 'dock',
  KeyT: 'next-target',
};
const MENU_KEYS: Record<string, 'pause' | 'map' | 'view' | 'sound'> = {
  Escape: 'pause',
  KeyP: 'pause',
  KeyM: 'map',
  Tab: 'map',
  KeyV: 'view',
  KeyN: 'sound',
};
const LOOK_YAW_LIMIT = 2.6;
const LOOK_PITCH_LOWEST = -1.2;
const LOOK_PITCH_HIGHEST = 1.0;

export class Input {
  /** Head turn in radians, read by the camera. */
  look = { yaw: 0, pitch: 0 };
  /** Cockpit part under the cursor, finger or gaze — the cockpit highlights it. */
  hovered: CockpitPart | null = null;
  /** The device used last: prompts name its keys, and touch shows the on-screen buttons. */
  device: 'keyboard' | 'gamepad' | 'touch' = 'keyboard';
  /** Buttons held down on the touch overlay. */
  held = { fire: false, boost: false, brake: false, rollLeft: false, rollRight: false, forward: false, back: false };

  private keys = new Set<string>();
  /** C is held to look around; a press that turned nothing recentres the view on release. */
  private lookedWithKeys = false;
  private actions: Action[] = [];
  private throttleChange = 0;
  private throttleTarget: number | null = null;
  private pointer = { x: 0, y: 0, inside: false, firing: false };
  private dragging: { kind: 'throttle' | 'look' | 'stick'; id: number; startX: number; startY: number; startValue: number; moved: boolean } | null = null;
  private stick = { x: 0, y: 0 };
  private gamepadButtons: boolean[] = [];
  /** The gamepad's up/down was already held last frame (menus move one step per push). */
  private menuStickHeld = false;
  /** The right stick was already pushed sideways last frame (the switch row moves one step per push). */
  private switchStickHeld = false;

  constructor(
    private readonly surface: HTMLElement,
    private readonly hooks: InputHooks,
  ) {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', (event) => {
      this.keys.delete(event.code);
      if (event.code === 'KeyC' && !this.lookedWithKeys) this.look = { yaw: 0, pitch: 0 };
    });
    window.addEventListener('blur', () => this.keys.clear());
    // On the whole page and before anything else, so a first tap on a menu already brings up the touch buttons.
    window.addEventListener('pointerdown', (event) => (this.device = event.pointerType === 'touch' ? 'touch' : 'keyboard'), true);
    surface.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    surface.addEventListener('pointerleave', () => (this.pointer.inside = false));
    surface.addEventListener('wheel', (event) => (this.throttleChange -= Math.sign(event.deltaY) * 0.1), { passive: true });
    surface.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  /** Queues a one-shot action (touch buttons use this). */
  press(action: Action): void {
    this.actions.push(action);
  }

  /** Sets the throttle lever directly (the touch slider uses this). */
  setThrottle(value: number): void {
    this.throttleTarget = value;
  }

  /** Builds this frame's controls and clears the one-shot actions. */
  collect(deltaSeconds: number): Controls {
    const controls = idleControls();
    this.pollGamepad(controls, deltaSeconds);
    if (this.hooks.menuOpen()) {
      this.actions = [];
      this.throttleChange = 0;
      this.throttleTarget = null;
      return idleControls();
    }
    const key = (...codes: string[]) => codes.some((code) => this.keys.has(code));
    const axis = (positive: boolean, negative: boolean) => (positive ? 1 : 0) - (negative ? 1 : 0);

    const mouse = this.mouseSteering();
    if (key('KeyC')) {
      // Looking around with the keyboard: the arrows (or W A S D) turn the head, not the ship.
      const across = axis(key('ArrowRight', 'KeyD'), key('ArrowLeft', 'KeyA'));
      const upDown = axis(key('ArrowUp', 'KeyW'), key('ArrowDown', 'KeyS'));
      if (across || upDown) this.lookedWithKeys = true;
      this.turnHead(-across * 1.8 * deltaSeconds, upDown * 1.8 * deltaSeconds);
    } else if (this.hooks.thrustersOn()) {
      // Thruster mode: W A S D, R F and the touch stick push; the arrows and mouse still turn.
      controls.strafeVertical ||= axis(key('KeyW'), key('KeyS')) || this.stick.y;
      controls.strafeSideways ||= axis(key('KeyD'), key('KeyA')) || this.stick.x;
      controls.strafeForward ||= axis(key('KeyR') || this.held.forward, key('KeyF') || this.held.back);
      controls.pitch ||= axis(key('ArrowUp'), key('ArrowDown')) || mouse.pitch;
      controls.yaw ||= axis(key('ArrowRight'), key('ArrowLeft')) || mouse.yaw;
    } else {
      // Steering: keys win while held, otherwise the touch stick, otherwise the mouse.
      controls.pitch ||= axis(key('KeyW', 'ArrowUp'), key('KeyS', 'ArrowDown')) || this.stick.y || mouse.pitch;
      controls.yaw ||= axis(key('KeyD', 'ArrowRight'), key('KeyA', 'ArrowLeft')) || this.stick.x || mouse.yaw;
      controls.throttleChange += axis(key('KeyR'), key('KeyF')) * 0.8 * deltaSeconds;
    }
    controls.roll ||= axis(key('KeyE') || this.held.rollRight, key('KeyQ') || this.held.rollLeft);
    controls.throttleChange += this.throttleChange;
    controls.throttleTarget = this.throttleTarget;
    controls.boost ||= key('ShiftLeft', 'ShiftRight') || this.held.boost;
    controls.brake ||= key('ControlLeft', 'ControlRight') || this.held.brake;
    controls.fire ||= key('Space') || this.held.fire || this.pointer.firing;
    controls.actions.push(...this.actions);

    this.actions = [];
    this.throttleChange = 0;
    this.throttleTarget = null;
    return controls;
  }

  // ---- keyboard --------------------------------------------------------------------

  private onKeyDown = (event: KeyboardEvent): void => {
    this.device = 'keyboard';
    const menuKey = MENU_KEYS[event.code];
    if (menuKey) {
      if (event.code === 'Tab' && this.hooks.menuOpen()) return; // Tab moves between buttons in menus
      event.preventDefault();
      if (!event.repeat) this.hooks.menuKey(menuKey);
      return;
    }
    if (this.hooks.menuOpen()) {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.code];
      if (step && !(document.activeElement instanceof HTMLInputElement)) {
        event.preventDefault();
        moveFocus(step);
      }
      return;
    }
    const action = SWITCH_KEYS[event.code];
    if (action && !event.repeat) this.actions.push(action);
    if (event.code === 'KeyC' && !event.repeat) this.lookedWithKeys = false;
    if (event.code.startsWith('Arrow') || event.code === 'Space') event.preventDefault();
    this.keys.add(event.code);
  };

  // ---- mouse and touch --------------------------------------------------------------

  /** Freelancer-style steering: how far the cursor sits from the centre of the screen. */
  private mouseSteering(): { pitch: number; yaw: number } {
    if (!this.pointer.inside || this.device === 'touch' || this.hovered || this.dragging) return { pitch: 0, yaw: 0 };
    const radius = Math.min(innerWidth, innerHeight) * 0.3;
    const deadZone = 0.08;
    const shape = (offset: number) => {
      const amount = clamp(offset / radius, -1, 1);
      return Math.abs(amount) < deadZone ? 0 : (amount - Math.sign(amount) * deadZone) / (1 - deadZone);
    };
    return { yaw: shape(this.pointer.x - innerWidth / 2), pitch: -shape(this.pointer.y - innerHeight / 2) };
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (this.hooks.menuOpen()) return;
    this.pointer = { ...this.pointer, x: event.clientX, y: event.clientY, inside: true };
    const part = this.hooks.pickCockpit(event.clientX, event.clientY);
    const begin = (kind: 'throttle' | 'look' | 'stick', startValue = 0) => {
      this.dragging = { kind, id: event.pointerId, startX: event.clientX, startY: event.clientY, startValue, moved: false };
    };
    if (event.button === 2) return begin('look');
    if (part === 'throttle') return begin('throttle', this.hooks.currentThrottle());
    if (part && part !== 'dash') return void this.actions.push(part);
    if (part === 'dash') return;
    if (this.device !== 'touch') {
      this.pointer.firing = true;
      return;
    }
    begin(event.clientX < innerWidth * 0.45 ? 'stick' : 'look');
  };

  private onPointerMove = (event: PointerEvent): void => {
    this.pointer.x = event.clientX;
    this.pointer.y = event.clientY;
    // Over a HUD button (⏸ 🗺 👁) the hand is off the stick, as over the dashboard.
    this.pointer.inside = event.target === this.surface;
    if (event.pointerType !== 'touch') this.device = 'keyboard';
    if (!this.dragging) {
      this.hovered = this.device === 'touch' || !this.pointer.inside ? null : this.hooks.pickCockpit(event.clientX, event.clientY);
      return;
    }
    if (event.pointerId !== this.dragging.id) return;
    const drag = this.dragging;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    drag.moved ||= Math.hypot(dx, dy) > 6;
    if (drag.kind === 'throttle') {
      this.throttleTarget = clamp(drag.startValue - dy / 160, -0.5, 1);
    } else if (drag.kind === 'stick') {
      const radius = Math.min(innerWidth, innerHeight) * 0.18;
      this.stick = { x: clamp(dx / radius, -1, 1), y: clamp(-dy / radius, -1, 1) };
    } else {
      this.turnHead(-event.movementX * 0.005, -event.movementY * 0.005);
    }
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (event.button === 0 || event.pointerType === 'touch') this.pointer.firing = false;
    const drag = this.dragging;
    if (!drag || event.pointerId !== drag.id) return;
    if (drag.kind === 'look' && !drag.moved) this.look = { yaw: 0, pitch: 0 }; // a click recentres the view
    if (drag.kind === 'stick') this.stick = { x: 0, y: 0 };
    this.dragging = null;
  };

  private turnHead(yawChange: number, pitchChange: number): void {
    this.look.yaw = clamp(this.look.yaw + yawChange, -LOOK_YAW_LIMIT, LOOK_YAW_LIMIT);
    this.look.pitch = clamp(this.look.pitch + pitchChange, LOOK_PITCH_LOWEST, LOOK_PITCH_HIGHEST);
  }

  // ---- gamepad ------------------------------------------------------------------------

  private pollGamepad(controls: Controls, deltaSeconds: number): void {
    const pad = [...(navigator.getGamepads?.() ?? [])].find((candidate) => candidate?.connected);
    if (!pad) return;
    if (pad.buttons.some((button) => button.pressed) || pad.axes.some((value) => Math.abs(value) > 0.3)) this.device = 'gamepad';
    const pressed = (index: number) => pad.buttons[index]?.pressed ?? false;
    const justPressed = (index: number) => pressed(index) && !this.gamepadButtons[index];
    const stickAxis = (index: number) => {
      const value = pad.axes[index] ?? 0;
      return Math.abs(value) < 0.15 ? 0 : value;
    };

    if (justPressed(9)) this.hooks.menuKey('pause');
    if (justPressed(8)) this.hooks.menuKey('map');
    if (this.hooks.menuOpen()) {
      // Menus: up/down (d-pad or stick) moves between buttons, A presses, B goes back.
      const vertical = (pressed(13) ? 1 : 0) - (pressed(12) ? 1 : 0) || Math.round(stickAxis(1));
      if (vertical && !this.menuStickHeld) moveFocus(vertical);
      this.menuStickHeld = vertical !== 0;
      if (justPressed(0)) (document.activeElement as HTMLElement | null)?.click();
      if (justPressed(1)) this.hooks.menuKey('back');
    } else {
      if (this.hooks.thrustersOn()) {
        // Thruster mode: the left stick and d-pad push, the right stick turns.
        controls.strafeSideways = stickAxis(0);
        controls.strafeVertical = -stickAxis(1);
        controls.strafeForward = (pressed(12) ? 1 : 0) - (pressed(13) ? 1 : 0);
        controls.yaw = stickAxis(2);
        controls.pitch = -stickAxis(3);
      } else {
        controls.yaw = stickAxis(0);
        controls.pitch = -stickAxis(1);
        controls.throttleChange = ((pressed(12) ? 1 : 0) - (pressed(13) ? 1 : 0)) * 0.8 * deltaSeconds;
        controls.strafeSideways = (pressed(15) ? 1 : 0) - (pressed(14) ? 1 : 0);
      }
      if (!this.hooks.thrustersOn() && this.hooks.chaseView()) {
        this.stepSwitchRow(Math.round(stickAxis(2)));
      } else if (!this.hooks.thrustersOn() && (stickAxis(2) || stickAxis(3))) {
        this.turnHead(-stickAxis(2) * 2.5 * deltaSeconds, -stickAxis(3) * 2.5 * deltaSeconds);
        this.hovered = this.hooks.pickCockpit(innerWidth / 2, innerHeight / 2);
      }
      controls.roll = (pressed(5) ? 1 : 0) - (pressed(4) ? 1 : 0);
      controls.fire = (pad.buttons[7]?.value ?? 0) > 0.3;
      controls.boost = (pad.buttons[6]?.value ?? 0) > 0.3;
      controls.brake = pressed(1);
      const gazed = this.gazedSwitch();
      if (justPressed(0)) this.actions.push(gazed && gazed !== 'dash' && gazed !== 'throttle' ? gazed : 'dock');
      if (justPressed(2)) this.actions.push('next-target');
      if (justPressed(3)) this.actions.push('drive');
      if (justPressed(10)) this.hooks.menuKey('view');
      if (justPressed(11)) {
        this.look = { yaw: 0, pitch: 0 };
        this.hovered = null;
      }
    }
    this.gamepadButtons = pad.buttons.map((button) => button.pressed);
  }

  /** Lights the next switch in the row, one step per sideways push; with none lit, right starts at the first and left at the last. */
  private stepSwitchRow(direction: number): void {
    if (direction && !this.switchStickHeld) {
      const current = SWITCHES.indexOf(this.hovered as SwitchId);
      const from = current >= 0 ? current : direction > 0 ? -1 : SWITCHES.length;
      this.hovered = SWITCHES[(from + direction + SWITCHES.length) % SWITCHES.length]!;
    }
    this.switchStickHeld = direction !== 0;
  }

  /** The switch the gamepad pilot is looking at (in the cockpit, only while the head is turned). */
  private gazedSwitch(): CockpitPart | null {
    return this.hooks.chaseView() || this.look.yaw !== 0 || this.look.pitch !== 0 ? this.hovered : null;
  }
}

/** Moves keyboard focus to the next/previous button in the open menu. */
function moveFocus(step: number): void {
  const buttons = [...document.querySelectorAll<HTMLElement>('.panel:not([hidden]) button:not([disabled])')];
  if (buttons.length === 0) return;
  const index = buttons.indexOf(document.activeElement as HTMLElement);
  buttons[(index + step + buttons.length) % buttons.length]!.focus();
}
