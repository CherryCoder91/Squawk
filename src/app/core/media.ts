import { computed, signal } from '@angular/core';
import { SQUAWK_CONFIG } from '../config';

export type MediaKind = 'mic' | 'cam' | 'screen';
const KINDS: MediaKind[] = ['mic', 'cam', 'screen'];

/** What a participant is publishing; exchanged over the chat channel. */
export interface MediaState {
  voice: boolean;
  muted: boolean;
  cam: boolean;
  screen: boolean;
  /** When screen sharing started (ms), used to settle simultaneous shares. */
  screenAt: number;
  /** Stream id per published kind, so receivers can tell incoming tracks apart. */
  streams: Partial<Record<MediaKind, string>>;
}

export const IDLE_MEDIA: MediaState = { voice: false, muted: true, cam: false, screen: false, screenAt: 0, streams: {} };

export function isValidMediaState(v: unknown): v is MediaState {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  const streams = s['streams'];
  if (!streams || typeof streams !== 'object' || Array.isArray(streams)) return false;
  for (const [k, id] of Object.entries(streams)) {
    if (!KINDS.includes(k as MediaKind) || typeof id !== 'string' || id.length > 100) return false;
  }
  return (
    ['voice', 'muted', 'cam', 'screen'].every((k) => typeof s[k] === 'boolean') &&
    typeof s['screenAt'] === 'number' &&
    Number.isFinite(s['screenAt'])
  );
}

/**
 * Orders screen sharers by who started first (ties broken by id). Everyone computes the same
 * order, so when too many people share at once the later ones stop without a coordinator.
 */
export function rankScreenSharers(sharers: { id: string; at: number }[]): string[] {
  return [...sharers].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((s) => s.id);
}

/** `voiceIsolation` isn't in TypeScript's DOM types yet. */
type MicConstraints = MediaTrackConstraints & { voiceIsolation?: ConstrainBoolean };

/** Whether this browser supports the `voiceIsolation` constraint (stronger, ML-based voice cleanup). */
export function supportsVoiceIsolation(): boolean {
  const supported = navigator.mediaDevices?.getSupportedConstraints?.() as Record<string, boolean> | undefined;
  return !!supported?.['voiceIsolation'];
}

/**
 * Microphone constraints: the configured processing, the preferred device (falling back to the
 * default if it's gone) and voice isolation where the browser offers it.
 */
export function buildMicConstraints(deviceId = '', voiceIsolation = supportsVoiceIsolation()): MicConstraints {
  const c: MicConstraints = { ...SQUAWK_CONFIG.media.audio };
  if (deviceId) c.deviceId = { ideal: deviceId };
  if (voiceIsolation) c.voiceIsolation = true;
  return c;
}

export function mediaErrorMessage(e: unknown, what: string): string {
  const name = (e as { name?: string } | null)?.name;
  if (name === 'NotAllowedError') return `Permission to use your ${what} was denied.`;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return `No ${what} was found.`;
  if (name === 'NotReadableError') return `Your ${what} is in use by another app.`;
  if (name === 'AbortError') return '';
  return e instanceof Error ? e.message : `Could not start your ${what}.`;
}

interface PeerMedia {
  pc: RTCPeerConnection;
  senders: Partial<Record<MediaKind, RTCRtpSender>>;
}

/**
 * Voice, camera and screen for one room. Tracks are added to every peer connection in the mesh
 * (renegotiation is handled by the mesh's perfect-negotiation logic); toggling later reuses the
 * same senders via replaceTrack so it doesn't need another round of signaling.
 */
export class RoomMedia {
  readonly local = signal<MediaState>(IDLE_MEDIA);
  readonly remote = signal<Record<string, MediaState>>({});
  readonly localCam = signal<MediaStream | null>(null);
  readonly localScreen = signal<MediaStream | null>(null);
  /** Shown to the user when something happens to their media without them asking. */
  readonly notice = signal('');
  private readonly remoteStreams = signal<Record<string, Record<string, MediaStream>>>({});
  // One container stream per kind keeps stream ids stable for the whole session.
  private readonly streams: Record<MediaKind, MediaStream> = {
    mic: new MediaStream(),
    cam: new MediaStream(),
    screen: new MediaStream(),
  };
  private readonly tracks: Partial<Record<MediaKind, MediaStreamTrack>> = {};
  private readonly peers = new Map<string, PeerMedia>();

