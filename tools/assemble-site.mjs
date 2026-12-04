#!/usr/bin/env node
// Assemble a deployable static site directory.
// Usage: node tools/assemble-site.mjs [--build build/app] [--out build/site] [--main <path to main checkout>]
// Layout of the output (all paths relative, matching web/index.html):
//   index.html style.css app.js persist.js _headers libv86.js v86.wasm seabios.bin vgabios.bin fs.json rootfs-flat/
//   optional: state.bin.zst (copied from <build>/state.bin.zst if present)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const BUILD = path.resolve(ROOT, args.build || 'build/app');
const OUT = path.resolve(ROOT, args.out || 'build/site');
// vendor/ is gitignored and lives in the main checkout; look in this tree, then (worktrees) up to the main checkout.
const roots = [args.main, ROOT, path.resolve(ROOT, '../../..')].filter(Boolean).map(p => path.resolve(p));
const vendorFile = rel => { for (const r of roots) { const f = path.join(r, rel); if (fs.existsSync(f)) return f; } throw new Error('missing vendor file: ' + rel); };

const need = f => { if (!fs.existsSync(f)) throw new Error('missing: ' + f); return f; };
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

for (const f of fs.readdirSync(path.join(ROOT, 'web'))) {
  const src = path.join(ROOT, 'web', f);
  if (fs.statSync(src).isFile() && !f.startsWith('README')) fs.copyFileSync(src, path.join(OUT, f));
}
fs.copyFileSync(vendorFile('vendor/v86-npm/node_modules/v86/build/libv86.js'), path.join(OUT, 'libv86.js'));
fs.copyFileSync(vendorFile('vendor/v86-npm/node_modules/v86/build/v86.wasm'), path.join(OUT, 'v86.wasm'));
fs.copyFileSync(vendorFile('vendor/v86/bios/seabios.bin'), path.join(OUT, 'seabios.bin'));
fs.copyFileSync(vendorFile('vendor/v86/bios/vgabios.bin'), path.join(OUT, 'vgabios.bin'));
fs.copyFileSync(need(path.join(BUILD, 'fs.json')), path.join(OUT, 'fs.json'));
fs.cpSync(need(path.join(BUILD, 'rootfs-flat')), path.join(OUT, 'rootfs-flat'), { recursive: true });
for (const s of ['state.bin.zst', 'state.bin']) if (fs.existsSync(path.join(BUILD, s))) fs.copyFileSync(path.join(BUILD, s), path.join(OUT, s));

let n = 0, bytes = 0, big = 0;
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { n++; const s = fs.statSync(p).size; bytes += s; if (s > 25 * 1024 * 1024) { big++; console.warn('WARNING >25MiB:', p); } } } })(OUT);
console.log(`site: ${OUT}\n${n} files, ${(bytes / 1048576).toFixed(1)} MiB, ${big} over 25 MiB (Pages limit: 20000 files, 25 MiB each)`);
