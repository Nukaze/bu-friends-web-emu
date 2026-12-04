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
const OUT_DIR = path.join(HERE, 'out');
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
  if (clear) { await e.press('End'); for (let i = 0; i < clear; i++) { await e.press('BackSpace'); await wait(30); } }
  await e.type(text, delay);
  await wait(300);
}
async function wheelAt(ax, ay, notches, gap = 120) {         // +n = scroll content down
  const [gx, gy] = G(ax, ay);
  const p = await e.toClient(gx, gy);
  await e.page.mouse.move(p.x + 6, p.y + 6); await wait(100);   // jiggle so the ScrollFrame canvas gets <Enter>
  await e.page.mouse.move(p.x, p.y); await wait(250);
  for (let i = 0; i < Math.abs(notches); i++) { await e.page.mouse.wheel(0, notches > 0 ? 120 : -120); await wait(gap); }
  await wait(300);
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
  // coarse 16x16 cell hash grid of the whole 1024x768 screen; diff two grids to get the bbox of what changed (e.g. a dialog)
  async grid() {
    return e.page.evaluate(() => {
      const c = document.querySelector('#screen_container canvas'); const ctx = c.getContext('2d'); const W = 1024, H = 768, S = 16, out = [];
      for (let cy = 0; cy < H / S; cy++) for (let cx = 0; cx < W / S; cx++) {
        const d = ctx.getImageData(cx * S, cy * S, S, S).data; let x = 0;
        for (let i = 0; i < d.length; i += 28) x = (Math.imul(x, 31) + d[i] + d[i + 1] * 3 + d[i + 2] * 7) | 0;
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
async function markLog() { logMark = (await readLog()).length; }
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
const waitScreen = (cls, o) => waitLog(new RegExp(`switching to <class '__main__\\.${cls}'>`), o);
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
// Tk messageboxes are separate toplevels centred on the app. We (1) diff the screen to find them, (2) hover the pointer over
// them because X focus follows the pointer under twm (TODO(CAL-4)), (3) press Return (default button = OK / Yes).
const appCentre = () => G(450, 300);
async function dialogAfter(actionFn, { label = 'dlg', key = 'Return', dismiss = true } = {}) {
  const before = await PX.grid();
  await actionFn();
  await wait(1000);
  const after = await PX.grid();
  const box = diffBBox(before, after);
  await shot(label);
  dialogs.push({ step: stepId, label, bbox: box });
  if (dismiss) {
    const [cx, cy] = box ? [(box.gx0 + box.gx1) / 2, (box.gy0 + box.gy1) / 2] : appCentre();
    const p = await e.toClient(cx, cy);
    await e.page.mouse.move(p.x, p.y); await wait(250);
    await e.press(key); await wait(700);
    // TODO(CAL-4): if the dialog is still there (grid diff against `before`), fall back to clicking its bottom-centre button
  }
  return box;
}
async function dialogNo(actionFn, label) {            // askquestion -> "No"
  // TODO(CAL-5): confirm Escape maps to No for tk_messageBox yesno; otherwise Tab then Return
  return dialogAfter(actionFn, { label, key: 'Escape' });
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
  await typeInto('SignIn', 'entry_email', mail);
  await typeInto('SignIn', 'entry_password', pw);
  if (welcome) await dialogAfter(() => e.press('Return'), { label: 'login-welcome' });
  await waitScreen(expectScreen);
  await wait(800);
}
async function logoutViaMenu() {                       // ProfilePage hamburger -> Log out -> yes
  await clickT('Profile', 'btn_hamburger'); await wait(400);
  await markLog();
  await dialogAfter(() => clickT('Profile', 'menu_logout'), { label: 'logout-confirm' });
  await waitScreen('SignIn');
  expect((await e.readFile('root/database/sessions.txt')).trim() === '0', 'sessions.txt reset on logout');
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
  const reg = [ORIGIN.x + 40, ORIGIN.y + 40, 820, 500];
  const h0 = await PX.hash(...reg);
  await wheelAt(ax, ay, notches);
  const h1 = await PX.hash(...reg);
  await wheelAt(ax, ay, -notches);
  const h2 = await PX.hash(...reg);
  const moved = h0 !== h1, back = h0 === h2;
  wheelResults.push({ step: stepId, label, expectScrollable, moved, backToStart: back });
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
  e = await Emu.boot();
  console.log('BOOT_MS', e.bootMs);
  await wait(3000);
  await markLog();

  // ---------------------------------------------------------------- S00 baseline
  await step('S00', 'boot, origin calibration, DB baseline', async () => {
    await waitScreen('SignIn', { since: 0 });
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
    expect((await e.readFile('root/database/sessions.txt')).trim() === '0', 'sessions.txt = 0');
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
    await waitLog(/signup commit/);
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
    await clickT('MbtiSuccessfully', 'btn_matching_newuser'); await waitScreen('Matching'); await wait(2500);
    await shot('top');
    const rand = await lastList(/^\[(\d+(?:, \d+){11})\]\s*$/gm);       // print(f"{randLst}\n")
    expect(rand && new Set(rand).size === 12, 'random list of 12 unique uids in log');
    expect(!rand.includes(U.A.uid), 'self excluded');
    const admins = (await dbq("SELECT Uid FROM UsersTag WHERE UserType='ADMIN'")).map(r => r[0]);
    expect(rand.every(u => !admins.includes(u)), 'no ADMIN in random list');
    await assertWheel('Matching', true, 450, 400, 10);
    // tab detection: tabs are centred in a 6000 px tall canvas, so scroll until the band colour appears
    const hit = await scrollUntilColor([230, 238, 253], { tol: 4, max: 90, step: 4, minN: 400 });
    cal('CAL-9', `first tab band appeared after ~${hit.notches} notches (~${hit.notches * NOTCH_PX}px); record to calibrate scroll constant`);
    await shot('tabs');
    await wheelAt(450, 300, -(hit.notches + 5));
  });

  // ---------------------------------------------------------------- S06 matching: filters
  // open panel, pick targets, scroll to bottom, click Match / Random located by colour
  async function openFilter() { await clickT('Matching', 'btn_hashtag_filter'); await wait(1200); }
  async function pressMatch() {
    const { found } = await scrollUntilColor([87, 80, 218], { tol: 22, max: 50, step: 3, minN: 300 });
    return dialogAfter(async () => { await e.click(Math.round(found.gx), Math.round(found.gy)); }, { label: 'match' });
  }
  async function matchRun(label, selects, expectUids) {
    await markLog();
    await openFilter();
    let scrollY = 0;
    for (const [name, needScroll] of selects) {
      if (needScroll) { await wheelAt(450, 300, 6); scrollY += 6 * NOTCH_PX; }
      await clickT('Matching.filter', name, { scrollY }); await wait(300);
      if (needScroll) { await wheelAt(450, 300, -6); scrollY -= 6 * NOTCH_PX; }
    }
    await shot(label + '-selected');
    await pressMatch();                                              // 1st dialog: "Matched!!!" (or none-found / none-selected)
    if (expectUids) {
      await wait(1200);
      const got = await lastList(/final uuidlst select random \[([\d, ]+)\]/g);
      expect(got && JSON.stringify([...got].sort((a, b) => a - b)) === JSON.stringify(expectUids), `${label}: uids ${got} != ${expectUids}`);
    }
  }
  await step('S06.1', 'Match with nothing selected -> info', async () => {
    await markLog(); await openFilter(); await shot('filter-open');   // panel at (50,75), 4x4 MBTI grid then 45 tags
    await pressMatch();                                              // expected "You did not select any tags\nPlease try again"
    expect(!/final uuidlst/.test(await logSince()), 'no match run');
    await clickT('Matching', 'btn_hashtag_filter');                  // panel may still be open: toggle (needs scroll top)  TODO(CAL-10)
  });
  await step('S06.2', 'MBTI INTJ only -> {27,41,46,52}', async () => { await matchRun('mbti-intj', [['mbti_INTJ', false]], [27, 41, 46, 52]); await waitScreen('Matching'); await shot('mbti-intj-result'); });
  await step('S06.3', 'tag SEM only -> {11,24,33,56}', async () => { await matchRun('tag-sem', [['tag_1_SEM', false]], [11, 24, 33, 56]); await waitScreen('Matching'); await shot('tag-sem-result'); });
  await step('S06.4', 'ENTJ + SEM -> no match message', async () => {
    await markLog(); await openFilter();
    await clickT('Matching.filter', 'mbti_ENTJ'); await clickT('Matching.filter', 'tag_1_SEM');
    await pressMatch();                                              // expected "Currently no one matches your tags required ..." (contains U+2764 emoji: font fallback check)
    expect(!/final uuidlst/.test(await logSince()), 'no uuid list for empty result');
    cal('CAL-11', 'review p4-S06.4-match.png: emoji glyph (U+2764 U+FE0F) may render as tofu without an emoji font');
  });
  await step('S06.5', '9th selection -> "at most 8 tags" warning', async () => {
    await markLog(); await openFilter();
    for (const m of ['INTJ', 'INTP', 'ENTJ', 'ENTP', 'INFJ', 'INFP', 'ENFJ', 'ENFP']) await clickT('Matching.filter', 'mbti_' + m);
    await dialogAfter(() => clickT('Matching.filter', 'mbti_ISTJ'), { label: 'max8' });
  });
  await step('S06.6', 'Random! resets filter', async () => {
    await markLog();
    const { found } = await scrollUntilColor([59, 213, 130], { tol: 20, max: 50, step: 3, minN: 200 });
    await e.click(Math.round(found.gx), Math.round(found.gy)); await waitScreen('Matching'); await wait(2500);
    expect(await lastList(/^\[(\d+(?:, \d+){11})\]\s*$/gm), 'fresh random list logged');
  });

  // ---------------------------------------------------------------- S07 view profile (+ Thai popup)
  await step('S07', 'open a profile from the INTJ filter, MBTI info popup (Thai)', async () => {
    await markLog(); await openFilter();
    await clickT('Matching.filter', 'mbti_INTJ'); await pressMatch();
    await waitScreen('Matching'); await wait(1500);
    // locate first tab band by colour, click its "next" icon at band-relative (+741,+55)
    await scrollUntilColor([230, 238, 253], { tol: 4, max: 90, step: 4, minN: 400 });
    const runs = await PX.runsV(ORIGIN.x + 450, [230, 238, 253], 4, 120);       // TODO(CAL-12): column inside the band but away from labels
    expect(runs.length > 0, 'at least one tab band');
    const [top] = runs[0];
    await markLog();
    await e.click(ORIGIN.x + 40 + 741 - 1, top + 55);                            // band left ~ app x 40 -> TODO(CAL-12) measure band left via horizontal run
    const m = await waitLog(/uid select review (\d+)/); const uid = +m[1];
    expect([27, 41, 46, 52].includes(uid), `reviewed uid ${uid} in INTJ set (assert on log, not on tab label)`);
    await waitScreen('ProfileReviewPage'); await wait(1500); await shot('review');
    await assertWheel('ProfileReview', true, 450, 300, 4);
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
    const box = await PX.find([238, 238, 238], 2, { gx: ORIGIN.x, gy: ORIGIN.y, w: 900, h: 600 });
    expect(box.n > 5000, 'report frame (#eeeeee) visible');
    // frame is placed at app (100,85) 700x410 => guest bbox x 164..864, y 140..550
    const [bx0, by0, bx1, by1] = box.bbox;
    expect(Math.abs(bx0 - (ORIGIN.x + 100)) <= 6 && Math.abs(by0 - (ORIGIN.y + 85)) <= 6 && bx1 - bx0 >= 690, `dialog bbox ${box.bbox}`);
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
    await clickT('ProfileReview', 'btn_back'); await waitScreen('Matching'); await wait(1500);
    await wheelAt(450, 300, -20);                                            // back to top
    await clickT('Matching', 'btn_my_profile'); await waitScreen('ProfilePage'); await wait(1500); await shot('profile');
    cal('CAL-15', 'post box/button y depends on bio lines and tag count; locate Post button with findColor [87,79,217] after scrolling 2-3 notches');
    await wheelAt(450, 300, 3);
    const postBtn = async () => { const f = await PX.find([87, 79, 217], 20); expect(f.n > 300, 'Post button visible'); return f; };
    // empty post
    await dialogAfter(async () => { const f = await postBtn(); await e.click(Math.round(f.gx), Math.round(f.gy)); }, { label: 'empty' });   // "Your post cannot be empty"
    // 299 chars -> stored with trailing newline => length 300
    await clickApp(450, 300);                          // TODO(CAL-16): click inside the post Text widget (locate its groove border instead)
    await e.type('a'.repeat(299), 25);
    const f = await postBtn(); await markLog(); await e.click(Math.round(f.gx), Math.round(f.gy));
    await waitScreen('ProfilePage'); await wait(1200);
    expect((await dbOne('SELECT length(Detail) FROM Postings WHERE Uid=? ORDER BY Pid DESC LIMIT 1', [U.A.uid])) === 300, '299 typed chars stored as 300 (with \\n)');
    // 300 chars: post_event sees 301 with the newline -> "cannot be longer than 300 characters"
    await clickApp(450, 300); await e.type('b'.repeat(300), 25);
    await dialogAfter(async () => { const g = await postBtn(); await e.click(Math.round(g.gx), Math.round(g.gy)); }, { label: 'len300' });
    // clear box then type 301: warning pops on the 301st key release, text is trimmed by 5 chars + newline
    await clickApp(450, 300); await e.press('Control+/'); await e.press('BackSpace');   // Tk: Ctrl+A = line start, Ctrl+/ = select all  TODO(CAL-17)
    await dialogAfter(async () => { await e.type('c'.repeat(301), 25); }, { label: 'len301' });
    cal('CAL-17', 'confirm counter reads 296/300 after the trim (screenshot p4-S09-len301.png)');
    return 'limits: effective max 299 chars';
  });

  // ---------------------------------------------------------------- S10 edit profile
  await step('S10.1', 'Edit: name/bio validation messages', async () => {
    await wheelAt(450, 300, -10);
    await clickT('Profile', 'btn_hamburger'); await wait(500); await clickT('Profile', 'menu_edit'); await waitScreen('EditPage'); await wait(1500);
    await shot('edit'); await assertWheel('EditPage', true, 450, 300, 3);
    // empty name
    await typeInto('EditPage', 'entry_name', '', { clear: U.A.name.length + 2 });
    await wheelAt(450, 300, 10);
    const save = async () => { const f = await PX.find([87, 79, 217], 20); expect(f.n > 300, 'Save button visible'); await e.click(Math.round(f.gx - 70), Math.round(f.gy)); };  // TODO(CAL-18): Save is left of Cancel; verify offset
    await dialogAfter(save, { label: 'empty-name' });                         // "Your name cannot be empty"
    await wheelAt(450, 300, -10);
    await typeInto('EditPage', 'entry_name', 'N'.repeat(33));
    await wheelAt(450, 300, 10);
    await dialogAfter(save, { label: 'name33' });                             // "... cannot be longer than 32 characters"
    await wheelAt(450, 300, -10);
    await typeInto('EditPage', 'entry_name', '', { clear: 40 });
    await typeInto('EditPage', 'entry_name', 'Alice Edited');
    await clickT('EditPage', 'text_bio'); await e.type('x'.repeat(101), 15);   // bio > 100
    await wheelAt(450, 300, 10);
    await dialogAfter(save, { label: 'bio101' });                             // "Your bio cannot be longer than 100 characters"
  });
  await step('S10.2', 'Edit: interests via Add Interest, search, 4-tag cap, save, DB', async () => {
    // bio back to something valid (select all in Text then replace)
    await wheelAt(450, 300, -10);
    await clickT('EditPage', 'text_bio'); await e.press('Control+/'); await e.press('BackSpace'); await e.type('hello e2e', 40);
    // find and click the "+" add-tag widget (gray 153,153,153) after scrolling
    await wheelAt(450, 300, 4);
    const plus = await PX.find([153, 153, 153], 3); expect(plus.n > 200, '+ tag visible');
    await e.click(Math.round(plus.gx), Math.round(plus.gy)); await wait(1500); await shot('add-interest');
    await assertWheel('AddInterest', true, 450, 400, 3);
    await typeInto('AddInterest', 'entry_search', 'Cod', { clear: 6 }); await e.press('Return'); await wait(1200);
    await clickT('AddInterest', 'search_result_first'); await wait(500);      // Coding (Tid 20) selected -> darker blue
    await typeInto('AddInterest', 'entry_search', 'pop', { clear: 6 }); await e.press('Return'); await wait(1200);
    await clickT('AddInterest', 'search_result_first'); await wait(400);       // K-pop (Tid 22)
    await clickApp(450, 224); await wait(400);                                 // J-pop (col 1)
    await clickApp(692, 224); await wait(400);                                 // T-pop (col 2)
    await clickT('AddInterest', 'btn_back'); await wait(1200); await shot('edit-with-tags');
    // 4 interests max: Coding, K-pop, J-pop, T-pop -> 5th would show "You can select tag at most 4 tags" (cap = 5 entries incl. MBTI slot)
    // TODO(CAL-19): attempt a 5th tag after reopening the list and assert the warning
    await wheelAt(450, 300, 10);
    const f = await PX.find([87, 79, 217], 20); await markLog(); await dialogAfter(() => e.click(Math.round(f.gx - 70), Math.round(f.gy)), { label: 'saved' });   // "Profile has been successfully edited"
    await waitScreen('ProfilePage');
    expect((await dbOne('SELECT DisplayName FROM Users WHERE Uid=?', [U.A.uid])) === 'Alice Edited', 'name saved');
    expect((await dbOne('SELECT Bio FROM Users WHERE Uid=?', [U.A.uid])) === 'hello e2e', 'bio saved');
    const t = (await dbq('SELECT Tid1,Tid2,Tid3,Tid4 FROM UsersTag WHERE Uid=?', [U.A.uid]))[0];
    expect(JSON.stringify(t) === '[20,22,23,24]', 'tags stored in Tid order ' + t);       // Coding 20, K-pop 22, J-pop 23, T-pop 24
  });
  await step('S10.3', 'Edit: delete one interest, delete MBTI, save', async () => {
    await clickT('Profile', 'btn_hamburger'); await wait(500); await clickT('Profile', 'menu_edit'); await waitScreen('EditPage'); await wait(1500);
    // delete first interest: click right padding of the OUTER tag label (not the inner text label)  TODO(CAL-20)
    await wheelAt(450, 300, 3);
    const tag = await PX.find([136, 163, 243], 4);
    await e.click(Math.round(tag.bbox[2] - 8), Math.round(tag.gy)); await wait(800); await shot('tag-deleted');
    cal('CAL-20', 'verify the click removed exactly one tag (screenshot p4-S10.3-tag-deleted.png) and the "+" reappeared');
    // MBTI tag click deletes the MBTI; save -> UserType NULL
    await wheelAt(450, 300, -3);
    await clickT('EditPage', 'mbti_tag'); await wait(800);
    await wheelAt(450, 300, 10);
    const f = await PX.find([87, 79, 217], 20); await dialogAfter(() => e.click(Math.round(f.gx - 70), Math.round(f.gy)), { label: 'saved2' });
    await waitScreen('ProfilePage');
    expect((await dbOne('SELECT UserType FROM UsersTag WHERE Uid=?', [U.A.uid])) === null, 'MBTI cleared');
    expect((await dbq('SELECT Tid4 FROM UsersTag WHERE Uid=?', [U.A.uid]))[0][0] === null, 'one tag removed');
  });
  await step('S10.4', 'Edit: "Do the test?" -> quiz all-B -> ENTP -> back to Edit', async () => {
    await clickT('Profile', 'btn_hamburger'); await wait(500); await clickT('Profile', 'menu_edit'); await waitScreen('EditPage'); await wait(1500);
    await clickT('EditPage', 'btn_redo_test'); await waitScreen('Mbti'); await wait(1500);
    await takeQuizKeys(Array(28).fill('B'));
    await waitLog(/mbti commited/); await waitScreen('MbtiSuccessfully'); await wait(800); await shot('result-entp');
    // per dimension all-B: E 4, N (S=3), T 4, P (J=3)  ->  E N T P
    expect((await dbOne('SELECT UserType FROM UsersTag WHERE Uid=?', [U.A.uid])) === 'ENTP', 'ENTP (complement of ISFJ)');
    await clickT('MbtiSuccessfully', 'btn_editprofile'); await waitScreen('EditPage'); await wait(1200);   // two-button layout since newUserFlow=0
    await clickT('EditPage', 'btn_back'); await waitScreen('ProfilePage');
  });

  // ---------------------------------------------------------------- S11 account: change password, logout/login
  await step('S11', 'MyAccount -> ChangePassword negatives + success, re-login with new password', async () => {
    await clickT('Profile', 'btn_hamburger'); await wait(500); await clickT('Profile', 'menu_account'); await waitScreen('MyAccountPage'); await wait(1000);
    await shot('myaccount'); await assertWheel('MyAccount', false);          // TODO(CAL-21): content ~590 px: may or may not scroll; accept either, record result
    await clickT('MyAccount', 'btn_change_password'); await waitScreen('ChangePasswordPage'); await wait(1000); await shot('chgpw');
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
    expect((await e.readFile('root/database/sessions.txt')).trim() === String(U.A.uid), 'sessions.txt holds uid');
    await restartApp('Matching');
    await dialogAfter(async () => {}, { label: 'welcome-back' });              // "Welcome back! [ Alice Edited ]" (user has no MBTI now -> Matching)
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
      await dialogAfter(async () => {}, { label: 'banned' });                                              // info "This account has been banned" (first ban branch)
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
      await dialogAfter(async () => {}, { label: 'already-banned' });                                         // warning "This account has already banned ... [major offense] Deactivate this account"
      await clickT('AdminReview', 'btn_hamburger'); await wait(500);
      await markLog();
      await dialogAfter(() => clickT('AdminReview', 'menu_delete'), { label: 'delete-confirm' });             // Yes
      await dialogAfter(async () => {}, { label: 'deleted' });                                                // info "This account has been deactivated"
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
      // temporary-ban login ("has been banned from BU Friends\nFrom [ .. ] \nUntill [ .. ]") needs a user banned but not deleted:
      // TODO(CAL-25): repeat S13.3 on a second victim and try to log in as them; expect error dialog with two dates 7 days apart (timezone Asia/Bangkok)
    });
  }

  // ---------------------------------------------------------------- S15 deactivate (self)
  await step('S15', 'self-deactivate: wrong password, correct password, app restarts to SignIn, rows gone', async () => {
    if (!(await dbOne('SELECT count(*) FROM Users WHERE Uid=?', [String(U.A.uid)]))) throw new Error('user A missing');
    // ensure we are logged in as A on Matching
    const cur = await e.readFile('root/database/sessions.txt');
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
    await dialogAfter(async () => {}, { label: 'goodbye' });                                            // info "Your account has been deactivated ..." then controller.destroy()
    await e.waitSerial('BUFRIENDS-READY', 120000, since);                                               // start-app.sh restarts the app
    await wait(1500); await markLog(); await shot('after-deactivate');
    for (const [t, col] of [['Users', 'Uid'], ['UsersTag', 'Uid'], ['Postings', 'Uid'], ['Blacklists', 'Uid']])
      expect((await dbOne(`SELECT count(*) FROM ${t} WHERE ${col}=?`, [String(U.A.uid)])) === 0, `${t} row removed`);
    expect((await dbOne('SELECT count(*) FROM Reports WHERE ReporterUid=? OR ReportedUid=?', [String(U.A.uid), String(U.A.uid)])) === 0, 'Reports removed');
    expect((await e.readFile('root/database/sessions.txt')).trim() === '0', 'session cleared');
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
  fs.writeFileSync(path.join(OUT_DIR, 'p4-results.json'), JSON.stringify(summary, null, 1));
  const fails = results.filter(r => r.status === 'fail').length;
  console.log(`\nP4 done: ${results.filter(r => r.status === 'pass').length} pass, ${fails} fail, ${results.filter(r => r.status === 'skip').length} skip. Results: tests/e2e/out/p4-results.json`);
  await e.close();
  process.exit(fails ? 1 : 0);
}

main().catch(async err => { console.error(err); try { await e?.close(); } catch {} process.exit(2); });
