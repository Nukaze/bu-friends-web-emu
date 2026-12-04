import { Emu } from './harness.mjs';
const e = await Emu.boot();
console.log('BOOT_MS', e.bootMs);
await e.page.waitForTimeout(2000);
await e.click(740, 302); await e.type('test.user@bumail.net');
await e.click(740, 364); await e.type('Secret12!');
await e.page.waitForTimeout(1500);
console.log(await e.screenshot('p3-typed.png'));
await e.click(786, 542);                 // Sign-Up link
await e.page.waitForTimeout(4000);
console.log(await e.screenshot('p3-signup.png'));
await e.wheel(500, 400, 300); await e.page.waitForTimeout(1500);
console.log(await e.screenshot('p3-signup-wheel1.png'));
await e.wheel(500, 400, 600); await e.page.waitForTimeout(1500);
console.log(await e.screenshot('p3-signup-wheel2.png'));
console.log('--- app.log ---\n' + await e.readFile('root/app.log'));
await e.close();
