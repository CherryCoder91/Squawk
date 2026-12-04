import { Injectable, signal } from '@angular/core';

const KEY = 'squawk.volumes';

/** How loud each participant plays for this user (0–1), keyed by user id and remembered locally. */
@Injectable({ providedIn: 'root' })
export class ParticipantVolumes {
  readonly levels = signal<Record<string, number>>(JSON.parse(localStorage.getItem(KEY) ?? '{}'));

  get(userId: string): number {
    return this.levels()[userId] ?? 1;
  }

  set(userId: string, level: number): void {
    const clamped = Math.min(1, Math.max(0, level));
    this.levels.update((all) => {
      const next = { ...all };
      if (clamped === 1) delete next[userId];
      else next[userId] = clamped;
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    });
  }
}
