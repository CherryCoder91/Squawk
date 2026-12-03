import { Injectable, signal } from '@angular/core';

const PREF_KEY = 'squawk.sounds';

type Note = { from: number; to: number; at: number; dur: number };

// Two quick bird-like chirps: rising when someone arrives, falling when they leave.
const CHIRPS: Record<'join' | 'leave', Note[]> = {
  join: [
    { from: 660, to: 990, at: 0, dur: 0.09 },
    { from: 990, to: 1480, at: 0.11, dur: 0.12 },
  ],
  leave: [
    { from: 1320, to: 880, at: 0, dur: 0.09 },
    { from: 880, to: 520, at: 0.11, dur: 0.14 },
  ],
};

/** Synthesised notification sounds (no audio files), with a persisted on/off preference. */
@Injectable({ providedIn: 'root' })
export class Sounds {
  readonly enabled = signal(localStorage.getItem(PREF_KEY) !== 'off');
  private ctx: AudioContext | null = null;

  toggle(): void {
    this.enabled.update((on) => !on);
    localStorage.setItem(PREF_KEY, this.enabled() ? 'on' : 'off');
  }

  play(kind: 'join' | 'leave'): void {
    if (!this.enabled()) return;
    try {
      this.ctx ??= new AudioContext();
      const ctx = this.ctx;
      // Browsers start contexts suspended until the page has had a user gesture.
      if (ctx.state === 'suspended') void ctx.resume();
      const start = ctx.currentTime + 0.01;
      for (const n of CHIRPS[kind]) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(n.from, start + n.at);
        osc.frequency.exponentialRampToValueAtTime(n.to, start + n.at + n.dur);
        gain.gain.setValueAtTime(0.0001, start + n.at);
        gain.gain.exponentialRampToValueAtTime(0.18, start + n.at + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + n.at + n.dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start + n.at);
        osc.stop(start + n.at + n.dur + 0.02);
      }
    } catch {
      // Audio is a nicety; never let it break the room.
    }
  }
}
