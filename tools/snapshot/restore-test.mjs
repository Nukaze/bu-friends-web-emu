#!/usr/bin/env node
// Browser restore test (system msedge via the e2e harness). Serves build/app (copy) with restore.html.
// node restore-test.mjs --mode wait|ready --state state/x.bin.zst --mem 256 [--inject] [--parts N] [--restart]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const MAIN = path.resolve(ROOT, '../../..');
const { Emu, serve } = await import('file:///' + path.join(MAIN, 'tools/e2e/harness.mjs').replace(/\\/g, '/'));
const { chromium } = await import('file:///' + path.join(MAIN, 'tools/e2e/node_modules/playwright-core/index.mjs').replace(/\\/g, '/'));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
const has = k => process.argv.includes('--' + k);
const mode = arg('mode', 'wait'), mem = arg('mem', '256'), state = arg('state'), parts = arg('parts', '0');
const SHOTS = path.join(ROOT, 'build/snapshot/shots'); fs.mkdirSync(SHOTS, { recursive: true });
const tag = arg('tag', mode);

const e = Object.create(Emu.prototype);
Object.assign(e, { server: await serve(path.join(ROOT, 'build/app')), browser: await chromium.launch({ channel: 'msedge', headless: true }) });
e.page = await e.browser.newPage({ viewport: { width: 1280, height: 900 } });
e.page.on('pageerror', err => console.log('PAGEERROR', err.message));
const sleep = ms => e.page.waitForTimeout(ms);
const q = new URLSearchParams({ mode, mem, ...(state ? { state } : {}), ...(parts !== '0' ? { parts } : {}), ...(has('inject') ? { inject: '1' } : {}) });
const T0 = Date.now();
await e.page.goto(e.server.url + 'restore.html?' + q);
const R = {};
// time until the canvas shows something (png size heuristic: a black frame is tiny)
async function firstPaint(limit = 120000) {
  const t = Date.now();
  while (Date.now() - t < limit) {
    const b = await e.canvas().screenshot().catch(() => null);
    if (b && b.length > 8000) return Date.now() - T0;
    await sleep(100);
  }
  return null;
}
if (mode === 'wait') {
  try { await e.waitSerial('BUFRIENDS-READY', has('inject') ? 100000 : 300000); R.ready_ms = Date.now() - T0; }
  catch { R.ready_ms = 'NO MARKER (auto-login: modal Welcome dialog blocks mainloop)'; }
} else { R.first_paint_ms = await firstPaint(); }
R.timings = await e.page.evaluate(() => window.t);
await sleep(1500);
await e.screenshot(`${tag}-1-after.png`);
R.sh_ok = (await e.sh('echo ok')).trim();
console.log('serial tail:', JSON.stringify((await e.serial()).slice(-300)));
// clock
const host = () => Math.floor(Date.now() / 1000);
R.clock_delta_s_before = +(await e.sh('date +%s')).trim().split('\n').pop() - host();
R.date_before = (await e.sh('date')).trim().split('\n').pop();
R.hwclock_s = (await e.sh('hwclock -s -u 2>&1; date +%s')).trim().split('\n').pop();
R.clock_delta_s_after_hwclock = +R.hwclock_s - host();
// input
if (!has('inject')) {
  await e.click(740, 302); await e.type('Test.User@bumail.net!'); await sleep(500);
  await e.screenshot(`${tag}-2-typed.png`);
}
if (has('restart')) {
  const sess = has('sess0') ? 'sessions0.txt' : 'sessions.txt';
  await e.sh('sync');
  await e.page.evaluate(async sess => {
    const fetchb = async n => new Uint8Array(await (await fetch('inject/' + n)).arrayBuffer());
    await emulator.create_file('/root/app/database/BUFriends.db', await fetchb('BUFriends.db'));
    await emulator.create_file('/root/app/database/sessions.txt', await fetchb(sess));
  }, sess);
  const since = (await e.serial()).length, logLen = (await e.readFile('root/app.log')).length, t = Date.now();
  await e.page.evaluate(() => emulator.serial0_send('pkill -f BUFriends.py\n'));
  for (;;) {      // READY marker (SignIn) or Matching screen built (auto-login; READY is delayed by the modal Welcome dialog)
    const ser = (await e.serial()).slice(since), log = (await e.readFile('root/app.log')).slice(logLen);
    if (!R.ready_marker_ms && ser.includes('BUFRIENDS-READY')) R.ready_marker_ms = Date.now() - t;
    if (!R.matching_built_ms && log.includes('now show usertab')) R.matching_built_ms = Date.now() - t;
    if (R.ready_marker_ms || R.matching_built_ms || Date.now() - t > 150000) break;
    await sleep(250);
  }
  await sleep(1500); await e.screenshot(`${tag}-3-restarted.png`);
  R.app_log_tail = (await e.readFile('root/app.log')).split('\n').slice(-6).join('\n');
}
R.free = (await e.sh('free -m | head -2')).trim();
console.log(JSON.stringify(R, null, 1));
await e.browser.close(); e.server.srv.close();
