import { Injectable, signal, WritableSignal } from '@angular/core';
import { randomBytes, sha256Hex, toBase64 } from '../crypto';
import { SignalMessage } from '../p2p/mesh';
import { TAB_SESSION_ID } from '../session-id';
import { Backend, cleanDisplayName, InvalidPasswordError, PresenceMember, RoomChannel, RoomInfo, UserInfo } from './backend';

const USERS_KEY = 'squawk.demo.users';
const ROOMS_KEY = 'squawk.demo.rooms';
const SESSION_KEY = 'squawk.demo.session';
const HEARTBEAT_MS = 2000;
const EXPIRE_MS = 6500;

interface DemoUser extends UserInfo {
  pwHash: string;
  salt: string;
}
interface DemoRoom extends RoomInfo {
  pwHash: string | null;
}

type PresenceMsg =
  | { type: 'hb'; member: PresenceMember }
  | { type: 'bye'; sessionId: string }
  | { type: 'ping' }
  | { type: 'rooms-changed' }
  | { type: 'signal'; from: string; to: string; msg: SignalMessage };

const load = <T>(key: string, fallback: T): T => JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback;
const save = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));

/** Presence over a BroadcastChannel with heartbeats; members expire if they stop beating. */
class LocalPresence {
  private readonly bc: BroadcastChannel;
  private readonly seen = new Map<string, { member: PresenceMember; at: number }>();
  private readonly timer: ReturnType<typeof setInterval>;
  onMessage?: (msg: PresenceMsg) => void;

  constructor(
    name: string,
    private self: PresenceMember,
    private readonly out: WritableSignal<PresenceMember[]>,
  ) {
    this.bc = new BroadcastChannel(name);
    this.bc.onmessage = (ev: MessageEvent<PresenceMsg>) => this.handle(ev.data);
    this.timer = setInterval(() => this.beat(), HEARTBEAT_MS);
    this.beat();
    this.post({ type: 'ping' });
  }

  post(msg: PresenceMsg): void {
    this.bc.postMessage(msg);
  }

  update(self: PresenceMember): void {
    this.self = self;
    this.beat();
  }

  private beat(): void {
    this.post({ type: 'hb', member: this.self });
    const now = Date.now();
    for (const [id, s] of this.seen) if (now - s.at > EXPIRE_MS) this.seen.delete(id);
    this.publish();
  }

  private handle(msg: PresenceMsg): void {
    if (msg.type === 'hb') this.seen.set(msg.member.sessionId, { member: msg.member, at: Date.now() });
    else if (msg.type === 'bye') this.seen.delete(msg.sessionId);
    else if (msg.type === 'ping') this.post({ type: 'hb', member: this.self });
    this.onMessage?.(msg);
    if (msg.type === 'hb' || msg.type === 'bye') this.publish();
  }

  private publish(): void {
    const list = [this.self, ...[...this.seen.values()].map((s) => s.member)];
    const next = list.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
    const prev = this.out();
    if (JSON.stringify(prev) !== JSON.stringify(next)) this.out.set(next);
  }

  close(): void {
    clearInterval(this.timer);
    this.post({ type: 'bye', sessionId: this.self.sessionId });
    this.bc.close();
    this.out.set([]);
  }
}

/**
 * Demo backend for trying Squawk without Supabase: accounts and rooms live in localStorage and
 * presence/signaling use BroadcastChannel, so it only connects tabs of the same browser.
 * Data still flows over real WebRTC connections.
 */
@Injectable()
export class LocalBackend extends Backend {
  readonly mode = 'local' as const;
  private readonly _user = signal<UserInfo | null>(null);
  private readonly _lobby = signal<PresenceMember[]>([]);
  private readonly _roomsVersion = signal(0);
  readonly user = this._user.asReadonly();
  readonly lobby = this._lobby.asReadonly();
  readonly roomsVersion = this._roomsVersion.asReadonly();
  readonly ready: Promise<void>;
  private lobbyPresence: LocalPresence | null = null;
  private lobbyRoomId: string | null = null;
  private readonly roomPresences = new Set<LocalPresence>();

  constructor() {
    super();
    const saved = sessionStorage.getItem(SESSION_KEY);
    this.setUser(saved ? (JSON.parse(saved) as UserInfo) : null);
    this.ready = Promise.resolve();
    window.addEventListener('storage', (e) => {
      if (e.key === ROOMS_KEY) this._roomsVersion.update((v) => v + 1);
    });
    window.addEventListener('pagehide', () => this.lobbyPresence?.close());
  }

  private setUser(u: UserInfo | null): void {
    this._user.set(u);
    this.lobbyPresence?.close();
    this.lobbyPresence = null;
    if (u) sessionStorage.setItem(SESSION_KEY, JSON.stringify(u));
    else sessionStorage.removeItem(SESSION_KEY);
    if (!u) return;
    this.lobbyPresence = new LocalPresence('squawk-demo-lobby', this.lobbyMember(u), this._lobby);
    this.lobbyPresence.onMessage = (m) => {
      if (m.type === 'rooms-changed') this._roomsVersion.update((v) => v + 1);
    };
  }

