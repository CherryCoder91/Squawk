import { SQUAWK_CONFIG } from '../../config';
import { open, seal } from '../crypto';
import {
  decodeDatagram,
  decodeFrame,
  encodeDatagram,
  encodeFrame,
  encodeHeader,
  FLAG_ENCRYPTED,
  Frame,
  FrameType,
} from './frame';
import { Outbox, SendChannel } from './outbox';

export interface StreamInfo {
  peerId: string;
  streamId: number;
  kind: string;
  meta: unknown;
}

/** Receives the frames of one incoming stream. */
export interface StreamSink {
  data(chunk: Uint8Array): void;
  end(): void;
  abort(reason: string): void;
}

/** Return null to reject the stream (its frames are then dropped). */
export type StreamHandler = (info: StreamInfo) => StreamSink | null;
export type DatagramHandler = (peerId: string, body: Uint8Array) => void;

export interface OutgoingStream {
  readonly streamId: number;
  write(chunk: Uint8Array): Promise<void>;
  end(): Promise<void>;
  abort(reason?: string): Promise<void>;
}

export interface DataChannelLike extends SendChannel {
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  addEventListener(type: 'bufferedamountlow' | 'open', listener: () => void): void;
}

interface Incoming {
  sink: StreamSink | null;
  nextSeq: number;
}

interface PeerData {
  data: DataChannelLike;
  realtime: DataChannelLike;
  outbox: Outbox;
  incoming: Map<number, Incoming>;
  /** Decrypts are async; chaining keeps frames in arrival order. */
  rx: Promise<void>;
}

const te = new TextEncoder();
const td = new TextDecoder();

/**
 * General-purpose P2P data layer. Multiplexes typed streams over the reliable `data` channel and
 * unreliable datagrams over the `realtime` channel. Features register a handler for their `kind`
 * (file transfer is just one kind). In password rooms every frame is AES-GCM encrypted.
 */
export class DataLayer {
  private readonly streamHandlers = new Map<string, StreamHandler>();
  private readonly datagramHandlers = new Map<string, DatagramHandler>();
  private readonly peers = new Map<string, PeerData>();
  private nextStreamId = 1;

  constructor(private readonly key: CryptoKey | null) {}

  registerStream(kind: string, handler: StreamHandler): void {
    this.streamHandlers.set(kind, handler);
  }

  registerDatagram(kind: string, handler: DatagramHandler): void {
    this.datagramHandlers.set(kind, handler);
  }

  attach(peerId: string, data: DataChannelLike, realtime: DataChannelLike): void {
    this.detach(peerId);
    const cfg = SQUAWK_CONFIG;
    const peer: PeerData = {
      data,
      realtime,
      outbox: new Outbox(data, cfg.bufferedHighWater, cfg.bufferedLowWater, cfg.maxQueuedFramesPerStream),
      incoming: new Map(),
      rx: Promise.resolve(),
    };
    this.peers.set(peerId, peer);
    const onMessage = (ev: MessageEvent) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      const buf = ev.data;
      peer.rx = peer.rx.then(() => this.receive(peerId, peer, buf)).catch(() => undefined);
    };
    data.addEventListener('message', onMessage);
    realtime.addEventListener('message', onMessage);
    data.addEventListener('open', () => peer.outbox.pump());
  }

  detach(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.peers.delete(peerId);
    peer.outbox.close();
    for (const inc of peer.incoming.values()) inc.sink?.abort('peer disconnected');
  }

  connectedPeers(): string[] {
    return [...this.peers.keys()];
  }

  async openStream(peerId: string, kind: string, meta: unknown): Promise<OutgoingStream> {
    const peer = this.peers.get(peerId);
    if (!peer) throw new Error(`peer ${peerId} not connected`);
    const streamId = this.nextStreamId++;
    let seq = 0;
    let done = false;
    // Encryption is async, so chain sends to keep frames in sequence order.
    let chain: Promise<void> = Promise.resolve();
    const send = (type: FrameType, payload: Uint8Array) => {
      const s = seq++;
      const p = chain.then(async () => {
        const frame = await this.buildFrame({ type, flags: 0, streamId, seq: s, payload });
        await peer.outbox.enqueue(streamId, frame);
      });
      chain = p.catch(() => undefined);
      return p;
    };
    await send(FrameType.Open, te.encode(JSON.stringify({ kind, meta })));
    return {
      streamId,
      write: (chunk) => {
        if (done) return Promise.reject(new Error('stream closed'));
        return send(FrameType.Data, chunk);
      },
      end: () => {
        done = true;
        return send(FrameType.End, new Uint8Array(0));
      },
      abort: (reason = 'aborted') => {
        done = true;
        return send(FrameType.Abort, te.encode(reason));
      },
    };
  }

  /** Fire-and-forget on the unordered, no-retransmit channel. Dropped when the buffer is full. */
  async sendDatagram(target: string | 'all', kind: string, body: Uint8Array): Promise<void> {
    const frame = await this.buildFrame({
      type: FrameType.Datagram,
      flags: 0,
      streamId: 0,
      seq: 0,
      payload: encodeDatagram(kind, body),
    });
    const peers = target === 'all' ? [...this.peers.values()] : [this.peers.get(target)].filter((p) => !!p);
    for (const p of peers) {
      if (p.realtime.readyState === 'open' && p.realtime.bufferedAmount < SQUAWK_CONFIG.bufferedLowWater) {
        p.realtime.send(frame);
      }
    }
  }

  private async buildFrame(f: Frame): Promise<ArrayBuffer> {
    if (!this.key) return encodeFrame(f);
    const flags = f.flags | FLAG_ENCRYPTED;
    const header = encodeHeader({ ...f, flags });
    return encodeFrame({ ...f, flags, payload: await seal(this.key, f.payload, header) });
  }

  private async receive(peerId: string, peer: PeerData, buf: ArrayBuffer): Promise<void> {
    let frame = decodeFrame(buf);
    const encrypted = (frame.flags & FLAG_ENCRYPTED) !== 0;
    if (!!this.key !== encrypted) return;
    if (this.key) {
      const payload = await open(this.key, frame.payload, encodeHeader(frame));
      frame = { ...frame, payload };
    }

    if (frame.type === FrameType.Datagram) {
      const { kind, body } = decodeDatagram(frame.payload);
      this.datagramHandlers.get(kind)?.(peerId, body);
      return;
    }

    if (frame.type === FrameType.Open) {
      let info: StreamInfo;
      try {
        const { kind, meta } = JSON.parse(td.decode(frame.payload)) as { kind: string; meta: unknown };
        info = { peerId, streamId: frame.streamId, kind: String(kind), meta };
      } catch {
        return;
      }
      const handler = this.streamHandlers.get(info.kind);
      peer.incoming.set(frame.streamId, { sink: handler ? handler(info) : null, nextSeq: 1 });
      return;
    }

    const inc = peer.incoming.get(frame.streamId);
    if (!inc) return;
    if (frame.seq !== inc.nextSeq++) {
      peer.incoming.delete(frame.streamId);
      inc.sink?.abort('out of order frame');
      return;
    }
    switch (frame.type) {
      case FrameType.Data:
        inc.sink?.data(frame.payload);
        break;
      case FrameType.End:
        peer.incoming.delete(frame.streamId);
        inc.sink?.end();
        break;
      case FrameType.Abort:
        peer.incoming.delete(frame.streamId);
        inc.sink?.abort(td.decode(frame.payload) || 'aborted by sender');
        break;
    }
  }
}
