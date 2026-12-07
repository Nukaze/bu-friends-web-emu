// P4 end-to-end run: BU Friends Tkinter app inside the v86 VM.
//
// STATUS: SKELETON. Written without booting the VM. Every `TODO(CAL-n)` marks a value or behaviour that must be
// confirmed on the first real run (see tests/e2e/p4-plan.md, section "Calibration checklist").
//
// Usage (from a checkout that contains tools/e2e/):
//   node tests/e2e/p4-run.mjs                      # all scenarios, fresh VM boot
//   E2E_ONLY=S02,S03 node tests/e2e/p4-run.mjs     # subset (state-dependent scenarios will skip themselves)
//   E2E_ALLOW_DB_WRITE=1 E2E_ADMIN_MODE=promote ... # enables guest-side DB fixtures + admin scenarios
//   E2E_PERSIST=1 ...                              # enables the page-reload scenario (needs P5 IndexedDB layer)
//   E2E_STRICT=1                                   # abort on first failing step
//   E2E_HARNESS=/abs/path/to/harness.mjs           # override harness location
//
// Oracles used (in order of trust):
//   1. /root/app.log   : the app prints "switching to <class '__main__.X'>" on every screen change plus outcome lines
//   2. SQLite in guest : python3 -c ... against /root/app/database/BUFriends.db (read-only unless fixture)
//   3. Pixels          : canvas getImageData for colour anchors / scroll detection / dialog bounding boxes
//   4. Screenshots     : p4-*.png in the harness SHOTS dir, for human or agent review (Thai text, dialog layout)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(HERE, 'out');   // gitignored scratch
fs.mkdirSync(OUT_DIR, { recursive: true });

// ---------------------------------------------------------------- harness import
function findHarness() {
  if (process.env.E2E_HARNESS) return path.resolve(process.env.E2E_HARNESS);
  // Walk up: works from tests/e2e/ after merge (../../tools/e2e) and from
  // .claude/worktrees/<name>/tests/e2e/ (five levels up reaches the main checkout).
  let dir = HERE;
  for (let i = 0; i < 8; i++) {
    const cand = path.join(dir, 'tools', 'e2e', 'harness.mjs');
    if (fs.existsSync(cand)) return cand;
    dir = path.dirname(dir);
  }
  throw new Error('harness.mjs not found; set E2E_HARNESS');
}
const { Emu } = await import(pathToFileURL(findHarness()).href);
const ATTACHED = !!globalThis.__EMU;          // calibration session (tools/e2e/session.mjs) hands over an already booted VM

// ---------------------------------------------------------------- config / targets
const CFG = {
  only: (process.env.E2E_ONLY || '').split(',').filter(Boolean),
  strict: !!process.env.E2E_STRICT,
  dbWrite: process.env.E2E_ALLOW_DB_WRITE === '1',
  adminMode: process.env.E2E_ADMIN_MODE || 'skip',      // skip | promote | hash
  persist: process.env.E2E_PERSIST === '1',
  typeDelay: +(process.env.E2E_TYPE_DELAY || 70),
  settle: +(process.env.E2E_SETTLE || 600),             // wait after a click before typing (p3-typed.png showed a lost focus race)
};
const TG = JSON.parse(fs.readFileSync(path.join(HERE, 'targets.json'), 'utf8'));
let ORIGIN = { x: TG.appOrigin.guestX, y: TG.appOrigin.guestY };   // TODO(CAL-1): validated by calibrateOrigin() in S00
let NOTCH_PX = TG.scroll.notchPx;                                    // TODO(CAL-2): px moved by one mouse.wheel() call
const DB = '/root/app/database/BUFriends.db';

// test identities (all fake, all @bumail.net; the app only checks the substring)
const PW = 'E2eTest123', PW2 = 'E2eChanged456';
const U = {
  A: { mail: 'e2e.alice@bumail.net', name: 'Alice E2E', uid: null },
  C: { mail: 'e2e.victim@bumail.net', name: 'Victim E2E', uid: null },
  ADM: { mail: 'e2e.admin@bumail.net', name: 'Admin E2E', uid: null },
};
const PERMA_BANNED = 'tsuyu.asui@bumail.net';     // seed row in PermanentBanned
const SEED_EXISTING = 'genesis@bumail.net';       // seed user (ADMIN, password unknown)

// ---------------------------------------------------------------- tiny utilities
const wait = ms => new Promise(r => setTimeout(r, ms));
let e;                                // Emu
let stepId = 'S00';
const results = [], todos = [], dialogs = [], wheelResults = [];
const T = (screen, name) => {
  const t = TG.screens[screen]?.[name];
  if (!t) throw new Error(`no target ${screen}.${name}`);
  return t;
};
const G = (ax, ay) => [Math.round(ax + ORIGIN.x), Math.round(ay + ORIGIN.y)];   // app -> guest
function expect(cond, msg) { if (!cond) throw new Error('ASSERT ' + msg); }
function cal(id, msg) { todos.push(`${id}: ${msg}`); }
const shot = name => e.screenshot(`p4-${stepId}-${name}.png`);

// ---------------------------------------------------------------- input
async function clickApp(ax, ay, { settle = 250, opts } = {}) {
  const [gx, gy] = G(ax, ay);
  await e.click(gx, gy, opts);
  await wait(settle);
}
// click a target; scrollY is the current content scroll in px (only for targets flagged scroll:true)
async function clickT(screen, name, { dx = 0, dy = 0, scrollY = 0, settle = 250, opts } = {}) {
  const t = T(screen, name);
  const vy = t.y - (t.scroll ? scrollY : 0) + dy;
  expect(vy >= 0 && vy <= 600, `${screen}.${name} not in viewport (y=${vy}); scroll first`);
  await clickApp(t.x + dx, vy, { settle, opts });
}
async function typeInto(screen, name, text, { clear = 0, dx = 0, dy = 0, delay = CFG.typeDelay } = {}) {
  await clickT(screen, name, { dx, dy, settle: CFG.settle });
  if (clear) { await e.press('Control+/'); await wait(150); await e.press('BackSpace'); await wait(200); }   // Tk select-all + delete (End+BackSpace loops were flaky)
  await e.type(text, delay);
  await wait(300);
}
// Tk binds the wheel to a ScrollFrame canvas on <Enter> (see BUFriends.py ScrollFrame). After a screen switch the pointer is
// already "inside" without an Enter event, so the wheel does nothing until the pointer leaves the app and comes back (CAL-wheel).
async function reenter(ax = 450, ay = 300) {
  const [gx, gy] = G(ax, ay);
  const out = await e.toClient(20, 400);                           // black margin left of the app window
  await e.page.mouse.move(out.x, out.y); await wait(300);
  const p = await e.toClient(gx, gy);
  await e.page.mouse.move(p.x, p.y, { steps: 6 }); await wait(500);
}
async function wheelAt(ax, ay, notches, gap = 150, { enter = true } = {}) {   // +n = scroll content down
  if (enter) await reenter(ax, ay);
  for (let i = 0; i < Math.abs(notches); i++) { await e.page.mouse.wheel(0, notches > 0 ? 120 : -120); await wait(gap); }
  await wait(800);
}

