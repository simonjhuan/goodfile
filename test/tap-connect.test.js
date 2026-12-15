/*
 * Tap to Connect: detector, pattern matching and the LAN handshake.
 *
 * Audio is synthesised (knocks = sharp attack + fast decay; speech/music =
 * slow attack, sustained), so these run in plain Node with no device. The
 * handshake runs a real TapInitiator against a real TapResponder through a
 * fake transport, on a virtual clock.
 *
 * Run: npm test
 */

'use strict';
const assert = require('assert');
const path = require('path');
const T = require(path.join(__dirname, '..', 'www', 'tap-connect.js'));

const RATE = 44100;
let seed = 12345;
function rand() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }

/* ---------- synthetic audio ---------- */
function silence(ms, level = 0.004) {
  const n = Math.round(RATE * ms / 1000), a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = (rand() * 2 - 1) * level;
  return a;
}
function addKnock(buf, atMs, amp = 0.5, tauMs = 7) {
  const start = Math.round(RATE * atMs / 1000), len = Math.round(RATE * tauMs * 6 / 1000);
  for (let i = 0; i < len && start + i < buf.length; i++) {
    const env = amp * Math.exp(-(i / RATE * 1000) / tauMs);
    buf[start + i] += env * Math.sin(i * 0.9 + rand()) ;
  }
}
// speech-ish syllable: ~40 ms attack, sustained voiced tone
function addSyllable(buf, atMs, durMs = 220, amp = 0.35, f = 180) {
  const start = Math.round(RATE * atMs / 1000), len = Math.round(RATE * durMs / 1000);
  for (let i = 0; i < len && start + i < buf.length; i++) {
    const tms = i / RATE * 1000;
    const env = amp * Math.min(1, tms / 40) * Math.min(1, (durMs - tms) / 40);
    buf[start + i] += env * (Math.sin(2 * Math.PI * f * i / RATE) + 0.4 * Math.sin(2 * Math.PI * 2.1 * f * i / RATE));
  }
}
// door slam: loud transient followed by a long low rumble
function addSlam(buf, atMs) {
  addKnock(buf, atMs, 0.8, 10);
  const start = Math.round(RATE * atMs / 1000), len = Math.round(RATE * 0.5);
  for (let i = 0; i < len && start + i < buf.length; i++) {
    buf[start + i] += 0.35 * Math.exp(-i / (RATE * 0.25)) * Math.sin(2 * Math.PI * 60 * i / RATE);
  }
}
function addMusic(buf, fromMs, toMs) {
  const a = Math.round(RATE * fromMs / 1000), b = Math.min(buf.length, Math.round(RATE * toMs / 1000));
  for (let i = a; i < b; i++) {
    const beat = 0.5 + 0.5 * Math.sin(2 * Math.PI * 2 * i / RATE);
    buf[i] += 0.25 * beat * (Math.sin(2 * Math.PI * 440 * i / RATE) + Math.sin(2 * Math.PI * 554 * i / RATE));
  }
}

/* Feed a whole buffer through the real detector + recognizer in 1024-sample
   frames, like the ScriptProcessor does, then let the recognizer settle. */
function runAudio(buf, opts) {
  const patterns = [], onsets = [];
  const rec = new T.TapPatternRecognizer(opts, (p) => patterns.push(p));
  const det = new T.TransientDetector(T.AUDIO_DETECTOR, (o) => { onsets.push(o.t); rec.addTap(o.t); });
  const t0 = 1000;
  for (let i = 0; i < buf.length; i += 1024) {
    const frame = buf.subarray(i, Math.min(buf.length, i + 1024));
    const t = t0 + i * 1000 / RATE;
    T.feedAudioFrame(det, frame, t, RATE);
    rec.tick(t);
  }
  rec.tick(t0 + buf.length * 1000 / RATE + 5000);
  return { patterns, onsets };
}

const results = [];
function test(name, fn) { results.push([name, fn]); }

/* 1. two taps */
test('2 taps (300 ms apart) -> TapPatternDetected count=2', () => {
  const b = silence(2500); addKnock(b, 800); addKnock(b, 1100);
  const { patterns } = runAudio(b);
  assert.strictEqual(patterns.length, 1, 'expected one pattern, got ' + patterns.length);
  assert.strictEqual(patterns[0].count, 2);
  assert.ok(Math.abs(patterns[0].intervals[0] - 300) < 10, 'interval ' + patterns[0].intervals[0]);
});

