import { computed, effect, EffectRef, Injector, signal, untracked } from '@angular/core';
import { SQUAWK_CONFIG } from '../config';
import { Backend, RoomChannel, RoomInfo, UserInfo } from './backend/backend';
import { DeviceSettings } from './devices';
import { open, seal, sha256Hex } from './crypto';
import { HlcClock } from './hlc';
import { ChatMessage, FileMeta, isValidMessage, mediaKind, mergeHistory, missingFrom, tombstoneFor } from './message';
import { isValidMediaState, mediaErrorMessage, MediaState, RoomMedia } from './media';
import { TAB_SESSION_ID } from './session-id';
import { DataLayer, StreamInfo, StreamSink } from './p2p/data-layer';
import { Mesh, PeerChannels } from './p2p/mesh';
import { LocalStore } from './store';

/** Control and chat messages on the reliable `chat` channel. */
type ChatWire =
  | { t: 'msg'; m: ChatMessage }
  | { t: 'hist-summary'; ids: string[]; deleted?: string[] }
  | { t: 'hist-delta'; msgs: ChatMessage[] }
  | { t: 'file-request'; fileId: string }
  | { t: 'file-missing'; fileId: string }
  | { t: 'media'; s: MediaState };

export type PeerState = 'you' | 'connecting' | 'connected' | 'failed';

export interface PeerView {
  sessionId: string;
  userId: string;
  name: string;
  state: PeerState;
}

export interface TransferState {
  status: 'downloading' | 'done' | 'unavailable' | 'error';
  received: number;
  size: number;
}

interface PendingFetch {
  peerId: string;
  meta: FileMeta;
  chunks: Uint8Array[];
  received: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (blob: Blob | null) => void;
}

export interface RoomSessionDeps {
  backend: Backend;
  store: LocalStore;
  room: RoomInfo;
  user: UserInfo;
  key: CryptoKey | null;
  iceServers: RTCIceServer[];
  injector: Injector;
  devices?: DeviceSettings;
}

const te = new TextEncoder();
const td = new TextDecoder();

/** Everything that happens inside one joined room. */
export class RoomSession {
  readonly messages = signal<ChatMessage[]>([]);
  readonly transfers = signal<Record<string, TransferState>>({});
  /** fileId -> object URL for images/videos that are available locally. */
  readonly previews = signal<Record<string, string>>({});
  private readonly states = signal<Record<string, RTCPeerConnectionState>>({});
  private readonly channelRef = signal<RoomChannel | null>(null);

  readonly peers = computed<PeerView[]>(() => {
    const ch = this.channelRef();
    if (!ch) return [];
    const states = this.states();
    return ch.members().map((m) => ({
      sessionId: m.sessionId,
      userId: m.userId,
      name: m.name,
      state:
        m.sessionId === ch.selfId
          ? 'you'
          : states[m.sessionId] === 'connected' && this.chat.has(m.sessionId)
            ? 'connected'
            : states[m.sessionId] === 'failed'
              ? 'failed'
              : 'connecting',
    }));
  });

  /** General-purpose data layer; future real-time features register their own kinds here. */
  readonly data: DataLayer;
  /** Voice, camera and screen sharing over the same peer connections. */
  readonly media = new RoomMedia(
    TAB_SESSION_ID,
    (s) => this.broadcast({ t: 'media', s }),
    () => ({ mic: this.deps.devices?.micId() ?? '', cam: this.deps.devices?.camId() ?? '' }),
  );
  private readonly clock = new HlcClock();
  private readonly chat = new Map<string, RTCDataChannel>();
  private readonly pending = new Map<string, PendingFetch>();
  private readonly fetching = new Map<string, Promise<Blob | null>>();
  private readonly known = new Set<string>();
  private mesh: Mesh | null = null;
  private watcher: EffectRef | null = null;
  private deviceWatcher: EffectRef | null = null;
  private stopped = false;

  constructor(private readonly deps: RoomSessionDeps) {
    this.data = new DataLayer(deps.key);
    this.data.registerStream('file', (info) => this.onFileStream(info));
  }

  get room(): RoomInfo {
    return this.deps.room;
  }

