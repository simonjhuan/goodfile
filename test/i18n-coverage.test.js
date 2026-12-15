/*
 * i18n.js translates by substituting known Thai phrases anywhere inside a
 * string. When a phrase is only partially covered you don't get Thai and you
 * don't get English — you get "เซิร์ฟเวอร์Ready · รอเครื่องอื่นScan", which is
 * worse than leaving it untranslated.
 *
 * Every user-facing string on the connection path is checked here: after
 * translation nothing Thai may remain. These are the strings a confused user
 * reads when a transfer isn't working, so they have to land.
 *
 * Run: npm test
 */

'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const THAI = /[฀-๿]/;

// stub the browser surface i18n.js expects
const els = {};
global.window = global;
Object.defineProperty(global, 'navigator', {
  value: { language: 'en-US', languages: ['en-US'] },
  configurable: true, writable: true,
});
global.localStorage = { _d: {}, getItem(k) { return this._d[k] ?? null; }, setItem(k, v) { this._d[k] = v; } };
function stubEl() {
  return {
    style: {}, dataset: {}, textContent: '', innerHTML: '', className: '',
    classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
    appendChild() {}, addEventListener() {}, setAttribute() {},
    firstChild: null, nextSibling: null, tagName: 'DIV', nodeType: 1,
  };
}
global.document = {
  getElementById: (id) => (els[id] || (els[id] = stubEl())),
  createElement: stubEl,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  documentElement: stubEl(),
  body: Object.assign(stubEl(), { firstChild: null }),
  head: stubEl(),
};
global.MutationObserver = function () { return { observe() {}, disconnect() {} }; };

new Function(fs.readFileSync(path.join(__dirname, '..', 'www', 'i18n.js'), 'utf8'))();

const GF = global.GF_I18N;
assert.ok(GF && typeof GF.tr === 'function', 'i18n.js did not expose GF_I18N.tr');
GF.lang = 'en';

/* The connection-status path — what a user sees when a transfer is failing and
   they are deciding whether to delete the app. */
