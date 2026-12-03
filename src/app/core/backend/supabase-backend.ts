import { Injectable, signal } from '@angular/core';
import { createClient, RealtimeChannel, SupabaseClient, User } from '@supabase/supabase-js';
import { environment } from '../../../environments/environment';
import { SignalMessage } from '../p2p/mesh';
import { TAB_SESSION_ID } from '../session-id';
import { Backend, cleanDisplayName, InvalidPasswordError, PresenceMember, RoomChannel, RoomInfo, UserInfo } from './backend';

interface RoomRow {
  id: string;
  name: string;
  owner_id: string;
  is_private: boolean;
  kdf_salt: string | null;
  max_peers: number;
  created_at: string;
}

const ROOM_COLUMNS = 'id,name,owner_id,is_private,kdf_salt,max_peers,created_at';

const toRoom = (r: RoomRow): RoomInfo => ({
  id: r.id,
  name: r.name,
  ownerId: r.owner_id,
  isPrivate: r.is_private,
  kdfSalt: r.kdf_salt,
  maxPeers: r.max_peers,
  createdAt: r.created_at,
});

const toUser = (u: User): UserInfo => ({
  id: u.id,
  email: u.email ?? '',
  name: String(u.user_metadata?.['display_name'] ?? u.email?.split('@')[0] ?? 'Someone'),
});

function membersOf(ch: RealtimeChannel): PresenceMember[] {
  return Object.values(ch.presenceState<PresenceMember>())
    .map((metas) => metas[0])
    .filter((m): m is NonNullable<typeof m> => !!m)
    .map(({ sessionId, userId, name, roomId }) => ({ sessionId, userId, name, roomId }));
}

function subscribe(ch: RealtimeChannel): Promise<void> {
  return new Promise((resolve, reject) => {
    ch.subscribe((status, err) => {
      if (status === 'SUBSCRIBED') resolve();
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reject(err ?? new Error(status));
    });
  });
}

/** Supabase Auth + Postgres (room metadata) + Realtime (presence and signaling). */
@Injectable()
export class SupabaseBackend extends Backend {
  readonly mode = 'supabase' as const;
  private readonly sb: SupabaseClient = createClient(environment.supabaseUrl, environment.supabaseAnonKey);
  private readonly _user = signal<UserInfo | null>(null);
  private readonly _lobby = signal<PresenceMember[]>([]);
  private readonly _roomsVersion = signal(0);
  readonly user = this._user.asReadonly();
  readonly lobby = this._lobby.asReadonly();
  readonly roomsVersion = this._roomsVersion.asReadonly();
  readonly ready: Promise<void>;

  private lobbyChannel: RealtimeChannel | null = null;
  private lobbyRoomId: string | null = null;
  /** Re-announces presence on each open room channel (after a rename). */
  private readonly roomTrackers = new Set<() => Promise<unknown>>();

  constructor() {
    super();
    this.ready = this.sb.auth.getSession().then(({ data }) => this.setUser(data.session?.user ?? null));
    this.sb.auth.onAuthStateChange((_event, session) => {
      // Supabase advises against awaiting other calls inside this callback.
      setTimeout(() => this.setUser(session?.user ?? null));
    });
  }

  private async setUser(u: User | null): Promise<void> {
    const prev = this._user();
    if (prev?.id === u?.id) {
      // Same account (e.g. token refresh or a rename in another tab): keep the name current.
      if (u && toUser(u).name !== prev?.name) this._user.set(toUser(u));
      return;
    }
    this._user.set(u ? toUser(u) : null);
    await this.leaveLobby();
    if (u) await this.joinLobby().catch((e) => console.warn('[squawk] lobby unavailable', e));
  }

  private async joinLobby(): Promise<void> {
    await this.sb.realtime.setAuth();
    const ch = this.sb.channel('lobby', { config: { private: true, presence: { key: TAB_SESSION_ID } } });
    ch.on('presence', { event: 'sync' }, () => this._lobby.set(membersOf(ch)));
    ch.on('broadcast', { event: 'rooms-changed' }, () => this._roomsVersion.update((v) => v + 1));
    this.lobbyChannel = ch;
    await subscribe(ch);
    await this.trackLobby();
  }

  private async leaveLobby(): Promise<void> {
    const ch = this.lobbyChannel;
    this.lobbyChannel = null;
    this._lobby.set([]);
    if (ch) await this.sb.removeChannel(ch);
  }