/* 2. three taps */
test('3 taps (250 + 350 ms) -> count=3', () => {
  const b = silence(3000); addKnock(b, 700); addKnock(b, 950); addKnock(b, 1300);
  const { patterns } = runAudio(b);
  assert.strictEqual(patterns.length, 1);
  assert.strictEqual(patterns[0].count, 3);
  assert.ok(Math.abs(patterns[0].intervals[0] - 250) < 10 && Math.abs(patterns[0].intervals[1] - 350) < 10, JSON.stringify(patterns[0].intervals));
});

test('taps in a moderately noisy room still detect (adaptive floor)', () => {
  const b = silence(3000, 0.03); addKnock(b, 1200, 0.6); addKnock(b, 1500, 0.6);
  assert.strictEqual(runAudio(b).patterns.length, 1);
});

/* 3. noise must not trigger */
test('speech (syllables every 250 ms) -> nothing', () => {
  const b = silence(4000);
  for (let t = 300; t < 3500; t += 250 + rand() * 120) addSyllable(b, t, 150 + rand() * 120);
  const { patterns } = runAudio(b);
  assert.strictEqual(patterns.length, 0, 'speech triggered: ' + JSON.stringify(patterns));
});
test('music (sustained chord with a 2 Hz pulse) -> nothing', () => {
  const b = silence(4000); addMusic(b, 200, 3800);
  assert.strictEqual(runAudio(b).patterns.length, 0);
});
test('single door slam with rumble -> nothing', () => {
  const b = silence(3000); addSlam(b, 900);
  assert.strictEqual(runAudio(b).patterns.length, 0);
});
test('a pattern buried in continuous knocking (5 in a row) -> nothing', () => {
  const b = silence(4000); [500, 750, 1000, 1250, 1500].forEach((t) => addKnock(b, t));
  assert.strictEqual(runAudio(b).patterns.length, 0);
});
test('notification-style beep (sustained 300 ms tone) twice -> nothing', () => {
  const b = silence(3000); addSyllable(b, 600, 300, 0.4, 1000); addSyllable(b, 1000, 300, 0.4, 1000);
  assert.strictEqual(runAudio(b).patterns.length, 0);
});

/* 4. too slow */
test('taps 1000 ms apart (too slow) -> nothing', () => {
  const b = silence(4000); addKnock(b, 800); addKnock(b, 1800);
  assert.strictEqual(runAudio(b).patterns.length, 0);
});
/* 5. too fast */
test('taps 60 ms apart (too fast) -> nothing', () => {
  const b = silence(2500); addKnock(b, 800); addKnock(b, 860);
  assert.strictEqual(runAudio(b).patterns.length, 0);
});
test('recognizer: explicit 60 ms interval inside a burst is rejected', () => {
  const got = [];
  const r = new T.TapPatternRecognizer(null, (p) => got.push(p));
  r.addTap(1000); r.addTap(1300); r.addTap(1360); r.tick(5000);
  assert.strictEqual(got.length, 0);
});

/* matching */
test('matchPatterns tolerates sensor jitter, rejects different rhythm', () => {
  assert.ok(T.matchPatterns({ count: 2, intervals: [300] }, { count: 2, intervals: [330] }).ok);
  assert.ok(!T.matchPatterns({ count: 2, intervals: [300] }, { count: 2, intervals: [420] }).ok);
  assert.ok(!T.matchPatterns({ count: 2, intervals: [300] }, { count: 3, intervals: [300, 300] }).ok);
  assert.ok(!T.matchPatterns({ count: 2, intervals: [50] }, { count: 2, intervals: [50] }).ok, 'out-of-range intervals are invalid');
});

test('fusion: motion taps are re-timed by nearby audio, stray audio ignored', () => {
  const taps = [];
  const f = new T.TapFusion((t, src) => taps.push([t, src]));
  f.motionLive = true; f.audioLive = true;
  f.audioOnset(500);            // someone else's sound: no motion -> ignored
  f.motionOnset(1010); f.audioOnset(1000);
  f.tick(1200);
  assert.deepStrictEqual(taps, [[1000, 'fused']]);
});