const MUST_TRANSLATE = [
  'กำลังตรวจสอบการเชื่อมต่อ…',
  'เซิร์ฟเวอร์พร้อม · รอเครื่องอื่นสแกน',
  '📱 อีกเครื่องเชื่อมต่อแล้ว ✓',
  'เชื่อมถึงกันได้จริง กำลังรับไฟล์',
  'ยังไม่มีเครื่องไหนเชื่อมต่อ',
  'อีกเครื่องอาจอยู่คนละ WiFi หรือ WiFi นี้บล็อกการเชื่อมต่อ',
  '⚠️ ยังไม่มีเครื่องไหนเชื่อมต่อเข้ามา',
  'ถ้าอีกเครื่องสแกนแล้วหน้าเว็บค้าง แปลว่าสองเครื่องยังคุยกันไม่ได้',
  '1. เช็คว่าทั้งสองเครื่องต่อ WiFi ชื่อเดียวกัน (2.4G กับ 5G ถือว่าคนละวง)',
  '2. ปิดเน็ตมือถือของเครื่องที่ส่ง แล้วกดทดสอบใหม่',
  '3. WiFi โรงแรม ร้านกาแฟ ออฟฟิศ มักบล็อกไม่ให้เครื่องคุยกัน',
  '4. เปิด Hotspot จากเครื่องส่ง แล้วให้อีกเครื่องมาต่อ วิธีนี้ได้ผลเสมอ',
  'ต่ออยู่กับเน็ตมือถือ ไม่ใช่ WiFi',
  'มีคนสแกน QR เก่า',
  'QR ที่เขาสแกนเป็นของรายการก่อนหน้า — ให้เลือกไฟล์ใหม่แล้วให้สแกน QR อันล่าสุด',
  '⚠️ QR ที่สแกนเป็นอันเก่า — ให้สแกนอันใหม่',
  '📡 เครือข่ายเปลี่ยน — อัปเดต QR แล้ว',
  '📋 รายงานปัญหา',
  'คัดลอกรายงานแล้ว — วางในแชตส่งมาได้เลย',
  // HotspotPlugin.java errors, shown in a toast
  '❌ Android รุ่นนี้เปิด Hotspot จากในแอปไม่ได้ — เปิดจากการตั้งค่าเครื่องแทน',
  '❌ ต้องอนุญาตสิทธิ์อุปกรณ์ใกล้เคียงก่อน จึงจะเปิด Hotspot ได้',
  '❌ ต้องอนุญาตสิทธิ์ตำแหน่งที่แน่นอนก่อน จึงจะเปิด Hotspot ได้',
  '❌ กำลังเปิด Hotspot อยู่',
  '❌ เปิดตำแหน่ง (GPS) ของเครื่องก่อน แล้วลองใหม่',
  '❌ ปิด Hotspot หรือการแชร์เน็ตของเครื่องก่อน แล้วลองใหม่',
  '❌ เครื่องนี้ไม่อนุญาตให้เปิด Hotspot',
  // goodfile to goodfile
  'ต้องการส่งไฟล์ให้คุณ',
  'ไม่รับไฟล์นี้',
  'รับไฟล์สำเร็จ ✓',
  'กำลังรับไฟล์…',
  'รับไฟล์ไม่สำเร็จ',
  'การเชื่อมต่อหลุดระหว่างทาง ให้อีกเครื่องส่งใหม่',
  'ดูไฟล์ที่รับมา',
  '❌ อีกเครื่องยกเลิกการส่งแล้ว',
  'เปิด goodfile บนมือถืออีกเครื่องใน Wi-Fi เดียวกัน แล้วแตะชื่อเครื่องที่ขึ้นตรงนี้',
  'ให้เครื่องใกล้เคียงเห็น',
  'ส่งหากันได้เมื่อเปิดแอปไว้ · ถามก่อนรับทุกครั้ง',
  'อีกเครื่องไม่ได้กดรับไฟล์',
  'แตะชื่อเครื่องเพื่อส่งใหม่ได้',
  'อีกเครื่องกำลังรับไฟล์อยู่',
  'รอสักครู่แล้วลองใหม่',
  'อีกเครื่องไม่ได้เปิดแอปอยู่',
  'เปิด goodfile ที่อีกเครื่อง แล้วลองใหม่',
  'V2026 ต้องการส่งไฟล์ให้คุณ',
  'รออีกเครื่องกดรับไฟล์…',
  'จำนวนไฟล์: 3',
  '❌ เริ่มส่งไฟล์ไม่สำเร็จ กรุณาเปิดแอปใหม่อีกครั้ง',
  'รับไฟล์',
  'ซ่อนไว้ก่อน',
  'ปิดหน้าต่างนี้',
  // bell setting
  'เสียงกริ่ง',
  'ดังเมื่อรับไฟล์เสร็จ',
  // opening a received file
  '📂 เปิดไฟล์',
  '📂 เลือกแอปที่จะใช้เปิดไฟล์',
  '📦 บันทึก APK ไว้ใน Downloads/goodfile แล้ว — แตะไฟล์เพื่อติดตั้ง',
  '📁 เปิดโฟลเดอร์ให้แล้ว — เลือกเปิดไฟล์เองได้จากที่นั่น',
  '❌ ไม่พบไฟล์นี้แล้ว — ให้ส่งใหม่อีกครั้ง',
  // one-tap send (no QR)
  '⚡ ส่งตรงถึงเครื่องใกล้เคียง',
  'ไม่ต้องสแกน QR',
  'ส่ง ›',
  '★ เคยส่ง',
  'ส่งสำเร็จ ✓',
  'ได้รับไฟล์แล้ว',
  'ส่งตรงไม่สำเร็จ',
  'ให้อีกเครื่องสแกน QR แทน',
  '❌ ส่งตรงไม่สำเร็จ — ใช้ QR แทนได้',
  'ส่งตรงไม่ได้ — ใช้ QR แทน',
  'กำลังส่งอยู่',
  // home screen: secondary tools + theme
  'เครื่องมือเพิ่มเติม',
  '🟩 ธีมแฮกเกอร์',
  'พื้นหลังตัวอักษรตกแบบ Matrix (ปิดไว้เพื่อให้อ่านง่ายและประหยัดแบต)',
  'ส่งตรงแบบไม่ผ่าน WiFi ร่วม สำหรับ iPhone หรือเมื่อไม่มีเราเตอร์',
  // home screen (global redesign)
  'ส่งไฟล์ ง่ายๆ',
  'เร็ว เป็นส่วนตัว ส่งตรงระหว่างเครื่อง',
  'เลือกไฟล์',
  'รูป วิดีโอ เอกสาร โฟลเดอร์',
  'ส่งไฟล์',
  'เลือกรูป วิดีโอ หรือเอกสาร',
  '↓ รับไฟล์จากอีกเครื่อง',
  'ไม่ลดคุณภาพ',
  'รับไฟล์ใน 3 ขั้นตอน',
  'ให้อีกเครื่องต่อ Wi-Fi เดียวกัน',
  'สแกน QR ที่เห็นด้านบน',
  'กดดาวน์โหลด รับไฟล์ได้ทันที ✓',
  // PC browser -> Android, four-digit pairing
  'PC เปิด gf.maew0009.workers.dev',
  'กำลังสร้างรหัส 4 ตัว...',
  'สร้างรหัสใหม่',
  'หรือใช้ QR ใน Wi-Fi เดียวกัน',
  'กำลังเปิดเครื่องรับไฟล์...',
  'PC กรอกรหัสนี้ แล้วเลือกไฟล์',
  'ใช้ได้ 5 นาที · ลองซ้ำได้',
  'รหัสหมดอายุแล้ว — กดสร้างรหัสใหม่',
  'PC เชื่อมต่อแล้ว — รอเลือกและส่งไฟล์',
  'เชื่อมตรงผ่าน Wi-Fi เดียวกัน',
  'สร้างรหัสออนไลน์ไม่ได้ — ใช้ QR หรือ URL ด้านล่าง',
  'ตรวจอินเทอร์เน็ตแล้วลองใหม่',
  'รับไฟล์สำเร็จ',
  'กดสร้างรหัสใหม่เพื่อรับไฟล์ถัดไป',
  'รหัส 4 ตัวรองรับ Android เท่านั้น',
  'ฟีเจอร์นี้ใช้ได้เฉพาะแอป Android',
  'เปิดพอร์ตรับไฟล์ไม่ได้',
  'ตรวจตามนี้ แล้วลองสแกน QR ล่าสุดอีกครั้ง',
  '1. ตรวจว่า Wi-Fi บนทั้งสองเครื่องเป็นชื่อเดียวกัน',
  '2. ปิด VPN ชั่วคราว แล้วลองอีกครั้ง',
  '3. ถ้ายังไม่ได้ ลองใช้ Hotspot จากเครื่องหนึ่ง',
  'ให้อีกเครื่องเชื่อมต่อ Hotspot แล้วสแกนใหม่',
  'หรือส่งข้อความแทน',
  'ไม่ผ่านคลาวด์',
  'ไม่จำกัดขนาด',
  'ส่วนตัว',
  'ทุกแพลตฟอร์ม',
  'ส่ง',
  'รับไฟล์',
  'กิจกรรม',
  // settings sheet
  'ตั้งค่า',
  'ภาษา',
  'โหมดสว่าง',
  'สลับพื้นหลังสว่าง/มืด',
  'ส่งทั้งโฟลเดอร์',
  'รวมเป็นไฟล์ zip ก่อนส่ง',
  'รายงานปัญหา',
  'ส่งบันทึกในเครื่องให้ผู้พัฒนา',
  // Tap to Connect
  '👆 เคาะเพื่อเชื่อมต่อ',
  '👂 รอการเคาะเพื่อเชื่อมต่อ',
  'รอการเคาะเพื่อเชื่อมต่อ',
  'เคาะเพื่อเชื่อมต่อ',
  'กำลังเปิดไมโครโฟน…',
  'นำมือถืออีกเครื่องมาไว้ใกล้ ๆ',
  'ให้อีกเครื่องเคาะมือถือ 2 ครั้ง',
  'เคาะมือถือ 2 ครั้ง',
  'กำลังค้นหาอุปกรณ์...',
  'ทั้งสองเครื่องต้องอยู่ Wi-Fi เดียวกัน',
  'ตรวจพบการเคาะ',
  'รออีกเครื่องยืนยัน…',
  'พบอุปกรณ์',
  'กำลังยืนยัน…',
  'เชื่อมต่อแล้ว ✓',
  'เชื่อมต่อแล้ว — รอรับไฟล์',
  'พบหลายเครื่อง — เลือกเครื่องที่ต้องการ',
  'ไม่พบอุปกรณ์ ลองเคาะอีกครั้ง',
  'ให้อีกเครื่องเปิดหน้ารับไฟล์ แล้วกด “รอการเคาะ”',
  'ให้อีกเครื่องกด “เคาะเพื่อเชื่อมต่อ” แล้วเคาะ 2 ครั้ง',
  'ยังส่งได้ด้วย QR หรือรายชื่อเครื่องใกล้เคียงด้านล่าง',
  'ยังรับได้ด้วย QR หรือรหัส 4 ตัว',
  'ไม่ได้รับอนุญาตให้ใช้ไมโครโฟน — ใช้ QR แทนได้',
  'เครื่องนี้ตรวจจับการเคาะไม่ได้ — ใช้ QR แทนได้',
  'ลองอีกครั้ง',
  'ใช้ QR แทน',
  'ปิดหน้านี้',
  'ประมวลผลเสียงในเครื่องเท่านั้น ไม่บันทึกและไม่ส่งออก',
  'เชื่อมต่อแล้ว — รอรับไฟล์',
];

