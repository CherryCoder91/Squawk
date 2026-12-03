import { SQUAWK_CONFIG } from '../config';
import { compareHlc, Hlc } from './hlc';

export interface FileMeta {
  fileId: string;
  name: string;
  size: number;
  mime: string;
  sha256: string;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  authorId: string;
  authorName: string;
  ts: Hlc;
  /** 'deleted' is a tombstone: it replaces the original so the deletion survives history sync. */
  kind: 'text' | 'file' | 'deleted';
  text?: string;
  file?: FileMeta;
}

export const MAX_TEXT_LENGTH = 4000;

// SVG is deliberately excluded: a peer-supplied SVG opened from a blob: URL could run script in our origin.
const PREVIEW_IMAGE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp']);
const PREVIEW_VIDEO = new Set(['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime']);

/** Which inline preview, if any, a file's MIME type allows. */
export function mediaKind(mime: string): 'image' | 'video' | null {
  const m = mime.toLowerCase().split(';')[0]!.trim();
  return PREVIEW_IMAGE.has(m) ? 'image' : PREVIEW_VIDEO.has(m) ? 'video' : null;
}

const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

function isFileMeta(f: unknown): f is FileMeta {
  if (!f || typeof f !== 'object') return false;
  const m = f as Record<string, unknown>;
  return (
    isStr(m['fileId'], 64) &&
    isStr(m['name'], 255) &&
    isNum(m['size']) &&
    (m['size'] as number) <= SQUAWK_CONFIG.maxFileMb * 1024 * 1024 &&
    typeof m['mime'] === 'string' &&
    (m['mime'] as string).length <= 255 &&
    typeof m['sha256'] === 'string' &&
    /^[0-9a-f]{64}$/.test(m['sha256'] as string)
  );
}

/** Peers are untrusted: validate every message received over the wire. */
export function isValidMessage(v: unknown, roomId: string): v is ChatMessage {
  if (!v || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  const ts = m['ts'] as Record<string, unknown> | undefined;
  if (
    !isStr(m['id'], 64) ||
    m['roomId'] !== roomId ||
    !isStr(m['authorId'], 64) ||
    !isStr(m['authorName'], 40) ||
    !ts ||
    !isNum(ts['p']) ||
    !isNum(ts['c'])
  ) {
    return false;
  }
  if (m['kind'] === 'text') return isStr(m['text'], MAX_TEXT_LENGTH);
  if (m['kind'] === 'file') return isFileMeta(m['file']);
  if (m['kind'] === 'deleted') return m['text'] === undefined && m['file'] === undefined;
  return false;
}

/** The tombstone that replaces a deleted message (same id/author/timestamp, no content). */
export function tombstoneFor(m: ChatMessage): ChatMessage {
  return { id: m.id, roomId: m.roomId, authorId: m.authorId, authorName: m.authorName, ts: m.ts, kind: 'deleted' };
}

export function compareMessages(a: ChatMessage, b: ChatMessage): number {
  return compareHlc(a.ts, b.ts) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Union by id, ordered by (hlc, id), trimmed to the newest `limit` messages. On an id collision
 * the local copy wins, except that a tombstone from the same author replaces the original.
 */
export function mergeHistory(local: ChatMessage[], incoming: ChatMessage[], limit: number): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const m of local) byId.set(m.id, m);
  for (const m of incoming) {
    const cur = byId.get(m.id);
    if (!cur) byId.set(m.id, m);
    else if (m.kind === 'deleted' && cur.kind !== 'deleted' && m.authorId === cur.authorId) byId.set(m.id, m);
  }
  return [...byId.values()].sort(compareMessages).slice(-limit);
}

/**
 * Messages a peer needs from us: ones they don't have, plus tombstones for messages they still
 * hold undeleted (they tell us their ids and which of those are deleted).
 */
export function missingFrom(mine: ChatMessage[], theirIds: Iterable<string>, theirDeleted: Iterable<string> = []): ChatMessage[] {
  const have = new Set(theirIds);
  const deleted = new Set(theirDeleted);
  return mine.filter((m) => !have.has(m.id) || (m.kind === 'deleted' && !deleted.has(m.id)));
}
