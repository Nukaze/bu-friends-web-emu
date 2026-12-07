// Persistent calibration session: boots the VM once, then executes command files dropped into build/p4/cmd/.
// A command file is an ES module: export default async (e, h) => { ... return value }  (h = { wait, sh, shot })
// Result goes to <name>.out (JSON or error text). Create build/p4/cmd/STOP to end the session.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Emu, ROOT } from './harness.mjs';
const DIR = path.join(ROOT, 'build/p4/cmd');
fs.mkdirSync(DIR, { recursive: true });
for (const f of fs.readdirSync(DIR)) fs.rmSync(path.join(DIR, f));
const e = await Emu.boot();
console.log('BOOT_MS', e.bootMs);
fs.writeFileSync(path.join(DIR, 'READY'), String(e.bootMs));
const wait = ms => new Promise(r => setTimeout(r, ms));
const h = { wait, sh: (c, t) => e.sh(c, t), shot: n => e.screenshot(n) };
const done = new Set();
for (;;) {
  if (fs.existsSync(path.join(DIR, 'STOP'))) break;
  const cmds = fs.readdirSync(DIR).filter(f => /^\d+.*\.mjs$/.test(f) && !done.has(f)).sort();
  for (const f of cmds) {
    done.add(f);
    let out;
    try {
      const m = await import(pathToFileURL(path.join(DIR, f)).href + '?t=' + Date.now());
      out = JSON.stringify(await m.default(e, h), null, 1);
    } catch (err) { out = 'ERROR ' + (err.stack || err); }
    fs.writeFileSync(path.join(DIR, f.replace(/\.mjs$/, '.out')), String(out ?? ''));
  }
  await wait(300);
}
await e.close();
