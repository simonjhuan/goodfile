/* ============================================================
   goodfile — Tap to Connect (logic only, no DOM)

   One phone is tapped 2–3 times; the other hears it. That proves the two are
   near each other, and pairing then runs over the Wi-Fi/LAN plumbing the app
   already has (mDNS discovery + the /upload receive server).

   Layers, each usable on its own and covered by test/tap-connect.test.js:
     TransientDetector   envelope -> short, sharp onsets (a knock, not speech)
     TapFusion           motion taps confirmed/re-timed by audio onsets
     TapPatternRecognizer onsets -> TapPatternDetected {count, intervals, endAt}
     matchPatterns       do two observations describe the same taps?
     TapResponder        receiver side of the LAN handshake
     TapInitiator        sender side: discovery + handshake with candidates
     TapPairingService   state machine tying sensors, recognizer and handshake

   A tap is never authentication on its own. Each attempt gets fresh random
   nonces, the receiver commits to what it heard before the sender reveals
   what it tapped, both sides check the patterns match, and the upload goes
   to a one-time token handed out only at the end of that exchange.

   Audio never leaves this file as anything but numbers: frames are reduced to
   one peak value per ~3 ms hop and dropped. Nothing is recorded or sent.
   ============================================================ */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GFTap = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULTS = {
    minTaps: 2,
    maxTaps: 3,
    minIntervalMs: 100,     // faster than this is a rattle/double-bounce, not a deliberate tap
    maxIntervalMs: 700,     // slower than this is two unrelated knocks
    settleMs: 750,          // silence after the last tap before we decide it was 2 (not 3)
    preQuietMs: 350,        // a pattern must start out of quiet, not mid-noise
    matchAbsTolMs: 45,      // interval agreement between the two phones
    matchRelTol: 0.15,
    ageTolMs: 1500,         // "tapped just now" on both sides, clock-skew free
    listenTimeoutMs: 15000, // no taps heard -> give up and offer the fallback
    pairTimeoutMs: 12000,   // taps heard, no matching device on the LAN
    ambiguityWindowMs: 600, // after one match, wait this long for a second one
    sessionTtlMs: 15000,    // receiver forgets a heard pattern after this
    uploadTokenTtlMs: 120000,
    maxConfirmFailures: 3,
  };

  // Browsers throw "Illegal invocation" if timer functions are called as
  // methods of another object (this.setTimeout = setTimeout), so wrap them.
  function T_SET(fn, ms) { return setTimeout(fn, ms); }
  function T_CLEAR(id) { clearTimeout(id); }
  function I_SET(fn, ms) { return setInterval(fn, ms); }
  function I_CLEAR(id) { clearInterval(id); }

  function merge(base, over) {
    var out = {}, k;
    for (k in base) out[k] = base[k];
    if (over) for (k in over) if (over[k] !== undefined) out[k] = over[k];
    return out;
  }

  /* ---------- TransientDetector ----------
     Fed one non-negative envelope value at a time (audio: peak of a ~3 ms hop;
     motion: |high-passed acceleration|). Reports an onset only when it is
       - well above an adaptive noise floor (not just "loud"),
       - a sharp rise over the recent average (knocks attack in < 5 ms,
         speech and music ramp up), and
       - short: it decays below decayRatio of its peak within maxDurMs.
         Anything that stays loud (a voice, a chord, a door rumble) is dropped. */
  var AUDIO_DETECTOR = {
    minAbs: 0.03, floorRatio: 6, riseRatio: 4, riseWindowMs: 30, holdMs: 12,
    decayRatio: 0.3, maxDurMs: 90, refractoryMs: 80, floorTauMs: 1500, floorMin: 0.002,
  };
  var MOTION_DETECTOR = {
    minAbs: 0.8, floorRatio: 5, riseRatio: 3, riseWindowMs: 80, holdMs: 0,
    decayRatio: 0.4, maxDurMs: 120, refractoryMs: 90, floorTauMs: 1500, floorMin: 0.02,
  };

  function TransientDetector(opts, onOnset) {
    this.o = merge(AUDIO_DETECTOR, opts);
    this.onOnset = onOnset || function () {};
    this.floor = null;
    this.recent = [];       // [t, v] within riseWindowMs, for the rise test
    this.cand = null;       // {t, peak}
    this.quietUntil = -Infinity;
    this.lastT = null;
    this.onsets = 0;
  }
  TransientDetector.prototype.threshold = function () {
    return Math.max(this.o.minAbs, (this.floor || this.o.floorMin) * this.o.floorRatio);
  };
  TransientDetector.prototype.push = function (t, v) {
    var o = this.o;
    var dt = this.lastT == null ? 0 : Math.max(0, t - this.lastT);
    this.lastT = t;

    if (this.cand) {
      var c = this.cand;
      if (v > c.peak) c.peak = v;
      // Judge decay on a short peak-hold: a single hop can land on a zero
      // crossing of a low voice, which would look like a knock's fast decay.
      this._remember(t, v);
      if (this._held(t) <= c.peak * o.decayRatio) {
        // decayed fast enough: that was a tap
        this.cand = null;
        this.quietUntil = t + o.refractoryMs;
        this.onsets++;
        this.onOnset({ t: c.t, strength: c.peak, floor: this.floor || o.floorMin });
      } else if (t - c.t > o.maxDurMs) {
        // still ringing: sustained sound, not a knock
        this.cand = null;
        this.quietUntil = t + o.refractoryMs;
      }
      return;
    }

    var thr = this.threshold();
    var avg = this._recentAvg();
    if (t >= this.quietUntil && v > thr && v > avg * o.riseRatio) {
      this.cand = { t: t, peak: v };
      this._remember(t, v);
      return;
    }

    // Only learn the floor from ordinary frames, never from the knock itself.
    if (v <= thr) {
      if (this.floor == null) this.floor = Math.max(o.floorMin, v);
      else {
        var a = dt > 0 ? Math.min(1, dt / o.floorTauMs) : 0.01;
        this.floor = Math.max(o.floorMin, this.floor + (v - this.floor) * a);
      }
    }
    this._remember(t, v);
  };
  TransientDetector.prototype._remember = function (t, v) {
    this.recent.push([t, v]);
    var cut = t - this.o.riseWindowMs;
    while (this.recent.length && this.recent[0][0] < cut) this.recent.shift();
  };
  TransientDetector.prototype._held = function (t) {
    var m = 0, cut = t - (this.o.holdMs || 0);
    for (var i = this.recent.length - 1; i >= 0 && this.recent[i][0] >= cut; i--) {
      if (this.recent[i][1] > m) m = this.recent[i][1];
    }
    return m;
  };
  TransientDetector.prototype._recentAvg = function () {
    if (!this.recent.length) return 0;
    var s = 0;
    for (var i = 0; i < this.recent.length; i++) s += this.recent[i][1];
    return s / this.recent.length;
  };

  /* Split a PCM buffer into ~2.5 ms hops and feed each hop's peak. The buffer
     is not kept: only one number per hop survives this function. */
  function feedAudioFrame(detector, samples, tStartMs, sampleRate) {
    var hop = Math.max(16, Math.round(sampleRate * 0.0025));
    var msPerSample = 1000 / sampleRate;
    var maxPeak = 0;
    for (var i = 0; i < samples.length; i += hop) {
      var peak = 0, end = Math.min(samples.length, i + hop);
      for (var j = i; j < end; j++) {
        var s = samples[j] < 0 ? -samples[j] : samples[j];
        if (s > peak) peak = s;
      }
      if (peak > maxPeak) maxPeak = peak;
      detector.push(tStartMs + i * msPerSample, peak);
    }
    return maxPeak;
  }

  /* Motion: remove gravity with a one-pole high-pass, feed the magnitude. */
  function MotionTapDetector(opts, onOnset) {
    this.det = new TransientDetector(merge(MOTION_DETECTOR, opts), onOnset);
    this.g = null;
  }
  MotionTapDetector.prototype.push = function (t, x, y, z) {
    if (this.g == null) { this.g = [x, y, z]; return 0; }
    var k = 0.85;
    this.g[0] = k * this.g[0] + (1 - k) * x;
    this.g[1] = k * this.g[1] + (1 - k) * y;
    this.g[2] = k * this.g[2] + (1 - k) * z;
    var hx = x - this.g[0], hy = y - this.g[1], hz = z - this.g[2];
    var m = Math.sqrt(hx * hx + hy * hy + hz * hz);
    this.det.push(t, m);
    return m;
  };

  /* ---------- TapFusion ----------
     On the phone being tapped both sensors see the knock. When motion is live
     it is the authority (a sound from across the room didn't touch this
     phone); an audio onset within ±matchMs re-times it, because the other
     phone only hears audio and audio timing is sharper than a 60 Hz sensor.
     With only one sensor available, that sensor's onsets pass straight through. */
  function TapFusion(onTap, opts) {
    this.o = merge({ matchMs: 70, holdMs: 120 }, opts);
    this.onTap = onTap;
    this.motionLive = false;
    this.audioLive = false;
    this.pendingMotion = [];
    this.audio = [];
  }
  TapFusion.prototype.audioOnset = function (t) {
    if (!this.motionLive) { this.onTap(t, 'audio'); return; }
    this.audio.push(t);
    if (this.audio.length > 16) this.audio.shift();
  };
  TapFusion.prototype.motionOnset = function (t) {
    if (!this.audioLive) { this.onTap(t, 'motion'); return; }
    this.pendingMotion.push(t);
  };
  TapFusion.prototype.tick = function (now) {
    while (this.pendingMotion.length && now - this.pendingMotion[0] >= this.o.holdMs) {
      var mt = this.pendingMotion.shift(), best = null;
      for (var i = 0; i < this.audio.length; i++) {
        var d = Math.abs(this.audio[i] - mt);
        if (d <= this.o.matchMs && (best == null || d < Math.abs(best - mt))) best = this.audio[i];
      }
      this.onTap(best != null ? best : mt, best != null ? 'fused' : 'motion');
    }
  };

  /* ---------- TapPatternRecognizer ----------
     Onsets in, TapPatternDetected out. Deterministic: time only moves when
     addTap()/tick() are called, which is what makes it testable. */
  function TapPatternRecognizer(opts, onPattern) {
    this.o = merge(DEFAULTS, opts);
    this.onPattern = onPattern || function () {};
    this.burst = [];
    this.invalid = false;
    this.lastTap = -Infinity;
    this.rejected = 0;
  }
  TapPatternRecognizer.prototype.addTap = function (t) {
    this.tick(t);
    var o = this.o, gap = t - this.lastTap;
    if (!this.burst.length) {
      // must start out of quiet, or it's part of ongoing noise
      this.burst = [t];
      this.invalid = gap < o.preQuietMs;
    } else if (gap < o.minIntervalMs) {
      this.invalid = true;         // too fast
      this.burst.push(t);
    } else if (gap > o.maxIntervalMs) {
      // came after the burst could have finished but before we sealed it:
      // neither burst is trustworthy
      this.rejected++;
      this.burst = [t];
      this.invalid = true;
    } else {
      this.burst.push(t);
      if (this.burst.length > o.maxTaps) this.invalid = true;
    }
    this.lastTap = t;
  };
  TapPatternRecognizer.prototype.tick = function (now) {
    if (!this.burst.length || now - this.lastTap < this.o.settleMs) return null;
    var b = this.burst, ok = !this.invalid && b.length >= this.o.minTaps && b.length <= this.o.maxTaps;
    this.burst = [];
    this.invalid = false;
    if (!ok) { this.rejected++; return null; }
    var p = makePattern(b);
    this.onPattern(p);
    return p;
  };
  TapPatternRecognizer.prototype.reset = function () {
    this.burst = []; this.invalid = false; this.lastTap = -Infinity;
  };

  function makePattern(taps) {
    var intervals = [];
    for (var i = 1; i < taps.length; i++) intervals.push(Math.round(taps[i] - taps[i - 1]));
    return { count: taps.length, intervals: intervals, endAt: taps[taps.length - 1], taps: taps.slice() };
  }

  /* ---------- matching ---------- */
  function validPattern(p, opts) {
    var o = merge(DEFAULTS, opts);
    if (!p || typeof p.count !== 'number' || !p.intervals || p.intervals.length !== p.count - 1) return false;
    if (p.count < o.minTaps || p.count > o.maxTaps) return false;
    for (var i = 0; i < p.intervals.length; i++) {
      var v = p.intervals[i];
      if (typeof v !== 'number' || !isFinite(v) || v < o.minIntervalMs || v > o.maxIntervalMs) return false;
    }
    return true;
  }
  function matchPatterns(a, b, opts) {
    var o = merge(DEFAULTS, opts);
    if (!validPattern(a, o) || !validPattern(b, o)) return { ok: false, reason: 'invalid' };
    if (a.count !== b.count) return { ok: false, reason: 'count' };
    var worst = 0;
    for (var i = 0; i < a.intervals.length; i++) {
      var ia = a.intervals[i], ib = b.intervals[i], err = Math.abs(ia - ib);
      var tol = Math.max(o.matchAbsTolMs, o.matchRelTol * Math.max(ia, ib));
      if (err > tol) return { ok: false, reason: 'interval', errMs: err };
      if (err > worst) worst = err;
    }
    return { ok: true, errMs: worst };
  }
  function canonPattern(p) {
    return p.count + ':' + p.intervals.map(function (v) { return Math.round(v); }).join(',');
  }
  function wirePattern(p) {
    return { count: p.count, intervals: p.intervals.map(function (v) { return Math.round(v); }) };
  }

  /* ---------- crypto helpers (WebCrypto; Node 20+ has it globally) ---------- */
  function getCrypto() {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) return globalThis.crypto;
    return null;
  }
  function toHex(buf) {
    var b = new Uint8Array(buf), s = '';
    for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return s;
  }
  function randomHex(bytes) {
    var c = getCrypto();
    if (!c) throw new Error('secure random unavailable');
    var a = new Uint8Array(bytes);
    c.getRandomValues(a);
    return toHex(a);
  }
  function sha256Hex(str) {
    var c = getCrypto();
    if (!c) return Promise.reject(new Error('WebCrypto unavailable'));
    return c.subtle.digest('SHA-256', new TextEncoder().encode(str)).then(toHex);
  }
  function commitment(sa, sb, pattern) {
    return sha256Hex('gf-tap-v1|' + sa + '|' + sb + '|' + canonPattern(pattern));
  }
  var HEX32 = /^[0-9a-f]{32}$/;

  /* ---------- TapResponder (receiver, "B") ----------
     Answers the two handshake requests relayed from the native receive server:
       POST /api/tap/hello   {v, sa}                 -> {state, sb, h, n, name, did}
       POST /api/tap/confirm {v, sa, sb, pattern, age} -> {ok, pattern, age, token}
     `h` commits to what we heard before the sender tells us what it tapped, so
     a device that heard nothing can't just echo the sender's pattern back. */
  function TapResponder(deps) {
    this.d = deps;
    this.o = merge(DEFAULTS, deps.opts);
    this.now = deps.now || function () { return Date.now(); };
    this.session = null;
  }
  TapResponder.prototype.setPattern = function (pattern) {
    // A newer pattern replaces an unused older one (e.g. a false start).
    if (this.session && this.session.used) return;
    this.session = { sb: randomHex(16), pattern: pattern, hellos: {}, helloCount: 0, failures: 0, used: false };
  };
  TapResponder.prototype.clear = function () { this.session = null; };
  TapResponder.prototype._live = function () {
    var s = this.session;
    if (!s || s.used) return null;
    if (this.now() - s.pattern.endAt > this.o.sessionTtlMs) { this.session = null; return null; }
    return s;
  };
  TapResponder.prototype.handle = function (path, body) {
    var self = this;
    var req = body;
    if (typeof req === 'string') { try { req = JSON.parse(req); } catch (e) { req = null; } }
    if (!req || req.v !== 1 || typeof req.sa !== 'string' || !HEX32.test(req.sa)) {
      return Promise.resolve({ status: 400, body: { ok: false, reason: 'bad-request' } });
    }
    var s = this._live();
    if (path === '/api/tap/hello') {
      if (!s) return Promise.resolve({ status: 200, body: { state: 'waiting' } });
      if (!s.hellos[req.sa]) {
        if (s.helloCount >= 8) return Promise.resolve({ status: 429, body: { state: 'busy' } });
        s.hellos[req.sa] = true;
        s.helloCount++;
      }
      return commitment(req.sa, s.sb, s.pattern).then(function (h) {
        return { status: 200, body: {
          state: 'ready', sb: s.sb, h: h, n: s.pattern.count,
          name: self.d.deviceName || '', did: self.d.deviceId || '',
        } };
      });
    }
    if (path === '/api/tap/confirm') {
      if (!s) return Promise.resolve({ status: 410, body: { ok: false, reason: 'expired' } });
      if (req.sb !== s.sb || !s.hellos[req.sa]) return Promise.resolve({ status: 403, body: { ok: false, reason: 'session' } });
      var fail = function (reason) {
        s.failures++;
        if (s.failures >= self.o.maxConfirmFailures) self.session = null;   // no guessing loop
        if (self.d.onEvent) self.d.onEvent({ type: 'confirm-rejected', reason: reason });
        return { status: 403, body: { ok: false, reason: reason } };
      };
      var ageB = this.now() - s.pattern.endAt;
      if (typeof req.age !== 'number' || Math.abs(req.age - ageB) > this.o.ageTolMs) return Promise.resolve(fail('age'));
      var m = matchPatterns(req.pattern, s.pattern, this.o);
      if (!m.ok) return Promise.resolve(fail('pattern'));
      s.used = true;
      var token = randomHex(16);
      return Promise.resolve(this.d.issueUploadToken ? this.d.issueUploadToken(token, this.o.uploadTokenTtlMs) : null)
        .then(function () {
          if (self.d.onEvent) self.d.onEvent({ type: 'paired', errMs: m.errMs });
          return { status: 200, body: {
            ok: true, pattern: wirePattern(s.pattern), age: Math.round(self.now() - s.pattern.endAt),
            token: token, name: self.d.deviceName || '', did: self.d.deviceId || '',
          } };
        }, function () {
          s.used = false;
          return { status: 500, body: { ok: false, reason: 'token' } };
        });
    }
    return Promise.resolve({ status: 404, body: { ok: false, reason: 'unknown' } });
  };

  /* ---------- TapInitiator (sender, "A") ----------
     deps.discovery.list() -> [{id, name, base, deviceId}]   (base = http://ip:port)
     deps.transport(url, jsonBody) -> Promise<{status, body}> */
  function TapInitiator(deps) {
    this.d = deps;
    this.o = merge(DEFAULTS, deps.opts);
    this.now = deps.now || function () { return Date.now(); };
    this.setTimeout = deps.setTimeout || T_SET;
    this.clearTimeout = deps.clearTimeout || T_CLEAR;
  }
  TapInitiator.prototype.run = function (patternA, onStatus) {
    var self = this, o = this.o, sa = randomHex(16);
    var state = {}, matches = [], finished = false, timer = null, firstMatchAt = null;
    var started = this.now();
    onStatus = onStatus || function () {};
    var handle = { cancel: function () { finish({ status: 'cancelled' }); } };
    var resolveFn;
    handle.promise = new Promise(function (r) { resolveFn = r; });

    function finish(res) {
      if (finished) return;
      finished = true;
      if (timer) self.clearTimeout(timer);
      resolveFn(res);
    }
    function post(c, path, body) {
      return Promise.resolve(self.d.transport(c.base + path, body)).then(function (r) {
        var b = r && r.body;
        if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
        return { status: r ? r.status : 0, body: b || {} };
      });
    }
    function attempt(c) {
      var st = state[c.id] || (state[c.id] = { tries: 0, busy: false, done: false, nextAt: 0 });
      if (st.busy || st.done || self.now() < st.nextAt) return;
      st.busy = true; st.tries++;
      onStatus({ type: 'hello', device: c });
      post(c, '/api/tap/hello', { v: 1, sa: sa }).then(function (r) {
        if (finished) return;
        var b = r.body;
        if (r.status !== 200 || b.state !== 'ready') {
          // not tapped yet on that side (or not listening): try again shortly
          st.busy = false; st.nextAt = self.now() + 600;
          if (st.tries > 20) st.done = true;
          return;
        }
        if (b.n !== patternA.count || typeof b.sb !== 'string' || !HEX32.test(b.sb) || typeof b.h !== 'string') {
          st.busy = false; st.done = true;
          onStatus({ type: 'mismatch', device: c, reason: 'count' });
          return;
        }
        onStatus({ type: 'confirm', device: c });
        return post(c, '/api/tap/confirm', {
          v: 1, sa: sa, sb: b.sb, pattern: wirePattern(patternA), age: Math.round(self.now() - patternA.endAt),
        }).then(function (r2) {
          st.busy = false; st.done = true;
          if (finished) return;
          var cb = r2.body;
          if (r2.status !== 200 || !cb.ok || !cb.token || !/^[0-9a-f]{32}$/.test(cb.token)) {
            onStatus({ type: 'mismatch', device: c, reason: cb.reason || ('http ' + r2.status) });
            return;
          }
          return commitment(sa, b.sb, cb.pattern).then(function (h) {
            if (h !== b.h) { onStatus({ type: 'mismatch', device: c, reason: 'commitment' }); return; }
            var m = matchPatterns(patternA, cb.pattern, o);
            if (!m.ok) { onStatus({ type: 'mismatch', device: c, reason: m.reason }); return; }
            var ageA = self.now() - patternA.endAt;
            if (typeof cb.age !== 'number' || Math.abs(ageA - cb.age) > o.ageTolMs) {
              onStatus({ type: 'mismatch', device: c, reason: 'age' }); return;
            }
            var dev = { id: c.id, name: cb.name || c.name, base: c.base, deviceId: cb.did || c.deviceId || '',
              ip: c.ip || '', uploadUrl: c.base + '/upload?t=' + cb.token, errMs: m.errMs };
            matches.push(dev);
            if (firstMatchAt == null) firstMatchAt = self.now();
            onStatus({ type: 'matched', device: dev });
          });
        });
      }).catch(function (e) {
        st.busy = false; st.nextAt = self.now() + 800;
        if (st.tries > 6) st.done = true;
        onStatus({ type: 'error', device: c, error: String(e && e.message || e) });
      });
    }
    function loop() {
      if (finished) return;
      var now = self.now();
      if (firstMatchAt != null && now - firstMatchAt >= o.ambiguityWindowMs) {
        finish(matches.length === 1 ? { status: 'matched', device: matches[0] } : { status: 'ambiguous', devices: matches.slice() });
        return;
      }
      if (now - started >= o.pairTimeoutMs) {
        finish(matches.length ? (matches.length === 1 ? { status: 'matched', device: matches[0] } : { status: 'ambiguous', devices: matches.slice() }) : { status: 'timeout' });
        return;
      }
      var list = [];
      try { list = self.d.discovery.list() || []; } catch (e) {}
      onStatus({ type: 'candidates', count: list.length });
      for (var i = 0; i < list.length; i++) if (list[i] && list[i].base) attempt(list[i]);
      timer = self.setTimeout(loop, 200);
    }
    loop();
    return handle;
  };

  /* ---------- TapPairingService ----------
     Owns one attempt from "button pressed" to connected / failed.
     deps.sensors.start({onAudioFrame, onMotion, onLevel}) -> Promise<{audio, motion, stop()}>
     role 'initiator' needs deps.discovery + deps.transport;
     role 'responder' needs deps.responder (a TapResponder) wired to the relay.
     Events (deps.onEvent): state {state, ...}, onset, tap, pattern, level, handshake */
  function TapPairingService(deps) {
    this.d = deps;
    this.o = merge(DEFAULTS, deps.opts);
    this.now = deps.now || function () { return Date.now(); };
    this.setTimeout = deps.setTimeout || T_SET;
    this.clearTimeout = deps.clearTimeout || T_CLEAR;
    this.setInterval = deps.setInterval || I_SET;
    this.clearInterval = deps.clearInterval || I_CLEAR;
    this.state = 'idle';
  }
  TapPairingService.prototype._emit = function (ev) { if (this.d.onEvent) this.d.onEvent(ev); };
  TapPairingService.prototype._set = function (state, extra) {
    this.state = state;
    var ev = { type: 'state', state: state };
    if (extra) for (var k in extra) ev[k] = extra[k];
    this._emit(ev);
  };
  TapPairingService.prototype.start = function (role) {
    var self = this, o = this.o;
    this.cancel(true);
    this.role = role;
    this.gen = (this.gen || 0) + 1;
    var gen = this.gen;
    this._set('starting', { role: role });

    var recognizer = new TapPatternRecognizer(o, function (p) { onPattern(p); });
    var fusion = new TapFusion(function (t, src) {
      self._emit({ type: 'tap', t: t, source: src });
      recognizer.addTap(t);
    });
    var audioDet = new TransientDetector(AUDIO_DETECTOR, function (on) {
      self._emit({ type: 'onset', t: on.t, source: 'audio', strength: on.strength, floor: on.floor });
      fusion.audioOnset(on.t);
    });
    var motionDet = new MotionTapDetector(null, function (on) {
      self._emit({ type: 'onset', t: on.t, source: 'motion', strength: on.strength });
      fusion.motionOnset(on.t);
    });
    this._recognizer = recognizer;

    function onPattern(p) {
      if (gen !== self.gen) return;
      self._emit({ type: 'pattern', pattern: p });
      if (role === 'responder') {
        self.d.responder.setPattern(p);
        self._set('detected', { pattern: p });
        // keep listening: a later, better pattern replaces a false start
        self._armListenTimeout(o.sessionTtlMs, 'waiting-peer');
      } else {
        self._stopSensors();
        self._set('detected', { pattern: p });
        self._pair(p, gen);
      }
    }

    return Promise.resolve(this.d.sensors.start({
      // Initiator: the phone is being tapped, so motion is useful. Responder:
      // it is only listening; its own motion would be someone picking it up.
      wantMotion: role === 'initiator',
      onAudioFrame: function (samples, tStart, rate) {
        var peak = feedAudioFrame(audioDet, samples, tStart, rate);
        self._emit({ type: 'level', level: peak, floor: audioDet.floor, threshold: audioDet.threshold() });
      },
      onMotion: function (t, x, y, z) { motionDet.push(t, x, y, z); },
    })).then(function (h) {
      if (gen !== self.gen) { if (h && h.stop) h.stop(); return; }
      self._sensorHandle = h;
      fusion.audioLive = !!h.audio;
      fusion.motionLive = !!h.motion;
      if (!h.audio && !h.motion) { self._fail('no-sensor'); return; }
      self._tick = self.setInterval(function () {
        var n = self.now();
        fusion.tick(n);
        recognizer.tick(n);
      }, 50);
      self._set('listening', { audio: !!h.audio, motion: !!h.motion });
      self._armListenTimeout(o.listenTimeoutMs, 'no-taps');
    }, function (err) {
      if (gen !== self.gen) return;
      self._fail(err && err.name === 'NotAllowedError' ? 'permission' : 'no-sensor', err);
    }).catch(function (err) {
      if (gen === self.gen) self._fail('error', err);
    });
  };
  TapPairingService.prototype._armListenTimeout = function (ms, reason) {
    var self = this, gen = this.gen;
    if (this._timeout) this.clearTimeout(this._timeout);
    this._timeout = this.setTimeout(function () {
      if (gen !== self.gen) return;
      if (self.role === 'responder' && self.state === 'connected') return;
      self._stopSensors();
      if (self.d.responder) self.d.responder.clear();
      self._set('timeout', { reason: reason });
    }, ms);
  };
  TapPairingService.prototype._pair = function (pattern, gen) {
    var self = this;
    if (this._timeout) this.clearTimeout(this._timeout);
    this._set('discovering');
    var init = new TapInitiator({
      discovery: this.d.discovery, transport: this.d.transport, opts: this.o, now: this.now,
      setTimeout: this.setTimeout, clearTimeout: this.clearTimeout,
    });
    var run = init.run(pattern, function (ev) {
      if (gen !== self.gen) return;
      self._emit({ type: 'handshake', ev: ev });
      if (ev.type === 'confirm' && self.state === 'discovering') self._set('handshaking', { device: ev.device });
    });
    this._run = run;
    run.promise.then(function (res) {
      if (gen !== self.gen) return;
      self._run = null;
      if (res.status === 'matched') self._set('connected', { device: res.device });
      else if (res.status === 'ambiguous') self._set('choose', { devices: res.devices });
      else if (res.status === 'timeout') self._set('timeout', { reason: 'no-device' });
    });
  };
  /** Receiver: the responder reported a completed handshake. */
  TapPairingService.prototype.markPaired = function (info) {
    if (this.role !== 'responder') return;
    if (this._timeout) this.clearTimeout(this._timeout);
    this._stopSensors();
    this._set('connected', info || {});
  };
  TapPairingService.prototype._fail = function (reason, err) {
    this._stopSensors();
    this._set('failed', { reason: reason, error: err ? String(err.message || err) : '' });
  };
  TapPairingService.prototype._stopSensors = function () {
    if (this._tick) { this.clearInterval(this._tick); this._tick = null; }
    if (this._sensorHandle && this._sensorHandle.stop) { try { this._sensorHandle.stop(); } catch (e) {} }
    this._sensorHandle = null;
  };
  TapPairingService.prototype.cancel = function (silent) {
    this.gen = (this.gen || 0) + 1;
    this._stopSensors();
    if (this._timeout) { this.clearTimeout(this._timeout); this._timeout = null; }
    if (this._run) { this._run.cancel(); this._run = null; }
    if (this.d.responder) this.d.responder.clear();
    if (!silent && this.state !== 'idle') this._set('cancelled');
    this.state = 'idle';
  };

  return {
    DEFAULTS: DEFAULTS,
    AUDIO_DETECTOR: AUDIO_DETECTOR,
    MOTION_DETECTOR: MOTION_DETECTOR,
    TransientDetector: TransientDetector,
    MotionTapDetector: MotionTapDetector,
    feedAudioFrame: feedAudioFrame,
    TapFusion: TapFusion,
    TapPatternRecognizer: TapPatternRecognizer,
    makePattern: makePattern,
    validPattern: validPattern,
    matchPatterns: matchPatterns,
    canonPattern: canonPattern,
    commitment: commitment,
    randomHex: randomHex,
    sha256Hex: sha256Hex,
    TapResponder: TapResponder,
    TapInitiator: TapInitiator,
    TapPairingService: TapPairingService,
  };
});
