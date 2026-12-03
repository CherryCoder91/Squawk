import { SQUAWK_CONFIG } from '../config';

// WebCrypto wants ArrayBuffer-backed views; this keeps TS happy without copying.
const bs = (u: Uint8Array) => u as Uint8Array<ArrayBuffer>;
const enc = new TextEncoder();

export function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Derives 256 raw key bits from a room password; the salt is the room's public kdf_salt. */
export async function deriveRoomKeyBytes(
  password: string,
  saltB64: string,
  iterations: number = SQUAWK_CONFIG.pbkdf2Iterations,
): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey('raw', bs(enc.encode(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: bs(fromBase64(saltB64)), iterations },
    base,
    256,
  );
  return new Uint8Array(bits);
}

export function importRoomKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', bs(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Returns iv(12) || ciphertext. `aad` is authenticated but not encrypted. */
export async function seal(key: CryptoKey, plain: Uint8Array, aad?: Uint8Array): Promise<Uint8Array> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: bs(iv), ...(aad ? { additionalData: bs(aad) } : {}) },
    key,
    bs(plain),
  );
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv);
  out.set(new Uint8Array(ct), 12);
  return out;
}

export async function open(key: CryptoKey, sealed: Uint8Array, aad?: Uint8Array): Promise<Uint8Array> {
  if (sealed.byteLength < 12 + 16) throw new Error('sealed payload too short');
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bs(sealed.subarray(0, 12)), ...(aad ? { additionalData: bs(aad) } : {}) },
    key,
    bs(sealed.subarray(12)),
  );
  return new Uint8Array(pt);
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const view = data instanceof Uint8Array ? data : new Uint8Array(data);
  const digest = await crypto.subtle.digest('SHA-256', bs(view));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
