/*
 * Runs the real desktop send server (Electron stubbed) and checks that nobody
 * on the Wi-Fi can reach the file, or a link to it, without the token.
 */
'use strict';
const assert = require('assert');
const http = require('http');
const Module = require('module');
const path = require('path');

const handlers = {};
const electron = {
  app: { whenReady: () => new Promise(() => {}), on() {}, getPath: () => '' },
  BrowserWindow: function () {}, shell: {},
  ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
};
const load = Module._load;
Module._load = (id, ...rest) => (id === 'electron' ? electron : load(id, ...rest));
require(path.join(__dirname, '..', 'desktop', 'main.js'));
Module._load = load;

const get = (port, p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, agent: false }, res => {
    let body = ''; res.on('data', c => body += c); res.on('end', () => resolve({ status: res.statusCode, body }));
  }).on('error', reject);
});

(async () => {
  const { url } = await handlers['serve-buffer'](null, '<img src=x>.txt', 'text/plain', Buffer.from('secret'));
  const { port, searchParams } = new URL(url);
  const token = searchParams.get('t');
  try {
    for (const p of ['/', '/index.html', '/?t=wrong', '/download', '/download?t=wrong', '/api/download', '/api/ping']) {
      const res = await get(port, p);
      assert.ok(!res.body.includes(token), `${p} must not reveal the token`);
      assert.ok(!res.body.includes('secret'), `${p} must not serve the file`);
      if (p !== '/api/ping') assert.equal(res.status, 403, `${p} must be refused`);
    }
    const page = await get(port, `/?t=${token}`);
    assert.equal(page.status, 200);
    assert.ok(page.body.includes(`/download?t=${token}`), 'the page still works with the token');
    assert.ok(!page.body.includes('<img src=x>'), 'file names are escaped');
    const file = await get(port, `/download?t=${token}`);
    assert.equal(file.status, 200);
    assert.equal(file.body, 'secret');
  } finally {
    handlers['stop-server']();
  }
  console.log('PASS  desktop server reveals nothing without the token');
})().catch(e => { console.error('FAIL:', e.message); handlers['stop-server'](); process.exit(1); });
