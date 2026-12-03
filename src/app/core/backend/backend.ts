import { Signal } from '@angular/core';
import { SignalingTransport } from '../p2p/mesh';

export interface UserInfo {
  id: string;
  email: string;
  name: string;
}

export interface RoomInfo {
  id: string;
  name: string;
  ownerId: string;
  isPrivate: boolean;
  /** Public salt for deriving the end-to-end key from the room password. */
  kdfSalt: string | null;
  maxPeers: number;
  createdAt: string;
}

export interface PresenceMember {
  sessionId: string;
  userId: string;
  name: string;
  /** Lobby presence only: the room this session is in. */
  roomId?: string | null;
}

/** Presence + signaling for a single room. */
export interface RoomChannel extends SignalingTransport {
  readonly members: Signal<PresenceMember[]>;
  leave(): Promise<void>;
}

export class InvalidPasswordError extends Error {
  constructor() {
    super('Incorrect room password');
  }
}

export const MAX_DISPLAY_NAME = 40;

/** Trims and validates a display name; throws with a user-facing message if invalid. */
export function cleanDisplayName(name: string): string {
  const clean = name.replace(/\s+/g, ' ').trim();
  if (!clean) throw new Error('Display name cannot be empty');
  if (clean.length > MAX_DISPLAY_NAME) throw new Error(`Display name must be ${MAX_DISPLAY_NAME} characters or fewer`);
  return clean;
}

/**
 * Everything Squawk needs from infrastructure: identity, room metadata, presence and signaling.
 * Message content never goes through the backend.
 */
export abstract class Backend {
  abstract readonly mode: 'supabase' | 'local';
  abstract readonly user: Signal<UserInfo | null>;
  /** Resolves once any existing session has been restored. */
  abstract readonly ready: Promise<void>;
  /** Sessions currently online, with the room each is in. */
  abstract readonly lobby: Signal<PresenceMember[]>;
  /** Increments whenever the room list may have changed. */
  abstract readonly roomsVersion: Signal<number>;

  abstract signUp(email: string, password: string, name: string): Promise<{ needsConfirmation: boolean }>;
  abstract signIn(email: string, password: string): Promise<void>;
  abstract signOut(): Promise<void>;
  /** Changes the visible name; presence in the lobby and open rooms updates immediately. */
  abstract updateDisplayName(name: string): Promise<void>;

  abstract listRooms(): Promise<RoomInfo[]>;
  abstract createRoom(name: string, password: string | null, maxPeers: number): Promise<RoomInfo>;
  abstract deleteRoom(roomId: string): Promise<void>;
  /** Authorises this user for the room's channel. Throws InvalidPasswordError on a bad password. */
  abstract joinRoom(roomId: string, password: string | null): Promise<void>;
  abstract setLobbyLocation(roomId: string | null): void;
  abstract openRoomChannel(roomId: string): Promise<RoomChannel>;
}
