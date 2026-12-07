// Final rehearsal: drives the real wrapper page (index.html) of build/site in system msedge like a visitor.
// Usage: node tools/e2e/rehearsal.mjs [siteDir] [shotsDir]     (siteDir default build/site, shots build/rehearsal/shots)
// Env: REH_PHASES=throttled,main,cold (default all)   REH_PW=password   E2E_CHANNEL=msedge
// Needs tools/e2e/node_modules (playwright-core). Never deploys, never touches app/.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SITE = path.resolve(process.argv[2] || path.join(ROOT, 'build/site'));
const SHOTS = path.resolve(process.argv[3] || path.join(ROOT, 'build/rehearsal/shots'));
const OUT = path.join(ROOT, 'build/rehearsal');
fs.mkdirSync(SHOTS, { recursive: true });
const PHASES = (process.env.REH_PHASES || 'throttled,main,cold').split(',');
const EMAIL = 'demo.rehearsal@bumail.net', PW = process.env.REH_PW || 'Rehearsal123', DN = 'Demo Rehearsal';
const STATE = path.join(SITE, 'state.bin.zst'), STATE_HIDDEN = STATE + '.hidden';
const GW = 1024, GH = 768, OX = 64, OY = 55;      // guest size, app client origin in guest coords
const wait = ms => new Promise(r => setTimeout(r, ms));
const results = [], timings = {};
const rec = (id, ok, info = '') => { results.push({ id, ok, info }); console.log((ok ? 'PASS ' : 'FAIL ') + id + (info ? '  ' + info : '')); };

// ---------------- static server (Range + HEAD, like Pages)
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
const URL0 = `http://127.0.0.1:${srv.address().port}/`;
console.log('serving', SITE, 'at', URL0);

