import { deriveRoomKeyBytes, importRoomKey, open, randomBytes, seal, sha256Hex, toBase64 } from '../crypto';
import { DataChannelLike, DataLayer, StreamSink } from './data-layer';
import { decodeDatagram, decodeFrame, encodeDatagram, encodeFrame, FrameType } from './frame';
import { Outbox } from './outbox';

/** In-memory RTCDataChannel pair stand-in. */
class FakeChannel implements DataChannelLike {
  readyState: RTCDataChannelState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  peer: FakeChannel | null = null;
  sent: ArrayBuffer[] = [];
  autoDrain = true;
  private listeners: Record<string, ((ev: MessageEvent) => void)[]> = {};

  addEventListener(type: string, l: (ev: MessageEvent) => void): void {
    (this.listeners[type] ??= []).push(l);
  }

  emit(type: string, data?: unknown) {
    for (const l of this.listeners[type] ?? []) l({ data } as MessageEvent);
  }

  send(data: ArrayBuffer): void {
    this.sent.push(data);
    if (this.autoDrain) queueMicrotask(() => this.peer?.emit('message', data));
    else this.bufferedAmount += data.byteLength;
  }
}

function pair(): [FakeChannel, FakeChannel] {
  const a = new FakeChannel();
  const b = new FakeChannel();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(cond()).toBe(true);
};

describe('frame', () => {
  it('round-trips header and payload', () => {
    const f = decodeFrame(encodeFrame({ type: FrameType.Data, flags: 1, streamId: 7, seq: 42, payload: new Uint8Array([1, 2, 3]) }));
    expect([f.type, f.flags, f.streamId, f.seq, [...f.payload]]).toEqual([FrameType.Data, 1, 7, 42, [1, 2, 3]]);
  });

  it('rejects short or unknown frames', () => {
    expect(() => decodeFrame(new ArrayBuffer(4))).toThrow();
    expect(() => decodeFrame(new Uint8Array(10).fill(99).buffer)).toThrow();
  });

  it('round-trips datagrams', () => {
    const d = decodeDatagram(encodeDatagram('cursor', new Uint8Array([9])));
    expect(d.kind).toBe('cursor');
    expect([...d.body]).toEqual([9]);
  });
});

describe('Outbox', () => {
  it('interleaves streams round-robin and pauses above the high-water mark', async () => {
    const ch = new FakeChannel();
    ch.autoDrain = false;
    ch.readyState = 'connecting';
    const box = new Outbox(ch, 30, 10, 100);
    const frame = (tag: number) => new Uint8Array([tag, 0, 0, 0, 0, 0, 0, 0, 0, 0]).buffer;
    for (let i = 0; i < 4; i++) void box.enqueue(1, frame(1));
    for (let i = 0; i < 2; i++) void box.enqueue(2, frame(2));
    ch.readyState = 'open';
    box.pump();
    // 10-byte frames, high water 30: only three frames go out before pausing.
    expect(ch.sent.map((b) => new Uint8Array(b)[0])).toEqual([1, 2, 1]);
    ch.bufferedAmount = 0;
    box.pump();
    expect(ch.sent.map((b) => new Uint8Array(b)[0])).toEqual([1, 2, 1, 2, 1, 1]);
  });

  it('makes writers wait once a stream queue is full', async () => {
    const ch = new FakeChannel();
    ch.readyState = 'connecting';
    const box = new Outbox(ch, 1000, 10, 1);
    let released = false;
    void box.enqueue(1, new ArrayBuffer(10));
    void box.enqueue(1, new ArrayBuffer(10)).then(() => (released = true));
    await Promise.resolve();
    expect(released).toBe(false);
    ch.readyState = 'open';
    box.pump();
    await Promise.resolve();
    expect(released).toBe(true);
  });
});

describe('crypto', () => {
  it('derives the same key from the same password and salt', async () => {
    const salt = toBase64(randomBytes(16));
    const a = await deriveRoomKeyBytes('hunter2', salt, 1000);
    const b = await deriveRoomKeyBytes('hunter2', salt, 1000);
    const c = await deriveRoomKeyBytes('hunter3', salt, 1000);
    expect(toBase64(a)).toBe(toBase64(b));
    expect(toBase64(a)).not.toBe(toBase64(c));
  });

  it('seals and opens, and rejects tampering or the wrong AAD', async () => {
    const key = await importRoomKey(randomBytes(32));
    const sealed = await seal(key, new TextEncoder().encode('squawk'), new Uint8Array([1]));
    expect(new TextDecoder().decode(await open(key, sealed, new Uint8Array([1])))).toBe('squawk');
    await expect(open(key, sealed, new Uint8Array([2]))).rejects.toBeTruthy();
    sealed[20]! ^= 1;
    await expect(open(key, sealed, new Uint8Array([1]))).rejects.toBeTruthy();
  });

  it('hashes with SHA-256', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('DataLayer', () => {
  async function setup(keyA: CryptoKey | null, keyB: CryptoKey | null) {
    const [dA, dB] = pair();
    const [rA, rB] = pair();
    const a = new DataLayer(keyA);
    const b = new DataLayer(keyB);
    a.attach('B', dA, rA);
    b.attach('A', dB, rB);
    return { a, b };
  }

  function collect(received: { meta: unknown; chunks: number[][]; ended: boolean }) {
    return (info: { meta: unknown }): StreamSink => {
      received.meta = info.meta;
      return {
        data: (c) => received.chunks.push([...c]),
        end: () => (received.ended = true),
        abort: () => undefined,
      };
    };
  }

  for (const encrypted of [false, true]) {
    it(`delivers a stream in order${encrypted ? ' with encryption' : ''}`, async () => {
      const key = encrypted ? await importRoomKey(randomBytes(32)) : null;
      const { a, b } = await setup(key, key);
      const received = { meta: null as unknown, chunks: [] as number[][], ended: false };
      b.registerStream('file', collect(received));
      const s = await a.openStream('B', 'file', { fileId: 'f1' });
      // Not awaiting each write must still keep order.
      void s.write(new Uint8Array([1]));
      void s.write(new Uint8Array([2]));
      await s.end();
      await until(() => received.ended);
      expect(received.meta).toEqual({ fileId: 'f1' });
      expect(received.chunks).toEqual([[1], [2]]);
    });
  }

  it('drops frames from a peer without the room key', async () => {
    const { a, b } = await setup(null, await importRoomKey(randomBytes(32)));
    const received = { meta: null as unknown, chunks: [] as number[][], ended: false };
    b.registerStream('file', collect(received));
    const s = await a.openStream('B', 'file', {});
    await s.end();
    await new Promise((r) => setTimeout(r, 20));
    expect(received.ended).toBe(false);
  });

  it('routes datagrams to their registered kind', async () => {
    const { a, b } = await setup(null, null);
    const got: number[] = [];
    b.registerDatagram('cursor', (peer, body) => got.push(peer === 'A' ? body[0]! : -1));
    await a.sendDatagram('all', 'cursor', new Uint8Array([5]));
    await until(() => got.length === 1);
    expect(got).toEqual([5]);
  });
});
