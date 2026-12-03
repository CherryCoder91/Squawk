<p align="center"><img src="public/squawk-mascot.png" width="140" alt="Squawk the cockatoo"></p>

# Squawk

Lightweight, peer-to-peer team chat. Sign up, create or join a room, and chat and share files.
Messages and files travel **directly between browsers over WebRTC**. The backend only handles
sign-in, the room list, presence and the WebRTC handshake.

- Public or password-protected rooms. Anyone signed in can see which rooms exist and how many people
  are in each, but not what's said inside.
- Password rooms are **end-to-end encrypted** (AES-GCM, with a key derived from the room password via PBKDF2).
- Each member keeps the **last 25 messages** per room locally and swaps them with peers when they connect.
- Files are sent in chunks, checked with SHA-256 and cached locally. Any online member who has a file can
  serve it to others.
- A general-purpose data channel layer (typed streams plus unreliable datagrams) for future real-time features.
- **Voice, video and screen sharing:** press **Unmute** to join the room's voice chat, then mute or unmute yourself
  at any time. Camera and screen sharing are separate toggles, and everyone can be on voice and video at once.
  One person can share their screen at a time (`maxScreenShares`). The sidebar and video tiles show who is
  muted, on camera or sharing.
- **Deleting messages:** you can delete your own messages. A deletion is stored as a tombstone that travels
  with history sync, so people who were offline also lose the message, and any cached file is removed.
- **Join/leave chirps:** synthesised sounds when people enter or leave a room, with a toggle in the room sidebar.
- **Two-area room layout:** a large left area and a smaller right area show the two highest-priority panels
  that have content: screen share → video → messages → room pane (`PANEL_PRIORITY` in
  [`core/layout.ts`](src/app/core/layout.ts)). Each area has a toggle to fill the window, and Esc restores it.

## Architecture

```
 Browser A ──┐        Supabase: Auth · Postgres (room metadata) · Realtime (presence + signaling)
 Browser B ──┼───────────────────────────────────────────────────────────────────────────────
 Browser C ──┘
   ▲   ▲
   └───┴── WebRTC full mesh (max 8 per room): chat · data · realtime channels
```

| Concern | Where it lives |
| --- | --- |
| Accounts | Supabase Auth (email + password, display name in user metadata) |
| Room list | `public.rooms`: name, owner, privacy flag, bcrypt hash (never readable by clients), public KDF salt |
| Access control | `join_room()` checks the password and adds a `room_members` row. Realtime RLS only lets members use `room:<id>` |
| Who's online | Realtime presence on `lobby` (with current room) and on `room:<id>` |
| WebRTC signaling | Realtime broadcast on the private `room:<id>` channel |
| Messages, history, files | Peer-to-peer only, stored in each browser's IndexedDB |

### Peer-to-peer protocol

Every pair of peers opens one `RTCPeerConnection`. It uses the *perfect negotiation* pattern, with an
epoch on each connection attempt so retries never get mixed up with stale handshake messages. Three
pre-negotiated data channels are configured in [`src/app/config.ts`](src/app/config.ts):

| Channel | Delivery | Carries |
| --- | --- | --- |
| `chat` | reliable, ordered | JSON: chat messages, history sync, file requests |
| `data` | reliable, ordered | binary framed **streams** (`kind` + metadata). Files are the `file` kind |
| `realtime` | unordered, no retransmits | binary **datagrams** for latest-value-wins data |

**History sync:** when a connection opens, each side sends the ids it holds (`hist-summary`), and the other
replies with the messages that are missing (`hist-delta`). Messages are ordered by a hybrid logical
clock, de-duplicated by id and trimmed to `historyLimit`. If nobody else is online you see only your
own local copy, which is an accepted trade-off of pure P2P.

**Files:** the sender caches the file and posts a file message. Peers auto-download files up to
`autoDownloadMb` (others on click), asking the author first and then any other peer. The receiver
verifies size and SHA-256 before caching. The cache is LRU-evicted at `fileCacheLimitMb`.

**Adding a real-time feature:** register a handler on the room's `DataLayer`:

```ts
session.data.registerDatagram('cursor', (peerId, bytes) => { /* … */ });
await session.data.sendDatagram('all', 'cursor', bytes);

session.data.registerStream('whiteboard', (info) => ({ data() {}, end() {}, abort() {} }));
const stream = await session.data.openStream(peerId, 'whiteboard', { boardId });
```

Streams are multiplexed fairly (round-robin, with backpressure) on the `data` channel. In password
rooms, every frame is encrypted with the header as additional authenticated data.

### Voice, video and screen sharing

Media tracks ride on the same peer connections as the data channels ([`core/media.ts`](src/app/core/media.ts)).
Turning something on the first time adds a track, and the mesh renegotiates using perfect negotiation.
Later toggles reuse the same RTP sender via `replaceTrack`, so no extra signaling is needed.

Each participant announces a small `media` state over the `chat` channel: in voice, muted, camera,
screen, and a stream id per kind. Receivers use this to tell the incoming mic, camera and screen streams
apart and to show mute and camera badges.