  /** Session ids currently sharing their screen, earliest first. */
  readonly screenSharers = computed(() => {
    const list = Object.entries(this.remote())
      .filter(([, s]) => s.screen)
      .map(([id, s]) => ({ id, at: s.screenAt }));
    const me = this.local();
    if (me.screen) list.push({ id: this.selfId, at: me.screenAt });
    return rankScreenSharers(list);
  });

  readonly canShareScreen = computed(
    () => this.local().screen || this.screenSharers().length < SQUAWK_CONFIG.maxScreenShares,
  );

  /** Anyone (including us) has their camera on. */
  readonly hasCamera = computed(() => this.local().cam || Object.values(this.remote()).some((s) => s.cam));

  constructor(
    private readonly selfId: string,
    private readonly announce: (state: MediaState) => void,
    /** Preferred device ids ('' = browser default). */
    private readonly preferred: () => { mic: string; cam: string } = () => ({ mic: '', cam: '' }),
  ) {}

  remoteStream(peerId: string, kind: MediaKind): MediaStream | null {
    const id = this.remote()[peerId]?.streams[kind];
    return id ? (this.remoteStreams()[peerId]?.[id] ?? null) : null;
  }

  // ---- peers -------------------------------------------------------------------------------

  attachPeer(peerId: string, pc: RTCPeerConnection): void {
    const peer: PeerMedia = { pc, senders: {} };
    this.peers.set(peerId, peer);
    pc.addEventListener('track', (ev) => {
      if (this.peers.get(peerId) !== peer) return;
      for (const s of ev.streams) {
        this.remoteStreams.update((all) => ({ ...all, [peerId]: { ...all[peerId], [s.id]: s } }));
      }
    });
    for (const kind of KINDS) {
      const track = this.tracks[kind];
      if (track) this.addSender(peer, kind, track);
    }
  }

