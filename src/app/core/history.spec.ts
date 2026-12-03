import { compareHlc, HlcClock, MAX_CLOCK_DRIFT_MS } from './hlc';
import { ChatMessage, isValidMessage, mediaKind, mergeHistory, missingFrom, tombstoneFor } from './message';

const msg = (id: string, p: number, c = 0): ChatMessage => ({
  id,
  roomId: 'r1',
  authorId: 'u1',
  authorName: 'Polly',
  ts: { p, c },
  kind: 'text',
  text: id,
});

describe('HlcClock', () => {
  it('is monotonic even when wall time stalls or goes backwards', () => {
    let now = 1000;
    const clock = new HlcClock(() => now);
    const a = clock.tick();
    const b = clock.tick();
    now = 900;
    const c = clock.tick();
    expect(compareHlc(a, b)).toBeLessThan(0);
    expect(compareHlc(b, c)).toBeLessThan(0);
  });

  it('orders local events after received remote events', () => {
    const clock = new HlcClock(() => 1000);
    clock.receive({ p: 5000, c: 3 });
    expect(compareHlc(clock.tick(), { p: 5000, c: 3 })).toBeGreaterThan(0);
  });

  it('ignores remote clocks too far in the future', () => {
    const clock = new HlcClock(() => 1000);
    clock.receive({ p: 1000 + MAX_CLOCK_DRIFT_MS + 1, c: 0 });
    expect(clock.tick().p).toBe(1000);
  });
});

describe('history', () => {
  it('merges by id, orders by timestamp then id, and trims to the newest N', () => {
    const local = [msg('a', 1), msg('c', 3), msg('d', 4)];
    const incoming = [msg('b', 2), msg('c', 3), msg('e', 5), msg('e2', 5)];
    expect(mergeHistory(local, incoming, 4).map((m) => m.id)).toEqual(['c', 'd', 'e', 'e2']);
  });

  it('keeps the local copy when ids collide', () => {
    const local = [msg('a', 1)];
    const forged = { ...msg('a', 1), text: 'changed' };
    expect(mergeHistory(local, [forged], 25)[0]!.text).toBe('a');
  });

  it('finds what a peer is missing', () => {
    expect(missingFrom([msg('a', 1), msg('b', 2)], ['b']).map((m) => m.id)).toEqual(['a']);
  });

  it('rejects malformed or foreign-room messages', () => {
    expect(isValidMessage(msg('a', 1), 'r1')).toBe(true);
    expect(isValidMessage(msg('a', 1), 'other')).toBe(false);
    expect(isValidMessage({ ...msg('a', 1), text: '' }, 'r1')).toBe(false);
    expect(isValidMessage({ ...msg('a', 1), kind: 'file', file: { fileId: 'f', name: 'x', size: 1, mime: '', sha256: 'nope' } }, 'r1')).toBe(false);
    expect(isValidMessage({ ...msg('a', 1), ts: { p: -1, c: 0 } }, 'r1')).toBe(false);
  });
});

describe('mediaKind', () => {
  it('previews common images, GIFs and videos', () => {
    expect(mediaKind('image/gif')).toBe('image');
    expect(mediaKind('IMAGE/PNG')).toBe('image');
    expect(mediaKind('video/mp4; codecs="avc1"')).toBe('video');
  });

  it('never previews SVG or other types', () => {
    expect(mediaKind('image/svg+xml')).toBeNull();
    expect(mediaKind('text/html')).toBeNull();
    expect(mediaKind('application/octet-stream')).toBeNull();
  });
});

describe('message deletion', () => {
  it('lets the author tombstone replace the original, in either merge direction', () => {
    const original = msg('a', 1);
    const tomb = tombstoneFor(original);
    expect(mergeHistory([original], [tomb], 25)).toEqual([tomb]);
    expect(mergeHistory([tomb], [original], 25)).toEqual([tomb]);
  });

  it('ignores tombstones claiming a different author', () => {
    const original = msg('a', 1);
    const forged = { ...tombstoneFor(original), authorId: 'someone-else' };
    expect(mergeHistory([original], [forged], 25)).toEqual([original]);
  });

  it('sends tombstones to peers that still hold the undeleted message', () => {
    const mine = [tombstoneFor(msg('a', 1)), msg('b', 2)];
    expect(missingFrom(mine, ['a', 'b']).map((m) => m.id)).toEqual(['a']);
    expect(missingFrom(mine, ['a', 'b'], ['a'])).toEqual([]);
  });

  it('only accepts content-free tombstones', () => {
    const tomb = tombstoneFor(msg('a', 1));
    expect(isValidMessage(tomb, 'r1')).toBe(true);
    expect(isValidMessage({ ...tomb, text: 'sneaky' }, 'r1')).toBe(false);
  });
});