/* ---------- virtual clock for the async parts ---------- */
function makeClock(start = 100000) {
  let now = start, id = 0;
  const timers = new Map();
  const c = {
    now: () => now,
    setTimeout: (fn, ms) => { const k = ++id; timers.set(k, { at: now + ms, fn }); return k; },
    clearTimeout: (k) => timers.delete(k),
    setInterval: (fn, ms) => { const k = ++id; timers.set(k, { at: now + ms, fn, every: ms }); return k; },
    clearInterval: (k) => timers.delete(k),
    async advance(ms) {
      const end = now + ms;
      while (now < end) {
        now = Math.min(end, now + 10);
        for (const [k, t] of [...timers]) {
          if (t.at <= now && timers.has(k)) {
            if (t.every) t.at += t.every; else timers.delete(k);
            t.fn();
          }
        }
        for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
      }
    },
  };
  return c;
}

/* A fake LAN: base URL -> handler(path, body) */
function makeLan(routes) {
  return (url, body) => {
    const m = url.match(/^(http:\/\/[^/]+)(\/.*)$/);
    const h = m && routes[m[1]];
    if (!h) return Promise.reject(new Error('ECONNREFUSED'));
    return h(m[2], JSON.parse(JSON.stringify(body)));
  };
}

function responderAt(clock, pattern, extra = {}) {
  const issued = [];
  const r = new T.TapResponder({
    now: clock.now, deviceName: extra.name || 'Pixel B', deviceId: 'b1',
    issueUploadToken: (tok, ttl) => { issued.push([tok, ttl]); return Promise.resolve(); },
  });
  if (pattern) r.setPattern(pattern);
  return { r, issued, handler: (p, b) => r.handle(p, b) };
}

/* 7 + 8. discovery + handshake success */
test('discovery finds the tapped device among others and the handshake issues an upload token', async () => {
  const clock = makeClock();
  const pA = { count: 2, intervals: [300], endAt: clock.now() - 50 };
  const B = responderAt(clock, { count: 2, intervals: [312], endAt: clock.now() - 40 });
  const idle = responderAt(clock, null, { name: 'Idle phone' });          // on the LAN, never tapped
  const lan = makeLan({ 'http://10.0.0.2:8081': B.handler, 'http://10.0.0.3:8081': idle.handler });
  const init = new T.TapInitiator({
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, transport: lan,
    discovery: { list: () => [
      { id: 'idle', name: 'Idle', base: 'http://10.0.0.3:8081' },
      { id: 'b', name: 'B', base: 'http://10.0.0.2:8081', ip: '10.0.0.2' },
      { id: 'gone', name: 'Gone', base: 'http://10.0.0.9:8081' },
    ] },
  });
  const h = init.run(pA);
  await clock.advance(2000);
  const res = await h.promise;
  assert.strictEqual(res.status, 'matched', JSON.stringify(res));
  assert.strictEqual(res.device.id, 'b');
  assert.strictEqual(B.issued.length, 1, 'receiver must issue exactly one upload token');
  assert.strictEqual(res.device.uploadUrl, 'http://10.0.0.2:8081/upload?t=' + B.issued[0][0]);
  assert.strictEqual(idle.issued.length, 0);
});

test('receiver hears the taps slightly after the sender asks -> retries and still pairs', async () => {
  const clock = makeClock();
  const pA = { count: 3, intervals: [250, 350], endAt: clock.now() - 20 };
  const B = responderAt(clock, null);
  const init = new T.TapInitiator({
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    transport: makeLan({ 'http://10.0.0.2:8081': B.handler }),
    discovery: { list: () => [{ id: 'b', base: 'http://10.0.0.2:8081' }] },
  });
  const h = init.run(pA);
  await clock.advance(700);
  B.r.setPattern({ count: 3, intervals: [260, 340], endAt: clock.now() - 700 });
  await clock.advance(2000);
  assert.strictEqual((await h.promise).status, 'matched');
});