// Built by concatenation at runtime, so each half must translate on its own.
const INTERPOLATED = [
  ['เครื่องนี้อยู่วง ', '192.168.1.x', ' — อีกเครื่องต้องอยู่ WiFi ชื่อเดียวกัน'],
  ['กำลังส่งไปที่ ', 'Pixel 8', '…'],
  ['✅ ส่งถึง ', 'Pixel 8'],
  ['กำลังส่ง ', '42', '%'],
  ['หมดอายุใน ', '4:59'],
];

const failures = [];

for (const s of MUST_TRANSLATE) {
  const out = GF.tr(s);
  if (THAI.test(out)) failures.push(`half-translated:\n      TH: ${s}\n      EN: ${out}`);
}

for (const parts of INTERPOLATED) {
  const out = GF.tr(parts.join(''));
  if (THAI.test(out)) failures.push(`half-translated (interpolated):\n      TH: ${parts.join('')}\n      EN: ${out}`);
}

if (failures.length) {
  console.error(`FAIL: ${failures.length} connection string(s) not fully translated\n`);
  failures.forEach((f) => console.error('  - ' + f + '\n'));
  console.error('Add the FULL phrase to DICT in www/i18n.js (partial words produce mixed-language text).');
  process.exit(1);
}

console.log(`PASS  ${MUST_TRANSLATE.length + INTERPOLATED.length} connection strings translate with no Thai left over`);
