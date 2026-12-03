// Tunable app-wide settings. Change values here rather than hard-coding them elsewhere.
export const SQUAWK_CONFIG = {
  /** Number of messages each peer keeps and shares per room. */
  historyLimit: 25,
  /** Full-mesh WebRTC limit (including yourself). */
  maxPeers: 8,
  /** Bytes per file chunk on the data channel. */
  chunkSize: 16 * 1024,
  maxFileMb: 100,
  /** Files at or below this size download automatically when announced. */
  autoDownloadMb: 20,
  /** Local IndexedDB file cache size; least-recently-used files are evicted. */
  fileCacheLimitMb: 200,
  /** Send-side backpressure thresholds for each data channel. */
  bufferedHighWater: 1024 * 1024,
  bufferedLowWater: 256 * 1024,
  /** Frames queued per stream before write() starts waiting. */
  maxQueuedFramesPerStream: 8,
  pbkdf2Iterations: 310_000,
  /** Give up on a peer that has not connected within this time and retry. */
  connectTimeoutMs: 20_000,
  fileRequestTimeoutMs: 10_000,
  /** How many people may share their screen in a room at once. */
  maxScreenShares: 1,
  /** After entering a room, wait this long before join/leave sounds play (initial presence burst). */
  joinSoundGraceMs: 1500,
  media: {
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    camera: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 30 } },
    screen: { frameRate: { ideal: 15, max: 30 } },
  } satisfies Record<string, MediaTrackConstraints>,
  /**
   * Negotiated data channels created on every peer connection. Both sides create them with the
   * same ids, so no in-band announcement is needed. Add profiles here for new real-time features.
   */
  dataChannels: {
    chat: { id: 0, ordered: true },
    data: { id: 1, ordered: true },
    realtime: { id: 2, ordered: false, maxRetransmits: 0 },
  },
} as const;

export type DataChannelProfile = keyof typeof SQUAWK_CONFIG.dataChannels;
