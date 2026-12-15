/*
 * goodfile-to-goodfile sending: nothing may be accepted without the user saying yes, and the
 * sender must deliver the files that were picked. Runs www/nearby-offer.js with a stubbed app.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const els = {}, listeners = {}, calls = [];
const el = id => els[id] || (els[id] = {
  id, style: {}, textContent: '', on: {}, classes: new Set(),
  classList: { toggle(c, v) { v ? els[id].classes.add(c) : els[id].classes.delete(c); } },
  addEventListener(t, f) { this.on[t] = f; }, parentNode: { style: {} },
});
let sheetBuilt = false, reply;
global.window = global;
global.localStorage = { getItem: () => null, setItem() {} };
global.document = {
  hidden: false, readyState: 'complete', head: { appendChild() {} },
  body: { appendChild() { sheetBuilt = true; } }, addEventListener() {},
  getElementById: id => (id === 'of-sheet' && !sheetBuilt ? null : el(id)),
  createElement: () => ({ style: {} }),
};
Object.defineProperty(global, 'navigator', { value: {}, configurable: true });
global.nsdRegister = (...a) => calls.push(['register', ...a]);
global.nsdUnregister = () => {};
global.playReceiveBell = () => calls.push(['bell']);
global.recvOpenFile = (p, n) => calls.push(['open', p, n]);
global.Capacitor = { getPlatform: () => 'android', Plugins: {
  Nsd: {},
  CapacitorHttp: { request: async r => { calls.push(['http', r]); return reply; } },
  FileServer: {
    addListener: (n, f) => { listeners[n] = f; },
    setOffers: async o => { calls.push(['offers', o.enabled]); },
    startReceiveServer: async () => ({ token: 'SECRET' }),
    answerOffer: async o => { calls.push(['answer', o.id, o.accept]); },
  } } };
const last = k => calls.filter(c => c[0] === k).pop();
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  new Function(read('www/nearby-offer.js'))();
  await wait(700);
  assert.deepEqual(last('register'), ['register', 8081, '', '', 'ready']);
  assert.ok(!JSON.stringify(calls).includes('SECRET'), 'the announcement must not carry the token');

  const offer = (id, count) => listeners.sendOffer({ id, count, device: '<b>X</b>', name: 'a.pdf', size: 5 });
  offer('1', 2);
  assert.ok(els['of-sheet'].classes.has('on'));
  assert.ok(!last('answer'), 'never answers by itself');
  listeners.fileReceived({ offer: '1', fileName: 'early', path: '/e' });
  els['of-yes'].on.click();
  assert.deepEqual(last('answer'), ['answer', '1', true]);
  offer('2', 1);
  assert.deepEqual(last('answer'), ['answer', '2', false], 'busy receiving: the next one is refused');
  listeners.fileReceived({ offer: '1', fileName: 'a.pdf', path: '/a' });
  assert.ok(!last('bell'), 'rings once, at the end');
  els['of-no'].on.click();
  assert.ok(!els['of-sheet'].classes.has('on'), 'can be hidden while receiving');
  listeners.fileReceived({ offer: '1', fileName: 'b.pdf', path: '/b' });
  assert.ok(last('bell') && els['of-sheet'].classes.has('on'), 'comes back when finished');

  offer('3', 1); els['of-yes'].on.click();
  listeners.fileReceived({ offer: '3', fileName: 'c.pdf', path: '/c' });
  els['of-yes'].on.click();
  assert.deepEqual(last('open'), ['open', '/c', 'c.pdf']);
  offer('4', 1); els['of-no'].on.click();
  assert.deepEqual(last('answer'), ['answer', '4', false]);

  const dev = { url: 'http://10.0.0.2:8081' }, files = [{ name: 'a', size: 1 }, { name: 'b', size: 2 }];
  reply = { status: 200, data: { accept: true, token: 'T' } };
  assert.equal(await gfAskToSend(dev, files), 'http://10.0.0.2:8081/upload?t=T');
  assert.equal(last('http')[1].data.count, 2);
  for (const [r, why] of [[{ status: 200, data: { accept: false } }, 'declined'], [{ status: 404 }, 'off'], [{ status: 429 }, 'busy']]) {
    reply = r;
    await assert.rejects(gfAskToSend(dev, files), e => e.offer === why);
  }

  const java = read('android/app/src/main/java/com/goodfile/app/FileServerPlugin.java');
  assert.match(java, /!req\.fromApp/, 'web pages must not be able to raise the question');
  assert.ok(!/Allow-Headers[^"]*X-Goodfile/i.test(java), 'and the header must not be allowed cross-origin');
  assert.match(read('www/goodfile-instant-qr-patch.js'), /_gfSendList = files/);
  assert.equal((java.match(/= openPort\(port\)/g) || []).length, 3, 'every server moves to a free port when its own is taken');
  // A reopened screen gets a new plugin in the same process: it must be able to take over
  // the ports, and a port that cannot be opened must be reported, not waited on forever.
  assert.match(java, /static volatile ServerSocket sendServer/);
  assert.match(java, /static volatile ServerSocket receiveServer/);
  assert.match(java, /void handleOnDestroy\(\)[\s\S]{0,200}ownReceiveServer\.close\(\)/);
  assert.ok(!/if \((send|receive)Running\)/.test(java), 'a failed start must always reject');
  console.log('PASS  goodfile-to-goodfile: asks first, refuses when busy, sends every picked file');
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