  detachPeer(peerId: string): void {
    this.peers.delete(peerId);
    const drop = <T>(all: Record<string, T>) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== peerId));
    this.remote.update(drop);
    this.remoteStreams.update(drop);
  }

  receiveState(peerId: string, state: MediaState): void {
    this.remote.update((all) => ({ ...all, [peerId]: state }));
    if (this.local().screen) {
      const allowed = this.screenSharers().slice(0, SQUAWK_CONFIG.maxScreenShares);
      if (!allowed.includes(this.selfId)) {
        void this.stopScreen();
        this.notice.set('Someone else started sharing their screen first, so your share was stopped.');
      }
    }
  }

  private addSender(peer: PeerMedia, kind: MediaKind, track: MediaStreamTrack): void {
    try {
      peer.senders[kind] = peer.pc.addTrack(track, this.streams[kind]);
    } catch {
      // The connection closed; the peer will be re-attached when it reconnects.
    }
  }

  private async setTrack(kind: MediaKind, track: MediaStreamTrack | null): Promise<void> {
    const container = this.streams[kind];
    for (const old of container.getTracks()) container.removeTrack(old);
    if (track) container.addTrack(track);
    if (track) this.tracks[kind] = track;
    else delete this.tracks[kind];
    await Promise.all(
      [...this.peers.values()].map(async (peer) => {
        const sender = peer.senders[kind];
        if (sender) await sender.replaceTrack(track).catch(() => undefined);
        else if (track) this.addSender(peer, kind, track);
      }),
    );
  }

  private update(patch: Partial<MediaState>): void {
    const next = { ...this.local(), ...patch };
    next.streams = {};
    if (next.voice) next.streams.mic = this.streams.mic.id;
    if (next.cam) next.streams.cam = this.streams.cam.id;
    if (next.screen) next.streams.screen = this.streams.screen.id;
    this.local.set(next);
    this.announce(next);
  }

  // ---- local controls ----------------------------------------------------------------------

  private micConstraints(id = this.preferred().mic): MediaTrackConstraints {
    return buildMicConstraints(id);
  }

  private camConstraints(id = this.preferred().cam): MediaTrackConstraints {
    return id ? { ...SQUAWK_CONFIG.media.camera, deviceId: { ideal: id } } : SQUAWK_CONFIG.media.camera;
  }

  async joinVoice(): Promise<void> {
    if (this.local().voice) return;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: this.micConstraints() });
    const track = stream.getAudioTracks()[0]!;
    track.onended = () => void this.leaveVoice();
    await this.setTrack('mic', track);
    this.update({ voice: true, muted: false });
  }

  /** Switches the live microphone without leaving voice (keeps the current mute state). */
  async useMic(id: string): Promise<void> {
    const old = this.tracks.mic;
    if (!this.local().voice || !old || old.getSettings().deviceId === id) return;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: this.micConstraints(id) });
    const track = stream.getAudioTracks()[0]!;
    track.enabled = !this.local().muted;
    track.onended = () => void this.leaveVoice();
    old.onended = null;
    await this.setTrack('mic', track);
    old.stop();
  }

  /** Switches the live camera without turning video off. */
  async useCamera(id: string): Promise<void> {
    const old = this.tracks.cam;
    if (!this.local().cam || !old || old.getSettings().deviceId === id) return;
    const stream = await navigator.mediaDevices.getUserMedia({ video: this.camConstraints(id) });
    const track = stream.getVideoTracks()[0]!;
    track.onended = () => void this.stopCamera();
    old.onended = null;
    await this.setTrack('cam', track);
    this.localCam.set(new MediaStream([track]));
    old.stop();
  }

  setMuted(muted: boolean): void {
    if (!this.local().voice) return;
    // A disabled track keeps the sender alive but transmits silence.
    if (this.tracks.mic) this.tracks.mic.enabled = !muted;
    this.update({ muted });
  }

  async leaveVoice(): Promise<void> {
    this.tracks.mic?.stop();
    await this.setTrack('mic', null);
    this.update({ voice: false, muted: true });
  }

  async toggleCamera(): Promise<void> {
    if (this.local().cam) return this.stopCamera();
    const stream = await navigator.mediaDevices.getUserMedia({ video: this.camConstraints() });
    const track = stream.getVideoTracks()[0]!;
    track.onended = () => void this.stopCamera();
    await this.setTrack('cam', track);
    this.localCam.set(new MediaStream([track]));
    this.update({ cam: true });
  }

  private async stopCamera(): Promise<void> {
    this.tracks.cam?.stop();
    await this.setTrack('cam', null);
    this.localCam.set(null);
    this.update({ cam: false });
  }

  async toggleScreen(): Promise<void> {
    if (this.local().screen) return this.stopScreen();
    if (!this.canShareScreen()) throw new Error('Someone else is already sharing their screen.');
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: SQUAWK_CONFIG.media.screen, audio: false });
    const track = stream.getVideoTracks()[0]!;
    track.contentHint = 'detail';
    // Fires when the user clicks the browser's own "Stop sharing" button.
    track.onended = () => void this.stopScreen();
    if (!this.canShareScreen()) {
      track.stop();
      throw new Error('Someone else started sharing their screen first.');
    }
    await this.setTrack('screen', track);
    this.localScreen.set(new MediaStream([track]));
    this.update({ screen: true, screenAt: Date.now() });
  }

  async stopScreen(): Promise<void> {
    if (!this.tracks.screen && !this.local().screen) return;
    this.tracks.screen?.stop();
    await this.setTrack('screen', null);
    this.localScreen.set(null);
    this.update({ screen: false, screenAt: 0 });
  }

  stop(): void {
    for (const t of Object.values(this.tracks)) t?.stop();
    this.peers.clear();
    this.localCam.set(null);
    this.localScreen.set(null);
  }
}
