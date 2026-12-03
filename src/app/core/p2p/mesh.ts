import { SQUAWK_CONFIG, DataChannelProfile } from '../../config';

export interface SignalMessage {
  /** Id of the sender's current connection attempt. */
  epoch?: string;
  /** The receiver's attempt this message is meant for (null before it's known). */
  toEpoch?: string | null;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit | null;
}

/** Delivers WebRTC handshake messages between peers (Supabase Realtime, BroadcastChannel, ...). */
export interface SignalingTransport {
  readonly selfId: string;
  send(to: string, msg: SignalMessage): void;
  onSignal(cb: (from: string, msg: SignalMessage) => void): void;
}

export type PeerChannels = Record<DataChannelProfile, RTCDataChannel>;

export interface MeshEvents {
  /** A new RTCPeerConnection exists for this peer (also after a retry); attach media here. */
  onLinkCreated?(peerId: string, pc: RTCPeerConnection): void;
  /** All negotiated channels are open. */
  onReady(peerId: string, channels: PeerChannels): void;
  onClosed(peerId: string): void;
  onState(peerId: string, state: RTCPeerConnectionState): void;
}

/** One RTCPeerConnection using the "perfect negotiation" pattern. */
class PeerLink {
  readonly pc: RTCPeerConnection;
  readonly channels: PeerChannels;
  readonly epoch = crypto.randomUUID();
  remoteEpoch: string | null = null;
  private makingOffer = false;
  private ignoreOffer = false;
  private readyFired = false;

  constructor(
    readonly peerId: string,
    private readonly polite: boolean,
    iceServers: RTCIceServer[],
    private readonly transmit: (msg: SignalMessage) => void,
    private readonly events: MeshEvents,
  ) {
    this.pc = new RTCPeerConnection({ iceServers });
    const profiles = SQUAWK_CONFIG.dataChannels;
    const entries = (Object.keys(profiles) as DataChannelProfile[]).map((label) => {
      const { id, ...init } = profiles[label];
      const ch = this.pc.createDataChannel(label, { ...init, negotiated: true, id });
      ch.binaryType = 'arraybuffer';
      ch.addEventListener('open', () => this.checkReady());
      return [label, ch] as const;
    });
    this.channels = Object.fromEntries(entries) as PeerChannels;

    this.pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true;
        await this.pc.setLocalDescription();
        this.sendSignal({ description: this.pc.localDescription!.toJSON() });
      } catch (e) {
        console.warn('[squawk] negotiation failed', e);
      } finally {
        this.makingOffer = false;
      }
    };
    this.pc.onicecandidate = ({ candidate }) => this.sendSignal({ candidate: candidate ? candidate.toJSON() : null });
    this.pc.oniceconnectionstatechange = () => {
      if (this.pc.iceConnectionState === 'failed') this.pc.restartIce();
    };
    this.pc.onconnectionstatechange = () => {
      this.events.onState(this.peerId, this.pc.connectionState);
      if (this.pc.connectionState === 'closed') this.events.onClosed(this.peerId);
    };
  }

  private sendSignal(msg: SignalMessage): void {
    this.transmit({ ...msg, epoch: this.epoch, toEpoch: this.remoteEpoch });
  }

  private checkReady(): void {
    if (this.readyFired) return;
    if (Object.values(this.channels).every((c) => c.readyState === 'open')) {
      this.readyFired = true;
      this.events.onReady(this.peerId, this.channels);
    }
  }

  get connected(): boolean {
    return this.readyFired && this.pc.connectionState === 'connected';
  }

  async handle({ description, candidate }: SignalMessage): Promise<void> {
    if (description) {
      const collision = description.type === 'offer' && (this.makingOffer || this.pc.signalingState !== 'stable');
      this.ignoreOffer = !this.polite && collision;
      if (this.ignoreOffer) return;
      await this.pc.setRemoteDescription(description);
      if (description.type === 'offer') {
        await this.pc.setLocalDescription();
        this.sendSignal({ description: this.pc.localDescription!.toJSON() });
      }
    } else if (candidate !== undefined) {
      try {
        await this.pc.addIceCandidate(candidate ?? undefined);
      } catch (e) {
        if (!this.ignoreOffer) console.warn('[squawk] addIceCandidate failed', e);
      }
    }
  }

  close(): void {
    for (const ch of Object.values(this.channels)) ch.close();
    this.pc.close();
  }
}

/** Full mesh of peer connections for one room. */
export class Mesh {
  private readonly links = new Map<string, PeerLink>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly wanted = new Set<string>();
  private closed = false;

  constructor(
    private readonly transport: SignalingTransport,
    private readonly iceServers: RTCIceServer[],
    private readonly events: MeshEvents,
  ) {
    transport.onSignal((from, msg) => {
      if (this.closed || !msg.epoch) return;
      // A peer may signal before its presence reaches us.
      let link = this.links.get(from) ?? this.connect(from);
      if (!link) return;
      if (msg.toEpoch && msg.toEpoch !== link.epoch) return; // meant for a link we've replaced
      if (link.remoteEpoch && msg.epoch !== link.remoteEpoch) {
        if (msg.toEpoch) return;
        // The peer started a fresh connection attempt; follow it.
        this.drop(from);
        link = this.connect(from);
        if (!link) return;
      }
      link.remoteEpoch = msg.epoch;
      link.handle(msg).catch((e) => console.warn('[squawk] signal handling failed', e));
    });
  }

  connect(peerId: string): PeerLink | undefined {
    if (this.closed || peerId === this.transport.selfId) return undefined;
    this.wanted.add(peerId);
    const existing = this.links.get(peerId);
    if (existing) return existing;
    if (this.links.size >= SQUAWK_CONFIG.maxPeers - 1) return undefined;

    const link = new PeerLink(
      peerId,
      this.transport.selfId < peerId,
      this.iceServers,
      (msg) => this.transport.send(peerId, msg),
      {
        onReady: (id, ch) => {
          clearTimeout(this.timers.get(id));
          this.events.onReady(id, ch);
        },
        onState: (id, state) => {
          this.events.onState(id, state);
          if (state === 'failed') this.retry(id);
        },
        onClosed: (id) => this.events.onClosed(id),
      },
    );
    this.links.set(peerId, link);
    this.events.onLinkCreated?.(peerId, link.pc);
    this.timers.set(
      peerId,
      setTimeout(() => {
        if (!link.connected) this.retry(peerId);
      }, SQUAWK_CONFIG.connectTimeoutMs),
    );
    return link;
  }

  private retry(peerId: string): void {
    this.drop(peerId);
    if (this.wanted.has(peerId)) this.connect(peerId);
  }

  private drop(peerId: string): void {
    clearTimeout(this.timers.get(peerId));
    this.timers.delete(peerId);
    const link = this.links.get(peerId);
    if (!link) return;
    this.links.delete(peerId);
    link.close();
    this.events.onClosed(peerId);
  }

  disconnect(peerId: string): void {
    this.wanted.delete(peerId);
    this.drop(peerId);
  }

  closeAll(): void {
    for (const id of [...this.links.keys()]) this.disconnect(id);
    this.closed = true;
  }
}