  async start(): Promise<void> {
    const history = await this.deps.store.getHistory(this.room.id);
    for (const m of history) this.clock.receive(m.ts);
    this.messages.set(history);
    for (const m of history) if (m.kind === 'file') void this.markCached(m.file!);

    const channel = await this.deps.backend.openRoomChannel(this.room.id);
    if (this.stopped) {
      await channel.leave();
      return;
    }
    this.channelRef.set(channel);
    this.mesh = new Mesh(channel, this.deps.iceServers, {
      onLinkCreated: (id, pc) => this.media.attachPeer(id, pc),
      onReady: (id, ch) => this.onPeerReady(id, ch),
      onClosed: (id) => this.onPeerClosed(id),
      onState: (id, s) => this.states.update((all) => ({ ...all, [id]: s })),
    });
    this.watcher = effect(
      () => {
        const present = new Set(channel.members().map((m) => m.sessionId));
        present.delete(channel.selfId);
        for (const id of present) if (!this.known.has(id)) this.mesh?.connect(id);
        for (const id of this.known) if (!present.has(id)) this.mesh?.disconnect(id);
        this.known.clear();
        for (const id of present) this.known.add(id);
      },
      { injector: this.deps.injector },
    );
    const devices = this.deps.devices;
    if (devices) {
      // Picking a different mic/camera in Settings swaps it into the live call.
      this.deviceWatcher = effect(
        () => {
          const mic = devices.micId();
          const cam = devices.camId();
          untracked(() => {
            this.media.useMic(mic).catch((e) => this.media.notice.set(mediaErrorMessage(e, 'microphone')));
            this.media.useCamera(cam).catch((e) => this.media.notice.set(mediaErrorMessage(e, 'camera')));
          });
        },
        { injector: this.deps.injector },
      );
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.media.stop();
    this.releasePreviews();
    this.watcher?.destroy();
    this.deviceWatcher?.destroy();
    this.mesh?.closeAll();
    for (const id of this.data.connectedPeers()) this.data.detach(id);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.resolve(null);
    }
    await this.channelRef()?.leave();
  }

  // ---- peers -------------------------------------------------------------------------------

  private userIdOf(sessionId: string): string | undefined {
    return this.channelRef()
      ?.members()
      .find((m) => m.sessionId === sessionId)?.userId;
  }

  private onPeerReady(peerId: string, ch: PeerChannels): void {
    this.chat.set(peerId, ch.chat);
    this.states.update((all) => ({ ...all }));
    ch.chat.onmessage = (ev) => void this.onChat(peerId, ev.data).catch(() => undefined);
    ch.chat.onclose = () => this.onPeerClosed(peerId);
    this.data.attach(peerId, ch.data, ch.realtime);
    void this.send(peerId, this.historySummary());
    void this.send(peerId, { t: 'media', s: this.media.local() });
  }

  private onPeerClosed(peerId: string): void {
    this.media.detachPeer(peerId);
    if (!this.chat.delete(peerId)) return;
    this.data.detach(peerId);
    this.states.update((all) => ({ ...all }));
    for (const p of this.pending.values()) {
      if (p.peerId === peerId) this.finishFetch(p, null);
    }
  }

  // ---- chat channel ------------------------------------------------------------------------

  private async send(peerId: string, wire: ChatWire): Promise<void> {
    const ch = this.chat.get(peerId);
    if (!ch || ch.readyState !== 'open') return;
    const json = JSON.stringify(wire);
    if (this.deps.key) ch.send((await seal(this.deps.key, te.encode(json))) as Uint8Array<ArrayBuffer>);
    else ch.send(json);
  }

  private broadcast(wire: ChatWire): void {
    for (const id of this.chat.keys()) void this.send(id, wire);
  }

  private async onChat(peerId: string, raw: unknown): Promise<void> {
    let json: string;
    if (this.deps.key) {
      if (!(raw instanceof ArrayBuffer)) return;
      json = td.decode(await open(this.deps.key, new Uint8Array(raw)));
    } else {
      if (typeof raw !== 'string') return;
      json = raw;
    }
    const wire = JSON.parse(json) as ChatWire;
    switch (wire?.t) {
      case 'msg':
        if (isValidMessage(wire.m, this.room.id) && wire.m.authorId === this.userIdOf(peerId)) this.ingest([wire.m]);
        break;
      case 'hist-summary': {
        if (!Array.isArray(wire.ids)) return;
        const cap = SQUAWK_CONFIG.historyLimit * 4;
        const ids = wire.ids.slice(0, cap).filter((i) => typeof i === 'string');
        const deleted = Array.isArray(wire.deleted) ? wire.deleted.slice(0, cap).filter((i) => typeof i === 'string') : [];
        const delta = missingFrom(this.messages(), ids, deleted);
        if (delta.length) void this.send(peerId, { t: 'hist-delta', msgs: delta });
        break;
      }
      case 'hist-delta':
        if (!Array.isArray(wire.msgs)) return;
        this.ingest(wire.msgs.slice(0, SQUAWK_CONFIG.historyLimit).filter((m) => isValidMessage(m, this.room.id)));
        break;
      case 'file-request':
        if (typeof wire.fileId === 'string') void this.serveFile(peerId, wire.fileId);
        break;
      case 'file-missing': {
        const p = this.pending.get(wire.fileId);
        if (p?.peerId === peerId) this.finishFetch(p, null);
        break;
      }
      case 'media':
        if (isValidMediaState(wire.s)) this.media.receiveState(peerId, wire.s);
        break;
    }
  }

