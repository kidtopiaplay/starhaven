// Every sound in the game, synthesized with Web Audio: no sound files.
//
// One continuous engine hum (pitch follows the throttle, a hiss joins it in the star
// drive) and short one-shot sounds for events. Browsers keep audio locked until the
// player touches something, so `unlock()` is called on the first key or tap.

import type { GameEvent } from './sim/events';
import type { World } from './sim/world';

export class Sound {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private engineTone: OscillatorNode | null = null;
  private engineVolume: GainNode | null = null;
  private driveVolume: GainNode | null = null;
  private enabled = true;

  unlock(): void {
    if (this.context) return void this.context.resume();
    try {
      this.context = new AudioContext();
    } catch {
      return; // no audio on this device: the game is silent, never broken
    }
    const context = this.context;
    this.master = context.createGain();
    this.master.gain.value = this.enabled ? 0.5 : 0;
    this.master.connect(context.destination);

    // Engine: a sawtooth softened by a low-pass filter.
    this.engineTone = context.createOscillator();
    this.engineTone.type = 'sawtooth';
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    this.engineVolume = context.createGain();
    this.engineVolume.gain.value = 0;
    this.engineTone.connect(filter).connect(this.engineVolume).connect(this.master);
    this.engineTone.start();

    // Star drive: looping noise through a band-pass, like rushing air.
    const rush = context.createBufferSource();
    rush.buffer = this.noiseBuffer(2);
    rush.loop = true;
    const band = context.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 900;
    this.driveVolume = context.createGain();
    this.driveVolume.gain.value = 0;
    rush.connect(band).connect(this.driveVolume).connect(this.master);
    rush.start();
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (this.master) this.master.gain.value = on ? 0.5 : 0;
  }

  /** Called every frame: keeps the engine hum matched to the ship, quiet while a menu pauses the game. */
  frame(world: World, paused: boolean): void {
    if (!this.context || !this.engineTone || !this.engineVolume || !this.driveVolume) return;
    const ship = world.ship;
    const running = ship.switches.power && ship.switches.engines && !world.dockedAt && !paused;
    const now = this.context.currentTime;
    const push = Math.abs(ship.throttle) + (ship.boosting ? 0.6 : 0);
    this.engineTone.frequency.setTargetAtTime(38 + push * 55, now, 0.15);
    this.engineVolume.gain.setTargetAtTime(running ? 0.05 + push * 0.06 : 0, now, 0.2);
    this.driveVolume.gain.setTargetAtTime(running && ship.drive === 'on' ? 0.12 : 0, now, 0.4);
  }

  handle(event: GameEvent): void {
    if (!this.context || !this.enabled) return;
    switch (event.type) {
      case 'shot':
        return event.friendly ? this.tone('square', 900, 260, 0.09, 0.05) : this.tone('sawtooth', 320, 110, 0.18, 0.05);
      case 'hit':
        return event.shield ? this.noise(0.15, 3000, 0.25) : (this.noise(0.3, 600, 0.4), this.tone('sine', 90, 40, 0.3, 0.3));
      case 'boom':
        return this.noise(0.9 * event.size, 400, 0.5);
      case 'bump':
        return this.tone('sine', 70, 35, 0.25, Math.min(0.5, event.speed / 100));
      case 'switch':
        return this.tone('square', event.on ? 2200 : 1600, event.on ? 2200 : 1600, 0.025, 0.12);
      case 'blocked':
        return (this.tone('triangle', 330, 330, 0.09, 0.12), this.tone('triangle', 220, 220, 0.12, 0.12, 0.1));
      case 'drive':
        if (event.state === 'charging') return this.tone('sine', 180, 900, 3, 0.08);
        if (event.state === 'on') return this.noise(0.8, 1500, 0.3);
        return this.tone('sine', 600, 120, 0.6, event.emergency ? 0.3 : 0.12);
      case 'puff':
        return this.noise(0.18, 2500, 0.12);
      case 'boost':
        return this.noise(0.5, 1200, 0.15);
      case 'warn':
        return [0, 0.25].forEach((delay) => this.tone('square', 880, 880, 0.12, 0.08, delay));
      case 'pickup':
        return (this.tone('sine', 880, 880, 0.07, 0.12), this.tone('sine', 1320, 1320, 0.1, 0.12, 0.07));
      case 'scanned':
      case 'docked':
      case 'mission':
        return [523, 659, 784].forEach((frequency, index) => this.tone('sine', frequency, frequency, 0.25, 0.1, index * 0.1));
      case 'lost':
      case 'towed':
        return this.tone('triangle', 400, 150, 0.8, 0.15);
      default:
        return;
    }
  }

  /** A short beep that glides from one pitch to another. */
  private tone(shape: OscillatorType, from: number, to: number, seconds: number, volume: number, delay = 0): void {
    const context = this.context!;
    const start = context.currentTime + delay;
    const oscillator = context.createOscillator();
    oscillator.type = shape;
    oscillator.frequency.setValueAtTime(from, start);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(to, 1), start + seconds);
    const gain = context.createGain();
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + seconds);
    oscillator.connect(gain).connect(this.master!);
    oscillator.start(start);
    oscillator.stop(start + seconds + 0.05);
  }

  /** A burst of filtered noise: hits, explosions, whooshes. */
  private noise(seconds: number, frequency: number, volume: number): void {
    const context = this.context!;
    const source = context.createBufferSource();
    source.buffer = this.noiseBuffer(seconds);
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = frequency;
    const gain = context.createGain();
    gain.gain.setValueAtTime(volume, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + seconds);
    source.connect(filter).connect(gain).connect(this.master!);
    source.start();
  }

  private noiseBuffer(seconds: number): AudioBuffer {
    const context = this.context!;
    const buffer = context.createBuffer(1, Math.max(1, Math.floor(context.sampleRate * seconds)), context.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let index = 0; index < samples.length; index++) samples[index] = Math.random() * 2 - 1;
    return buffer;
  }
}