// ---------------- page helpers
let page;
const shot = async name => { await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };
const loaderDone = () => page.evaluate(() => document.getElementById('loader').classList.contains('done'));
async function waitLoader(timeoutMs) {
  const t = Date.now();
  while (Date.now() - t < timeoutMs) { if (await loaderDone().catch(() => false)) return Date.now() - t; await wait(250); }
  return -1;
}
async function loadAndTime(label, timeoutMs = 900000) {
  const t0 = Date.now();
  await page.goto(URL0, { waitUntil: 'commit' });
  await page.waitForFunction(() => !!window.serialLog !== undefined, null, { timeout: 60000 }).catch(() => {});
  const ms = await waitLoader(timeoutMs);
  const total = ms < 0 ? -1 : Date.now() - t0;
  timings[label] = total; console.log(`TIMING ${label}: ${total < 0 ? 'TIMEOUT' : (total / 1000).toFixed(1) + ' s'}`);
  return total;
}
async function sh(cmd, timeoutMs = 40000) {
  const id = 'R' + Math.random().toString(36).slice(2, 7);
  const since = (await page.evaluate(() => window.serialLog)).length;
  await page.evaluate(c => window.emulator.serial0_send('\n' + c + '\n'), `echo ${id}_S; ${cmd}; echo ${id}_$((1+1))`);
  const t = Date.now();
  for (;;) {
    const log = (await page.evaluate(() => window.serialLog)).slice(since);
    const m = new RegExp(`\\n${id}_S\\r?\\n([\\s\\S]*?)${id}_2`).exec(log);
    if (m) return m[1].trim();
    if (Date.now() - t > timeoutMs) throw new Error('sh timeout: ' + cmd);
    await wait(400);
  }
}
const shq = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
async function dbq(sql, params = []) {   // read-only; never select PassHash/PassSalt
  const py = `import sqlite3,json,sys;c=sqlite3.connect('file:/root/app/database/BUFriends.db?mode=ro',uri=True);print('@@'+json.dumps(c.execute(sys.argv[1],sys.argv[2:]).fetchall())+'@@')`;
  const out = await sh(`python3 -c "${py}" ${shq(sql)} ${params.map(shq).join(' ')}`, 60000);
  const ms = [...out.matchAll(/@@(\[.*?\])@@/gs)];
  if (!ms.length) throw new Error('dbq no result: ' + out.slice(-200));
  return JSON.parse(ms[ms.length - 1][1]);
}
const readLog = () => page.evaluate(async () => { try { return new TextDecoder().decode(await window.emulator.read_file('root/app.log')); } catch (e) { return ''; } });
async function waitLog(re, since = 0, timeout = 120000) {
  const t = Date.now();
  for (;;) { const s = await readLog(); const m = re.exec(s.slice(since)); if (m) return { m, len: s.length }; if (Date.now() - t > timeout) throw new Error('log timeout ' + re + '\n' + s.slice(-600)); await wait(500); }
}
async function appTicks() {
  const out = await sh("cat /proc/$(pgrep -f 'python3 BUFriends.py' | head -1)/stat", 20000);
  const m = /\(python3\) \S (.*)/.exec(out.replace(/\r/g, '')); if (!m) return null;
  const a = m[1].split(' '); return (+a[11]) + (+a[12]);
}
async function waitIdle(timeout = 120000) {
  const t = Date.now(); let prev = await appTicks(), quiet = 0;
  while (Date.now() - t < timeout) { await wait(1200); const cur = await appTicks(); if (cur != null && prev != null && cur - prev <= 4) { if (++quiet >= 2) return true; } else quiet = 0; prev = cur; }
  return false;
}
const canvasBox = () => page.locator('#screen_container canvas').boundingBox();
async function toClient(gx, gy) { const b = await canvasBox(); return { x: b.x + gx * b.width / GW, y: b.y + gy * b.height / GH }; }
async function click(gx, gy) { const p = await toClient(gx, gy); await page.mouse.move(p.x, p.y); await wait(150); await page.mouse.click(p.x, p.y); await wait(300); }
const clickApp = (ax, ay) => click(ax + OX, ay + OY);
async function type(text, delay = 80) {
  const SH = { '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', '_': '-', '+': '=', ':': ';', '"': "'", '?': '/' };
  const kb = page.keyboard;
  for (const c of text) {
    const base = SH[c] || (c >= 'A' && c <= 'Z' ? c.toLowerCase() : null);
    if (base) { await kb.down('Shift'); await kb.press(base); await kb.up('Shift'); } else await kb.press(c === ' ' ? 'Space' : c);
    await wait(delay);
  }
}
const typeInto = async (ax, ay, text) => { await clickApp(ax, ay); await wait(600); await type(text); await wait(300); };
const gridHash = () => page.evaluate(() => { const c = document.querySelector('#screen_container canvas'); const d = c.getContext('2d').getImageData(0, 0, 1024, 768).data; let x = 2166136261; for (let i = 0; i < d.length; i += 40) { x ^= d[i] + d[i + 1] * 3; x = Math.imul(x, 16777619); } return x >>> 0; }).catch(() => null);
// dismiss a Tk messagebox with Enter. twm is focus-follows-pointer: hover the dialog first. Returns true if the screen changed.
async function enterOnDialog(label) {
  const before = await gridHash();
  const p = await toClient(514, 355); await page.mouse.move(p.x, p.y, { steps: 4 }); await wait(500);
  await shot(`${label}-dialog`);
  await page.keyboard.press('Enter'); await wait(1500);
  const after = await gridHash();
  await shot(`${label}-after-enter`);
  return before !== after;
}
const stage = async fn => { try { return await fn(); } catch (e) { console.log('ERR', e.message); return undefined; } };

async function newContext(browser, { throttle = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  if (throttle) {
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 20e6 / 8, uploadThroughput: 5e6 / 8 });
  }
  return { ctx, page: p };
}