  private ingest(incoming: ChatMessage[]): void {
    if (!incoming.length) return;
    const previous = new Map(this.messages().map((m) => [m.id, m]));
    for (const m of incoming) this.clock.receive(m.ts);
    const merged = mergeHistory(this.messages(), incoming, SQUAWK_CONFIG.historyLimit);
    this.messages.set(merged);
    this.releasePreviews(new Set(merged.flatMap((m) => (m.file ? [m.file.fileId] : []))));
    void this.deps.store.putHistory(this.room.id, merged);
    for (const m of merged) {
      const old = previous.get(m.id);
      // A file message turned into a tombstone: drop our cached copy so we stop serving it.
      const goneFileId = m.kind === 'deleted' ? old?.file?.fileId : undefined;
      if (goneFileId) {
        void this.deps.store.deleteFile(goneFileId);
        this.transfers.update(({ [goneFileId]: _gone, ...rest }) => rest);
      }
      if (old || m.kind !== 'file' || m.authorId === this.deps.user.id) continue;
      if (m.file!.size <= SQUAWK_CONFIG.autoDownloadMb * 1024 * 1024) void this.fetchFile(m.file!);
    }
  }

  /** Deletes one of your own messages for everyone (including people who sync it later). */
  deleteMessage(id: string): void {
    const m = this.messages().find((x) => x.id === id);
    if (!m || m.kind === 'deleted' || m.authorId !== this.deps.user.id) return;
    const tomb = tombstoneFor(m);
    this.ingest([tomb]);
    this.broadcast({ t: 'msg', m: tomb });
  }

  private historySummary(): ChatWire {
    const msgs = this.messages();
    return { t: 'hist-summary', ids: msgs.map((m) => m.id), deleted: msgs.filter((m) => m.kind === 'deleted').map((m) => m.id) };
  }

  // ---- sending -----------------------------------------------------------------------------

  private newMessage(fields: Pick<ChatMessage, 'kind' | 'text' | 'file'>): ChatMessage {
    const u = this.deps.user;
    const name = this.deps.backend.user()?.name ?? u.name;
    return {
      id: crypto.randomUUID(),
      roomId: this.room.id,
      authorId: u.id,
      authorName: name.slice(0, 40),
      ts: this.clock.tick(),
      ...fields,
    };
  }

  sendText(text: string): void {
    const m = this.newMessage({ kind: 'text', text });
    this.ingest([m]);
    this.broadcast({ t: 'msg', m });
  }

  async sendFile(file: File): Promise<void> {
    if (file.size > SQUAWK_CONFIG.maxFileMb * 1024 * 1024) {
      throw new Error(`Files are limited to ${SQUAWK_CONFIG.maxFileMb} MB`);
    }
    const meta: FileMeta = {
      fileId: crypto.randomUUID(),
      name: file.name.slice(0, 255) || 'file',
      size: file.size,
      mime: (file.type || 'application/octet-stream').slice(0, 255),
      sha256: await sha256Hex(await file.arrayBuffer()),
    };
    await this.deps.store.putFile(meta, file);
    const m = this.newMessage({ kind: 'file', file: meta });
    this.ingest([m]);
    this.markDone(meta);
    this.broadcast({ t: 'msg', m });
  }

  // ---- files -------------------------------------------------------------------------------

  private setTransfer(fileId: string, t: TransferState): void {
    this.transfers.update((all) => ({ ...all, [fileId]: t }));
  }

  private markDone(meta: FileMeta): void {
    this.setTransfer(meta.fileId, { status: 'done', received: meta.size, size: meta.size });
    void this.ensurePreview(meta);
  }

  /** Creates an object URL for inline display of cached images and videos. */
  private async ensurePreview(meta: FileMeta): Promise<void> {
    if (!mediaKind(meta.mime) || this.previews()[meta.fileId]) return;
    const blob = await this.deps.store.getFile(meta.fileId);
    if (!blob || this.stopped || this.previews()[meta.fileId]) return;
    if (!this.messages().some((m) => m.file?.fileId === meta.fileId)) return;
    const typed = blob.type === meta.mime ? blob : new Blob([blob], { type: meta.mime });
    const url = URL.createObjectURL(typed);
    this.previews.update((all) => ({ ...all, [meta.fileId]: url }));
  }

  /** Releases preview URLs for files no longer in the history (or all of them). */
  private releasePreviews(keep: Set<string> = new Set()): void {
    const all = this.previews();
    const gone = Object.keys(all).filter((id) => !keep.has(id));
    if (!gone.length) return;
    for (const id of gone) URL.revokeObjectURL(all[id]!);
    this.previews.set(Object.fromEntries(Object.entries(all).filter(([id]) => keep.has(id))));
  }