/* 9. handshake failures */
test('receiver heard a different rhythm -> no match, no token, times out', async () => {
  const clock = makeClock();
  const B = responderAt(clock, { count: 2, intervals: [600], endAt: clock.now() });
  const init = new T.TapInitiator({
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    transport: makeLan({ 'http://10.0.0.2:8081': B.handler }),
    discovery: { list: () => [{ id: 'b', base: 'http://10.0.0.2:8081' }] },
  });
  const h = init.run({ count: 2, intervals: [250], endAt: clock.now() });
  await clock.advance(T.DEFAULTS.pairTimeoutMs + 500);
  assert.strictEqual((await h.promise).status, 'timeout');
  assert.strictEqual(B.issued.length, 0);
});

test('a LAN device that echoes the sender\'s pattern back is rejected (commitment)', async () => {
  const clock = makeClock();
  const liar = async (p, b) => {
    if (p === '/api/tap/hello') return { status: 200, body: { state: 'ready', sb: 'ab'.repeat(16), h: 'cd'.repeat(32), n: 2 } };
    return { status: 200, body: { ok: true, pattern: b.pattern, age: b.age, token: 'ef'.repeat(16) } };
  };
  const init = new T.TapInitiator({
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    transport: makeLan({ 'http://10.0.0.66:8081': liar }),
    discovery: { list: () => [{ id: 'x', base: 'http://10.0.0.66:8081' }] },
  });
  const h = init.run({ count: 2, intervals: [300], endAt: clock.now() });
  await clock.advance(T.DEFAULTS.pairTimeoutMs + 500);
  assert.strictEqual((await h.promise).status, 'timeout');
});

test('responder refuses confirm without hello, with stale taps, and after 3 bad guesses', async () => {
  const clock = makeClock();
  const B = responderAt(clock, { count: 2, intervals: [300], endAt: clock.now() });
  const sa = T.randomHex(16);
  let r = await B.handler('/api/tap/confirm', { v: 1, sa, sb: B.r.session.sb, pattern: { count: 2, intervals: [300] }, age: 0 });
  assert.strictEqual(r.status, 403, 'confirm before hello');
  const hello = await B.handler('/api/tap/hello', { v: 1, sa });
  for (let i = 0; i < 3; i++) {
    r = await B.handler('/api/tap/confirm', { v: 1, sa, sb: hello.body.sb, pattern: { count: 2, intervals: [500 + i * 60] }, age: 0 });
    assert.strictEqual(r.status, 403);
  }
  r = await B.handler('/api/tap/confirm', { v: 1, sa, sb: hello.body.sb, pattern: { count: 2, intervals: [300] }, age: 0 });
  assert.notStrictEqual(r.status, 200, 'session must be burned after repeated failures');
  // stale
  const B2 = responderAt(clock, { count: 2, intervals: [300], endAt: clock.now() - T.DEFAULTS.sessionTtlMs - 1 });
  assert.strictEqual((await B2.handler('/api/tap/hello', { v: 1, sa })).body.state, 'waiting');
  // malformed
  assert.strictEqual((await B.handler('/api/tap/hello', { v: 1, sa: 'nothex' })).status, 400);
  assert.strictEqual(B.issued.length, 0);
});

test('two devices both match -> ambiguous (user must choose), never auto-connect', async () => {
  const clock = makeClock();
  const B1 = responderAt(clock, { count: 2, intervals: [300], endAt: clock.now() });
  const B2 = responderAt(clock, { count: 2, intervals: [305], endAt: clock.now() });
  const init = new T.TapInitiator({
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    transport: makeLan({ 'http://10.0.0.2:8081': B1.handler, 'http://10.0.0.3:8081': B2.handler }),
    discovery: { list: () => [{ id: '1', base: 'http://10.0.0.2:8081' }, { id: '2', base: 'http://10.0.0.3:8081' }] },
  });
  const h = init.run({ count: 2, intervals: [300], endAt: clock.now() });
  await clock.advance(2000);
  const res = await h.promise;
  assert.strictEqual(res.status, 'ambiguous');
  assert.strictEqual(res.devices.length, 2);
});

