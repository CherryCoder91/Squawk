/**
 * Binary frame format shared by the `data` and `realtime` channels.
 *
 *   0      1      2..5        6..9      10..
 *   type | flags | streamId | seq     | payload
 *
 * Open payload: UTF-8 JSON { kind, meta }. Datagram payload: [kindLen u8][kind utf8][body].
 * When FLAG_ENCRYPTED is set the payload is iv||AES-GCM(ciphertext) with the header as AAD.
 */
export enum FrameType {
  Open = 1,
  Data = 2,
  End = 3,
  Abort = 4,
  Datagram = 5,
}

export const FLAG_ENCRYPTED = 1;
export const HEADER_BYTES = 10;

export interface Frame {
  type: FrameType;
  flags: number;
  streamId: number;
  seq: number;
  payload: Uint8Array;
}

export function encodeHeader(f: Omit<Frame, 'payload'>): Uint8Array {
  const h = new Uint8Array(HEADER_BYTES);
  const v = new DataView(h.buffer);
  v.setUint8(0, f.type);
  v.setUint8(1, f.flags);
  v.setUint32(2, f.streamId);
  v.setUint32(6, f.seq);
  return h;
}

export function encodeFrame(f: Frame): ArrayBuffer {
  const out = new Uint8Array(HEADER_BYTES + f.payload.byteLength);
  out.set(encodeHeader(f));
  out.set(f.payload, HEADER_BYTES);
  return out.buffer;
}

export function decodeFrame(buf: ArrayBuffer): Frame {
  if (buf.byteLength < HEADER_BYTES) throw new Error('frame too short');
  const v = new DataView(buf);
  const type = v.getUint8(0);
  if (!(type in FrameType)) throw new Error(`unknown frame type ${type}`);
  return {
    type,
    flags: v.getUint8(1),
    streamId: v.getUint32(2),
    seq: v.getUint32(6),
    payload: new Uint8Array(buf, HEADER_BYTES),
  };
}

const te = new TextEncoder();
const td = new TextDecoder();

export function encodeDatagram(kind: string, body: Uint8Array): Uint8Array {
  const k = te.encode(kind);
  if (k.byteLength > 255) throw new Error('datagram kind too long');
  const out = new Uint8Array(1 + k.byteLength + body.byteLength);
  out[0] = k.byteLength;
  out.set(k, 1);
  out.set(body, 1 + k.byteLength);
  return out;
}

export function decodeDatagram(payload: Uint8Array): { kind: string; body: Uint8Array } {
  const len = payload[0];
  if (len === undefined || payload.byteLength < 1 + len) throw new Error('bad datagram');
  return { kind: td.decode(payload.subarray(1, 1 + len)), body: payload.subarray(1 + len) };
}
