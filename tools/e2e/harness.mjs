// Reusable e2e harness: boots build/app/www in system Edge/Chrome, drives the v86 guest.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../..');
export const SHOTS = process.env.E2E_SHOTS ? path.resolve(process.env.E2E_SHOTS) : path.join(ROOT, 'build/app/shots');
const GUEST_W = 1024, GUEST_H = 768;

export function serve(dir = path.join(ROOT, 'build/app'), port = 0) {
  const srv = http.createServer((req, res) => {
    const u = decodeURIComponent(req.url.split('?')[0]);
    const f = path.join(dir, u.endsWith('/') ? u + 'index.html' : u);
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    const ext = path.extname(f);
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' }[ext] || 'application/octet-stream';
    const size = fs.statSync(f).size, range = req.headers.range;
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range); const s = +m[1], e = m[2] ? +m[2] : size - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${s}-${e}/${size}`, 'Content-Length': e - s + 1, 'Accept-Ranges': 'bytes' });
      return fs.createReadStream(f, { start: s, end: e }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise(r => srv.listen(port, '127.0.0.1', () => r({ srv, url: `http://127.0.0.1:${srv.address().port}/www/` })));
}

export class Emu {
  static async boot({ marker = 'BUFRIENDS-READY', timeoutMs = 600000, channel = process.env.E2E_CHANNEL || 'msedge', headless = true } = {}) {
    const e = new Emu();
    fs.mkdirSync(SHOTS, { recursive: true });
    e.server = await serve();
    e.browser = await chromium.launch({ channel, headless });
    e.page = await e.browser.newPage({ viewport: { width: 1280, height: 900 } });
    e.page.on('pageerror', err => console.log('PAGEERROR', err.message));
    e.t0 = Date.now();
    await e.page.goto(e.server.url);
    await e.waitSerial(marker, timeoutMs);
    e.bootMs = Date.now() - e.t0;
    return e;
  }
  async serial() { return this.page.evaluate(() => window.serialLog); }
  async waitSerial(text, timeoutMs = 60000, since = 0) {
    const t = Date.now();
    for (;;) {
      const s = await this.serial();
      if (s.indexOf(text, since) >= 0) return s;
      if (Date.now() - t > timeoutMs) throw new Error('serial timeout waiting for ' + text + '\n--- tail ---\n' + s.slice(-1500));
      await this.page.waitForTimeout(500);
    }
  }
  async sh(cmd, timeoutMs = 30000) {           // run a shell command over ttyS0, return output
    const id = 'M' + Math.random().toString(36).slice(2, 8);
    const since = (await this.serial()).length;
    await this.page.evaluate(c => window.emulator.serial0_send(c + '\n'), `${cmd}; echo ${id}$((1+1))`);
    const s = await this.waitSerial(id + '2', timeoutMs, since);
    return s.slice(since, s.lastIndexOf(id + '2'));
  }
  async readFile(p) {                           // guest file via 9p, as string
    return this.page.evaluate(async p => { try { return new TextDecoder().decode(await window.emulator.read_file(p)); } catch (e) { return 'ERR ' + e; } }, p);
  }
  canvas() { return this.page.locator('#screen_container canvas'); }
  async screenshot(name) { const f = path.join(SHOTS, name); await this.canvas().screenshot({ path: f }); return f; }
  async toClient(gx, gy) {                      // guest (1024x768) -> page coords
    const b = await this.canvas().boundingBox();
    return { x: b.x + gx * b.width / GUEST_W, y: b.y + gy * b.height / GUEST_H };
  }
  async click(gx, gy, opts = {}) { const p = await this.toClient(gx, gy); await this.page.mouse.move(p.x, p.y); await this.page.waitForTimeout(150); await this.page.mouse.click(p.x, p.y, opts); await this.page.waitForTimeout(300); }
  async type(text, delay = 80) {                // v86 reads keyCode/code: shifted chars need an explicit Shift
    const SH = { '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', '_': '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`' };
    const kb = this.page.keyboard;
    for (const c of text) {
      const base = SH[c] || (c >= 'A' && c <= 'Z' ? c.toLowerCase() : null);
      if (base) { await kb.down('Shift'); await kb.press(base); await kb.up('Shift'); }
      else await kb.press(c === ' ' ? 'Space' : c);
      await this.page.waitForTimeout(delay);
    }
  }
  async press(k) { await this.page.keyboard.press(({ Return: 'Enter', BackSpace: 'Backspace' })[k] || k); }
  async wheel(gx, gy, dy) { const p = await this.toClient(gx, gy); await this.page.mouse.move(p.x, p.y); await this.page.waitForTimeout(150); await this.page.mouse.wheel(0, dy); }
  async close() { await this.browser.close(); this.server.srv.close(); }
}