/* 6 + 10. service: timeout, permission denial and fallback states */
function fakeSensors(behaviour) {
  return { start: (cb) => { fakeSensors.cb = cb; return behaviour(); } };
}
test('service: no taps within listenTimeoutMs -> timeout (offer fallback)', async () => {
  const clock = makeClock();
  const states = [];
  const svc = new T.TapPairingService({
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    sensors: fakeSensors(() => Promise.resolve({ audio: true, motion: false, stop() { states.push('stopped'); } })),
    discovery: { list: () => [] }, transport: () => Promise.reject(new Error('x')),
    onEvent: (e) => { if (e.type === 'state') states.push(e.state + (e.reason ? ':' + e.reason : '')); },
  });
  svc.start('initiator');
  await clock.advance(T.DEFAULTS.listenTimeoutMs + 200);
  assert.deepStrictEqual(states, ['starting', 'listening', 'stopped', 'timeout:no-taps']);
});

test('service: microphone permission denied -> failed:permission (fallback to QR)', async () => {
  const clock = makeClock();
  const states = [];
  const svc = new T.TapPairingService({
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    sensors: fakeSensors(() => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))),
    onEvent: (e) => { if (e.type === 'state') states.push(e.state + (e.reason ? ':' + e.reason : '')); },
  });
  svc.start('initiator');
  await clock.advance(100);
  assert.deepStrictEqual(states, ['starting', 'failed:permission']);
});

test('service end-to-end: initiator taps, responder listening on the LAN -> connected; no peer -> timeout:no-device', async () => {
  const clock = makeClock();
  const B = responderAt(clock, { count: 2, intervals: [300], endAt: clock.now() + 900 });
  const mk = (routes, states) => new T.TapPairingService({
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    sensors: fakeSensors(() => Promise.resolve({ audio: true, motion: false, stop() {} })),
    discovery: { list: () => Object.keys(routes).map((b, i) => ({ id: String(i), base: b })) },
    transport: makeLan(routes),
    onEvent: (e) => { if (e.type === 'state') states.push(e.state); },
  });
  const tapAt = (t) => {
    const buf = silence(40); addKnock(buf, 5);
    fakeSensors.cb.onAudioFrame(buf, t, RATE);
  };
  const s1 = [];
  const svc = mk({ 'http://10.0.0.2:8081': B.handler }, s1);
  svc.start('initiator');
  await clock.advance(100);
  // background frames so the floor settles, then two knocks 300 ms apart
  for (let i = 0; i < 20; i++) fakeSensors.cb.onAudioFrame(silence(23), clock.now() - 600 + i * 23, RATE);
  tapAt(clock.now() + 500); tapAt(clock.now() + 800);
  B.r.setPattern({ count: 2, intervals: [300], endAt: clock.now() + 805 });
  await clock.advance(3500);
  assert.deepStrictEqual(s1, ['starting', 'listening', 'detected', 'discovering', 'handshaking', 'connected']);

  const s2 = [];
  const svc2 = mk({}, s2);
  svc2.start('initiator');
  await clock.advance(100);
  for (let i = 0; i < 20; i++) fakeSensors.cb.onAudioFrame(silence(23), clock.now() - 600 + i * 23, RATE);
  tapAt(clock.now() + 500); tapAt(clock.now() + 800);
  await clock.advance(T.DEFAULTS.pairTimeoutMs + 2500);
  assert.deepStrictEqual(s2, ['starting', 'listening', 'detected', 'discovering', 'timeout']);
});

test('default timers are wrapped (browsers throw "Illegal invocation" on this.setTimeout = setTimeout)', () => {
  const svc = new T.TapPairingService({});
  const init = new T.TapInitiator({});
  [svc.setTimeout, svc.clearTimeout, svc.setInterval, svc.clearInterval, init.setTimeout, init.clearTimeout].forEach((f) => {
    assert.ok(![setTimeout, clearTimeout, setInterval, clearInterval].includes(f), 'raw global timer used as a method');
  });
});

test('privacy: the logic module never touches network or storage APIs', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'www', 'tap-connect.js'), 'utf8');
  assert.ok(!/fetch\(|XMLHttpRequest|localStorage|MediaRecorder|indexedDB/.test(src));
});

(async () => {
  let failed = 0;
  for (const [name, fn] of results) {
    try { await fn(); console.log('  ok   ' + name); }
    catch (e) { failed++; console.error('  FAIL ' + name + '\n       ' + (e && e.message)); }
  }
  if (failed) { console.error(`FAIL: ${failed}/${results.length} tap-connect tests`); process.exit(1); }
  console.log(`PASS  ${results.length} tap-connect tests`);
})();
