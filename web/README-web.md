# Web wrapper (P5)

Static page that boots the v86 VM, shows a loader, and persists the app database per browser (IndexedDB).
No build step, no frameworks, no CDN. Files: `index.html`, `style.css`, `app.js` (config constants at the top), `persist.js`, `_headers` (Cloudflare Pages cache rules), `test/e2e.mjs`.

## Build and run locally

```
node tools/assemble-site.mjs [--build build/app] [--out build/site]   # copies web/ + libv86 + wasm + bios + fs.json + rootfs-flat/
cd build/site && python -m http.server 8080                         # or any static server; v86 needs HTTP Range support for rootfs-flat
```

Site layout (all URLs relative): `index.html style.css app.js persist.js _headers libv86.js v86.wasm seabios.bin vgabios.bin fs.json rootfs-flat/` and optionally `state.bin.zst` (or `state.bin`).
`vendor/` is gitignored; the script looks in this tree, then in the main checkout when run from `.claude/worktrees/<topic>`, or use `--main <path>`.

## Guest-side contract (what the VM start script must do)

### 1. Ready marker (mandatory)
When the app window is on screen, print exactly this line to the serial console (`/dev/ttyS0`):

```
BUFRIENDS-READY
```

- Must be a line by itself (`\n` terminated, `\r` ignored). Command echo like `echo BUFRIENDS-READY` does not match, only the bare line does.
- Write it with `echo BUFRIENDS-READY > /dev/ttyS0` (the page hides the loader on the first match).
- Practical trigger: run the app in the background, poll for its window (`xdotool search --name ...`, or wait ~3 s after launching Python), then echo.
- Optional: `BUFRIENDS-STARTING` on `/dev/ttyS0` just before launching X/the app moves the loader to stage 3. Without it the page switches to stage 3 when the VGA enters a graphics mode (`screen-set-size` with bpp > 0).
- For testing, `?marker=SOMETHING` overrides the expected string.

### 2. Restore handshake (mandatory for persistence)
The page restores saved files **before the CPU starts** (`autostart: false`; after `emulator-loaded` it calls `create_file()` for each saved path, then `emulator.run()`):

1. `/root/app/database/BUFriends.db` and `/root/app/database/sessions.txt` are overwritten with the saved copies (only the ones that exist in IndexedDB).
2. Then `/tmp/restore.done` is created (content `restored=<n>`), also when nothing was restored or IndexedDB is unavailable.

The guest start script should, before launching the app:

```sh
i=0; while [ ! -e /tmp/restore.done ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done   # up to 5 s, then continue anyway
```

Constraints: `/tmp` must be on the 9p root (do not mount a tmpfs on `/tmp` before this runs) and `/root/app/database/` must exist in the image. Do not delete `/tmp/restore.done` at boot from the image; it is created by the page. Since the page restores before the guest starts, the wait normally returns immediately; the wait still matters for snapshot mode (below).

### 3. Sync
Page sends `sync\n` on serial0 before every save (needs a root shell on ttyS0, as in the smoke image; if there is none the text is ignored). The guest may also (or instead) run `while :; do sync; sleep 10; done &`; then start the page with `?serialsync=0` or ignore, both are safe. Without a flush, v86 9p `cache=loose` can serve stale data to `read_file()`.
Saving is skipped while `/root/app/database/BUFriends.db-journal` exists and is non-empty (sqlite mid-transaction), and only starts after the ready marker.

## Persistence behaviour
- IndexedDB `bufriends-web-emu`, store `files`, key = guest path, value `{data, len, hash(FNV-1a), ts}`.
- Saved every 20 s, on `visibilitychange` (hidden: full sync + save) and `pagehide` (best effort, no sync wait). Written only when length+hash changed.
- **Reset demo**: confirm, deletes the IndexedDB database, reloads; no further saves happen after reset is clicked.
- IndexedDB unavailable (private mode, blocked): notice shown, VM still runs, nothing is saved.

## Optional fast boot (initial_state)
If `state.bin.zst` (or `state.bin`) answers HEAD 200 with a non-HTML content type, it is passed as `initial_state` (the VM resumes mid-boot; v86 decompresses `.zst`). The page does not build it. Requirements for the snapshot builder:
- Take the snapshot while the guest is **waiting** in the restore handshake (loop above) with the wait extended, implemented in `vm/rootfs/root/start-app.sh`: if `/etc/bufriends-snapshot-wait` exists the wait is effectively unlimited, otherwise 5 s). After the snapshot loads, the page's `create_file()` calls and `/tmp/restore.done` release it, so restore still happens before the app starts.
- `BUFRIENDS-READY` is then printed live after the restore, as usual.
- Snapshot size must fit Pages limits (25 MiB per file): check before shipping. Note: restored state also contains the 9p inode data, so the snapshot taken with the original DB is the fallback after Reset.
- Not tested here (no snapshot available).

## Test
`cd web/test && npm install && node e2e.mjs <siteDir> [shotsDir]` (system Edge via playwright-core, `E2E_CHANNEL=chrome` to change). Runs against the smoke image: it injects a test marker over serial and checks loader stages, scaling, save/restore/overwrite via IndexedDB, Reset, and no-IndexedDB mode.

## Known limitations
- Desktop oriented (1024x768, mouse + keyboard); mobile shows a note only.
- Data is per browser/origin; clearing site data deletes it. A save can be lost if the tab is killed within ~20 s of a change.
- `pagehide` saves cannot wait for the guest `sync`, so the last seconds may be missed.