// ---------------------------------------------------------------- pixels (read straight from the v86 canvas, guest coords)
const PX = {
  async hash(gx, gy, w, h) {
    return e.page.evaluate(({ gx, gy, w, h }) => {
      const c = document.querySelector('#screen_container canvas'); const ctx = c && c.getContext('2d');
      if (!ctx) return null;                                      // TODO(CAL-3): confirm the v86 canvas exposes a 2d context
      const d = ctx.getImageData(gx, gy, w, h).data; let x = 2166136261;
      for (let i = 0; i < d.length; i += 12) { x ^= d[i]; x = Math.imul(x, 16777619); x ^= d[i + 1]; x = Math.imul(x, 16777619); x ^= d[i + 2]; x = Math.imul(x, 16777619); }
      return x >>> 0;
    }, { gx, gy, w, h });
  },
  async at(gx, gy) {
    return e.page.evaluate(({ gx, gy }) => { const c = document.querySelector('#screen_container canvas'); const d = c.getContext('2d').getImageData(gx, gy, 1, 1).data; return [d[0], d[1], d[2]]; }, { gx, gy });
  },
  // centroid + bbox of pixels near rgb inside a guest-space region (default: whole app client area)
  async find(rgb, tol = 14, region) {
    const r = region || { gx: ORIGIN.x, gy: ORIGIN.y, w: 900, h: 600 };
    return e.page.evaluate(({ rgb, tol, r }) => {
      const c = document.querySelector('#screen_container canvas'); const d = c.getContext('2d').getImageData(r.gx, r.gy, r.w, r.h).data;
      let n = 0, sx = 0, sy = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
      for (let y = 0; y < r.h; y += 2) for (let x = 0; x < r.w; x += 2) {
        const i = (y * r.w + x) * 4;
        if (Math.abs(d[i] - rgb[0]) <= tol && Math.abs(d[i + 1] - rgb[1]) <= tol && Math.abs(d[i + 2] - rgb[2]) <= tol) { n++; sx += x; sy += y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
      return n ? { n, gx: r.gx + sx / n, gy: r.gy + sy / n, bbox: [r.gx + x0, r.gy + y0, r.gx + x1, r.gy + y1] } : { n: 0 };
    }, { rgb, tol, r });
  },
  // vertical runs of a colour along one guest column: used to find user tabs (band colour 230,238,253, >=150 px tall)
  async runsV(gx, rgb, tol = 6, minLen = 100) {
    return e.page.evaluate(({ gx, rgb, tol, minLen, oy }) => {
      const c = document.querySelector('#screen_container canvas'); const d = c.getContext('2d').getImageData(gx, oy, 1, 600).data;
      const runs = []; let s = -1;
      for (let y = 0; y <= 600; y++) {
        const ok = y < 600 && Math.abs(d[y * 4] - rgb[0]) <= tol && Math.abs(d[y * 4 + 1] - rgb[1]) <= tol && Math.abs(d[y * 4 + 2] - rgb[2]) <= tol;
        if (ok && s < 0) s = y; else if (!ok && s >= 0) { if (y - s >= minLen) runs.push([oy + s, oy + y - 1]); s = -1; }
      }
      return runs;
    }, { gx, rgb, tol, minLen, oy: ORIGIN.y });
  },
  // coarse 16x16 cell hash grid of the whole 1024x768 screen (one getImageData call); diff two grids for the bbox of a change
  async grid() {
    return e.page.evaluate(() => {
      const c = document.querySelector('#screen_container canvas'); const ctx = c.getContext('2d'); const W = 1024, H = 768, S = 16, out = [];
      const d = ctx.getImageData(0, 0, W, H).data;
      for (let cy = 0; cy < H / S; cy++) for (let cx = 0; cx < W / S; cx++) {
        let x = 0;
        for (let yy = 0; yy < S; yy += 2) for (let xx = 0; xx < S; xx += 2) { const i = ((cy * S + yy) * W + cx * S + xx) * 4; x = (Math.imul(x, 31) + d[i] + d[i + 1] * 3 + d[i + 2] * 7) | 0; }
        out.push(x);
      }
      return out;
    });
  },
};
function diffBBox(a, b) {
  const cols = 64; let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { const cx = i % cols, cy = Math.floor(i / cols); x0 = Math.min(x0, cx); y0 = Math.min(y0, cy); x1 = Math.max(x1, cx); y1 = Math.max(y1, cy); }
  return x1 < 0 ? null : { gx0: x0 * 16, gy0: y0 * 16, gx1: x1 * 16 + 16, gy1: y1 * 16 + 16 };
}

// ---------------------------------------------------------------- oracles: app.log and sqlite
let logMark = 0;
const readLog = () => e.readFile('root/app.log');
async function markLog(at) { logMark = at != null ? at : (await readLog()).length; }
async function waitLog(re, { since = logMark, timeout = 20000 } = {}) {
  const t = Date.now();
  for (;;) {
    const s = await readLog();
    const m = re.exec(s.slice(since));
    if (m) return m;
    if (Date.now() - t > timeout) throw new Error(`app.log timeout waiting for ${re}\n--- tail ---\n${s.slice(-800)}`);
    await wait(400);
  }
}
// 'switching to' is logged when the switch STARTS; building a screen takes 5-30 s in the VM, so also wait for the pixels to settle.
// Each 'switching to' line is consumed once (seenSwitches), so a screen visited earlier cannot satisfy a later wait.
let seenSwitches = null;
const switchesIn = log => [...log.matchAll(/switching to <class '__main__\.(\w+)'>/g)].map(m => m[1]);
async function waitScreen(cls, o = {}) {
  const t = Date.now(), timeout = o.timeout || 30000;
  if (seenSwitches == null) seenSwitches = 0;
  for (;;) {
    const sw = switchesIn(await readLog());
    const k = sw.findIndex((c, i) => i >= seenSwitches && c === cls);
    if (k >= 0) { seenSwitches = k + 1; break; }
    if (Date.now() - t > timeout) throw new Error(`timeout waiting for a new switch to ${cls}; seen=${seenSwitches}, log has ${sw.slice(-4)}`);
    await wait(500);
  }
  if (!o.noSettle) await waitStable(120000, { quiet: 3, gap: 1200 });
}
async function logSince(since = logMark) { return (await readLog()).slice(since); }
async function lastList(re, since = logMark) {                    // last "[1, 2, 3]" captured by re from the log tail
  const all = [...(await logSince(since)).matchAll(re)]; if (!all.length) return null;
  return all[all.length - 1][1].split(',').map(s => +s.trim());
}

const shq = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
async function dbq(sql, params = [], write = false) {
  if (write && !CFG.dbWrite) throw new Error('DB write fixture needs E2E_ALLOW_DB_WRITE=1');
  const py = write
    ? `import sqlite3,sys;c=sqlite3.connect('${DB}');c.execute(sys.argv[1],sys.argv[2:]);c.commit();print('@@[]@@')`
    : `import sqlite3,json,sys;c=sqlite3.connect('file:${DB}?mode=ro',uri=True);print('@@'+json.dumps(c.execute(sys.argv[1],sys.argv[2:]).fetchall())+'@@')`;
  // never select PassHash/PassSalt (binary, and not for logs)
  const cmd = `python3 -c "${py}" ${shq(sql)} ${params.map(shq).join(' ')}`;
  const out = await e.sh(cmd, 40000);
  const ms = [...out.matchAll(/@@(\[.*?\])@@/gs)];
  if (!ms.length) throw new Error('dbq: no result in serial output: ' + out.slice(-300));
  return JSON.parse(ms[ms.length - 1][1]);
}
const dbOne = async (sql, params) => { const r = await dbq(sql, params); return r.length ? r[0][0] : null; };

// ---------------------------------------------------------------- dialogs
// Tk messageboxes are separate transient toplevels (twm draws them without a title bar), centred on the app and modal
// (grab + focus forced) but twm moves the X focus with the pointer (see CAL-4 below).
// They can appear late (PBKDF2 161803 rounds in emulated Python takes seconds), so: wait for the screen to CHANGE, then settle.
const gridDiff = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n; };
const appCentre = () => G(450, 300);
const sameGrid = (a, b, tol = 6) => gridDiff(a, b) <= tol;      // tolerate a blinking Tk caret (1-2 cells)
// The app is single-threaded Tk: while it builds a screen (5-30 s) the pixels do not change, so pixel stability alone is not
// "ready". Also require the python process to be idle (utime+stime delta over ~1.5 s), read through the serial shell.
async function appTicks() {
  const out = await e.sh("cat /proc/$(pgrep -f 'python3 BUFriends.py' | head -1)/stat", 20000);
  const m = /\(python3\) \S (.*)/.exec(out.replace(/\r/g, ''));
  if (!m) return null;
  const a = m[1].split(' '); return (+a[11]) + (+a[12]);
}
async function waitIdle(timeout = 120000) {
  const t = Date.now(); let prev = await appTicks(), quiet = 0;
  while (Date.now() - t < timeout) {
    await wait(1200); const cur = await appTicks();
    if (cur != null && prev != null && cur - prev <= 4) { if (++quiet >= 2) return Date.now() - t; } else quiet = 0;
    prev = cur;
  }
  return -1;
}
async function waitStable(timeout = 90000, { quiet = 3, gap = 1000 } = {}) {   // N identical consecutive full-screen samples + idle app
  const t = Date.now(); let prev = await PX.grid(), n = 0;
  while (Date.now() - t < timeout) {
    await wait(gap); const g = await PX.grid();
    if (sameGrid(prev, g)) { if (++n >= quiet) { await waitIdle(Math.max(5000, timeout - (Date.now() - t))); return Date.now() - t; } } else n = 0;
    prev = g;
  }
  return -1;
}
async function waitChange(before, timeout = 60000) {
  const t = Date.now();
  while (Date.now() - t < timeout) { const g = await PX.grid(); if (gridDiff(before, g) >= 80) return true; await wait(500); }   // a dialog covers >100 cells; a button hover only ~50
  return false;
}
async function dialogAfter(actionFn, { label = 'dlg', key = 'Return', dismiss = true, timeout = 60000, expectDialog = true, already = false } = {}) {
  const before = await PX.grid();
  await actionFn();
  const changed = already ? true : await waitChange(before, expectDialog ? timeout : 2500);   // already: the dialog is on screen before we look
  if (changed) await waitStable(20000, { quiet: 2, gap: 600 });
  const after = await PX.grid();
  const box = diffBBox(before, after);
  await shot(label);
  dialogs.push({ step: stepId, label, bbox: box, appeared: changed });
  if (expectDialog && !changed) throw new Error(`no dialog appeared for "${label}" within ${timeout} ms`);
  if (dismiss && changed) {
    // CAL-4 (corrected): twm is focus-follows-pointer, so a key only reaches the dialog while the pointer is over it. Hover first.
    const [cx, cy] = box ? [(box.gx0 + box.gx1) / 2, (box.gy0 + box.gy1) / 2] : appCentre();
    const p = await e.toClient(cx, cy);
    await e.page.mouse.move(p.x, p.y, { steps: 4 }); await wait(400);
    await e.press(key); await wait(900);
    // verify the dialog went away: the grid must differ from the "dialog shown" grid
    if (sameGrid(after, await PX.grid(), 12)) { await e.press(key); await wait(900); dialogs[dialogs.length - 1].retried = true; }
  }
  return box;
}
async function dialogNo(actionFn, label) {            // askquestion -> "No"
  return dialogAfter(actionFn, { label, key: 'Escape' });   // CAL-5: verified in S11/S13 logs (see p4-results.md)
}

// ---------------------------------------------------------------- app-level helpers
async function restartApp(cls = 'SignIn') {            // start-app.sh loops: kill python, it relaunches after 1 s
  // NOTE: BUFRIENDS-READY is emitted from mainloop() via after_idle, i.e. only AFTER __init__ returned. On auto-login the
  // "Welcome back" messagebox blocks __init__, so wait on the app.log "switching to" line instead of the serial marker.
  await markLog();
  await e.sh('pkill -f BUFriends.py');
  await waitScreen(cls, { timeout: 120000 });
  await wait(1500);
}
async function gotoSignUpFromSignIn() { await clickT('SignIn', 'link_signup'); await waitScreen('SignUp'); await wait(500); }
async function signupFill({ mail, pw, pw2, dn }) {
  if (mail != null) await typeInto('SignUp', 'entry_email', mail);
  if (pw != null) await typeInto('SignUp', 'entry_password', pw);
  if (pw2 != null) await typeInto('SignUp', 'entry_confirm', pw2);
  if (dn != null) await typeInto('SignUp', 'entry_display', dn);
}
async function signupSubmit(label) { await markLog(); return dialogAfter(() => clickT('SignUp', 'btn_signup'), { label }); }
async function loginAs(mail, pw, { expectScreen = 'Matching', welcome = true } = {}) {
  await markLog();
  await typeInto('SignIn', 'entry_email', mail, { clear: 40 });
  await typeInto('SignIn', 'entry_password', pw, { clear: 30 });
  if (welcome) await dialogAfter(() => e.press('Return'), { label: 'login-welcome' });
  await waitScreen(expectScreen);
  await wait(800);
}
async function logoutViaMenu() {                       // ProfilePage hamburger -> Log out -> yes
  await clickT('Profile', 'btn_hamburger'); await wait(400);
  await markLog();
  await dialogAfter(() => clickT('Profile', 'menu_logout'), { label: 'logout-confirm' });
  await waitScreen('SignIn');
  expect((await e.readFile('root/app/database/sessions.txt')).trim() === '0', 'sessions.txt reset on logout');
}
// scroll the Matching/profile ScrollFrame until colour anchor shows; returns scrolled px estimate
async function scrollUntilColor(rgb, { tol = 20, max = 60, step = 3, ax = 450, ay = 300, minN = 150 } = {}) {
  let n = 0;
  for (;;) {
    const f = await PX.find(rgb, tol);
    if (f.n >= minN) return { found: f, notches: n };
    if (n >= max) throw new Error(`colour ${rgb} not found after ${n} notches`);
    await wheelAt(ax, ay, step); n += step;
  }
}
// wheel behaviour assertion: region hash must change when scrollable and return after scrolling back
async function assertWheel(label, expectScrollable, ax = 450, ay = 300, notches = 3) {
  // whole-screen grid diff with a tolerance for the blinking Tk caret (a hash of a region flickered on SignIn)
  await reenter(ax, ay);
  await waitStable(20000, { quiet: 2, gap: 700 });
  const g0 = await PX.grid();
  await wheelAt(ax, ay, notches, 150, { enter: false }); await waitStable(20000, { quiet: 2, gap: 700 });
  const g1 = await PX.grid();
  await wheelAt(ax, ay, -notches, 150, { enter: false }); await waitStable(20000, { quiet: 2, gap: 700 });
  const g2 = await PX.grid();
  const moved = gridDiff(g0, g1) > 12, back = gridDiff(g0, g2) <= 6;
  wheelResults.push({ step: stepId, label, expectScrollable, moved, backToStart: back, cellsChanged: gridDiff(g0, g1) });
  await shot(`wheel-${label}`);
  expect(moved === expectScrollable, `wheel ${label}: expected scrollable=${expectScrollable}, moved=${moved}`);
  if (expectScrollable) expect(back, `wheel ${label}: did not return to start after scrolling back (notch asymmetry?)`);
}
// Mbti quiz by keyboard. pattern: array of 28 of 'A' | 'B' | '-'.  Focus order assumed: back, (a1,a2)*28, Submit.
async function takeQuizKeys(pattern, { submit = true, delay = 60 } = {}) {
  const k = async key => { await e.press(key); await wait(delay); };
  await clickApp(450, 233);                            // neutral banner click: make sure the app window has pointer focus
  await k('Tab');                                      // -> back button.  TODO(CAL-6): screenshot to confirm focus ring on back button
  for (const p of pattern) {
    if (p === 'A') { await k('Tab'); await k('Space'); await k('Tab'); }
    else if (p === 'B') { await k('Tab'); await k('Tab'); await k('Space'); }
    else { await k('Tab'); await k('Tab'); }
  }
  if (submit) { await k('Tab'); await k('Space'); }    // Submit button
  // FALLBACK (if Tab traversal is not usable): wheelAt() through ~620 px blocks and click PX.find([46,48,51]) left/right halves
  // (radio bg #2E3033), then scroll to the end and click the buttonRaw-coloured Submit. TODO(CAL-7)
}

// ---------------------------------------------------------------- step runner
async function step(id, title, fn) {
  stepId = id;
  if (CFG.only.length && !CFG.only.some(o => id === o || id.startsWith(o + '.'))) return;
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push({ id, title, status: 'pass', note: note || '', ms: Date.now() - t0 });
    console.log('PASS', id, title);
  } catch (err) {
    results.push({ id, title, status: 'fail', error: String(err.message || err), ms: Date.now() - t0 });
    console.log('FAIL', id, title, '\n   ', String(err.message || err).split('\n')[0]);
    await e.screenshot(`p4-${id}-FAIL.png`).catch(() => {});
    if (CFG.strict) throw err;
  }
}
const skip = (id, title, why) => { results.push({ id, title, status: 'skip', note: why }); console.log('SKIP', id, why); };