// ================================================================== run
if (fs.existsSync(STATE_HIDDEN) && !fs.existsSync(STATE)) fs.renameSync(STATE_HIDDEN, STATE);   // leftover from a crashed run
const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL || 'msedge', headless: true });
try {
  // ---------- first visit under throttling (20 Mbps, 40 ms, cache disabled)
  if (PHASES.includes('throttled')) {
    const { ctx, page: p } = await newContext(browser, { throttle: true }); page = p;
    const ms = await loadAndTime('2a-throttled-first-visit');
    rec('2a-throttled', ms > 0, `${(ms / 1000).toFixed(1)} s to loader hidden (20 Mbps, 40 ms, no cache)`);
    await shot('2a-throttled-ready');
    await ctx.close();
  }

  if (PHASES.includes('main')) {
    const { ctx, page: p } = await newContext(browser); page = p;
    // 2a localhost fast boot
    const ms = await loadAndTime('2a-localhost-fast-boot');
    const snapUsed = await page.evaluate(() => document.getElementById('loader-detail').textContent);
    rec('2a-localhost', ms > 0, `${(ms / 1000).toFixed(1)} s to loader hidden (detail: ${snapUsed})`);
    await shot('2a-localhost-ready');
    // 2d clock
    await stage(async () => {
      const hostS = Math.floor(Date.now() / 1000), g = +(await sh('date +%s')); const hostS2 = Math.floor(Date.now() / 1000);
      const d = g - Math.round((hostS + hostS2) / 2); timings['clock-delta-s'] = d;
      rec('2d-clock', Math.abs(d) <= 5, `guest - host = ${d} s (guest ${new Date(g * 1000).toISOString()})`);
    });
    // wait for SignIn
    await stage(async () => { await waitLog(/switching to <class '__main__\.SignIn'>/, 0, 120000); await waitIdle(); await shot('2b-signin'); });

    // 2b sign up + MBTI
    let tCommit = 0;
    const okSignup = await stage(async () => {
      let off = (await readLog()).length;
      await clickApp(722, 487); await waitLog(/switching to <class '__main__\.SignUp'>/, off, 60000); await waitIdle(); off = (await readLog()).length;
      await typeInto(475, 168, EMAIL); await typeInto(475, 238, PW); await typeInto(475, 308, PW); await typeInto(475, 378, DN);
      await shot('2b-signup-filled');
      await clickApp(362, 456);
      const r = await waitLog(/signup commit/, off, 240000); await wait(1500); await shot('2b-signup-welcome');
      const dismissed = await enterOnDialog('2g-signup-welcome');
      rec('2g-dialog-enter', dismissed, 'Enter on the sign-up Welcome messagebox changed the screen');
      await waitIdle(); await shot('2b-signup-complete');
      off = (await readLog()).length;
      await clickApp(641, 381); await waitLog(/switching to <class '__main__\.Mbti'>/, off, 120000); await waitIdle(240000); await shot('2b-mbti-quiz');
      off = (await readLog()).length;
      const k = async key => { await page.keyboard.press(key); await wait(60); };
      await clickApp(450, 233); await k('Tab');
      for (let i = 0; i < 28; i++) { await k('Tab'); await k('Space'); await k('Tab'); }   // all A = ISFJ
      await k('Tab'); await k('Space');
      await waitLog(/mbti commited/, off, 240000); tCommit = Date.now();
      await waitLog(/switching to <class '__main__\.MbtiSuccessfully'>/, off, 240000); await waitIdle(240000); await shot('2b-mbti-result');
      off = (await readLog()).length;
      await clickApp(631, 455); await waitLog(/switching to <class '__main__\.Matching'>/, off, 240000); await waitIdle(240000); await wait(2000);
      await shot('2b-matching');
      return true;
    });
    rec('2b-signup-mbti-matching', !!okSignup, 'ISFJ all-A path, reached Matching');

    // 2c persistence
    const idbTs = () => page.evaluate(() => new Promise(res => { const q = indexedDB.open('bufriends-web-emu'); q.onerror = () => res(null); q.onsuccess = () => { const g = q.result.transaction('files').objectStore('files').get('/root/app/database/BUFriends.db'); g.onsuccess = () => res(g.result ? g.result.ts : null); g.onerror = () => res(null); }; }));
    await stage(async () => {
      const t = Date.now(); let ts = null, statusTxt = '';
      while (Date.now() - t < 90000) { ts = await idbTs(); statusTxt = await page.evaluate(() => document.getElementById('save-status').textContent); if (ts && ts > tCommit && /^Saved/.test(statusTxt)) break; await wait(1000); }
      await wait(Math.max(0, 25000 - (Date.now() - tCommit)));
      timings['save-lag-s'] = ((ts || 0) - tCommit) / 1000;
      rec('2c-saved-indicator', !!ts && ts > tCommit, `IDB ts - MBTI commit = ${timings['save-lag-s']} s, chip "${statusTxt}"`);
      await shot('2c-before-reload');
    });
    const rows0 = await stage(() => dbq('select u.Uid,u.Email,t.UserType from Users u join UsersTag t on t.Uid=u.Uid where u.Email=?', [EMAIL]));
    console.log('guest DB before reload', JSON.stringify(rows0));
    await stage(async () => {   // read-only check, prints only True/False (never the hash or salt)
      const py = "import sqlite3,hashlib,sys;c=sqlite3.connect('file:/root/app/database/BUFriends.db?mode=ro',uri=True);h,s=c.execute('select PassHash,PassSalt from Users where Email=?',(sys.argv[1],)).fetchone();print('@@PWOK='+str(hashlib.pbkdf2_hmac('sha256',sys.argv[2].encode(),s,161803)==h)+'@@')";
      const out = await sh(`python3 -c "${py}" ${shq(EMAIL)} ${shq(PW)}`, 180000);
      rec('2b-stored-hash-matches-typed-password', /PWOK=True/.test(out), out.slice(-60));
    });
    // The ORIGINAL app only remembers a session (sessions.txt) on Sign-In, not after Sign-Up, so reload #1 shows SignIn
    // with the user already in the DB; then we sign in and reload #2 must auto-login.
    const reloadAndTime = async label => {
      const t1 = Date.now(); await page.reload({ waitUntil: 'commit' });   // same context => IndexedDB + HTTP cache kept
      const rms = await waitLoader(900000); timings[label] = rms < 0 ? -1 : Date.now() - t1; return rms;
    };
    const rms1 = await reloadAndTime('2c-reload1-ready');
    await stage(async () => {
      await waitLog(/switching to <class '__main__.SignIn'>/, 0, 120000); await waitIdle(); await wait(1500); await shot('2c-reload1-signin');
      const rows = await dbq('select u.Uid,u.Email,t.UserType from Users u join UsersTag t on t.Uid=u.Uid where u.Email=?', [EMAIL]);
      rec('2c-persist-db-after-reload', rms1 > 0 && rows.length === 1 && rows[0][2] === 'ISFJ', `loader hid ${(timings['2c-reload1-ready'] / 1000).toFixed(1)} s after reload; guest DB rows=${JSON.stringify(rows)} (app shows SignIn: original app sets sessions.txt only on Sign-In)`);
      let off = (await readLog()).length;
      await typeInto(676, 247, EMAIL); await typeInto(676, 309, PW); await shot('2c-signin-filled');
      await page.keyboard.press('Enter');
      // the "Welcome Back [ name ]" messagebox is modal and blocks the switch to Matching: dismiss it first
      try { await waitLog(/login-hash/, off, 200000); await wait(6000); await shot('2c-signin-welcome'); } catch (e) { await shot('2c-signin-FAILED'); throw e; }
      const dismissed = await enterOnDialog('2g-signin-welcome');
      rec('2g-dialog-enter-signin-welcome', dismissed, 'Enter on the Welcome Back messagebox after Sign-In');
      await waitLog(/switching to <class '__main__.Matching'>/, off, 240000);
      await waitIdle(240000); await wait(1500);
      const t = Date.now(); let ts = 0;
      while (Date.now() - t < 90000) { ts = await page.evaluate(() => new Promise(res => { const q = indexedDB.open('bufriends-web-emu'); q.onsuccess = () => { const g = q.result.transaction('files').objectStore('files').get('/root/app/database/sessions.txt'); g.onsuccess = () => res(g.result ? new TextDecoder().decode(g.result.data).trim() : null); g.onerror = () => res(null); }; q.onerror = () => res(null); })); if (ts && ts !== '0') break; await wait(1000); }
      await wait(5000);
      rec('2c-session-saved', !!ts && ts !== '0', `IDB sessions.txt = ${ts}`);
    });
    const rms2 = await reloadAndTime('2c-reload2-ready');
    await shot('2c-reload2-loader-just-hidden');
    // auto-login: the marker is emitted before the first messagebox, but the Matching screen is built first, so the screen stays black for a while
    const nonBlack = () => page.evaluate(() => { const c = document.querySelector('#screen_container canvas'); const d = c.getContext('2d').getImageData(0, 0, 1024, 768).data; let n = 0; for (let i = 0; i < d.length; i += 64) if (d[i] | d[i + 1] | d[i + 2]) n++; return n; }).catch(() => 0);
    { const tb = Date.now(); while (Date.now() - tb < 180000 && (await nonBlack()) < 500) await wait(500); timings['2c-black-after-loader-hide-s'] = (Date.now() - tb) / 1000; }
    await wait(1500); await shot('2c-reload2-welcome-back');
    rec('2c-loader-hides-on-autologin', rms2 > 0, `loader hid ${(timings['2c-reload2-ready'] / 1000).toFixed(1)} s after reload (marker also emitted before the Welcome back messagebox)`);
    await stage(async () => {
      const lg = await readLog(); console.log('log tail: ' + JSON.stringify(lg.slice(-400)));
      const sess = await sh('cat /root/app/database/sessions.txt');
      const dismissed = await enterOnDialog('2g-welcome-back');
      rec('2g-dialog-enter-welcome-back', dismissed, 'Enter on the auto-login "Welcome back!" messagebox');
      await waitIdle(240000); await wait(1500); await shot('2c-after-welcome-back');
      const lg2 = await readLog();
      rec('2c-autologin', /switching to <class '__main__.Matching'>/.test(lg2.slice(lg2.lastIndexOf('restore handshake'))) && sess.trim() !== '0', `sessions.txt=${sess.trim()}, Matching shown after restore without credentials`);
      const g = +(await sh('date +%s')); const d = g - Math.floor(Date.now() / 1000); timings['clock-delta-after-reload-s'] = d;
      rec('2d-clock-after-reload', Math.abs(d) <= 5, `${d} s`);
    });

    // 2e reset
    await stage(async () => {
      page.once('dialog', d => d.accept());
      await Promise.all([page.waitForNavigation({ timeout: 60000 }), page.click('#btn-reset')]);
      const t2 = Date.now(); await page.waitForFunction(() => document.getElementById('loader').classList.contains('done'), null, { timeout: 900000, polling: 250 });
      timings['2e-reset-ready'] = Date.now() - t2;
      await waitLog(/switching to <class '__main__\.SignIn'>/, 0, 120000); await waitIdle(); await wait(1500); await shot('2e-after-reset-signin');
      const rows = await dbq('select count(*) from Users where Email=?', [EMAIL]);
      const sess = await sh('cat /root/app/database/sessions.txt');
      const idb = await page.evaluate(() => Persist.getAll().then(a => Object.keys(a)));
      rec('2e-reset', rows[0][0] === 0 && sess.trim() === '0' && idb.length === 0, `user rows=${rows[0][0]} sessions.txt=${sess.trim()} idb keys=${JSON.stringify(idb)}`);
    });
    await ctx.close();
  }

  // ---------- 2f cold boot fallback
  if (PHASES.includes('cold')) {
    if (fs.existsSync(STATE)) fs.renameSync(STATE, STATE_HIDDEN);
    try {
      const { ctx, page: p } = await newContext(browser); page = p;
      const ms = await loadAndTime('2f-cold-boot');
      const detail = await page.evaluate(() => document.getElementById('loader-detail').textContent);
      await shot('2f-cold-ready');
      let signin = false;
      await stage(async () => { await waitLog(/switching to <class '__main__\.SignIn'>/, 0, 120000); await waitIdle(); await wait(1500); await shot('2f-cold-signin'); signin = true; });
      rec('2f-cold-boot', ms > 0 && signin, `${(ms / 1000).toFixed(1)} s to loader hidden, SignIn shown=${signin}; detail "${detail}"`);
      await ctx.close();
    } finally { if (fs.existsSync(STATE_HIDDEN)) fs.renameSync(STATE_HIDDEN, STATE); }
  }
} catch (e) { console.log('FATAL', e.stack); rec('run-completed', false, e.message); }
finally {
  if (fs.existsSync(STATE_HIDDEN) && !fs.existsSync(STATE)) fs.renameSync(STATE_HIDDEN, STATE);
  await browser.close(); srv.close();
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ results, timings }, null, 1));
  console.log('\n' + JSON.stringify(timings));
  process.exit(results.some(r => !r.ok) ? 1 : 0);
}
