#!/usr/bin/env node
// Headless (Node) v86 snapshot of the BU Friends VM, taken right after BUFRIENDS-READY.
// Usage: node tools/snapshot/make-state.mjs [--mem 512] [--out build/snapshot/state-512.bin]
//        [--no-drop] [--app <dir with fs.json + rootfs-flat/>] [--v86 <dir with libv86.mjs>]
//        [--settle 5] [--extra "shell cmd run before drop_caches"]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : (process.argv[i + 1] ?? true); };
const MEM = +arg('mem', 512);
const OUT = path.resolve(arg('out', path.join(ROOT, `build/snapshot/state-${MEM}.bin`)));
const APP = path.resolve(arg('app', path.join(ROOT, 'build/app')));
const V86DIR = path.resolve(arg('v86', path.join(ROOT, '../../../vendor/v86-npm/node_modules/v86/build')));
const BIOS = path.resolve(arg('bios', path.join(ROOT, '../../../vendor/v86/bios')));
const DROP = !process.argv.includes('--no-drop');
const SETTLE = +arg('settle', 5);
const EXTRA = arg('extra', '');
// --waitstate: snapshot the "waiting for /tmp/restore.done" design (P5 contract) instead of post-READY.
// Patches /root/start-app.sh with --start-script (default: start-app.p5web.sh) + /etc/bufriends-snapshot-wait
// into the in-memory 9p fs before the CPU starts (the shipped image needs the same files baked in).
const WAITSTATE = process.argv.includes('--waitstate');
const START_SCRIPT = path.resolve(arg('start-script', path.join(HERE, 'start-app.p5web.sh')));

const { V86 } = await import(pathToFileURL(path.join(V86DIR, 'libv86.mjs')).href);
fs.mkdirSync(path.dirname(OUT), { recursive: true });

// V86 options: identical to build/app/www/index.html except memory_size, screen_container, urls->paths.
const emulator = new V86({
  wasm_path: path.join(V86DIR, 'v86.wasm'),
  memory_size: MEM * 1024 * 1024,
  vga_memory_size: 8 * 1024 * 1024,
  bios: { url: path.join(BIOS, 'seabios.bin') },
  vga_bios: { url: path.join(BIOS, 'vgabios.bin') },
  filesystem: { baseurl: path.join(APP, 'rootfs-flat'), basefs: path.join(APP, 'fs.json') },
  autostart: !WAITSTATE,
  bzimage_initrd_from_filesystem: true,
  cmdline: 'rw root=host9p rootfstype=9p rootflags=trans=virtio,cache=loose modules=virtio_pci tsc=reliable' + (arg('cmdline-extra', '') ? ' ' + arg('cmdline-extra') : ''),   // cmdline is ignored on restore, so snapshot-only flags (init_on_free=on) are safe
});

let serial = '';
const t0 = Date.now();
const waiters = [];
emulator.add_listener('serial0-output-byte', b => {
  serial += String.fromCharCode(b);
  for (const w of [...waiters]) if (serial.indexOf(w.text, w.since) >= 0) { waiters.splice(waiters.indexOf(w), 1); w.res(); }
});
const waitFor = (text, ms, since = 0) => new Promise((res, rej) => {
  if (serial.indexOf(text, since) >= 0) return res();
  const w = { text, since, res }; waiters.push(w);
  setTimeout(() => { if (waiters.includes(w)) rej(new Error('timeout waiting ' + text + '\n' + serial.slice(-1500))); }, ms);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function sh(cmd, ms = 60000) {
  const id = 'M' + Math.random().toString(36).slice(2, 8), since = serial.length;
  emulator.serial0_send(`${cmd}; echo ${id}$((1+1))\n`);
  await waitFor(id + '2', ms, since);
  const s = serial.slice(since); return s.slice(0, s.lastIndexOf(id + '2')).replace(/^.*\n/, '');
}

if (WAITSTATE) {
  await new Promise(r => emulator.add_listener('emulator-loaded', r));
  const fs9p = emulator.fs9p;
  await emulator.create_file('/root/start-app.sh', new Uint8Array(fs.readFileSync(START_SCRIPT)));
  fs9p.inodes[fs9p.SearchPath('/root/start-app.sh').id].mode = 0o100755;
  await emulator.create_file('/etc/bufriends-snapshot-wait', new Uint8Array(0));
  emulator.run();
  for (;;) {                       // poll a ttyS0 shell until X+twm are up and the guest waits for restore.done
    const m = 'P' + Date.now(), since = serial.length;
    emulator.serial0_send(`pgrep Xorg >/dev/null && pgrep twm >/dev/null && [ ! -e /tmp/restore.done ] && echo ${m}$((1+1))-WAITING
`);
    try { await waitFor(m + '2-WAITING', 4000, since); break; } catch { if (Date.now() - t0 > 900000) throw new Error('never reached wait state'); }
  }
  console.log(`WAIT-STATE after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
} else
await waitFor('BUFRIENDS-READY', 900000);
console.log(`READY after ${((Date.now() - t0) / 1000).toFixed(1)} s (Node, wall)`);
await sleep(SETTLE * 1000);
console.log('--- guest ---\n' + await sh('free -m; date; ps | grep -E "Xorg|python3|twm|restore|sleep" | grep -v grep; uname -m'));
if (EXTRA) console.log(await sh(EXTRA));
if (DROP) { await sh('sync; echo 3 > /proc/sys/vm/drop_caches'); console.log('drop_caches done'); }
const SCRUB = +arg('scrub', 0);   // MB: fill+free tmpfs so free pages are zero (alternative to init_on_free=on)
if (SCRUB) { console.log(await sh(`mount | grep -c shm; dd if=/dev/zero of=/dev/shm/z bs=1M count=${SCRUB} 2>&1 | tail -1; rm -f /dev/shm/z; sync; echo 3 > /proc/sys/vm/drop_caches`, 120000)); }
await sleep(3000);
console.log('--- free after ---\n' + await sh('free -m'));
const t1 = Date.now();
const s = await emulator.save_state();
fs.writeFileSync(OUT, new Uint8Array(s));
console.log(`saved ${OUT}  raw=${s.byteLength} bytes (${(s.byteLength / 1048576).toFixed(2)} MiB)  save_state=${Date.now() - t1} ms`);
await emulator.destroy();
process.exit(0);
