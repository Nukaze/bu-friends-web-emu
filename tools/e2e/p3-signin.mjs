import { Emu } from './harness.mjs';
const e = await Emu.boot();
console.log('BOOT_MS to BUFRIENDS-READY marker:', e.bootMs);
await e.page.waitForTimeout(3000);
console.log('shot', await e.screenshot('p3-signin.png'));
console.log('--- app.log ---\n' + await e.readFile('root/app.log'));
await e.close();
