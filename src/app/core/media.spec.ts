import { buildMicConstraints, IDLE_MEDIA, isValidMediaState, rankScreenSharers } from './media';

describe('media state', () => {
  it('accepts well-formed states and rejects malformed ones from peers', () => {
    expect(isValidMediaState({ ...IDLE_MEDIA, voice: true, streams: { mic: 'abc' } })).toBe(true);
    expect(isValidMediaState({ ...IDLE_MEDIA, muted: 'no' })).toBe(false);
    expect(isValidMediaState({ ...IDLE_MEDIA, streams: { evil: 'x' } })).toBe(false);
    expect(isValidMediaState({ ...IDLE_MEDIA, streams: { cam: 'x'.repeat(101) } })).toBe(false);
    expect(isValidMediaState({ ...IDLE_MEDIA, screenAt: Infinity })).toBe(false);
    expect(isValidMediaState(null)).toBe(false);
  });

  it('ranks screen sharers by start time so everyone agrees who keeps sharing', () => {
    expect(rankScreenSharers([{ id: 'b', at: 200 }, { id: 'a', at: 100 }])).toEqual(['a', 'b']);
    // Same start time: lowest id wins, regardless of input order.
    expect(rankScreenSharers([{ id: 'z', at: 5 }, { id: 'm', at: 5 }])).toEqual(['m', 'z']);
  });
});

describe('buildMicConstraints', () => {
  it('asks for voice isolation only when the browser supports it', () => {
    expect(buildMicConstraints('', true).voiceIsolation).toBe(true);
    expect('voiceIsolation' in buildMicConstraints('', false)).toBe(false);
  });

  it('keeps the standard processing and prefers the chosen device', () => {
    const c = buildMicConstraints('mic-2', true);
    expect(c.noiseSuppression).toBe(true);
    expect(c.echoCancellation).toBe(true);
    expect(c.deviceId).toEqual({ ideal: 'mic-2' });
    expect('deviceId' in buildMicConstraints('', false)).toBe(false);
  });
});