  private lobbyMember(u: UserInfo): PresenceMember {
    return { sessionId: TAB_SESSION_ID, userId: u.id, name: u.name, roomId: this.lobbyRoomId };
  }

  private async hash(password: string, salt: string): Promise<string> {
    return sha256Hex(new TextEncoder().encode(salt + password));
  }

  async signUp(email: string, password: string, name: string) {
    const users = load<Record<string, DemoUser>>(USERS_KEY, {});
    const key = email.trim().toLowerCase();
    if (users[key]) throw new Error('An account with that email already exists');
    const salt = toBase64(randomBytes(16));
    const user: DemoUser = { id: crypto.randomUUID(), email: key, name, salt, pwHash: await this.hash(password, salt) };
    users[key] = user;
    save(USERS_KEY, users);
    this.setUser({ id: user.id, email: user.email, name: user.name });
    return { needsConfirmation: false };
  }

  async signIn(email: string, password: string) {
    const user = load<Record<string, DemoUser>>(USERS_KEY, {})[email.trim().toLowerCase()];
    if (!user || (await this.hash(password, user.salt)) !== user.pwHash) throw new Error('Invalid email or password');
    this.setUser({ id: user.id, email: user.email, name: user.name });
  }

  async signOut() {
    this.setUser(null);
  }

  async updateDisplayName(name: string) {
    const u = this._user();
    if (!u) throw new Error('not signed in');
    const clean = cleanDisplayName(name);
    const users = load<Record<string, DemoUser>>(USERS_KEY, {});
    if (users[u.email]) {
      users[u.email] = { ...users[u.email]!, name: clean };
      save(USERS_KEY, users);
    }
    const next = { ...u, name: clean };
    this._user.set(next);
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
    this.lobbyPresence?.update(this.lobbyMember(next));
    for (const p of this.roomPresences) p.update({ sessionId: TAB_SESSION_ID, userId: next.id, name: clean });
  }

  private rooms(): DemoRoom[] {
    return load<DemoRoom[]>(ROOMS_KEY, []);
  }

  private roomsChanged(rooms: DemoRoom[]): void {
    save(ROOMS_KEY, rooms);
    this._roomsVersion.update((v) => v + 1);
    this.lobbyPresence?.post({ type: 'rooms-changed' });
  }

  async listRooms(): Promise<RoomInfo[]> {
    return this.rooms()
      .map(({ pwHash: _pw, ...r }) => r)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createRoom(name: string, password: string | null, maxPeers: number): Promise<RoomInfo> {
    const u = this._user();
    if (!u) throw new Error('not signed in');
    const salt = toBase64(randomBytes(16));
    const room: DemoRoom = {
      id: crypto.randomUUID(),
      name,
      ownerId: u.id,
      isPrivate: !!password,
      kdfSalt: password ? salt : null,
      maxPeers,
      createdAt: new Date().toISOString(),
      pwHash: password ? await this.hash(password, salt) : null,
    };
    this.roomsChanged([...this.rooms(), room]);
    const { pwHash: _pw, ...info } = room;
    return info;
  }

  async deleteRoom(roomId: string): Promise<void> {
    const u = this._user();
    this.roomsChanged(this.rooms().filter((r) => !(r.id === roomId && r.ownerId === u?.id)));
  }

  async joinRoom(roomId: string, password: string | null): Promise<void> {
    const room = this.rooms().find((r) => r.id === roomId);
    if (!room) throw new Error('Room not found');
    if (room.pwHash && (!password || (await this.hash(password, room.kdfSalt!)) !== room.pwHash)) {
      throw new InvalidPasswordError();
    }
  }

  setLobbyLocation(roomId: string | null): void {
    this.lobbyRoomId = roomId;
    const u = this._user();
    if (u) this.lobbyPresence?.update(this.lobbyMember(u));
  }

  async openRoomChannel(roomId: string): Promise<RoomChannel> {
    const u = this._user();
    if (!u) throw new Error('not signed in');
    const members = signal<PresenceMember[]>([]);
    const presence = new LocalPresence(
      `squawk-demo-room-${roomId}`,
      { sessionId: TAB_SESSION_ID, userId: u.id, name: u.name },
      members,
    );
    this.roomPresences.add(presence);
    const listeners: ((from: string, msg: SignalMessage) => void)[] = [];
    presence.onMessage = (m) => {
      if (m.type === 'signal' && m.to === TAB_SESSION_ID) for (const l of listeners) l(m.from, m.msg);
    };
    const onHide = () => presence.close();
    window.addEventListener('pagehide', onHide);
    return {
      selfId: TAB_SESSION_ID,
      members: members.asReadonly(),
      send: (to, msg) => presence.post({ type: 'signal', from: TAB_SESSION_ID, to, msg }),
      onSignal: (cb) => listeners.push(cb),
      leave: async () => {
        window.removeEventListener('pagehide', onHide);
        this.roomPresences.delete(presence);
        presence.close();
      },
    };
  }
}
