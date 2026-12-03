// Overwritten in CI by scripts/write-env.mjs. Leave supabaseUrl empty to run in local demo mode.
export const environment = {
  supabaseUrl: '',
  supabaseAnonKey: '',
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    // Add a TURN server for restrictive networks, e.g.
    // { urls: 'turn:turn.example.com:3478', username: 'user', credential: 'secret' },
  ] as RTCIceServer[],
};
