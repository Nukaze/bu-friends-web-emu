"""Platform shims for running the unchanged Windows-targeted BU Friends app on Linux/X11.
Installed into site-packages; imported automatically at interpreter start."""
import os
import re

# ---- tkinter shims -------------------------------------------------------
try:
    import tkinter as _tk

    # a) iconbitmap(.ico) raises TclError on X11: ignore .ico files.
    #    wm_iconbitmap and iconbitmap are separate names (alias made at class creation).
    _orig_wm_iconbitmap = _tk.Wm.wm_iconbitmap

    def _is_ico(v):
        return isinstance(v, str) and v.lower().endswith(".ico")

    def _wm_iconbitmap(self, bitmap=None, default=None):
        if _is_ico(bitmap) or _is_ico(default):
            return None
        return _orig_wm_iconbitmap(self, bitmap, default)

    _tk.Wm.wm_iconbitmap = _wm_iconbitmap
    _tk.Wm.iconbitmap = _wm_iconbitmap

    # c) Mouse wheel: X11 delivers <Button-4>/<Button-5>, never <MouseWheel>.
    _WHEEL = re.compile(r"MouseWheel")
    _shimmed = set()   # (kind, target, sequence) that got extra Button-4/5 bindings

    def _wheel_seqs(sequence):
        if not isinstance(sequence, str) or "MouseWheel" not in sequence:
            return None
        return (_WHEEL.sub("Button-4", sequence), _WHEEL.sub("Button-5", sequence))

    def _make_cb(func, delta):
        def cb(event):
            try:
                event.delta = delta
            except Exception:
                pass
            return func(event)
        return cb

    def _variants(func, seqs):
        """Yield (sequence, func) for Button-4 / Button-5, or None if func not usable."""
        if callable(func):
            return [(seqs[0], _make_cb(func, 120)), (seqs[1], _make_cb(func, -120))]
        if isinstance(func, str) and func:
            return [(seqs[0], func.replace("%D", "120")), (seqs[1], func.replace("%D", "-120"))]
        return None

    _o_bind = _tk.Misc.bind
    _o_bind_all = _tk.Misc.bind_all
    _o_bind_class = _tk.Misc.bind_class
    _o_unbind = _tk.Misc.unbind
    _o_unbind_all = _tk.Misc.unbind_all
    _o_unbind_class = _tk.Misc.unbind_class

    def bind(self, sequence=None, func=None, add=None):
        r = _o_bind(self, sequence, func, add)
        seqs = _wheel_seqs(sequence)
        if seqs:
            v = _variants(func, seqs)
            if v:
                for s, f in v:
                    _o_bind(self, s, f, add)
                _shimmed.add(("w", str(self), sequence))
        return r

    def bind_all(self, sequence=None, func=None, add=None):
        r = _o_bind_all(self, sequence, func, add)
        seqs = _wheel_seqs(sequence)
        if seqs:
            v = _variants(func, seqs)
            if v:
                for s, f in v:
                    _o_bind_all(self, s, f, add)
                _shimmed.add(("all", "all", sequence))
        return r

    def bind_class(self, className, sequence=None, func=None, add=None):
        r = _o_bind_class(self, className, sequence, func, add)
        seqs = _wheel_seqs(sequence)
        if seqs:
            v = _variants(func, seqs)
            if v:
                for s, f in v:
                    _o_bind_class(self, className, s, f, add)
                _shimmed.add(("cls", className, sequence))
        return r

    def unbind(self, sequence, funcid=None):
        r = _o_unbind(self, sequence, funcid)
        seqs = _wheel_seqs(sequence)
        key = ("w", str(self), sequence)
        if seqs and key in _shimmed:
            for s in seqs:
                _o_unbind(self, s)
            _shimmed.discard(key)
        return r

    def unbind_all(self, sequence):
        r = _o_unbind_all(self, sequence)
        seqs = _wheel_seqs(sequence)
        key = ("all", "all", sequence)
        if seqs and key in _shimmed:
            for s in seqs:
                _o_unbind_all(self, s)
            _shimmed.discard(key)
        return r

    def unbind_class(self, className, sequence):
        r = _o_unbind_class(self, className, sequence)
        seqs = _wheel_seqs(sequence)
        key = ("cls", className, sequence)
        if seqs and key in _shimmed:
            for s in seqs:
                _o_unbind_class(self, className, s)
            _shimmed.discard(key)
        return r

    _tk.Misc.bind = bind
    _tk.Misc.bind_all = bind_all
    _tk.Misc.bind_class = bind_class
    _tk.Misc.unbind = unbind
    _tk.Misc.unbind_all = unbind_all
    _tk.Misc.unbind_class = unbind_class

    # Ready marker on the serial console once the app enters its main loop
    # (used by the e2e harness to detect "SignIn screen is up").
    # A modal messagebox shown before mainloop() (e.g. the auto-login "Welcome back"
    # dialog) would otherwise delay the marker until the user clicks OK, so the
    # marker is also emitted right before the first messagebox appears. Once only.
    _o_mainloop = _tk.Misc.mainloop
    _ready = [False]

    def _emit():
        if _ready[0]:
            return
        _ready[0] = True
        try:
            with open("/dev/ttyS0", "w") as f:
                f.write("\nBUFRIENDS-READY\n")
        except Exception:
            pass

    def mainloop(self, n=0):
        try:
            self.after_idle(_emit)
        except Exception:
            pass
        return _o_mainloop(self, n)

    try:
        import tkinter.messagebox as _mb
        _o_show = _mb._show

        def _show(*args, **kwargs):
            _emit()
            return _o_show(*args, **kwargs)

        _mb._show = _show
    except Exception:
        pass

    _tk.Misc.mainloop = mainloop
    _tk.mainloop = lambda n=0: _tk._default_root.mainloop(n) if _tk._default_root else None
except ImportError:
    pass

# ---- Pillow shim (b) -----------------------------------------------------
try:
    from PIL import Image as _Image
    if not hasattr(_Image, "ANTIALIAS"):
        _Image.ANTIALIAS = _Image.LANCZOS
except ImportError:
    pass
