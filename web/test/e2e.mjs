// E2E for the wrapper page. Usage: node e2e.mjs <siteDir> [shotsDir]
// Uses the smoke image: its guest has no BUFRIENDS-READY marker, so the test emits a test marker over serial.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const SITE = path.resolve(process.argv[2]);
const SHOTS = path.resolve(process.argv[3] || '../../build/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json' };

const srv = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const f = path.join(SITE, u.endsWith('/') ? u + 'index.html' : u);
  if (!f.startsWith(SITE) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  const type = TYPES[path.extname(f)] || 'application/octet-stream', size = fs.statSync(f).size, range = req.headers.range;
  if (range) {
    const m = /bytes=(\d+)-(\d*)/.exec(range), s = +m[1], e = m[2] ? +m[2] : size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${s}-${e}/${size}`, 'Content-Length': e - s + 1, 'Accept-Ranges': 'bytes' });
    return req.method === 'HEAD' ? res.end() : fs.createReadStream(f, { start: s, end: e }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
  req.method === 'HEAD' ? res.end() : fs.createReadStream(f).pipe(res);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${srv.address().port}/`;
const MARK = 'BUFRIENDS-TESTREADY';
const URL = BASE + `?marker=${MARK}&paths=/root/persist-test.txt,/etc/hostname&saveinterval=5000`;

const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL || 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
let page;
async function open() {
  page = await ctx.newPage();
  page.on('pageerror', e => console.log('PAGEERROR', e.message));
  await page.goto(URL);
}
async function stageClasses() { return page.evaluate(() => [...document.querySelectorAll('#stages li')].map(l => l.className || '-').join(',')); }
async function bootToReady(label) {
  const t = Date.now(); const seen = new Set(); let shot1 = false;
  for (;;) {
    const st = await stageClasses(); seen.add(st);
    if (!shot1 && Date.now() - t > 8000) { shot1 = true; await page.screenshot({ path: path.join(SHOTS, `${label}-loader.png`) }); }
    const hidden = await page.evaluate(() => document.getElementById('loader').classList.contains('done'));
    if (hidden) break;
    // guest shell on ttyS0 appears late in boot; keep poking until the marker line comes back
    await page.evaluate(m => window.emulator.serial0_send(`echo BUFRIENDS-$(echo ${m.slice(10)})\n`), MARK).catch(() => {});
    if (Date.now() - t > 600000) throw new Error('boot timeout');
    await sleep(8000);
  }
  return { ms: Date.now() - t, seen: [...seen] };
}
async function sh(cmd) {   // returns output after RES: tag
  const id = 'R' + Math.random().toString(36).slice(2, 7);
  const since = (await page.evaluate(() => window.serialLog)).length;
  await page.evaluate(c => window.emulator.serial0_send(c + '\n'), `echo ${id}_S; ${cmd}; echo ${id}_$((1+1))`);
  for (let i = 0; i < 120; i++) {
    const log = (await page.evaluate(() => window.serialLog)).slice(since);
    const m = new RegExp(`\\n${id}_S\\r?\\n([\\s\\S]*?)${id}_2`).exec(log);
    if (m) return m[1].trim();
    await sleep(500);
  }
  throw new Error('sh timeout: ' + cmd);
}
const idbAll = () => page.evaluate(async () => { const a = await Persist.getAll(); const o = {}; for (const k in a) o[k] = new TextDecoder().decode(a[k]); return o; });

try {
  const VAL = 'persist-' + Date.now();
  // ---- boot 1: loader, ready marker, save ----
  await open();
  check('title', (await page.title()) === 'BU Friends - Web Emulator');
  const first = await page.evaluate(() => document.getElementById('loader').hidden === false && !document.getElementById('loader').classList.contains('done'));
  check('loader visible at start', first);
  const b1 = await bootToReady('boot1');
  console.log('boot1 ms', b1.ms, 'stage states seen:', b1.seen.join(' | '));
  check('loader hid at ready marker', true, `after ${Math.round(b1.ms / 1000)}s`);
  check('stages progressed (download->boot->app)', b1.seen.some(s => s.startsWith('done,active')) && b1.seen.some(s => s.startsWith('done,done,active') || s.startsWith('done,done,done')), b1.seen.join(' | '));
  check('guest saw restore.done', (await sh('ls /tmp/restore.done 2>&1')).includes('/tmp/restore.done') && !(await sh('ls /tmp/restore.done 2>&1')).includes('No such'));
  const geo = await page.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(); const vh = innerHeight; return { w: r.width, h: r.height, ratio: r.width / r.height, bottom: r.bottom, vh, cx: r.left + r.width / 2, vw: innerWidth }; });
  check('stage keeps 4:3 and fits viewport', Math.abs(geo.ratio - 4 / 3) < 0.01 && geo.bottom <= geo.vh && Math.abs(geo.cx - geo.vw / 2) < 2, JSON.stringify(geo));
  await sleep(1500);
  await page.screenshot({ path: path.join(SHOTS, 'boot1-ready.png') });
  await page.setViewportSize({ width: 800, height: 600 });
  await sleep(500);
  const geo2 = await page.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(); return { w: r.width, h: r.height, bottom: r.bottom, vh: innerHeight, right: r.right, vw: innerWidth }; });
  check('stage rescales on small window', geo2.bottom <= geo2.vh && geo2.right <= geo2.vw && geo2.w < 800, JSON.stringify(geo2));
  await page.screenshot({ path: path.join(SHOTS, 'boot1-small.png') });
  const clickMap = async tag => {
    const g = await page.evaluate(() => { const c = document.querySelector("#screen_container canvas").getBoundingClientRect(), k = document.getElementById("screen_container").getBoundingClientRect(); return { cw: c.width, ch: c.height, kw: k.width, kh: k.height, x: c.x, y: c.y }; });
    check("container == canvas size " + tag, Math.abs(g.cw - g.kw) < 0.5 && Math.abs(g.ch - g.kh) < 0.5, JSON.stringify(g));
  };
  await clickMap("small");
  await page.setViewportSize({ width: 1280, height: 900 }); await sleep(500);
  await clickMap("large");

  await page.click('#btn-help'); await sleep(300);
  await page.screenshot({ path: path.join(SHOTS, 'help.png') });
  await page.keyboard.press('Escape');

  await sh(`echo ${VAL} > /root/persist-test.txt; echo ovr-${VAL} > /etc/hostname`);
  for (let i = 0; i < 40 && !(await idbAll())["/root/persist-test.txt"]; i++) await sleep(1000);
  const saved = await idbAll();
  check('periodic save -> IndexedDB (guest sync + read_file)', saved['/root/persist-test.txt']?.trim() === VAL && saved['/etc/hostname']?.trim() === 'ovr-' + VAL, JSON.stringify(saved));
  const ts1 = await page.evaluate(async () => { const r = await new Promise(res => { const q = indexedDB.open('bufriends-web-emu'); q.onsuccess = () => { const g = q.result.transaction('files').objectStore('files').get('/root/persist-test.txt'); g.onsuccess = () => res(g.result.ts); }; }); return r; });
  await sleep(11000);
  const ts2 = await page.evaluate(async () => { const r = await new Promise(res => { const q = indexedDB.open('bufriends-web-emu'); q.onsuccess = () => { const g = q.result.transaction('files').objectStore('files').get('/root/persist-test.txt'); g.onsuccess = () => res(g.result.ts); }; }); return r; });
  check('unchanged content is not rewritten', ts1 === ts2, `ts ${ts1} vs ${ts2}`);
  await page.close();

  // ---- boot 2: restore ----
  await open();
  await page.waitForFunction(() => window.restoredCount !== undefined, null, { timeout: 60000 });
  check('restore ran before run() (2 files)', (await page.evaluate(() => window.restoredCount)) === 2);
  const b2 = await bootToReady('boot2'); console.log('boot2 ms', b2.ms);
  const cat1 = await sh('cat /root/persist-test.txt'); const cat2 = await sh('cat /etc/hostname');
  check('guest sees restored new file after reload', cat1 === VAL, cat1);
  check('guest sees restored OVERWRITE of existing file', cat2 === 'ovr-' + VAL, cat2);
  check('guest saw restore.done again', !(await sh('ls /tmp/restore.done 2>&1')).includes('No such'));

  // ---- Reset demo ----
  page.once('dialog', d => d.accept());
  await Promise.all([page.waitForNavigation({ timeout: 30000 }), page.click('#btn-reset')]);
  await page.waitForFunction(() => window.restoredCount !== undefined, null, { timeout: 60000 });
  const after = await idbAll();
  check('Reset demo clears IndexedDB and reloads', Object.keys(after).length === 0 && (await page.evaluate(() => window.restoredCount)) === 0, JSON.stringify(after));
  await page.screenshot({ path: path.join(SHOTS, 'after-reset.png') });
  await page.close();

  // ---- IndexedDB unavailable: page must still load and work ----
  page = await ctx.newPage();
  await page.addInitScript(() => { Object.defineProperty(window, 'indexedDB', { get() { throw new Error('blocked'); } }); });
  page.on('pageerror', e => console.log('PAGEERROR', e.message));
  await page.goto(URL);
  await page.waitForFunction(() => window.restoredCount !== undefined, null, { timeout: 60000 });
  check('no-IndexedDB: notice shown, boot continues', (await page.evaluate(() => !document.getElementById('notice').hidden && document.getElementById('save-status').textContent.includes('off'))) );
  await page.screenshot({ path: path.join(SHOTS, 'no-idb.png') });
} catch (e) {
  console.log('ERROR', e.stack); check('test run completed', false);
} finally {
  await browser.close(); srv.close();
  const bad = results.filter(r => !r.ok);
  console.log(`\n${results.length - bad.length}/${results.length} checks passed`);
  process.exit(bad.length ? 1 : 0);
}
