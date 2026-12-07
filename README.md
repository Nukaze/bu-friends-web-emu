# BU Friends Web Emulator

Runs the original **BU Friends** desktop app (Python + Tkinter, a university project) **unchanged, inside your browser**. A tiny Alpine Linux i386 VM boots in the page using the [v86](https://github.com/copy/v86) x86 emulator (WebAssembly), starts an X server and launches the app. No server, no backend, hosted as static files.

**Live demo:** https://bu-friends-web-emu.pages.dev  (placeholder until the first deploy)

![BU Friends in v86](docs/img/p1-smoke.png)

> The screenshot is the P1 smoke test (Xorg + Tk on v86). All demo data is fake. Sign up with any `name@bumail.net` address.

## How it works

```
Visitor's browser
 ├─ index.html + libv86.js + v86.wasm      x86 CPU emulator (WASM)
 ├─ seabios.bin / vgabios.bin              BIOS
 ├─ fs.json                                9p filesystem index
 └─ rootfs-flat/<sha256>.bin.zst           files fetched lazily, zstd-decompressed by v86
        │ boots
        ▼
 Alpine Linux 3.21 i386 VM (512 MB RAM)
   Xorg (bochs DRM) + twm -> python3 + tkinter -> BUFriends.py (original code)
   sitecustomize.py shims (outside app code) fix X11/Pillow differences
        │
        ▼ every visitor has a private VM
 IndexedDB: database/BUFriends.db and sessions.txt restored on boot, saved periodically
```

Hosting: Cloudflare Pages free plan, static files only (limits: 20,000 files, 25 MiB each). Design notes and phase status are in [ROADMAP.md](ROADMAP.md).

## Build locally
Requires Docker Desktop, Node.js >= 22.12 and Python 3.

```bash
vm/build.sh                 # builds the Alpine rootfs image and rootfs-flat/ + fs.json under build/
# TODO: site assembly script (name TBD) -> build/site/ (web/ + v86 runtime + rootfs-flat + fs.json + _headers)
```

Serve `build/site/` with any static server (for example `python -m http.server`) and open it in Chromium or Firefox. First boot takes a couple of minutes while files stream in.

## Deploy
See [deploy/README.md](deploy/README.md). Short version: `npx wrangler login`, then `deploy/deploy.sh --create-project`.

## Credits
- Original application: https://github.com/nukaze/bu-friends
- [v86](https://github.com/copy/v86) by Fabian and contributors, BSD-2-Clause
- [Alpine Linux](https://alpinelinux.org/), Noto Sans Thai font, Xorg, Python/Tk
- Hosted on Cloudflare Pages

## License
[MIT](LICENSE) - Copyright (c) 2026 Nukaze. Third-party components bundled into the built site keep their own licenses: v86 (BSD-2-Clause), Alpine Linux packages (various open-source licenses).
