/*
 * The app promises to work with no internet, so every script it loads must ship
 * inside it. A CDN URL works on the developer's desk and fails on a plane.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const WWW = path.join(__dirname, '..', 'www');
const html = fs.readFileSync(path.join(WWW, 'index.html'), 'utf8');
// supabase-share.js is parked: it isn't loaded, and cloud share needs internet anyway.
const local = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)].map(m => m[1]);
const sources = { 'index.html': html };
for (const f of local.filter(f => !/^https?:/.test(f))) sources[f] = fs.readFileSync(path.join(WWW, f), 'utf8');

const loaded = new Set(local);
for (const [name, src] of Object.entries(sources)) {
  for (const m of src.matchAll(/\.src\s*=\s*(['"])([^'"]+\.js)\1/g)) {
    assert.ok(!/^(https?:)?\/\//.test(m[2]), `${name} loads ${m[2]} from the internet`);
    loaded.add(m[2]);
  }
}
for (const f of loaded) assert.ok(fs.existsSync(path.join(WWW, f)), `${f} must be bundled in www/`);
for (const f of ['qrcode.min.js', 'jszip.min.js', 'jsQR.js']) assert.ok(loaded.has(f), `${f} must be loaded by the app`);

// The bundled copies define the globals the app calls.
const ctx = vm.createContext({ setTimeout, clearTimeout });
vm.runInContext('var window=this,self=this;', ctx);
for (const f of ['jszip.min.js', 'jsQR.js']) vm.runInContext(fs.readFileSync(path.join(WWW, f), 'utf8'), ctx);
assert.equal(vm.runInContext('typeof window.JSZip', ctx), 'function');
assert.equal(vm.runInContext('typeof window.jsQR', ctx), 'function');
console.log('PASS  every library is bundled; nothing is loaded from a CDN');
