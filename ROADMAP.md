# BU Friends Web Emulator - Dev Plan & Roadmap

Run the original **BU Friends** desktop app (Python + Tkinter, university project) in a web browser, **unchanged**, by booting a tiny x86 Linux VM inside the page with the [v86](https://github.com/copy/v86) emulator. Hosted for free on Cloudflare Pages.

- Source app: [nukaze/bu-friends](https://github.com/nukaze/bu-friends) @ `302e7df`. It is copied into `app/` without modification (see `app/SOURCE.md`).
- All data in `app/database/BUFriends.db` is fake demo data.

## 1. Goals and constraints

| # | Constraint | Decision |
|---|---|---|
| G1 | Zero change to app code, UI and features | Copy `BUFriends.py`, `assets/` and `database/` verbatim. Fix platform issues with shims outside the app. |
| G2 | "Emulator" style experience | The v86 x86 emulator (WASM) boots Alpine Linux i386 + Xorg + Python/Tk in the visitor's browser. |
| G3 | Cost free | Static files only on the Cloudflare Pages free plan. No server or database service. |
| G4 | Single-player demo is acceptable | Each browser has its own VM and DB copy. Nothing is shared between visitors. |
| G5 | Visitors sign up themselves | Fake emails ending in `@bumail.net` work, because the app only checks for that substring and does no email verification. |

### Non-goals
- A multi-user social backend, or a shared DB between visitors.
- Rewriting the UI in HTML/React.
- Mobile-first UX. The app is a fixed 900x600 desktop window.

## 2. Architecture

```
Cloudflare Pages (static, free)
 ├─ index.html          wrapper page: loader, help, Reset demo
 ├─ libv86.js, v86.wasm prebuilt v86 runtime (npm "v86")
 ├─ seabios.bin, vgabios.bin
 ├─ fs.json             9p filesystem index
 └─ rootfs-flat/        sha256-named, zstd-compressed files, fetched lazily
        │
        ▼  boots inside the visitor's browser
VM: Alpine Linux 3.21 i386, kernel linux-virt
 ├─ Xorg (bochs DRM / modesetting, fallback fbdev or vesa) + evdev input
 ├─ python3, python3-tkinter, py3-pillow, py3-dateutil
 ├─ fontconfig: "leelawadee" aliased to Noto Sans Thai
 ├─ sitecustomize.py    shims, outside app code
 └─ /root/app/          BUFriends.py + assets/ + database/ (unchanged)
```

### Shims (in `sitecustomize.py`, never in app code)

| Problem on Linux | Shim |
|---|---|
| `iconbitmap('.ico')` raises TclError on X11 | Patch both `Wm.wm_iconbitmap` and `Wm.iconbitmap` to ignore `.ico` files |
| `Image.ANTIALIAS` was removed in Pillow 10 | `Image.ANTIALIAS = Image.LANCZOS` |
| Mousewheel: the app binds `<MouseWheel>` and uses `delta/120`, but X11 sends `<Button-4>`/`<Button-5>` | When code binds `<MouseWheel>`, also bind Button-4/5 and synthesize `delta = +-120` |
| Font `leelawadee` is missing | fontconfig alias to Noto Sans Thai |

### Persistence (per browser)
- On boot, the wrapper page restores `database/BUFriends.db` and `database/sessions.txt` from IndexedDB into the VM using `emulator.create_file()`, before the app starts.
- While the page runs, it periodically and on `visibilitychange`/`pagehide` runs `sync` in the guest, then calls `emulator.read_file()` and saves both files to IndexedDB.
- A **Reset demo** button clears IndexedDB and reloads the original DB.

## 3. Phases

Status legend: DONE, IN PROGRESS, TODO.

| Phase | Scope | Gate (stop and report if it fails) | Status |
|---|---|---|---|
| P0 | Workspace: vendor v86 @ `3d290f2`, prebuilt `libv86` (npm `v86` 0.5.494), venv + zstandard, Docker i386 check, app copied unchanged (sha256 verified) | Toolchain works | DONE |
| P1 | Smoke test: Alpine + Xorg + a Tk test window on v86. Check display, click, keyboard, wheel, Thai text | Tk window renders and takes mouse and keyboard input | DONE (all PASS, see section 3.1) |
| P2 | Size budget: file count and largest file vs Cloudflare Pages limits | 20,000 files or fewer, 25 MiB per file or less | DONE (4,715 files, largest 7.6 MB, 81 MB total) |
| P3 | App integration: copy `app/` into image, shims, fonts, autostart X + app at boot | App shows the SignIn screen | DONE (see section 3.2) |
| P4 | Full feature test (checklist below) | All items pass | DONE (13/13 PASS, reload persistence in final rehearsal; see tests/e2e/p4-results.md) |
| P5 | Wrapper page: loader/progress, help, IndexedDB persistence, Reset demo. Local test. Optional fast-boot snapshot (decide using measured size) | Works on localhost in Chromium and Firefox | DONE (fast boot 42-63 s local, ~105 s at 20 Mbps; Firefox manual check pending; see tests/e2e/rehearsal-results.md) |
| P6 | Deploy to Cloudflare Pages (`wrangler pages deploy`, direct upload) as project `bu-friends-web-emu` | Public URL works | TODO |

### 3.1 P1 results (2026-12-04)

![P1 smoke test](docs/img/p1-smoke.png)

| Check | Result |
|---|---|
| Display | PASS. Xorg `modesetting` on bochs DRM `/dev/dri/card0`, 1024x768x24. First driver tried; fbdev and vesa were not needed. |
| Mouse click | PASS. The v86 VMware backdoor gives an absolute pointer, so no pointer lock is needed. |
| Keyboard | PASS. evdev `event0`. |
| Mouse wheel | PASS. Needed a second evdev device on `event2`: the relative VMMouse sibling carries the wheel, while `event1` is absolute with no wheel. Tk receives `Button-4`/`Button-5`, and `<MouseWheel>` never fires on X11, so the wheel shim is required. |
| Thai text | PASS visually, with Noto Sans Thai. Tk has minor mark-ordering artifacts. |

Measurements on localhost with no snapshot:
- Boot to Tk window: about 116 s, or about 160 s on a cold run.
- `rootfs-flat`: 4,535 files, 145 MB zstd.
- **Blocker for P2:** `libLLVM.so.19.1` is 47 MiB, over the 25 MiB Pages limit. It comes in through `xorg-server`, which pulls mesa, then gallium, then LLVM. glx and dri are disabled, so P3 deletes `libLLVM*`, `libgallium*` and `gallium-pipe/` from the image.

Working config: `vm/smoke/xorg.conf`. Kernel modules: `evdev psmouse bochs`. Window manager: `twm`.

### 3.2 P2/P3 results (2026-12-05)

![P3 SignIn](docs/img/p3-signin.png)

- **Unchanged app.** The real app boots to SignIn with every asset. `app/BUFriends.py` sha256 is unchanged, and `/root/app.log` shows no traceback.
- **Slimmed image:** LLVM, gallium, DRI, GL, Vulkan, Python tests, idlelib, docs and locales are stripped.
  - Alpine's `libgbm` hard-links gallium, so it is replaced by a no-op stub `libgbm.so.1`, built in a multi-stage Docker step from the real export list.
  - `modesetting_drv.so` needs the symbols but never calls them, because glamor is off.
  - The build fails if `ldd` on Xorg or modesetting reports a missing library.
- **Shims** (`vm/sitecustomize.py`):
  - `iconbitmap(.ico)` is ignored.
  - `Image.ANTIALIAS` is aliased to `LANCZOS`.
  - A `<MouseWheel>` binding also binds Button-4/5 with delta +-120, and unbind is mirrored.
  - A `BUFRIENDS-READY` serial marker is printed when mainloop starts.
- **Fonts:** `leelawadee` is mapped to Noto Sans, then Noto Sans Thai.
- **Boot to ready:** 156-182 s locally with no snapshot.
- **Notes for the wrapper:** `#screen_container` must be exactly the canvas size (`inline-block`), or mouse coordinates shift. Playwright `keyboard.type` drops Shift, so the harness presses it explicitly.

### 3.3 P4 results (2026-12-08)

![Thai MBTI popup](docs/img/p4-mbti-thai.png)

Every feature works with the app unchanged; details and evidence are in `tests/e2e/p4-results.md`.
- **Environment fix:** `NoTitleFocus` in `.twmrc`. With it, Enter and Esc reach messageboxes under twm's focus-follows-pointer.
- **Known quirks:**
  - The wheel needs the pointer to re-enter the screen after a page switch. The app binds the wheel on `<Enter>`.
  - Emulated PBKDF2 makes sign-up, login and password change take 5-40 s.
  - The admin Reject button sits at the bottom edge.
- **Original-app behavior kept as-is:** the 299-char post limit, the whitespace-only bio crash, and `TclError` log lines after the Matching rebuild.

### P4 feature checklist
- [x] Sign up with a fake `xx@bumail.net` email and log in
- [x] MBTI quiz, then result screen
- [x] Pick or remove interest tags
- [x] Matching: tag filter, MBTI filter, Random
- [x] View another user's profile
- [x] Create posts (300 char limit)
- [x] Edit profile (display name, bio, tags, MBTI)
- [x] Change password, then deactivate account
- [x] Report a user
- [x] Admin: report queue, ban 7 days, reject, deactivate, search
- [x] Mouse-wheel scrolling in all scroll frames
- [x] Thai text (MBTI descriptions) renders
- [x] Message dialogs and popups position correctly
- [x] Data persists across reload, and Reset demo restores the original (final rehearsal)

## 4. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| Xorg display under v86 (bochs DRM is untested; Alpine kernels have no vesafb) | Medium | Try in order: modesetting, then fbdev, then vesa. Last resort is a different kernel. |
| Input devices with mdev (no udev) | Medium | Static evdev InputDevice sections. Fallback is eudev + libinput. |
| Slow boot (lazy 9p fetch + Xorg start) | High | Fast-boot snapshot via `save_state` if its size fits, and a progress UI. |
| Too many files for Pages (20k cap) | Low-Med | Strip tests, docs, idlelib, unused locales and fonts. |
| Tk Thai shaping (combining marks) | Medium | Accept minor glyph issues. Noto Sans Thai is the best available. |
| Dialogs without a window manager | Medium | Add `twm` if Toplevel or messagebox placement breaks. |

## 5. Repository layout

```
bu-friends-web-emu/
├─ app/            original app, unchanged (SOURCE.md records origin)
├─ vm/             Dockerfile, xorg.conf, sitecustomize.py, fonts.conf, startup scripts, build script
├─ web/            wrapper page (index.html, persistence JS)
├─ vendor/         v86 clone + npm runtime (gitignored)
├─ build/          generated rootfs, fs.json, site output (gitignored)
└─ ROADMAP.md
```

Build output is not committed. The site is built locally with Docker and uploaded with `wrangler pages deploy`, because Cloudflare's build environment cannot run Docker.

## 6. Working model

- **Orchestrator:** Claude Opus plans, reviews and integrates. It verifies each phase gate itself before moving on.
- **Workers:** Claude Sonnet subagents handle independent units (research, builds, test runs), in parallel where they do not depend on each other.
- Work after the initial commit goes on feature branches with PRs. The owner delegated full authority to Claude for this repo: Claude opens, verifies and merges PRs through to completion.
- Deploying needs the owner's Cloudflare login (`wrangler login`).

## 7. Decision log

| Date | Decision |
|---|---|
| 2026-12-03 | Rejected Vercel and Cloudflare serverless for the unchanged app, because they have no long-running process, no X server and no persistent disk. |
| 2026-12-03 | Rejected server-side streaming (Xpra/noVNC), because it needs a server and gives every viewer one shared session. |
| 2026-12-03 | Chose the v86 in-browser emulator + Cloudflare Pages free: no code change, free, one VM per visitor. |
| 2026-12-03 | Chose v86 (BSD-2) over WebVM/CheerpX, because CheerpX is proprietary and self-hosting needs a license. |
| 2026-12-03 | Persistence: IndexedDB per browser + a Reset demo button. |
| 2026-12-03 | Ship the existing DB as-is (all data is fake). |
| 2026-12-03 | Fast-boot snapshot: decide after the P1/P2 measurements. |