// ================================================================ SCENARIOS
async function main() {
  e = globalThis.__EMU || await Emu.boot();
  console.log('BOOT_MS', e.bootMs);
  await wait(3000);
  await markLog();
  seenSwitches = switchesIn(await readLog()).length;
  if (ATTACHED) for (const u of Object.values(U)) u.uid = await dbOne('SELECT Uid FROM Users WHERE Email=?', [u.mail]).catch(() => null);

  // ---------------------------------------------------------------- S00 baseline
  await step('S00', 'boot, origin calibration, DB baseline', async () => {
    seenSwitches = 0; await waitScreen('SignIn', { noSettle: true });
    // origin: first non-black pixel on a mid-height row (window left edge) and colour anchor for the client top
    const o = await e.page.evaluate(() => {
      const ctx = document.querySelector('#screen_container canvas').getContext('2d');
      const row = ctx.getImageData(0, 300, 1024, 1).data; let x = 0; while (x < 1024 && row[x * 4] + row[x * 4 + 1] + row[x * 4 + 2] < 30) x++;
      const col = ctx.getImageData(900, 0, 1, 768).data; let y = 0;        // SignIn right pane is #B6E0F7 (182,224,247)
      while (y < 768 && !(Math.abs(col[y * 4] - 182) < 6 && Math.abs(col[y * 4 + 1] - 224) < 6 && Math.abs(col[y * 4 + 2] - 247) < 6)) y++;
      return { x, y };
    });
    cal('CAL-1', `measured origin ${JSON.stringify(o)} vs targets.json ${JSON.stringify(ORIGIN)}`);
    if (Math.abs(o.x - ORIGIN.x) <= 3 && Math.abs(o.y - ORIGIN.y) <= 3) ORIGIN = o;   // trust the measurement only if close
    await shot('signin');
    const n = await dbOne('SELECT count(*) FROM Users');
    expect(n >= 71, `Users baseline ${n}`);
    const tags = (await dbq('SELECT TagName FROM Tags ORDER BY Tid')).map(r => r[0]);
    expect(tags.length === 45 && tags[0] === 'SEM' && tags[44] === 'Cat-Lover', 'Tags seed (45, SEM..Cat-Lover)');
    const admins = (await dbq("SELECT Uid FROM UsersTag WHERE UserType='ADMIN' ORDER BY Uid")).map(r => r[0]);
    expect(JSON.stringify(admins) === '[1,3,4]', 'seed ADMIN uids ' + admins);
    expect((await e.readFile('root/app/database/sessions.txt')).trim() === '0', 'sessions.txt = 0');
    return `origin=${JSON.stringify(ORIGIN)} users=${n}`;
  });
  await step('S00.wheel', 'wheel is a no-op on SignIn (interior not taller than window)', async () => { await assertWheel('SignIn', false, 700, 300); });

  // ---------------------------------------------------------------- S01 sign-in negatives
  await step('S01.1', 'unknown e-mail -> "does not exist"', async () => {
    await typeInto('SignIn', 'entry_email', 'nobody.here@bumail.net');
    await typeInto('SignIn', 'entry_password', 'whatever123');
    await dialogAfter(() => clickT('SignIn', 'btn_signin'), { label: 'not-exist' });
    // expected dialog title "BU Friends  |  Failure", text "[ nobody.here@bumail.net ] does not exist \nPlease check bu-mail carefully and try again"
  });
  await step('S01.2', 'permanently banned e-mail at sign-in', async () => {
    await typeInto('SignIn', 'entry_email', PERMA_BANNED, { clear: 30 });
    await dialogAfter(() => clickT('SignIn', 'btn_signin'), { label: 'perma-ban' });
    // expected: error "[ tsuyu.asui@bumail.net ] has been Permanently Banned"
  });
  await step('S01.3', 'existing user + wrong password via <Return>', async () => {
    await typeInto('SignIn', 'entry_email', SEED_EXISTING, { clear: 30 });
    await typeInto('SignIn', 'entry_password', 'WrongPass1');
    await dialogAfter(() => e.press('Return'), { label: 'bad-password' });
    // expected: warning "Incorrect Password! Please Try Again."; still on SignIn
    expect(!/switching to <class '__main__\.Matching'>/.test(await logSince()), 'must not leave SignIn');
  });

  // ---------------------------------------------------------------- S02 sign-up validation matrix
  const V = [
    ['V1', 'placeholders only -> Information cannot be empty', {}, 'Information cannot be empty'],
    ['V2', 'e-mail without bumail.net', { mail: 'e2e.x@gmail.com' }, 'BU Friends exclusive for Bangkok University'],
    ['V3', 'passwords differ', { mail: 'e2e.v3@bumail.net', pw: 'Passw0rd1', pw2: 'Passw0rd2' }, 'Password do not matching'],
    ['V4', 'password < 8 chars', { mail: 'e2e.v4@bumail.net', pw: 'Ab1', pw2: 'Ab1' }, 'Your password have 3 characters'],
    ['V5', 'password letters only', { mail: 'e2e.v5@bumail.net', pw: 'abcdefgh', pw2: 'abcdefgh' }, 'Mixture of Letters and Numbers'],
    ['V5b', 'password digits only', { mail: 'e2e.v5b@bumail.net', pw: '12345678', pw2: '12345678' }, 'Mixture of Letters and Numbers'],
    ['V6', 'display name 25 chars', { mail: 'e2e.v6@bumail.net', pw: PW, pw2: PW, dn: 'n'.repeat(25) }, 'cannot be longer than 24 characters'],
    ['V7', 'e-mail already exists', { mail: SEED_EXISTING, pw: PW, pw2: PW, dn: 'dup' }, 'has already existed'],
    ['V8', 'permanently banned e-mail', { mail: PERMA_BANNED, pw: PW, pw2: PW, dn: 'banned' }, 'has been Permanently Banned'],
  ];
  const usersBefore = await dbOne('SELECT count(*) FROM Users').catch(() => null);
  await step('S02.0', 'open SignUp', async () => { await gotoSignUpFromSignIn(); await shot('signup'); await assertWheel('SignUp', false, 450, 300); });
  for (const [id, title, f, msg] of V) {
    await step('S02.' + id, 'SignUp: ' + title, async () => {
      await signupFill(f);
      await signupSubmit('reject-' + id);
      expect(/\[SignUp Validator Reject\]|Signup-Validtion/.test(await logSince()), 'validator ran');
      // dialog text to check visually in p4-S02.*-reject-*.png: ' + msg
      // reset the form for the next case: Cancel -> SignIn -> Sign-Up link
      await clickT('SignUp', 'btn_cancel'); await waitScreen('SignIn'); await wait(400);
      await gotoSignUpFromSignIn();
    });
  }
  await step('S02.9', 'no row created by any rejected case', async () => {
    expect((await dbOne('SELECT count(*) FROM Users')) === usersBefore, 'Users count unchanged');
    expect((await dbOne("SELECT count(*) FROM Users WHERE Email LIKE 'e2e.v%'")) === 0, 'no e2e.v* rows');
  });

  // ---------------------------------------------------------------- S03 successful sign-up (user A)
  await step('S03', 'sign up user A, complete screen, DB rows', async () => {
    const maxUid = await dbOne('SELECT max(Uid) FROM Users');
    await signupFill({ mail: U.A.mail, pw: PW, pw2: PW, dn: U.A.name });
    await shot('filled');
    await signupSubmit('welcome');                      // expected info: "Welcome to BU Friends [ Alice E2E ] ..."
    await waitLog(/signup commit/); await waitStable(60000, { quiet: 3, gap: 1200 });
    await wait(800); await shot('complete');            // regiscompleterz.png + two buttons
    U.A.uid = await dbOne('SELECT Uid FROM Users WHERE Email=?', [U.A.mail]);
    expect(U.A.uid === maxUid + 1, `new Uid ${U.A.uid} == max+1 (${maxUid + 1})`);
    expect((await dbq('SELECT UserType,Tid1,Tid2,Tid3,Tid4 FROM UsersTag WHERE Uid=?', [U.A.uid]))[0].every(v => v === null), 'UsersTag row all NULL');
    expect((await dbOne('SELECT Bio FROM Users WHERE Uid=?', [U.A.uid])) === null, 'Bio NULL');
    expect((await dbOne('SELECT length(PassHash) FROM Users WHERE Uid=?', [U.A.uid])) === 32, 'PassHash 32 bytes');
    expect((await dbOne('SELECT length(PassSalt) FROM Users WHERE Uid=?', [U.A.uid])) === 32, 'PassSalt 32 bytes');
    return 'uidA=' + U.A.uid;
  });

  // ---------------------------------------------------------------- S04 MBTI
  await step('S04.1', 'quiz screen, Thai text, wheel, incomplete submit', async () => {
    await markLog();
    await clickT('SignUpComplete', 'btn_mbti'); await waitScreen('Mbti'); await wait(1500);
    await shot('quiz-top');                                         // banner + Thai title; visual check
    await wheelAt(450, 300, 8); await shot('quiz-q1');              // first question text is Thai (leelawadee 22 bold)  TODO(CAL-8): Thai glyphs / mark ordering
    await wheelAt(450, 300, -8);
    await assertWheel('Mbti', true, 450, 300, 5);
    cal('CAL-8', 'review p4-S04.1-quiz-q1.png for Thai glyph shaping and that a question block is ~620 px tall');
  });
  await step('S04.2', 'submit with nothing answered -> "[ 28 ]" warning', async () => {
    await markLog();
    await takeQuizKeys(Array(28).fill('-'), { submit: false });
    await dialogAfter(async () => { await e.press('Tab'); await e.press('Space'); }, { label: 'incomplete' });
    // expected warning: "Please answer MBTi Quiz completely\nYou are left with [ 28 ] Quiz answers that must be answered."
    expect(!/mbti commited/.test(await logSince()), 'nothing committed');
  });
  await step('S04.3', 'all-A -> ISFJ (deterministic: per-dimension A-letter counts are fixed)', async () => {
    // per dimension (7 q each): A=E 3, A=S 4, A=T 3, A=J 4  ->  I, S, F, J   (threshold: sum(list of 1s) > 3 picks E/S/T/J)
    await markLog();
    await takeQuizKeys(Array(28).fill('A'));
    await waitLog(/mbti commited/); await waitScreen('MbtiSuccessfully');
    expect(/ISFJ/.test(await logSince()), 'log shows ISFJ');
    expect((await dbOne('SELECT UserType FROM UsersTag WHERE Uid=?', [U.A.uid])) === 'ISFJ', 'DB UserType ISFJ');
    await wait(800); await shot('result');                  // ISFJ.png 900x600 + single MATCHING button (newUserFlow=1)
    await assertWheel('MbtiSuccessfully', false, 450, 300);
  });

  // ---------------------------------------------------------------- S05 matching: random
  await step('S05', 'Matching random list (12 tabs), scrolling, tab detection', async () => {
    await markLog();
    const lastSw = [...(await readLog()).matchAll(/switching to <class '__main__\.(\w+)'>/g)].pop();
    if (ATTACHED && lastSw && lastSw[1] === 'Matching') await markLog(0);                 // re-run on an already open Matching screen
    else { await clickT('MbtiSuccessfully', 'btn_matching_newuser'); await waitScreen('Matching'); }
    await wait(2500);
    await shot('top');
    const rand = await lastList(/^\[(\d+(?:, \d+){11})\]\s*$/gm);       // print(f"{randLst}\n")
    expect(rand && new Set(rand).size === 12, 'random list of 12 unique uids in log');
    expect(!rand.includes(U.A.uid), 'self excluded');
    const admins = (await dbq("SELECT Uid FROM UsersTag WHERE UserType='ADMIN'")).map(r => r[0]);
    expect(rand.every(u => !admins.includes(u)), 'no ADMIN in random list');
    await assertWheel('Matching', true, 450, 400, 10);
    // tab bands: CAL-9 measured, the first band is at the TOP (guest y=157, pitch 224), not centred in a 6000 px parcel
    const runs0 = await PX.runsV(ORIGIN.x + 46, [230, 238, 253], 6, 120);
    expect(runs0.length >= 1 && Math.abs(runs0[0][0] - (ORIGIN.y + 102)) <= 6, 'first tab band at app y=102: ' + JSON.stringify(runs0));
    cal('CAL-9', `first tab band top at guest y=${runs0[0][0]} (app ${runs0[0][0] - ORIGIN.y}) at scroll 0; pitch ${runs0[1] ? runs0[1][0] - runs0[0][0] : '?'}`);
    await wheelAt(450, 300, 10); await shot('tabs-scrolled10'); await wheelAt(450, 300, -10);
  });

  // ---------------------------------------------------------------- S06 matching: filters
  // The filter panel (MBTI 4x4 grid + 45 tags + Random!/Match!!/X row) is part of the Matching ScrollFrame content.
  // Bottom row (Random! / Match!! / X) is located by colour after scrolling down; its content y depends on the result list length.
  let filterOpen = false;
  async function openFilter() {
    await wheelAt(450, 300, -30);                                        // scroll to top (the hashtag button is at content y 39)
    if (!filterOpen) { await clickT('Matching', 'btn_hashtag_filter'); await waitStable(90000, { quiet: 3, gap: 1200 }); filterOpen = true; }
  }
  const afterMatchReload = async () => { await waitScreen('Matching'); filterOpen = false; };
  async function pressBottom(name, label, opts = {}) {                    // name: btn_match | btn_random
    // The max scroll depends on how many result tabs follow the panel (12 random tabs vs 4 filtered), so locate by colour.
    await wheelAt(450, 300, 25);
    const [rgb, tol] = name === 'btn_match' ? [[87, 80, 218], 45] : [[59, 213, 130], 25];
    const f = await PX.find(rgb, tol);
    expect(f.n > 150, `${name} (colour ${rgb}) visible after scrolling to the bottom, n=${f.n}`);
    const gx = Math.round((f.bbox[0] + f.bbox[2]) / 2), gy = Math.round((f.bbox[1] + f.bbox[3]) / 2);
    if (name === 'btn_match') filterOpen = false;                        // match_tags_commit() destroys the filter panel first, whatever the outcome
    return dialogAfter(() => e.click(gx, gy), { label, ...opts });
  }
  async function matchRun(label, selects, expectUids) {
    await markLog();
    await openFilter();
    for (const name of selects) { await clickT('Matching.filter', name); await wait(300); }
    await shot(label + '-selected');
    await pressBottom('btn_match', label + '-match');                    // 1st dialog: "Matched!!!"
    if (expectUids) {
      await afterMatchReload();
      const got = await lastList(/final uuidlst select random \[([\d, ]+)\]/g);
      expect(got && JSON.stringify([...got].sort((a, b) => a - b)) === JSON.stringify(expectUids), `${label}: uids ${got} != ${expectUids}`);
    }
  }
  await step('S06.1', 'Match with nothing selected -> info', async () => {
    await markLog(); await openFilter(); await shot('filter-open');
    await pressBottom('btn_match', 'none-selected');                     // expected "You did not select any tags"
    expect(!/final uuidlst/.test(await logSince()), 'no match run');
  });
  await step('S06.2', 'MBTI INTJ only -> {27,41,46,52}', async () => { await matchRun('mbti-intj', ['mbti_INTJ'], [27, 41, 46, 52]); await wheelAt(450, 300, -30); await shot('mbti-intj-result'); });
  await step('S06.3', 'tag SEM only -> {11,24,33,56}', async () => { await matchRun('tag-sem', ['tag_1_SEM'], [11, 24, 33, 56]); await wheelAt(450, 300, -30); await shot('tag-sem-result'); });
  await step('S06.4', 'ENTJ + SEM -> no match message', async () => {
    await markLog(); await openFilter();
    await clickT('Matching.filter', 'mbti_ENTJ'); await clickT('Matching.filter', 'tag_1_SEM');
    await pressBottom('btn_match', 'no-match');                          // expected "Currently no one matches your tags required ..." with U+2764 hearts
    expect(!/final uuidlst/.test(await logSince()), 'no uuid list for empty result');
    cal('CAL-11', 'review p4-S06.4-no-match.png: emoji glyph (U+2764 U+FE0F)');
  });
  await step('S06.5', '9th selection -> "at most 8 tags" warning', async () => {
    // start clean: Random! reloads Matching (drops leftover selections), then reopen the panel
    await markLog(); await openFilter();
    await pressBottom('btn_random', 'random-reset', { expectDialog: false, dismiss: false }); await afterMatchReload();
    await openFilter();
    for (const m of ['INTJ', 'INTP', 'ENTJ', 'ENTP', 'INFJ', 'INFP', 'ENFJ', 'ENFP']) await clickT('Matching.filter', 'mbti_' + m);
    await shot('eight-selected');
    await dialogAfter(() => clickT('Matching.filter', 'mbti_ISTJ'), { label: 'max8' });   // "You can select tag at most 8 tags"
    await shot('after-max8');
  });
  await step('S06.6', 'Random! resets filter', async () => {
    await markLog(); await openFilter();
    await pressBottom('btn_random', 'random', { expectDialog: false, dismiss: false });
    await afterMatchReload();
    expect(await lastList(/^\[(\d+(?:, \d+){11})\]\s*$/gm), 'fresh random list logged');
  });

  // ---------------------------------------------------------------- S07 view profile (+ Thai popup)
  await step('S07', 'open a profile from the INTJ filter, MBTI info popup (Thai)', async () => {
    await markLog(); await openFilter();
    await clickT('Matching.filter', 'mbti_INTJ'); await pressBottom('btn_match', 'intj-match'); await afterMatchReload(); await wait(1500);
    // locate first tab band by colour, click its "next" icon at band-relative (+741,+55)
    await wheelAt(450, 300, -30);                                              // first band is at the top
    const runs = await PX.runsV(ORIGIN.x + 46, [230, 238, 253], 6, 120);        // CAL-12: guest column 110 is inside the band (left edge 102) and clear of labels
    expect(runs.length > 0, 'at least one tab band');
    const [top] = runs[0];
    await markLog();
    await e.click(102 + 741, top + 55);                                         // CAL-12: band left edge guest x=102; next icon at +741,+55
    const m = await waitLog(/uid select review (\d+)/); const uid = +m[1];
    expect([27, 41, 46, 52].includes(uid), `reviewed uid ${uid} in INTJ set (assert on log, not on tab label)`);
    await waitScreen('ProfileReviewPage'); await wait(1500); await shot('review');
    return 'reviewed uid ' + uid;
  });
  await step('S07b', 'profile wheel (only scrollable when the user has posts) and MBTI info popup (Thai)', async () => {
    const uid = (await lastList(/uid select review (\d+)/g, 0)).pop();
    const nposts = await dbOne('SELECT count(*) FROM Postings WHERE Uid=?', [String(uid)]);
    cal('NOTE', `ProfileReview uid ${uid} has ${nposts} post(s); wheel scrollable only if the page is taller than 600 px`);
    await assertWheel('ProfileReview', nposts > 0, 450, 300, 4).catch(err => { if (nposts > 0) throw err; });
    // MBTI tag colour for NT = (175,134,227); click it to open the Thai description popup
    const tag = await PX.find([175, 134, 227], 6);
    expect(tag.n > 100, 'purple NT tag visible');
    await e.click(Math.round(tag.gx), Math.round(tag.gy)); await wait(1200); await shot('mbti-popup-thai');
    // popup is centred at app (450,300); close button located by screenshot (TODO(CAL-13))
    await clickT('MbtiInfo', 'btn_close'); await wait(500);
    return 'reviewed uid ' + uid;
  });

  // ---------------------------------------------------------------- S08 report a user
  await step('S08', 'ReportUser dialog: position, close, send, DB row', async () => {
    const uid = +(await lastList(/uid select review (\d+)/g, 0).then(l => l[l.length - 1]));
    await clickT('ProfileReview', 'btn_hamburger'); await wait(500); await shot('menu');
    await clickT('ProfileReview', 'menu_report'); await wait(1200); await shot('dialog');
    // frame is placed at app (100,85) 700x410 => guest x 164..864, y 140..550. Row/column scans for the first/last non-white pixel
    // (a colour bbox is polluted by the profile page behind it).
    const edges = await e.page.evaluate(({ ox, oy }) => {
      const ctx = document.querySelector('#screen_container canvas').getContext('2d');
      const row = ctx.getImageData(ox, oy + 110, 900, 1).data, col = ctx.getImageData(ox + 300, oy, 1, 600).data;
      const nw = (d, i) => d[i * 4] < 245 || d[i * 4 + 1] < 245 || d[i * 4 + 2] < 245;
      let x0 = 0; while (x0 < 900 && !nw(row, x0)) x0++; let x1 = 899; while (x1 > 0 && !nw(row, x1)) x1--;
      let y0 = 40; while (y0 < 600 && !nw(col, y0)) y0++;
      return { x0: ox + x0, x1: ox + x1, y0: oy + y0 };
    }, { ox: ORIGIN.x, oy: ORIGIN.y });
    expect(Math.abs(edges.x0 - (ORIGIN.x + 100)) <= 4 && Math.abs(edges.x1 - (ORIGIN.x + 800)) <= 4 && Math.abs(edges.y0 - (ORIGIN.y + 85)) <= 4, `report frame edges ${JSON.stringify(edges)} vs guest x164..864 y140`);
    dialogs.push({ step: stepId, label: 'ReportUser-frame', bbox: { gx0: edges.x0, gy0: edges.y0, gx1: edges.x1, gy1: edges.y0 + 410 } });
    const before = await dbOne('SELECT count(*) FROM Reports');
    await clickT('ReportUser', 'btn_close'); await wait(600);                 // close without sending
    expect((await dbOne('SELECT count(*) FROM Reports')) === before, 'close does not insert');
    await clickT('ProfileReview', 'btn_hamburger'); await wait(500);
    await clickT('ProfileReview', 'menu_report'); await wait(1000);
    await typeInto('ReportUser', 'text_details', 'E2E report body text');
    // OPTIONAL TODO(CAL-14): open combobox (combo_subject), pick 'Fake Account' (4th) by Down/Return or by clicking the list
    await dialogAfter(() => clickT('ReportUser', 'btn_send'), { label: 'sent' });   // info "[ name ] has been reported\nThank for information"
    const row = (await dbq('SELECT ReporterUid,ReportedUid,Header,Detail,Status FROM Reports ORDER BY Rid DESC LIMIT 1'))[0];
    expect(row[0] === U.A.uid && row[1] === uid && row[2] === 'Violence' && row[3] === 'E2E report body text' && row[4] === 0, 'report row ' + JSON.stringify(row));
    // 256 char limit on Details: warn + trim handled by update_text_limit (counter label n/256)
    return `report by ${row[0]} on ${row[1]}`;
  });

  // ---------------------------------------------------------------- S09 posting (limit quirks)
  await step('S09', 'ProfilePage: empty post, 299 ok, 300 rejected, 301st key warns and trims', async () => {
    const lastSw = switchesIn(await readLog()).pop();
    if (!(ATTACHED && lastSw === 'ProfilePage')) {
      await clickT('ProfileReview', 'btn_back'); await waitScreen('Matching');
      await wheelAt(450, 300, -30);                                          // back to top
      await clickT('Matching', 'btn_my_profile'); await waitScreen('ProfilePage');
      await shot('profile');
    }
    // CAL-15/16 measured: after 3 notches the Post button centre is at guest (815,555); the Text box centre is 300 px left and 103 px above it
    await wheelAt(450, 300, -30); await wheelAt(450, 300, 3); await shot('profile-scrolled');
    const postBtn = async () => { const f = await PX.find([87, 79, 217], 20); expect(f.n > 300, 'Post button visible'); return [Math.round(f.gx), Math.round(f.gy)]; };
    const boxClick = async () => { const [x, y] = await postBtn(); await e.click(x - 300, y - 103); await wait(500); };
    const reload3 = async () => { await waitScreen('ProfilePage'); await wheelAt(450, 300, 3); };
    await boxClick(); await e.press('Control+/'); await e.press('BackSpace'); await wait(400);   // box may hold leftovers from earlier attempts
    // 1) empty post
    await dialogAfter(async () => { const [x, y] = await postBtn(); await e.click(x, y); }, { label: 'empty' });          // "Your post cannot be empty"
    // 2) 299 chars -> stored with the trailing newline => length 300
    await boxClick(); await e.type('a'.repeat(299), 25); await wait(500); await shot('typed299');
    await markLog(); { const [x, y] = await postBtn(); await e.click(x, y); }
    await reload3();
    expect((await dbOne('SELECT length(Detail) FROM Postings WHERE Uid=? ORDER BY Pid DESC LIMIT 1', [U.A.uid])) === 300, '299 typed chars stored as 300 (with \n)');
    // 3) 300 chars: the counter reads 300/300 but post_event sees 301 with the newline -> rejected (ORIGINAL-APP quirk)
    await boxClick(); await e.type('b'.repeat(300), 25); await wait(500); await shot('typed300');
    const nBefore = await dbOne('SELECT count(*) FROM Postings WHERE Uid=?', [U.A.uid]);
    await dialogAfter(async () => { const [x, y] = await postBtn(); await e.click(x, y); }, { label: 'len300' });
    expect((await dbOne('SELECT count(*) FROM Postings WHERE Uid=?', [U.A.uid])) === nBefore, '300 chars: no insert');
    // 4) clear, then 301 chars: the KeyRelease handler warns on the 301st character and trims
    await boxClick(); await e.press('Control+/'); await e.press('BackSpace'); await wait(500);
    await dialogAfter(async () => { await e.type('c'.repeat(301), 25); }, { label: 'len301' });
    await wait(800); await shot('after301');                                  // counter after the trim (CAL-17)
    // leave the box empty again
    await boxClick(); await e.press('Control+/'); await e.press('BackSpace');
    return 'ORIGINAL-APP: effective max 299 chars; 300 rejected by post_event; 301st key warns';
  });

  // ---------------------------------------------------------------- S10 edit profile
  // Edit page: calibrated on the real screen. Without interests the page fits the window (not scrollable); Save is the only purple button.
  const savePos = async () => { const f = await PX.find([87, 79, 217], 25); expect(f.n > 300, 'Save button visible'); return [Math.round((f.bbox[0] + f.bbox[2]) / 2), Math.round((f.bbox[1] + f.bbox[3]) / 2)]; };
  const clickSave = async () => { const [x, y] = await savePos(); await e.click(x, y); };
  const clearField = async () => { await e.press('Control+/'); await wait(150); await e.press('BackSpace'); await wait(200); };
  await step('S10.1', 'Edit: name/bio validation messages', async () => {
    const lastSw = switchesIn(await readLog()).pop();
    if (!(ATTACHED && lastSw === 'EditPage')) {
      await wheelAt(450, 300, -30);
      await clickT('Profile', 'btn_hamburger'); await wait(500); await clickT('Profile', 'menu_edit'); await waitScreen('EditPage');
    }
    await shot('edit'); await assertWheel('EditPage', false, 450, 300, 3);
    await clickT('EditPage', 'entry_name'); await wait(CFG.settle); await clearField(U.A.name.length + 4);
    await dialogAfter(clickSave, { label: 'empty-name' });                              // "Your name cannot be empty"
    await clickT('EditPage', 'entry_name'); await wait(CFG.settle); await e.type('N'.repeat(33), 40);
    await dialogAfter(clickSave, { label: 'name33' });                                  // "... cannot be longer than 32 characters"
    await clickT('EditPage', 'entry_name'); await wait(CFG.settle); await clearField(40); await e.type('Alice Edited', 60);
    await clickT('EditPage', 'text_bio'); await wait(CFG.settle); await e.type('x'.repeat(101), 15);
    await shot('bio101');
    await dialogAfter(clickSave, { label: 'bio101' });                                  // "Your bio cannot be longer than 100 characters"
    expect((await dbOne('SELECT DisplayName FROM Users WHERE Uid=?', [U.A.uid])) === U.A.name, 'no DB change on rejected saves');
  });
  const openEdit = async () => {
    await wheelAt(450, 300, -30);
    await clickT('Profile', 'btn_hamburger'); await wait(500); await clickT('Profile', 'menu_edit'); await waitScreen('EditPage');
  };
  // Add Interest search: the "Search" placeholder is pre-selected on open (type immediately) - a click would deselect it
  const searchTags = async (q, { fresh = false } = {}) => {
    if (!fresh) { await clickT('AddInterest', 'entry_search'); await wait(400); }
    await e.press('Control+/'); await wait(200); await e.type(q, 60); await e.press('Return'); await wait(7000);
  };
  await step('S10.2', 'Edit: bio, interests via Add Interest (search), save, DB', async () => {
    const lastSw = switchesIn(await readLog()).pop();
    if (!(ATTACHED && lastSw === 'EditPage')) await openEdit();
    await clickT('EditPage', 'entry_name'); await wait(CFG.settle); await clearField(40); await e.type('Alice Edited', 60);
    await clickT('EditPage', 'text_bio'); await wait(CFG.settle); await e.press('Control+/'); await e.press('BackSpace'); await e.type('hello e2e', 40);
    await clickT('EditPage', 'btn_add_tag_empty'); await wait(2000); await waitStable(60000, { quiet: 3, gap: 1200 }); await shot('add-interest');
    await assertWheel('AddInterest', true, 450, 400, 3);
    await searchTags('Cod', { fresh: true });                               // typed straight away: placeholder is pre-selected
    await shot('search-cod'); await clickT('AddInterest', 'search_result_single'); await wait(800);   // Coding (Tid 20)
    await searchTags('pop'); await shot('search-pop');
    for (const k of ['search_result_first']) { await clickT('AddInterest', k); await wait(600); }      // K-pop (22)
    await clickApp(450, 234); await wait(600); await clickApp(716, 234); await wait(600);              // J-pop (23), T-pop (24)
    await shot('pop-selected');
    await clickT('AddInterest', 'btn_back'); await waitStable(60000, { quiet: 3, gap: 1200 }); await shot('edit-with-tags');
    await assertWheel('EditPage-4tags', false, 450, 300, 3).catch(() => {});                           // recorded only
    await markLog(); await dialogAfter(clickSave, { label: 'saved' });                                 // "Profile has been successfully edited"
    await waitScreen('ProfilePage');
    expect((await dbOne('SELECT DisplayName FROM Users WHERE Uid=?', [U.A.uid])) === 'Alice Edited', 'name saved');
    expect((await dbOne('SELECT Bio FROM Users WHERE Uid=?', [U.A.uid])) === 'hello e2e', 'bio saved');
    const t = (await dbq('SELECT Tid1,Tid2,Tid3,Tid4 FROM UsersTag WHERE Uid=?', [U.A.uid]))[0];
    expect(JSON.stringify(t) === '[20,22,23,24]', 'tags stored in Tid order ' + t);
  });
  await step('S10.3', 'Edit: remove interest and MBTI by their (x), 4-tag cap, save', async () => {
    await openEdit(); await shot('edit-reopened');
    if ((await dbOne('SELECT DisplayName FROM Users WHERE Uid=?', [U.A.uid])) !== 'Alice Edited') { await clickT('EditPage', 'entry_name'); await wait(CFG.settle); await clearField(40); await e.type('Alice Edited', 60); }
    // (x) icon of the 2nd tag on row 1 (J-pop) is at guest (494,532) -> app (430,477)
    await clickApp(430, 477); await wait(1500); await shot('tag-removed');
    await clickApp(431, 335); await wait(1500); await shot('mbti-removed');        // MBTI (x)
    // now 3 interests: open Add Interest and select two more -> the 5th selection must warn "at most 4 tags"
    const [px, py] = await (async () => { const f = await PX.find([153, 153, 153], 4, { gx: 384 + 0, gy: 55 + 300, w: 200, h: 300 }); return f.n ? [f.gx - ORIGIN.x, f.gy - ORIGIN.y] : [388, 414]; })();
    cal('CAL-19', `"+" centroid at app ${px},${py}`);
    await clickApp(px, py); await wait(2000); await waitStable(60000, { quiet: 3, gap: 1200 });
    await clickT('AddInterest', 'tag_1_SEM'); await wait(600);                          // 4th interest
    await dialogAfter(() => clickT('AddInterest', 'tag_2_DMC'), { label: 'cap4' });     // "You can select tag at most 4 tags"
    await clickT('AddInterest', 'btn_back'); await waitStable(60000, { quiet: 3, gap: 1200 });
    await markLog(); await dialogAfter(clickSave, { label: 'saved2' });
    await waitScreen('ProfilePage');
    const row = (await dbq('SELECT UserType,Tid1,Tid2,Tid3,Tid4 FROM UsersTag WHERE Uid=?', [U.A.uid]))[0];
    expect(row[0] === null, 'MBTI cleared, UserType=' + row[0]);
    expect((await dbOne('SELECT DisplayName FROM Users WHERE Uid=?', [U.A.uid])) === 'Alice Edited', 'name saved');
    return 'row ' + JSON.stringify(row);
  });
  await step('S10.4', 'Edit: "Do the test?" -> quiz all-B -> ENTP -> EDIT PROFILE', async () => {
    if (!(ATTACHED && switchesIn(await readLog()).pop() === 'EditPage')) await openEdit();
    // with no MBTI the tag slot shows a "Do the test?" link at the same place as "Redo the test?"
    await shot('edit-no-mbti');
    await clickApp(388, 335); await waitScreen('Mbti'); await wheelAt(450, 300, 1); await wheelAt(450, 300, -1);
    await takeQuizKeys(Array(28).fill('B'));
    await waitLog(/mbti commited/); await waitScreen('MbtiSuccessfully'); await shot('result-entp');
    expect((await dbOne('SELECT UserType FROM UsersTag WHERE Uid=?', [U.A.uid])) === 'ENTP', 'ENTP (complement of ISFJ)');
    await clickT('MbtiSuccessfully', 'btn_editprofile'); await waitScreen('EditPage');
    await clickT('EditPage', 'btn_back'); await waitScreen('ProfilePage');
  });

  // ---------------------------------------------------------------- S11 account: change password, logout/login
  await step('S11', 'MyAccount -> ChangePassword negatives + success, re-login with new password', async () => {
    if (!(ATTACHED && switchesIn(await readLog()).pop() === 'ChangePasswordPage')) {
      await wheelAt(450, 300, -30);
      await clickT('Profile', 'btn_hamburger'); await wait(500); await clickT('Profile', 'menu_account'); await waitScreen('MyAccountPage');
      await shot('myaccount'); await assertWheel('MyAccount', true);           // CAL-21: the illustration makes the page taller than the window, so it scrolls
      await clickT('MyAccount', 'btn_change_password'); await waitScreen('ChangePasswordPage'); await shot('chgpw');
    }
    await dialogAfter(() => clickT('ChangePassword', 'btn_update'), { label: 'cur-empty' });            // "Please enter current password"
    await typeInto('ChangePassword', 'entry_current', PW); await typeInto('ChangePassword', 'entry_new', 'short1'); await typeInto('ChangePassword', 'entry_confirm', 'short1');
    await dialogAfter(() => clickT('ChangePassword', 'btn_update'), { label: 'new-short' });            // "Invalid password!!! ... At least 8 characters"
    await typeInto('ChangePassword', 'entry_new', '', { clear: 10 }); await typeInto('ChangePassword', 'entry_new', PW2);
    await typeInto('ChangePassword', 'entry_confirm', '', { clear: 10 }); await typeInto('ChangePassword', 'entry_confirm', PW2 + 'x');
    await dialogAfter(() => clickT('ChangePassword', 'btn_update'), { label: 'mismatch' });              // "Password do not matching"
    await typeInto('ChangePassword', 'entry_confirm', '', { clear: 20 }); await typeInto('ChangePassword', 'entry_confirm', PW2);
    await typeInto('ChangePassword', 'entry_current', '', { clear: 20 }); await typeInto('ChangePassword', 'entry_current', 'WrongOld9');
    await dialogAfter(() => clickT('ChangePassword', 'btn_update'), { label: 'wrong-current' });         // "Incorrect current password!"
    await typeInto('ChangePassword', 'entry_current', '', { clear: 20 }); await typeInto('ChangePassword', 'entry_current', PW);
    await markLog();
    await dialogAfter(() => clickT('ChangePassword', 'btn_update'), { label: 'pw-changed' });             // info "Password has been successfully changed" (Return only works from the confirm field)
    await waitScreen('MyAccountPage');
    // logout via hamburger, log in with old (fail) then new (ok)
    await clickT('MyAccount', 'btn_back'); await waitScreen('ProfilePage'); await wait(1200);
    await logoutViaMenu();
    await typeInto('SignIn', 'entry_email', U.A.mail); await typeInto('SignIn', 'entry_password', PW);
    await dialogAfter(() => e.press('Return'), { label: 'old-pw-rejected' });
    await typeInto('SignIn', 'entry_password', '', { clear: 20 }); await typeInto('SignIn', 'entry_password', PW2);
    await markLog();
    await dialogAfter(() => e.press('Return'), { label: 'new-pw-welcome' });
    await waitScreen('Matching'); await wait(800);
    return 'password changed and verified';
  });

  // ---------------------------------------------------------------- S12 persistence across APP restart (in guest)
  await step('S12', 'session restore after app restart ("Welcome back")', async () => {
    expect((await e.readFile('root/app/database/sessions.txt')).trim() === String(U.A.uid), 'sessions.txt holds uid');
    await restartApp('Matching');
    await dialogAfter(async () => {}, { label: 'welcome-back', already: true });              // "Welcome back! [ Alice Edited ]" (user has no MBTI now -> Matching)
    expect((await dbOne('SELECT DisplayName FROM Users WHERE Uid=?', [U.A.uid])) === 'Alice Edited', 'data survived app restart');
  });
  if (CFG.persist) {
    await step('S12.reload', 'data persists across PAGE reload (needs P5 IndexedDB layer)', async () => {
      await e.page.reload(); await e.waitSerial('BUFRIENDS-READY', 600000, 0);
      // TODO(P5): wait for persistence restore, then repeat S12 asserts; then click "Reset demo" and assert Users count back to baseline
    });
  } else skip('S12.reload', 'page-reload persistence', 'blocked on P5 (IndexedDB overlay); without it a reload resets the guest disk. Run with E2E_PERSIST=1 after P5.');

  // ---------------------------------------------------------------- S13 administration
  if (CFG.adminMode === 'skip' || !CFG.dbWrite) {
    skip('S13', 'Administration flows', 'needs E2E_ADMIN_MODE=promote|hash and E2E_ALLOW_DB_WRITE=1 (seed admin passwords are unknown)');
  } else {
    await step('S13.0', 'fixtures: victim user C, admin user (promoted), report rows', async () => {
      await clickT('Matching', 'btn_my_profile'); await waitScreen('ProfilePage'); await wait(1200);
      await logoutViaMenu();
      for (const u of [U.C, U.ADM]) {
        await gotoSignUpFromSignIn();
        await signupFill({ mail: u.mail, pw: PW, pw2: PW, dn: u.name });
        await signupSubmit('fixture-' + u.name.split(' ')[0]);
        u.uid = await dbOne('SELECT Uid FROM Users WHERE Email=?', [u.mail]);
        await clickT('SignUpComplete', 'btn_matching'); await waitScreen('Matching'); await wait(1500);
        await clickT('Matching', 'btn_my_profile'); await waitScreen('ProfilePage'); await wait(1200);
        await logoutViaMenu();
      }
      // Admin account options (no app code change; both are test-time guest fixtures, shipped DB untouched):
      //  promote : UPDATE UsersTag SET UserType='ADMIN' for the freshly signed-up user (password already known = PW). No hashing needed.
      //  hash    : for a SEED admin (uid 1/3/4) write a known PBKDF2 hash: hashlib.pbkdf2_hmac('sha256', pw.encode(), salt, 161803)
      //            with salt = os.urandom(32); store hash and salt as BLOB (bytes) in Users.PassHash / Users.PassSalt. See p4-plan.md 3.2.
      if (CFG.adminMode === 'promote') await dbq("UPDATE UsersTag SET UserType='ADMIN' WHERE Uid=?", [String(U.ADM.uid)], true);
      else throw new Error('E2E_ADMIN_MODE=hash is documented in p4-plan.md but not automated here (needs a Python helper that writes BLOBs)');
      // Reports queue after this step, by Rid asc: 1,2,3 seed | 4 = A reports a seeded INTJ user (S08) | 5 = A reports C | 6..13 fillers (reported uid 5)
      await dbq("INSERT INTO Reports(ReporterUid,ReportedUid,Header,Detail) VALUES(?,?,?,?)", [String(U.A.uid), String(U.C.uid), 'Fake Account', 'e2e fixture report'], true);
      // 8 filler reports so the inner admin ScrollFrame (440 px tall, 65 px per row) becomes scrollable
      for (let i = 0; i < 8; i++) await dbq("INSERT INTO Reports(ReporterUid,ReportedUid,Header,Detail) VALUES(?,?,?,?)", [String(U.A.uid), '5', 'Violence', 'filler ' + i], true);
    });
    await step('S13.1', 'admin login lands on Administration, report list, wheel in inner list', async () => {
      await markLog();
      await typeInto('SignIn', 'entry_email', U.ADM.mail); await typeInto('SignIn', 'entry_password', PW);
      await dialogAfter(() => e.press('Return'), { label: 'admin-welcome' });
      await waitScreen('Administration'); await wait(1500); await shot('admin-reports');
      await assertWheel('Administration-inner', true, 450, 400, 3);             // inner ScrollFrame (bottomFrame 800x440)
      await assertWheel('Administration-outer', false, 450, 40);                 // outer page (top bar region) is not taller than the window
      await clickT('Administration', 'tab_blacklist'); await wait(800); await shot('admin-blacklist-empty');
      await clickT('Administration', 'tab_reports'); await wait(800);
    });
    await step('S13.2', 'open seeded report Rid 1 (Thai detail), close', async () => {
      await clickT('Administration', 'report_row_1'); await wait(1200); await shot('request-report-thai');   // Rid1 Detail is Thai text (render-only check)
      await clickT('RequestReport', 'btn_close'); await wait(800);
    });
    await step('S13.3', 'ban 7 days from the report queue (victim C = 5th row)', async () => {
      await clickT('Administration', 'report_row_5'); await wait(1200); await shot('request-report-C');
      await markLog();
      await clickT('RequestReport', 'btn_reported_name'); await waitScreen('AdminReviewPage'); await wait(1500); await shot('admin-review-C');
      await clickT('AdminReview', 'btn_hamburger'); await wait(500); await shot('admin-menu');
      await dialogAfter(() => clickT('AdminReview', 'menu_blacklist'), { label: 'ban-confirm' });          // askquestion "Are you sure you want to ban this account?" -> Yes
      await wait(2500); await dialogAfter(async () => {}, { label: 'banned', already: true });                                              // info "This account has been banned" (first ban branch)
      await waitScreen('Administration');
      const r = (await dbq("SELECT Status,Amount,substr(StartDate,1,10),substr(EndDate,1,10),julianday(EndDate)-julianday(StartDate) FROM Blacklists WHERE Uid=?", [String(U.C.uid)]))[0];
      expect(r && r[0] === 1 && r[1] === 1 && Math.abs(r[4] - 7) < 0.01, 'blacklist row (1,1,+7d) ' + JSON.stringify(r));
      expect((await dbOne('SELECT count(*) FROM Reports WHERE ReportedUid=? AND Status=0', [String(U.C.uid)])) === 0, 'C reports closed');
      await clickT('Administration', 'tab_blacklist'); await wait(800); await shot('admin-blacklist-C');   // "This account has been banned 1 times"
      await clickT('Administration', 'tab_reports'); await wait(800);
    });
    await step('S13.4', 'reject a report (A report on seeded INTJ user = now 4th row)', async () => {
      const rid = await dbOne("SELECT Rid FROM Reports WHERE ReporterUid=? AND Detail='E2E report body text'", [String(U.A.uid)]);
      await clickT('Administration', 'report_row_4'); await wait(1200); await shot('request-report-A');
      await clickT('RequestReport', 'btn_reject'); await waitScreen('Administration'); await wait(1000);
      expect((await dbOne('SELECT Status FROM Reports WHERE Rid=?', [String(rid)])) === 1, 'rejected report Status=1');
      expect((await dbOne('SELECT count(*) FROM Reports WHERE Status=0')) === 3 + 8, 'only that Rid was closed (3 seed + 8 fillers still open)');
    });
    await step('S13.5', 'search: already-banned warning, then delete -> PermanentBanned', async () => {
      await clickT('Administration', 'entry_search'); await e.press('Control+/'); await e.type('e2e.vic', 60); await e.press('Return'); await wait(1200); await shot('admin-search');
      await clickT('Administration', 'search_result_first'); await waitScreen('AdminReviewPage'); await wait(1500);
      await clickT('AdminReview', 'btn_hamburger'); await wait(500);
      await dialogAfter(() => clickT('AdminReview', 'menu_blacklist'), { label: 'reban-confirm' });          // Yes
      await wait(2500); await dialogAfter(async () => {}, { label: 'already-banned', already: true });                                         // warning "This account has already banned ... [major offense] Deactivate this account"
      await markLog();                                               // the hamburger menu is still open after the warning (a second click would close it)
      await dialogAfter(() => clickT('AdminReview', 'menu_delete'), { label: 'delete-confirm' });             // Yes
      await wait(2500); await dialogAfter(async () => {}, { label: 'deleted', already: true });                                                // info "This account has been deactivated"
      await waitScreen('Administration');
      expect((await dbOne('SELECT count(*) FROM Users WHERE Uid=?', [String(U.C.uid)])) === 0, 'C deleted');
      expect((await dbOne('SELECT count(*) FROM PermanentBanned WHERE Email=?', [U.C.mail])) === 1, 'C e-mail permanently banned');
      expect((await dbOne('SELECT count(*) FROM Reports WHERE ReportedUid=? OR ReporterUid=?', [String(U.C.uid), String(U.C.uid)])) === 0, 'C reports removed');
    });
    await step('S13.6', 'admin logout', async () => {
      await dialogAfter(() => clickT('Administration', 'btn_logout'), { label: 'admin-logout' }); await waitScreen('SignIn');
      // permanent-ban sign-up of C's e-mail is covered by S14
    });
    await step('S14', 'banned/deleted user can neither sign in nor sign up again', async () => {
      await typeInto('SignIn', 'entry_email', U.C.mail, { clear: 40 }); await typeInto('SignIn', 'entry_password', PW);
      await dialogAfter(() => e.press('Return'), { label: 'perma-banned-login' });                  // "[ e2e.victim@bumail.net ] has been Permanently Banned"
      await gotoSignUpFromSignIn(); await signupFill({ mail: U.C.mail, pw: PW, pw2: PW, dn: 'again' });
      await signupSubmit('perma-banned-signup');
      await clickT('SignUp', 'btn_cancel'); await waitScreen('SignIn');
    });
    await step('S14b', 'temporary ban (7 days) blocks sign-in with the two dates (CAL-25; Blacklists row inserted as a fixture for user A)', async () => {
      await dbq("INSERT INTO Blacklists (Uid) VALUES (?)", [String(U.A.uid)], true);
      await dbq("UPDATE Blacklists SET EndDate = datetime(StartDate, '+7 days') WHERE Uid = ?", [String(U.A.uid)], true);
      await typeInto('SignIn', 'entry_email', U.A.mail, { clear: 40 }); await typeInto('SignIn', 'entry_password', PW2, { clear: 30 });
      await dialogAfter(() => e.press('Return'), { label: 'temp-banned' });                  // "<mail> has been banned from BU Friends / From [ .. ] / Untill [ .. ]"
      await dbq("DELETE FROM Blacklists WHERE Uid = ?", [String(U.A.uid)], true);            // undo the fixture so S15 can log in
    });
  }

  // ---------------------------------------------------------------- S15 deactivate (self)
  await step('S15', 'self-deactivate: wrong password, correct password, app restarts to SignIn, rows gone', async () => {
    if (!(await dbOne('SELECT count(*) FROM Users WHERE Uid=?', [String(U.A.uid)]))) throw new Error('user A missing');
    // ensure we are logged in as A on Matching
    const cur = await e.readFile('root/app/database/sessions.txt');
    if (cur.trim() !== String(U.A.uid)) { await loginAs(U.A.mail, PW2, { welcome: true }); }
    await clickT('Matching', 'btn_my_profile'); await waitScreen('ProfilePage'); await wait(1200);
    await clickT('Profile', 'btn_hamburger'); await wait(500); await clickT('Profile', 'menu_account'); await waitScreen('MyAccountPage'); await wait(800);
    await clickT('MyAccount', 'btn_deactivate'); await waitScreen('DeactivatePage'); await wait(1200); await shot('deactivate');
    await dialogAfter(() => clickT('Deactivate', 'btn_deactivate'), { label: 'empty-pw' });             // "Please enter your password"
    await typeInto('Deactivate', 'entry_password', 'Nope12345');
    await dialogAfter(() => e.press('Return'), { label: 'wrong-pw' });                                  // "Incorrect password! Please try again"
    await typeInto('Deactivate', 'entry_password', '', { clear: 20 }); await typeInto('Deactivate', 'entry_password', PW2);
    const since = (await e.serial()).length;
    await dialogAfter(() => e.press('Return'), { label: 'confirm-1' });                                 // askquestion -> Yes
    await wait(2500); await dialogAfter(async () => {}, { label: 'goodbye', already: true });                                            // info "Your account has been deactivated ..." then controller.destroy()
    await e.waitSerial('BUFRIENDS-READY', 120000, since);                                               // start-app.sh restarts the app
    await wait(1500); await markLog(); await shot('after-deactivate');
    for (const [t, col] of [['Users', 'Uid'], ['UsersTag', 'Uid'], ['Postings', 'Uid'], ['Blacklists', 'Uid']])
      expect((await dbOne(`SELECT count(*) FROM ${t} WHERE ${col}=?`, [String(U.A.uid)])) === 0, `${t} row removed`);
    expect((await dbOne('SELECT count(*) FROM Reports WHERE ReporterUid=? OR ReportedUid=?', [String(U.A.uid), String(U.A.uid)])) === 0, 'Reports removed');
    expect((await e.readFile('root/app/database/sessions.txt')).trim() === '0', 'session cleared');
    expect((await dbOne('SELECT count(*) FROM PermanentBanned WHERE Email=?', [U.A.mail])) === 0, 'self-deactivation is NOT a permanent ban');
  });

  // ---------------------------------------------------------------- S16 summary matrices
  await step('S16', 'wheel matrix and dialog geometry summary', async () => {
    const bad = dialogs.filter(d => d.bbox && (d.bbox.gx0 < 0 || d.bbox.gy0 < 0 || d.bbox.gx1 > 1024 || d.bbox.gy1 > 768));
    expect(bad.length === 0, 'dialogs inside the 1024x768 screen: ' + JSON.stringify(bad));
    const off = dialogs.filter(d => d.bbox && Math.abs((d.bbox.gx0 + d.bbox.gx1) / 2 - 512) > 220);
    cal('CAL-26', `dialogs whose centre is >220 px from screen centre: ${off.map(d => d.step + ':' + d.label).join(', ') || 'none'}`);
    return JSON.stringify(wheelResults);
  });

  // ---------------------------------------------------------------- report
  const summary = { when: new Date().toISOString(), config: CFG, origin: ORIGIN, notchPx: NOTCH_PX, results, wheelResults, dialogs, calibrationTodos: todos };
  fs.writeFileSync(path.join(OUT_DIR, 'p4-results-' + Date.now() + '.json'), JSON.stringify(summary, null, 1));
  const fails = results.filter(r => r.status === 'fail').length;
  console.log(`\nP4 done: ${results.filter(r => r.status === 'pass').length} pass, ${fails} fail, ${results.filter(r => r.status === 'skip').length} skip. Results: tests/e2e/out/p4-results.json`);
  if (ATTACHED) return summary;
  await e.close();
  process.exit(fails ? 1 : 0);
}

const _run = main();
if (ATTACHED) globalThis.__P4_DONE = _run;
else _run.catch(async err => { console.error(err); try { await e?.close(); } catch {} process.exit(2); });
