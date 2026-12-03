/** Hybrid logical clock timestamp: physical ms plus a counter for events in the same ms. */
export interface Hlc {
  p: number;
  c: number;
}

/** Remote timestamps further ahead than this are not adopted, so one bad clock can't skew everyone. */
export const MAX_CLOCK_DRIFT_MS = 60_000;

export function compareHlc(a: Hlc, b: Hlc): number {
  return a.p - b.p || a.c - b.c;
}

export class HlcClock {
  private last: Hlc = { p: 0, c: 0 };

  constructor(private readonly now: () => number = Date.now) {}

  tick(): Hlc {
    const pt = this.now();
    this.last = pt > this.last.p ? { p: pt, c: 0 } : { p: this.last.p, c: this.last.c + 1 };
    return { ...this.last };
  }

  receive(remote: Hlc): void {
    const pt = this.now();
    if (remote.p > pt + MAX_CLOCK_DRIFT_MS) return;
    const p = Math.max(pt, this.last.p, remote.p);
    let c = 0;
    if (p === this.last.p && p === remote.p) c = Math.max(this.last.c, remote.c) + 1;
    else if (p === this.last.p) c = this.last.c + 1;
    else if (p === remote.p) c = remote.c + 1;
    this.last = { p, c };
  }
}