  private async markCached(meta: FileMeta): Promise<void> {
    if (await this.deps.store.hasFile(meta.fileId)) this.markDone(meta);
  }

  /** Gets a file from the local cache or from any connected peer that holds it. */
  fetchFile(meta: FileMeta): Promise<Blob | null> {
    const existing = this.fetching.get(meta.fileId);
    if (existing) return existing;
    const job = this.doFetch(meta).finally(() => this.fetching.delete(meta.fileId));
    this.fetching.set(meta.fileId, job);
    return job;
  }

  private async doFetch(meta: FileMeta): Promise<Blob | null> {
    const cached = await this.deps.store.getFile(meta.fileId);
    if (cached) {
      this.markDone(meta);
      return cached;
    }
    // Try the author's sessions first, then everyone else.
    const peers = [...this.chat.keys()];
    const authorId = this.authorOf(meta.fileId);
    const author = peers.filter((p) => this.userIdOf(p) === authorId);
    const ordered = [...author, ...peers.filter((p) => !author.includes(p))];
    for (const peerId of ordered) {
      this.setTransfer(meta.fileId, { status: 'downloading', received: 0, size: meta.size });
      const blob = await this.requestFrom(peerId, meta);
      if (blob) {
        this.markDone(meta);
        return blob;
      }
    }
    this.setTransfer(meta.fileId, { status: 'unavailable', received: 0, size: meta.size });
    return null;
  }

  private authorOf(fileId: string): string | undefined {
    return this.messages().find((m) => m.file?.fileId === fileId)?.authorId;
  }

  private requestFrom(peerId: string, meta: FileMeta): Promise<Blob | null> {
    return new Promise((resolve) => {
      const p: PendingFetch = { peerId, meta, chunks: [], received: 0, resolve, timer: 0 as never };
      p.timer = setTimeout(() => this.finishFetch(p, null), SQUAWK_CONFIG.fileRequestTimeoutMs);
      this.pending.set(meta.fileId, p);
      void this.send(peerId, { t: 'file-request', fileId: meta.fileId });
    });
  }

  private finishFetch(p: PendingFetch, blob: Blob | null): void {
    clearTimeout(p.timer);
    if (this.pending.get(p.meta.fileId) === p) this.pending.delete(p.meta.fileId);
    p.resolve(blob);
  }

  private onFileStream(info: StreamInfo): StreamSink | null {
    const fileId = (info.meta as { fileId?: unknown } | null)?.fileId;
    const p = typeof fileId === 'string' ? this.pending.get(fileId) : undefined;
    if (!p || p.peerId !== info.peerId) return null;
    const restartTimer = () => {
      clearTimeout(p.timer);
      p.timer = setTimeout(() => this.finishFetch(p, null), SQUAWK_CONFIG.fileRequestTimeoutMs);
    };
    restartTimer();
    return {
      data: (chunk) => {
        p.received += chunk.byteLength;
        if (p.received > p.meta.size) return this.finishFetch(p, null);
        p.chunks.push(chunk.slice());
        restartTimer();
        this.setTransfer(p.meta.fileId, { status: 'downloading', received: p.received, size: p.meta.size });
      },
      end: () => {
        clearTimeout(p.timer);
        const blob = new Blob(p.chunks as Uint8Array<ArrayBuffer>[], { type: p.meta.mime });
        void this.verifyAndStore(p, blob);
      },
      abort: () => this.finishFetch(p, null),
    };
  }

  private async verifyAndStore(p: PendingFetch, blob: Blob): Promise<void> {
    const ok = blob.size === p.meta.size && (await sha256Hex(await blob.arrayBuffer())) === p.meta.sha256;
    if (!ok) return this.finishFetch(p, null);
    // The message may have been deleted while we were downloading it.
    if (!this.messages().some((m) => m.file?.fileId === p.meta.fileId)) return this.finishFetch(p, null);
    await this.deps.store.putFile(p.meta, blob);
    this.finishFetch(p, blob);
  }

  private async serveFile(peerId: string, fileId: string): Promise<void> {
    const blob = await this.deps.store.getFile(fileId);
    if (!blob) return this.send(peerId, { t: 'file-missing', fileId });
    const stream = await this.data.openStream(peerId, 'file', { fileId });
    try {
      for (let offset = 0; offset < blob.size; offset += SQUAWK_CONFIG.chunkSize) {
        const chunk = new Uint8Array(await blob.slice(offset, offset + SQUAWK_CONFIG.chunkSize).arrayBuffer());
        await stream.write(chunk);
      }
      await stream.end();
    } catch {
      await stream.abort('send failed').catch(() => undefined);
    }
  }
}
