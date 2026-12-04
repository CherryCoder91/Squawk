// End-to-end check of Squawk in demo mode: real WebRTC between tabs of one headless Chrome.
// Start the app first (npm start), then: npm run e2e
//   SQUAWK_E2E_URL  app URL (default http://localhost:4200/)
//   CHROME_PATH     Chrome/Chromium executable (default: standard install location)
import puppeteer from 'puppeteer-core';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const URL = process.env.SQUAWK_E2E_URL ?? 'http://localhost:4200/';
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(OUT, { recursive: true });
const CHROME =
  process.env.CHROME_PATH ??
  {
    win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  }[process.platform] ??
  '/usr/bin/google-chrome';
const filePath = join(OUT, 'squawk-test.bin');
writeFileSync(filePath, randomBytes(300 * 1024));
const profile = mkdtempSync(join(tmpdir(), 'squawk-e2e-'));

// Background tabs must keep running timers for multi-tab WebRTC to progress.
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  pipe: true,
  userDataDir: profile,
  protocolTimeout: 40000,
  args: [
    '--no-sandbox',
    '--no-first-run',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    // Fake camera/mic/screen so call features can be exercised headlessly.
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--auto-select-desktop-capture-source=Entire screen',
  ],
});
const log = (...a) => console.log('[e2e]', ...a);
const errors = [];
let failed = false;

async function tab(name) {
  const p = await browser.newPage();
  await p.setViewport({ width: 1200, height: 800 });
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  p.on('console', (m) => m.type() === 'error' && errors.push(`${name} console: ${m.text()}`));
  // Record the notification chirps (join starts at 660 Hz, leave at 1320 Hz).
  await p.evaluateOnNewDocument(() => {
    window.__chirps = [];
    const orig = AudioParam.prototype.setValueAtTime;
    AudioParam.prototype.setValueAtTime = function (value, time) {
      if (value === 660 || value === 1320) window.__chirps.push(value === 660 ? 'join' : 'leave');
      return orig.call(this, value, time);
    };
  });
  // Start at the root so the signed-out redirect to the login page is exercised.
  await p.goto(URL, { waitUntil: 'networkidle0' });
  return p;
}

async function signUp(p, name) {
  await p.waitForSelector('.tabs');
  await p.evaluate(() => [...document.querySelectorAll('.tabs button')].find((b) => b.textContent.includes('Sign up')).click());
  await p.type('input[name=name]', name);
  await p.type('input[name=email]', `${name.toLowerCase()}-${Date.now()}@squawk.test`);
  await p.type('input[name=password]', 'secret123');
  await p.click('button[type=submit]');
  await p.waitForSelector('.lobby');
}

const clickText = async (p, sel, text) => {
  await p.bringToFront();
  return p.evaluate((sel, text) => [...document.querySelectorAll(sel)].find((b) => b.textContent.includes(text)).click(), sel, text);
};

async function joinRoom(p, roomName, password) {
  await p.bringToFront();
  await p.waitForFunction((n) => [...document.querySelectorAll('.room-card h3')].some((h) => h.textContent.includes(n)), { polling: 100 }, roomName);
  await p.evaluate((n) => {
    const card = [...document.querySelectorAll('.room-card')].find((c) => c.querySelector('h3').textContent.includes(n));
    card.querySelector('.room-card-meta button').click();
  }, roomName);
  if (password) {
    await p.waitForSelector('input[name=pw]');
    await p.type('input[name=pw]', password);
    await p.click('button[type=submit]');
  }
}

const bubbles = (p) => p.$$eval('.bubble', (els) => els.map((e) => e.textContent.trim()));
const waitBubble = (p, text, timeout = 30000) =>
  p.waitForFunction((t) => [...document.querySelectorAll('.bubble')].some((b) => b.textContent.includes(t)), { timeout, polling: 100 }, text);
const waitConnected = (p, n, timeout = 30000) =>
  p.waitForFunction((n) => document.querySelectorAll('.people .dot-connected').length >= n, { timeout, polling: 100 }, n);

async function send(p, text) {
  await p.bringToFront();
  await p.type('textarea[name=text]', text);
  await p.keyboard.press('Enter');
}

