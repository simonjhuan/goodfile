/*
 * Received files must be openable whatever their type: checks the app wiring, and runs the
 * desktop receiver (Electron stubbed) to check what it opens and what it refuses to run.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const Module = require('module');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const html = read('www/index.html');
const java = 'android/app/src/main/java/com/goodfile/app/';
assert.match(read(java + 'MainActivity.java'), /registerPlugin\(OpenFilePlugin\.class\)/);
assert.match(read(java + 'OpenFilePlugin.java'), /name = "OpenFile"/);
assert.match(html, /P\.OpenFile\.open\(/);
for (const id of ['btn-dl-open', 'pr4-open-btn']) {
  assert.ok(html.includes(`id="${id}"`) && html.includes(`on('${id}'`), `${id} must exist and be wired`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-open-'));
const handlers = {}, opened = [], shown = [], received = [];
const electron = {
  app: { whenReady: () => new Promise(() => {}), on() {}, getPath: () => tmp },
  BrowserWindow: function () {},
  shell: { openPath: async p => { opened.push(p); return ''; }, showItemInFolder: p => shown.push(p) },
  ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
};
const load = Module._load;
Module._load = (id, ...rest) => (id === 'electron' ? electron : load(id, ...rest));
require(path.join(root, 'desktop', 'main.js'));
Module._load = load;

const upload = (token, name) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: 8081, method: 'POST', agent: false,
    path: `/upload?t=${token}&name=${encodeURIComponent(name)}` }, res => { res.resume(); res.on('end', resolve); });
  req.on('error', reject); req.end('x');
});

(async () => {
  const { token } = await handlers['start-receive-server']();
  const open = p => handlers['open-received-file'](null, p);
  try {
    const dir = path.join(tmp, 'GoodFile');
    for (const name of ['รายงาน #1.docx', 'virus.exe', 'run.BAT', 'noext']) {
      const before = new Set(fs.existsSync(dir) ? fs.readdirSync(dir) : []);
      await upload(token, name);
      received.push(path.join(dir, fs.readdirSync(dir).find(f => !before.has(f))));
    }
    assert.deepEqual(await open(received[0]), { how: 'app' });
    for (const p of received.slice(1)) assert.deepEqual(await open(p), { how: 'folder' });
    assert.deepEqual(opened, [received[0]], 'programs are never launched');
    assert.deepEqual(shown, received.slice(1));
    await assert.rejects(open(path.join(tmp, 'other.txt')), /Unknown file/);
    fs.unlinkSync(received[0]);
    await assert.rejects(open(received[0]), /not found/);
  } finally {
    handlers['stop-receive-server']();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('PASS  received files open by type; programs are only shown in their folder');
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