  private trackLobby() {
    const u = this._user();
    if (!u || !this.lobbyChannel) return Promise.resolve();
    return this.lobbyChannel.track({ sessionId: TAB_SESSION_ID, userId: u.id, name: u.name, roomId: this.lobbyRoomId });
  }

  private announceRoomsChanged(): void {
    this._roomsVersion.update((v) => v + 1);
    void this.lobbyChannel?.send({ type: 'broadcast', event: 'rooms-changed', payload: {} });
  }

  async signUp(email: string, password: string, name: string) {
    const { data, error } = await this.sb.auth.signUp({ email, password, options: { data: { display_name: name } } });
    if (error) throw error;
    if (data.session) await this.setUser(data.session.user);
    return { needsConfirmation: !data.session };
  }

  async signIn(email: string, password: string) {
    const { data, error } = await this.sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    await this.setUser(data.user);
  }

  async signOut() {
    await this.sb.auth.signOut();
    await this.setUser(null);
  }

  async updateDisplayName(name: string) {
    const clean = cleanDisplayName(name);
    const { error } = await this.sb.auth.updateUser({ data: { display_name: clean } });
    if (error) throw error;
    this._user.update((u) => (u ? { ...u, name: clean } : u));
    await this.trackLobby();
    await Promise.all([...this.roomTrackers].map((t) => t()));
  }

  async listRooms(): Promise<RoomInfo[]> {
    const { data, error } = await this.sb.from('rooms').select(ROOM_COLUMNS).order('created_at', { ascending: false });
    if (error) throw error;
    return (data as RoomRow[]).map(toRoom);
  }

  async createRoom(name: string, password: string | null, maxPeers: number): Promise<RoomInfo> {
    const { data, error } = await this.sb.rpc('create_room', { p_name: name, p_password: password, p_max_peers: maxPeers });
    if (error) throw error;
    this.announceRoomsChanged();
    return toRoom((Array.isArray(data) ? data[0] : data) as RoomRow);
  }

  async deleteRoom(roomId: string): Promise<void> {
    const { error } = await this.sb.from('rooms').delete().eq('id', roomId);
    if (error) throw error;
    this.announceRoomsChanged();
  }

  async joinRoom(roomId: string, password: string | null): Promise<void> {
    const { error } = await this.sb.rpc('join_room', { p_room_id: roomId, p_password: password });
    if (error) {
      if (/invalid password/i.test(error.message)) throw new InvalidPasswordError();
      throw error;
    }
  }

  setLobbyLocation(roomId: string | null): void {
    this.lobbyRoomId = roomId;
    void this.trackLobby();
  }

  async openRoomChannel(roomId: string): Promise<RoomChannel> {
    const u = this._user();
    if (!u) throw new Error('not signed in');
    await this.sb.realtime.setAuth();
    const ch = this.sb.channel(`room:${roomId}`, {
      config: { private: true, presence: { key: TAB_SESSION_ID }, broadcast: { self: false } },
    });
    const members = signal<PresenceMember[]>([]);
    const listeners: ((from: string, msg: SignalMessage) => void)[] = [];
    ch.on('presence', { event: 'sync' }, () => members.set(membersOf(ch)));
    ch.on('broadcast', { event: 'signal' }, ({ payload }) => {
      const p = payload as { from?: string; to?: string; msg?: SignalMessage };
      if (p.to !== TAB_SESSION_ID || typeof p.from !== 'string' || !p.msg) return;
      for (const l of listeners) l(p.from, p.msg);
    });
    await subscribe(ch);
    const track = () => ch.track({ sessionId: TAB_SESSION_ID, userId: u.id, name: this._user()?.name ?? u.name });
    await track();
    this.roomTrackers.add(track);
    return {
      selfId: TAB_SESSION_ID,
      members: members.asReadonly(),
      send: (to, msg) =>
        void ch
          .send({ type: 'broadcast', event: 'signal', payload: { from: TAB_SESSION_ID, to, msg } })
          .then((r) => {
            if (r !== 'ok') console.warn('[squawk] signaling message not delivered:', r, msg.description?.type ?? 'candidate');
          }),
      onSignal: (cb) => listeners.push(cb),
      leave: async () => {
        this.roomTrackers.delete(track);
        await this.sb.removeChannel(ch);
      },
    };
  }
}
