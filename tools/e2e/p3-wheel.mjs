// Verifies the sitecustomize wheel shim in the guest with a throwaway Tk window.
import { Emu } from './harness.mjs';
const e = await Emu.boot();
await e.page.waitForTimeout(2000);
const py = `import tkinter as tk
r = tk.Tk(); r.geometry("200x200+700+500"); r.title("wt")
tk.Frame(r, bg="orange", width=200, height=200).pack()
n = [0]
def h(ev):
    n[0] += 1
    open("/tmp/wt.log", "a").write("wheel delta=%s num=%s\\n" % (ev.delta, ev.num))
    if n[0] == 6:
        r.unbind_all("<MouseWheel>"); open("/tmp/wt.log", "a").write("unbound" + chr(10))
r.bind_all("<MouseWheel>", h)
r.mainloop()
`;
await e.page.evaluate(s => window.emulator.create_file('tmp/wt.py', new TextEncoder().encode(s)), py);
await e.sh('cd /tmp && rm -f wt.log; (DISPLAY=:0 python3 wt.py >/tmp/wt.out 2>&1 &) ; sleep 8');
await e.page.waitForTimeout(3000);
console.log(await e.screenshot('p3-wheel-testwin.png'));
for (const dy of [-120, 120, -120, -120, 120, 120, 120]) { await e.wheel(800, 600, dy); await e.page.waitForTimeout(1500); }
console.log('--- wt.log ---\n' + await e.sh('cat /tmp/wt.log /tmp/wt.out'));
await e.close();
