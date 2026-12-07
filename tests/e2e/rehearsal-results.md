# Final rehearsal results (feat/integrate-final)

Date: 2026-12-08. Host: Windows 10, Ryzen 5 2600, system msedge (headless) via `playwright-core`. Harness: `tools/e2e/rehearsal.mjs` (serves `build/site` on 127.0.0.1 with Range + HEAD support, drives the real wrapper `index.html`; nothing deployed). Evidence screenshots: `build/rehearsal/shots/` (gitignored, 27 files), raw numbers `build/rehearsal/results.json`. `app/BUFriends.py` sha256 verified unchanged (`16808eff...e280a`), shipped DB unchanged.

## 1. Pipeline (`bash tools/build-site.sh`)

| Step | Result |
|---|---|
| VM image (`vm/build.sh`) | PASS, about 4 min. 4,715 rootfs files. Script exited 141 at the very end (see fix 1), image itself was complete |
| Snapshot (`make-state.mjs --waitstate`, init_on_free) | PASS. raw 52.0 MiB -> `state.bin.zst` **11.3 MiB** (11,825,861 bytes), limit 24 MiB |
| Assemble + `deploy.sh --check-only` | PASS. 4,726 files (limit 20,000), 84 MiB total, largest file = `state.bin.zst` 11,825,861 bytes (largest rootfs-flat file 7.6 MB), 0 files >= 25 MiB. No `npm ci` needed for `--check-only` (it never reaches wrangler; the real deploy runs `npm install` in `tools/deploy` itself) |

## 2. Visitor tests (wrapper page, msedge)

| # | Test | Result | Numbers |
|---|---|---|---|
| 2a | Fast boot, localhost | PASS | page load to loader hidden: **42 s** final run (runs: 42.1, 46.2, 50.1, 51.7, 63.4 s) |
| 2a | First visit, 20 Mbps down / 5 Mbps up, 40 ms latency, cache disabled | PASS | **103 s** (103.4 and 105.5 s in two runs) |
| 2b | Sign up `demo.rehearsal@bumail.net`, MBTI all-A (ISFJ), reach Matching | PASS | guest DB row Uid 74, UserType ISFJ; stored hash verified to match the typed password (True/False check, hash never printed) |
| 2c | Persistence | PASS | IndexedDB write 4 s after the MBTI commit, chip "Saved ...". Reload 1 (46 s): DB row persisted, app shows SignIn (original app only writes `sessions.txt` on Sign-In, not after Sign-Up). Then Sign-In, `sessions.txt`=74 saved to IndexedDB, reload 2: loader hid after **61 s**, auto-login to Matching with the "Welcome back" messagebox, no credentials typed |
| 2c | Loader hides on auto-login (marker fix) | PASS | marker arrives before the messagebox; the guest screen then stays black for **4.2 s** after the loader hides (the app builds Matching before showing the messagebox) |
| 2d | Guest clock vs host after snapshot restore | PASS | delta -1 s, 0 s (after boot and after reload; limit 5 s) |
| 2e | Reset demo (confirm, reload) | PASS | new user gone (0 rows), SignIn shown, `sessions.txt`=0, IndexedDB empty; reload 49 s |
| 2f | Cold-boot fallback (`state.bin.zst` hidden) | PASS | loader hid after **154 s** (also 143 s in an earlier run), SignIn shown. File restored afterwards (checked) |
| 2g | Dialog keyboard (Enter dismisses messagebox) | PASS | verified on the sign-up Welcome, sign-in Welcome Back and auto-login Welcome back messageboxes (pointer over dialog, twm focus-follows-pointer, `NoTitleFocus` in `.twmrc`) |

## 3. Firefox

Firefox 161.0 is installed (`C:\Program Files\Mozilla Firefox`). `playwright-core` cannot drive stock Firefox (needs the Playwright-patched build, not installed). **Manual check needed**: open the served site in Firefox, confirm boot, sign-up, reload persistence, Reset (v86 and IndexedDB are expected to work; not verified).

## Fixes and notes

1. `vm/build.sh`: `ls -lS ... | head -3` made the script exit 141 (SIGPIPE under `set -o pipefail`), which aborted `tools/build-site.sh` right after the image was built. Added `|| true`. After that the pipeline ran clean (second run used `SKIP_IMAGE=1`; the image build had completed).
2. New `tools/e2e/rehearsal.mjs` (the harness for this table). Test-script learnings, not product bugs: the Sign-In Welcome Back messagebox is modal and blocks the switch to Matching, so the test dismisses it first; the original app sets the session only on Sign-In.
3. Observation (not a blocker): returning users see a black screen for about 4 s after the loader hides, before the Welcome back dialog paints.
4. Not run: `web/test/e2e.mjs` (needs `npm ci` in `web/test` and the smoke image), `tests/e2e/p4-run.mjs` (about 60 min, covered by P4 results).
