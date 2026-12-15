'use strict';
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '../www/index.html'), 'utf8');
const code = html.slice(html.indexOf('  function configureHotspotUI()'), html.indexOf('  function hsOnActive('));
for (const ios of [true, false]) {
  const elements = {};
  const el = id => elements[id] || (elements[id] = {style:{},textContent:''});
  let starts = 0;
  const context = { _isIOS:ios, $:el, window:{Capacitor:{Plugins:{Hotspot:{
    start(){starts++; return Promise.resolve({});}, addListener(){}
  }}}}, toast(){}, hsOnActive(){}, hsOnStopped(){} };
  vm.createContext(context);
  vm.runInContext(code, context);
  context.configureHotspotUI();
  context.hsStart();
  if (ios) {
    assert.equal(starts, 0, 'iOS must not invoke the native Hotspot plugin');
    assert.equal(el('btn-hs-start').style.display, 'none');
    assert.equal(el('btn-hs-stop').style.display, 'none');
    assert.equal(el('hs-manual').style.display, '');
    assert.equal(el('hs-status-txt').textContent, 'Set up in Settings');
  } else {
    assert.equal(starts, 1, 'Android must retain native Hotspot startup');
    assert.equal(el('btn-hs-start').disabled, true);
  }
}
for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
  if (match[1].trim()) new vm.Script(match[1]);
}

// The stub above can't notice a missing native half -- the button once shipped
// with no plugin behind it. Check the real one exists, is registered and allowed.
const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const javaDir = 'android/app/src/main/java/com/goodfile/app/';
const native = read(javaDir + 'HotspotPlugin.java');
assert.ok(/name = "Hotspot"/.test(native), 'native plugin must be named Hotspot, as the web app expects');
for (const method of ['start', 'stop']) {
  assert.ok(new RegExp(`@PluginMethod\\s+public void ${method}\\(PluginCall call\\)`).test(native), `Hotspot.${method} must be exposed`);
}
assert.ok(read(javaDir + 'MainActivity.java').includes('registerPlugin(HotspotPlugin.class)'), 'HotspotPlugin must be registered');
assert.ok(read(javaDir + 'FileServerPlugin.java').includes('HotspotPlugin.getActiveIp()'), 'links must use the hotspot address while it is on');
const manifest = read('android/app/src/main/AndroidManifest.xml');
for (const permission of ['CHANGE_WIFI_STATE', 'NEARBY_WIFI_DEVICES', 'ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION']) {
  assert.ok(manifest.includes(`android.permission.${permission}"`), `manifest must declare ${permission}`);
}
console.log('PASS Hotspot platform behavior and inline JavaScript syntax');