- **Voice:** muting disables the track, which keeps the connection but sends silence. **Leave** releases the
  microphone. You hear others only after joining voice; that click is also what lets the browser play
  audio.
- **Screen sharing limit:** there is no coordinator. If two people start sharing at the same moment, everyone
  ranks the sharers by start time, and the later one stops automatically.
- **Encryption:** media is always DTLS-SRTP encrypted end to end between peers, and a TURN relay can't
  decrypt it. Password rooms don't add a second layer to media.
- **Bandwidth:** in a full mesh every camera is uploaded once per peer. With 8 people on video, each person
  uploads 7 streams. Cameras default to 640×360 and screens to 15 fps (`SQUAWK_CONFIG.media`).

## Run it locally

```bash
npm install
npm start          # http://localhost:4200
```

With no Supabase configured the app runs in **demo mode**: accounts and rooms live in `localStorage` and
presence/signaling use `BroadcastChannel`. It only connects **tabs of the same browser**, but uses real
WebRTC. Open two tabs, sign up a different user in each and chat.

## Set up Supabase

1. Create a project at [supabase.com](https://supabase.com) (the free tier is fine).
2. Apply the schema in [`supabase/migrations`](supabase/migrations), either in the dashboard **SQL editor** or with
   `supabase link && supabase db push`.
3. **Realtime → Settings:** turn off *Allow public access* so only private (RLS-checked) channels are allowed.
4. **Authentication → Providers → Email:** enabled. Turning off *Confirm email* skips the confirmation step for testing.
5. **Authentication → URL configuration:** add your site URL (e.g. `https://<user>.github.io/<repo>/`).
6. Point the app at your project:
   ```bash
   SQUAWK_SUPABASE_URL=https://<ref>.supabase.co SQUAWK_SUPABASE_ANON_KEY=<anon key> npm run env
   ```
   This rewrites `src/environments/environment.ts`. The anon key is meant to be public, and RLS does the protecting.

## TURN (restrictive networks)

STUN (Google's public servers) is enough for most home networks. Corporate and mobile networks
often need a TURN relay. Add one through `SQUAWK_ICE_SERVERS`:

```bash
SQUAWK_ICE_SERVERS='[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:turn.example.com:3478","username":"u","credential":"p"}]' npm run env
```

Cloudflare Calls TURN and metered.ca both have free tiers. ICE credentials ship in the client bundle,
so prefer credentials that are restricted to your domain or short-lived.

## Deploy to GitHub Pages

[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) tests, builds and deploys on every push to `main`.

1. **Settings → Pages → Source:** GitHub Actions.
2. **Settings → Secrets and variables → Actions** (repository-level variables *or* secrets both work):
   - `SQUAWK_SUPABASE_URL`, `SQUAWK_SUPABASE_ANON_KEY`
   - optional: `SQUAWK_ICE_SERVERS` (prefer a secret, since it may hold TURN credentials)

The app uses hash routing (`/#/room/…`), so no server rewrites are needed.

## Configuration

All tunables live in [`src/app/config.ts`](src/app/config.ts): `historyLimit` (25), `maxPeers` (8), `maxScreenShares` (1), `media` constraints,
`chunkSize`, `maxFileMb`, `autoDownloadMb`, `fileCacheLimitMb`, backpressure thresholds, PBKDF2
iterations, timeouts and the data channel profiles.

## Tests

```bash
npm test             # unit tests: clock, history merge, framing, outbox fairness, crypto, data layer
npm run test:sql     # applies the migrations in PGlite and checks RPCs, RLS and column privileges
npm start & npm run e2e   # multi-tab browser test in demo mode (needs Chrome; set CHROME_PATH / SQUAWK_E2E_URL)
```

## Security notes and limits

- WebRTC is always encrypted in transit (DTLS). Password rooms add end-to-end encryption on top. The
  derived key lives only in the tab's `sessionStorage`.
- Message history is stored unencrypted in each member's IndexedDB.
- Peers are untrusted: every incoming message is validated, and live messages must come from their
  author's connection. Messages relayed during history sync can't be attributed cryptographically, since
  messages aren't signed. Tombstones are only accepted if they match the original message's author, but
  a malicious member could still forge a deletion during sync.
- Members of a room can see each other's IP addresses (inherent to P2P; TURN-only mode would hide them).
- Full mesh caps rooms at 8 people. Larger rooms would need a relay/SFU, which is out of scope.

## Project layout

```
src/app/config.ts                 tunables
src/app/core/backend/             Backend interface, Supabase + local demo implementations
src/app/core/p2p/                 frame format, outbox scheduler, DataLayer, Mesh (peer connections)
src/app/core/room-session.ts      chat protocol, history sync, file transfer for one room
src/app/core/{hlc,message,crypto,store}.ts
src/app/features/                 login, lobby, room pages
supabase/migrations/              database schema, RPCs and Realtime policies
branding/                         mascot source art + asset generator (make-mascot-assets.py) and earlier explorations
```
