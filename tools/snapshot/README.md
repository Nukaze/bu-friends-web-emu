# tools/snapshot - v86 fast-boot snapshot experiments (P5)

Inputs: a built image (`build/app/{fs.json,rootfs-flat/}`, copy it in first) and `vendor/v86-npm` + `vendor/v86/bios` (found via the main checkout).
Outputs go to `build/snapshot/` (gitignored). No external services.

## Files
- `make-state.mjs` - headless Node snapshot (same V86 options as `build/app/www/index.html`; only `memory_size`, urls->paths and optional extra cmdline differ).
- `start-app.p5web.sh` - copy of `vm/rootfs/root/start-app.sh` from origin/feat/p5-web (restore handshake). Used by `--waitstate`.
- `chunk.mjs` - split a file into 20 MiB parts (not needed while the state is < 24 MiB).
- `restore.html` + `restore-test.mjs` - browser restore test in system msedge via `tools/e2e/harness.mjs` (needs the main checkout's `tools/e2e/node_modules`).

## Make a snapshot
```
# P5 design: guest waits for /tmp/restore.done (needs /etc/bufriends-snapshot-wait + new start-app.sh in the image;
# --waitstate patches both into the in-memory 9p fs when the image does not have them yet)
node tools/snapshot/make-state.mjs --waitstate --mem 256 --cmdline-extra init_on_free=on --out build/snapshot/w256-iof.bin
# post-READY design (app already running at the SignIn screen)
node tools/snapshot/make-state.mjs --mem 256 --cmdline-extra init_on_free=on --out build/snapshot/p256-iof.bin
zstd -19 -q -f build/snapshot/w256-iof.bin -o build/snapshot/state.bin.zst     # do NOT use --long
```
Other flags: `--no-drop` (skip drop_caches), `--scrub <MB>` (fill+free tmpfs instead of init_on_free), `--extra "<sh>"` (run in guest before the save), `--settle <s>`.
`init_on_free=on` is only for the snapshot build: kernel zeroes freed pages, v86 omits all-zero pages from the state (size 85 MiB -> 52 MiB raw). The cmdline is ignored on restore, so the page keeps its normal cmdline.
The page MUST use the same `memory_size` as the snapshot (256 MB here).
A snapshot is tied to the exact image (fs.json hashes, inode state): rebuild it whenever the image changes.

## Test restore
```
cp build/snapshot/state.bin.zst build/app/www/state/       # restore.html is served from build/app/www
cp tools/snapshot/restore.html build/app/www/
E2E_SHOTS=$PWD/build/snapshot/shots node tools/snapshot/restore-test.mjs --mode wait  --state state/w256-iof.bin.zst --mem 256 [--inject]
E2E_SHOTS=$PWD/build/snapshot/shots node tools/snapshot/restore-test.mjs --mode ready --state state/p256-iof.bin.zst --mem 256 --restart [--sess0]
node tools/snapshot/restore-test.mjs --mode ready --state state/x.bin.zst --parts 2 --mem 512   # chunked fetch (x.bin.zst.000, .001)
```
Prints time-to-READY / first paint, clock delta before/after `hwclock -s -u`, app restart time. Needs `build/app/www/inject/{BUFriends.db,sessions.txt,sessions0.txt}` for `--inject/--restart`.
