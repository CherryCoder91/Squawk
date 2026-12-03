import { importRoomKey, fromBase64, toBase64 } from './crypto';

// Derived room keys live only in this tab's sessionStorage, never on the server.
const keyName = (roomId: string) => `squawk.roomkey.${roomId}`;

export function rememberRoomKey(roomId: string, raw: Uint8Array): void {
  sessionStorage.setItem(keyName(roomId), toBase64(raw));
}

export async function recallRoomKey(roomId: string): Promise<CryptoKey | null> {
  const b64 = sessionStorage.getItem(keyName(roomId));
  return b64 ? importRoomKey(fromBase64(b64)) : null;
}

export function forgetRoomKey(roomId: string): void {
  sessionStorage.removeItem(keyName(roomId));
}