try {
  const alice = await tab('alice');
  await signUp(alice, 'Alice');
  const bob = await tab('bob');
  await signUp(bob, 'Bob');
  log('signed up');

  await clickText(alice, 'button', 'New room');
  await alice.waitForSelector('.dialog');
  await alice.type('.dialog input[name=name]', 'The Nest');
  await alice.click('.dialog input[name=private]');
  await alice.waitForSelector('.dialog input[name=password]');
  await alice.type('.dialog input[name=password]', 'polly123');
  await alice.click('.dialog button[type=submit]');
  await alice.waitForSelector('.composer');
  log('alice created private room');
  // Let Alice's initial roster settle so Bob's arrival counts as a join (and chirps).
  await new Promise((r) => setTimeout(r, 2000));

  await joinRoom(bob, 'The Nest', 'wrong-pass');
  await bob.bringToFront();
  await bob.waitForSelector('.form-error');
  log('wrong password rejected:', await bob.$eval('.form-error', (e) => e.textContent.trim()));
  await bob.$eval('input[name=pw]', (e) => (e.value = ''));
  await bob.type('input[name=pw]', 'polly123');
  await bob.click('button[type=submit]');
  await bob.waitForSelector('.composer');
  await waitConnected(bob, 1);
  await waitConnected(alice, 1);
  log('alice <-> bob connected');

  await send(alice, 'hello bob');
  await waitBubble(bob, 'hello bob');
  await send(bob, 'hi alice!');
  await waitBubble(alice, 'hi alice!');
  log('messages exchanged');
  await alice.waitForFunction(() => window.__chirps.includes('join'), { timeout: 10000, polling: 100 });
  log('alice heard bob join');

  // Bob deletes a message; Alice sees the placeholder instead of the text.
  await send(bob, 'oops wrong room');
  await waitBubble(alice, 'oops wrong room');
  await waitBubble(bob, 'oops wrong room');
  await bob.bringToFront();
  await bob.evaluate(() => {
    const li = [...document.querySelectorAll('.msg')].find((l) => l.textContent.includes('oops wrong room'));
    li.querySelector('.msg-action').click();
  });
  await bob.waitForSelector('.msg-confirm .btn-danger');
  await bob.click('.msg-confirm .btn-danger');
  await alice.waitForFunction(
    () => !document.body.innerText.includes('oops wrong room') && !!document.querySelector('.bubble-deleted'),
    { timeout: 15000, polling: 100 },
  );
  log('deleted message removed for alice');

  // Bob renames himself; Alice sees the new name in the sidebar and on his earlier message.
  await bob.bringToFront();
  await bob.click('.topbar-user');
  await bob.waitForSelector('input[name=displayName]');
  await bob.$eval('input[name=displayName]', (e) => (e.value = ''));
  await bob.type('input[name=displayName]', 'Bobby');
  await bob.click('.dialog button[type=submit]');
  await bob.waitForFunction(() => document.querySelector('.settings .form-info')?.textContent.includes('Saved'), { timeout: 10000, polling: 100 });
  await bob.evaluate(() => [...document.querySelectorAll('.settings button')].find((b) => b.textContent.trim() === 'Done').click());
  await bob.waitForFunction(() => !document.querySelector('.settings'), { timeout: 5000, polling: 100 });
  await alice.waitForFunction(
    () =>
      [...document.querySelectorAll('.people li')].some((li) => li.textContent.includes('Bobby')) &&
      [...document.querySelectorAll('.msg-meta strong')].some((s) => s.textContent.trim() === 'Bobby'),
    { timeout: 15000, polling: 100 },
  );
  log('rename reached alice');

  // Images are previewed inline for both sender and receiver.
  await alice.bringToFront();
  await (await alice.$('input[type=file]')).uploadFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'squawk-mascot.png'));
  const hasPreview = () => [...document.querySelectorAll('.media-card img')].some((i) => i.naturalWidth > 0);
  await alice.waitForFunction(hasPreview, { timeout: 15000, polling: 100 });
  await bob.waitForFunction(hasPreview, { timeout: 30000, polling: 100 });
  log('image preview shown to sender and receiver');

  await alice.bringToFront();
  const input = await alice.$('input[type=file]');
  await input.uploadFile(filePath);
  await waitBubble(bob, 'squawk-test.bin');
  await bob.waitForFunction(
    () => [...document.querySelectorAll('.file-card button')].some((b) => b.textContent.trim() === 'Save'),
    { timeout: 30000, polling: 100 },
  );
  log('file auto-downloaded and verified by bob');

  await alice.bringToFront(); await alice.screenshot({ path: join(OUT, 'e2e-alice.png') });
  await bob.bringToFront(); await bob.screenshot({ path: join(OUT, 'e2e-bob.png') });

  // Carol joins later and syncs history from peers.
  const carol = await tab('carol');
  await signUp(carol, 'Carol');
  const lobbyShot = join(OUT, 'e2e-lobby.png');
  await carol.bringToFront();
  await carol.waitForFunction(() => document.querySelector('.occupancy')?.textContent.includes('2/'), { timeout: 15000, polling: 100 });
  await carol.bringToFront(); await carol.screenshot({ path: lobbyShot });
  await joinRoom(carol, 'The Nest', 'polly123');
  await waitBubble(carol, 'hello bob');
  await waitBubble(carol, 'hi alice!');
  await waitBubble(carol, 'squawk-test.bin');
  log('carol synced history:', await bubbles(carol));
  if ((await bubbles(carol)).some((b) => b.includes('oops wrong room'))) throw new Error('carol received a deleted message');
  if (!(await carol.$('.bubble-deleted'))) throw new Error('carol did not receive the deletion');
  log('carol synced the deletion, not the original');

  // Alice (the file author) leaves; Dave can still get history and the file from Bob/Carol.
  await alice.close();
  await bob.waitForFunction(() => window.__chirps.includes('leave'), { timeout: 20000, polling: 200 });
  log('bob heard alice leave');
  const dave = await tab('dave');
  await signUp(dave, 'Dave');
  await joinRoom(dave, 'The Nest', 'polly123');
  await waitBubble(dave, 'hi alice!');
  await dave.waitForFunction(
    () => [...document.querySelectorAll('.file-card button')].some((b) => b.textContent.trim() === 'Save'),
    { timeout: 30000, polling: 100 },
  );
  log('dave got history and the file without the author online');
  await dave.bringToFront(); await dave.screenshot({ path: join(OUT, 'e2e-dave.png') });

  // Public room sanity check.
  await bob.goto(URL + '#/', { waitUntil: 'networkidle0' });
  await clickText(bob, 'button', 'New room');
  await bob.waitForSelector('.dialog');
  await bob.type('.dialog input[name=name]', 'Open Perch');
  await bob.click('.dialog button[type=submit]');
  await bob.waitForSelector('.composer');
  await dave.goto(URL + '#/', { waitUntil: 'networkidle0' });
  await joinRoom(dave, 'Open Perch', null);
  await waitConnected(dave, 1);
  await send(dave, 'public hello');
  await waitBubble(bob, 'public hello');
  log('public room works');

  // The composer grows with multi-line input, caps out and scrolls, then shrinks after sending.
  await bob.bringToFront();
  const box = 'textarea[name=text]';
  const boxState = () => bob.$eval(box, (t) => ({ h: t.getBoundingClientRect().height, overflow: getComputedStyle(t).overflowY }));
  await bob.click(box);
  for (let i = 1; i <= 3; i++) {
    await bob.keyboard.type(`line ${i}`);
    if (i < 3) await bob.keyboard.down('Shift'), await bob.keyboard.press('Enter'), await bob.keyboard.up('Shift');
  }
  const three = await boxState();
  for (let i = 4; i <= 20; i++) {
    await bob.keyboard.down('Shift');
    await bob.keyboard.press('Enter');
    await bob.keyboard.up('Shift');
    await bob.keyboard.type(`line ${i}`);
  }
  const twenty = await boxState();
  await bob.keyboard.press('Enter');
  await waitBubble(dave, 'line 20');
  const after = await boxState();
  if (!(three.h > 60 && twenty.h === 200 && twenty.overflow === 'auto' && after.h <= 46)) {
    throw new Error(`composer sizing wrong: ${JSON.stringify({ three, twenty, after })}`);
  }
  log('composer grows to', three.h, 'px for 3 lines, caps at', twenty.h, 'px, resets to', after.h, 'px');

  // Calls between Bob and Dave in the public room.
  const callBtn = async (p, label) => {
    await p.bringToFront();
    await p.evaluate((l) => [...document.querySelectorAll('.call-btn')].find((b) => b.textContent.trim() === l).click(), label);
  };
  const waitFor = (p, fn, arg) => p.waitForFunction(fn, { timeout: 30000, polling: 100 }, arg);
  const hasIcon = (title) => !!document.querySelector(`.people sq-icon[title="${title}"]`);

  await callBtn(dave, 'Unmute');
  if ((await bob.$$eval('.area', (els) => els.map((e) => e.getAttribute('data-panel')).join('|'))) !== 'chat|people') {
    throw new Error('expected chat|people before anyone has video');
  }
  // The fill-window toggle sits in the area header, never over the scrolling message list.
  const overlaps = await bob.evaluate(() => {
    const t = document.querySelector('.area-left .area-toggle').getBoundingClientRect();
    const list = document.querySelector('.area-left .messages').getBoundingClientRect();
    return t.bottom > list.top;
  });
  if (overlaps) throw new Error('area toggle overlaps the message list');
  await waitFor(bob, hasIcon, 'In voice, unmuted');
  log('dave joined voice; bob sees him unmuted');
  await callBtn(dave, 'Mute');
  await waitFor(bob, hasIcon, 'In voice, muted');
  log('bob sees dave muted');

  await callBtn(bob, 'Unmute');
  const liveAudio = () => [...document.querySelectorAll('audio')].some((a) => a.srcObject?.getAudioTracks()[0]?.readyState === 'live');
  await waitFor(bob, liveAudio);
  await waitFor(dave, liveAudio);
  log('both in voice and hearing each other');

  // Bob turns Dave down to 30%; Bob's audio element for Dave follows, then restore.
  await bob.bringToFront();
  await bob.waitForSelector('.person-volume input[type=range]');
  await bob.$eval('.person-volume input[type=range]', (el) => {
    el.value = '30';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await waitFor(bob, () => [...document.querySelectorAll('audio')].some((a) => Math.abs(a.volume - 0.3) < 0.01));
  await bob.click('.person-volume .btn-icon-plain');
  await waitFor(bob, () => [...document.querySelectorAll('audio')].some((a) => a.volume === 0));
  await bob.click('.person-volume .btn-icon-plain');
  await waitFor(bob, () => [...document.querySelectorAll('audio')].every((a) => a.volume === 1));
  log('per-participant volume and mute-for-me work');

  const playingTiles = () => [...document.querySelectorAll('.tiles video')].filter((v) => v.videoWidth > 0).length;
  await callBtn(dave, 'Video');
  await callBtn(bob, 'Video');
  await waitFor(bob, (n) => [...document.querySelectorAll('.tiles video')].filter((v) => v.videoWidth > 0).length >= n, 2);
  await waitFor(dave, (n) => [...document.querySelectorAll('.tiles video')].filter((v) => v.videoWidth > 0).length >= n, 2);
  log('video flowing both ways:', await bob.evaluate(playingTiles), 'tiles');
  // With the room pane hidden, volume is still adjustable from Dave's video tile.
  await bob.bringToFront();
  await bob.$eval('.tile-volume input[type=range]', (el) => {
    el.value = '50';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await waitFor(bob, () => [...document.querySelectorAll('audio')].some((a) => Math.abs(a.volume - 0.5) < 0.01));
  await bob.$eval('.tile-volume input[type=range]', (el) => {
    el.value = '100';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  log('volume adjustable from video tile');
  const layoutNow = await bob.$$eval('.area', (els) => els.map((e) => e.getAttribute('data-panel')).join('|'));
  if (layoutNow !== 'video|chat') throw new Error(`expected video|chat with cameras on, got ${layoutNow}`);

  // Dave switches microphone and camera mid-call from Settings; Bob keeps receiving both.
  await dave.bringToFront();
  await dave.click('.btn-gear');
  await dave.waitForSelector('.settings select[aria-label=Microphone]');
  await dave.waitForFunction(() => document.querySelectorAll('.settings select[aria-label=Microphone] option').length > 1, { timeout: 10000, polling: 100 });
  const pickSecond = (label) =>
    dave.evaluate((l) => {
      const sel = document.querySelector(`.settings select[aria-label=${l}]`);
      const opts = [...sel.options].filter((o) => o.value);
      const target = opts[opts.length - 1];
      sel.value = target.value;
      sel.dispatchEvent(new Event('change'));
      return target.textContent.trim();
    }, label);
  const mic = await pickSecond('Microphone');
  const cam = await pickSecond('Camera');
  log('dave picked', JSON.stringify(mic), 'and', JSON.stringify(cam));
  await dave.evaluate(() => [...document.querySelectorAll('.settings button')].find((b) => b.textContent.trim() === 'Done').click());
  await new Promise((r) => setTimeout(r, 1500));
  await waitFor(bob, liveAudio);
  await waitFor(bob, (n) => [...document.querySelectorAll('.tiles video')].filter((v) => v.videoWidth > 0).length >= n, 2);
  const stored = await dave.evaluate(() => [localStorage.getItem('squawk.device.mic'), localStorage.getItem('squawk.device.cam')]);
  if (!stored[0] || !stored[1]) throw new Error('device choices were not saved');
  log('devices switched live and remembered');

  await callBtn(dave, 'Share');
  await waitFor(bob, () => document.querySelector('.tile-screen video')?.videoWidth > 0);
  const bobShareDisabled = await bob.evaluate(() => [...document.querySelectorAll('.call-btn')].find((b) => b.textContent.trim() === 'Share').disabled);
  if (!bobShareDisabled) throw new Error('second screen share should be blocked');
  log('dave sharing screen; bob cannot start a second share');
  const areas = () => bob.$$eval('.area', (els) => els.map((e) => e.getAttribute('data-panel')).join('|'));
  if ((await areas()) !== 'screen|video') throw new Error(`expected screen|video while sharing, got ${await areas()}`);
  // Expand the right area to fill the window, then restore with Esc.
  await bob.bringToFront();
  await bob.click('.area-right .area-toggle');
  await bob.waitForSelector('.area-right.area-max', { timeout: 5000 });
  const filled = await bob.evaluate(() => {
    const r = document.querySelector('.area-right').getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    return Math.round(r.left) === 0 && Math.round(r.top) === 0 && Math.round(r.width) === vw && Math.round(r.height) === vh
      ? true
      : JSON.stringify({ r: [r.left, r.top, r.width, r.height], vw, vh });
  });
  if (filled !== true) throw new Error('right area should fill the window when expanded: ' + filled);
  await bob.screenshot({ path: join(OUT, 'e2e-expanded.png') });
  await bob.keyboard.press('Escape');
  await bob.waitForFunction(() => !document.querySelector('.area-max'), { timeout: 5000, polling: 100 });
  log('layout is screen | video; area expand/restore works');
  await bob.bringToFront();
  await bob.screenshot({ path: join(OUT, 'e2e-call.png') });

  await callBtn(dave, 'Stop share');
  await waitFor(bob, () => !document.querySelector('.tile-screen') &&
    ![...document.querySelectorAll('.call-btn')].find((b) => b.textContent.trim() === 'Share').disabled);
  await callBtn(dave, 'Video');
  await waitFor(bob, (n) => document.querySelectorAll('.tiles .tile').length === n, 1);
  log('screen share and camera turned off cleanly');

  // Sign out lives in Settings.
  await dave.bringToFront();
  await dave.click('.btn-gear');
  await dave.waitForSelector('.settings-account .btn-danger');
  await dave.click('.settings-account .btn-danger');
  await dave.waitForSelector('.auth-card', { timeout: 10000 });
  log('signed out from settings');

  console.log('RESULT: PASS');
} catch (e) {
  failed = true;
  console.log('RESULT: FAIL', e);
  for (const p of await browser.pages()) {
    try {
      await p.screenshot({ path: join(OUT, `fail-${Math.random().toString(36).slice(2, 6)}.png`) });
    } catch {}
  }
} finally {
  if (errors.length) console.log('page errors:\n' + errors.join('\n'));
  await browser.close();
  rmSync(profile, { recursive: true, force: true });
  process.exitCode = failed ? 1 : 0;
}








