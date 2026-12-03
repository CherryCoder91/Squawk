/** The subset of RTCDataChannel the outbox needs (keeps it unit-testable). */
export interface SendChannel {
  readonly readyState: RTCDataChannelState;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  send(data: ArrayBuffer): void;
  addEventListener(type: 'bufferedamountlow', listener: () => void): void;
}

interface Queue {
  frames: ArrayBuffer[];
  waiters: { resolve: () => void; reject: (e: Error) => void }[];
}

/**
 * Per-channel send queue. Streams are serviced round-robin one frame at a time so a large
 * transfer can't starve other streams, and sending pauses while the channel buffer is above
 * the high-water mark.
 */
export class Outbox {
  private readonly queues = new Map<number, Queue>();
  private ring: number[] = [];
  private closed = false;

  constructor(
    private readonly ch: SendChannel,
    private readonly highWater: number,
    lowWater: number,
    private readonly maxQueued: number,
  ) {
    ch.bufferedAmountLowThreshold = lowWater;
    ch.addEventListener('bufferedamountlow', () => this.pump());
  }

  /** Resolves once the frame is queued within the per-stream limit (apply backpressure by awaiting). */
  enqueue(streamId: number, frame: ArrayBuffer): Promise<void> {
    if (this.closed) return Promise.reject(new Error('channel closed'));
    let q = this.queues.get(streamId);
    if (!q) {
      q = { frames: [], waiters: [] };
      this.queues.set(streamId, q);
      this.ring.push(streamId);
    }
    q.frames.push(frame);
    const wait =
      q.frames.length > this.maxQueued
        ? new Promise<void>((resolve, reject) => q!.waiters.push({ resolve, reject }))
        : Promise.resolve();
    this.pump();
    return wait;
  }

  pump(): void {
    while (!this.closed && this.ch.readyState === 'open' && this.ch.bufferedAmount < this.highWater && this.ring.length) {
      const id = this.ring.shift()!;
      const q = this.queues.get(id)!;
      this.ch.send(q.frames.shift()!);
      if (q.frames.length <= this.maxQueued) q.waiters.shift()?.resolve();
      if (q.frames.length) this.ring.push(id);
      else this.queues.delete(id);
    }
  }

  close(): void {
    this.closed = true;
    for (const q of this.queues.values()) for (const w of q.waiters) w.reject(new Error('channel closed'));
    this.queues.clear();
    this.ring = [];
  }
}
