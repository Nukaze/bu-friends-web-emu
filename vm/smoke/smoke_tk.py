import tkinter as tk, tkinter.font as tkfont, sys, time

LOG = "/root/smoke.log"
def log(msg):
    line = "%.1f %s" % (time.time(), msg)
    print(line, flush=True)
    try:
        with open(LOG, "a") as f:
            f.write(line + "\n")
    except Exception:
        pass

root = tk.Tk()
root.title("v86 smoke")
root.geometry("900x600+0+0")

clicks = [0]
lbl_clicks = tk.Label(root, text="clicks: 0", font=("DejaVu Sans", 18))
lbl_clicks.pack(pady=4)
def on_click():
    clicks[0] += 1
    lbl_clicks.config(text="clicks: %d" % clicks[0])
    log("BUTTON click -> %d" % clicks[0])
tk.Button(root, text="Click me", font=("DejaVu Sans", 16), command=on_click).pack(pady=4)

sv = tk.StringVar()
ent = tk.Entry(root, textvariable=sv, font=("DejaVu Sans", 16), width=40)
ent.pack(pady=4)
lbl_mirror = tk.Label(root, text="mirror: ", font=("DejaVu Sans", 16))
lbl_mirror.pack()
def on_text(*a):
    lbl_mirror.config(text="mirror: " + sv.get())
    log("ENTRY text=%r" % sv.get())
sv.trace_add("write", on_text)

lbl_top = tk.Label(root, text="top row: 0", font=("DejaVu Sans", 16))
lbl_top.pack()
lb = tk.Listbox(root, height=8, font=("DejaVu Sans", 14))
for i in range(60):
    lb.insert("end", "row %d" % i)
lb.pack(pady=4)
def upd():
    lbl_top.config(text="top row: %d" % lb.nearest(0))
def wheel(ev):
    d = -1 if (ev.num == 4 or getattr(ev, "delta", 0) > 0) else 1
    lb.yview_scroll(d * 3, "units")
    upd()
    log("WHEEL num=%s delta=%s -> top %d" % (ev.num, getattr(ev, "delta", None), lb.nearest(0)))
    return "break"
for w in (root, lb):
    w.bind("<MouseWheel>", wheel)
    w.bind("<Button-4>", wheel)
    w.bind("<Button-5>", wheel)

thai = "สวัสดีครับ ทดสอบภาษาไทย"
fams = tkfont.families()
log("Noto Thai families: %s" % [f for f in fams if "Thai" in f])
fam = next((f for f in fams if "Noto Sans Thai" in f), "Noto Sans Thai")
tk.Label(root, text=thai, font=(fam, 22)).pack(pady=4)

root.bind_all("<Key>", lambda e: log("KEY keysym=%s char=%r" % (e.keysym, e.char)))
root.bind_all("<Button>", lambda e: log("MOUSE button=%d at %d,%d" % (e.num, e.x_root, e.y_root)))
ent.focus_set()
log("READY")
root.mainloop()
