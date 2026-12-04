# Deploy to Cloudflare Pages (free plan)

Project name: `bu-friends-web-emu`, URL: https://bu-friends-web-emu.pages.dev
Method: Direct Upload with Wrangler (Cloudflare cannot run our Docker build, so the site is built locally and uploaded).

## Prerequisites
- Node.js >= 22.12 (required by wrangler 4.x, https://www.npmjs.com/package/wrangler)
- A free Cloudflare account
- A finished site directory (default `build/site`) that contains `index.html`, `libv86.js`, `v86.wasm`, `seabios.bin`, `vgabios.bin`, `fs.json`, `rootfs-flat/` and `_headers` (copy `web/_headers` to the site root during site assembly)

## First deploy
```bash
cd tools/deploy && npm install        # installs pinned wrangler locally
npx wrangler login                    # opens a browser, one time only
cd ../..
deploy/deploy.sh --create-project     # validate, create project (production branch main), upload
```
Windows PowerShell: `deploy\deploy.ps1 -CreateProject`.

`--create-project` runs `wrangler pages project create bu-friends-web-emu --production-branch main`. Without it, `pages deploy` can also create the project but prompts for the name and production branch interactively ([docs](https://developers.cloudflare.com/pages/get-started/direct-upload/)); explicit creation is safer in scripts.

The core command (run by the script after validation):
```bash
npx wrangler pages deploy build/site --project-name bu-friends-web-emu --branch main
```
`--branch main` makes it a production deployment (any other branch name gives a preview URL).

## Update later
Rebuild the site, then `deploy/deploy.sh` (no flags). Wrangler uploads only new or changed files (content-hash dedupe), so a deploy after a small change is fast.
Dry run without uploading: `deploy/deploy.sh --check-only [SITE_DIR]`.

## Limits enforced by the script
| Limit | Value | Source |
|---|---|---|
| Files per deployment, Free | 20,000 | https://developers.cloudflare.com/pages/platform/limits/ |
| Max single file | 25 MiB | same |
| `_headers` | 100 rules, 2,000 chars per line | https://developers.cloudflare.com/pages/configuration/headers/ |
| Builds, Free | 500 per month (applies to Git builds, not Direct Upload) | limits page |

Current `build/app/rootfs-flat`: 4,715 files, 70 MiB, largest 7.2 MiB. Well inside every limit.

## Verify after deploy
```bash
curl -sI https://bu-friends-web-emu.pages.dev/rootfs-flat/0010004d32.bin.zst
```
Check: `HTTP 200`, NO `content-encoding` header, `cache-control: public, max-age=31536000, immutable, no-transform` (single value, not a comma-joined pair with `max-age=0, must-revalidate`), and a sane `content-type`. If the Cache-Control comes back joined, the `! Cache-Control` detach lines in `_headers` did not take effect; see the caveat in the headers docs. Then open the site and confirm the VM boots to the SignIn screen.

## Platform notes (all from official docs)
- Static asset requests are free and unlimited on Free ([pricing](https://developers.cloudflare.com/pages/functions/pricing/)). The 100,000 per day cap only covers Pages Functions, which we do not use. Do not add a `functions/` or `_worker.js`.
- Pages sends ETag and default `Cache-Control: public, max-age=0, must-revalidate`; assets are cached on the CDN until the next deploy ([serving pages](https://developers.cloudflare.com/pages/configuration/serving-pages/)).
- Range requests get `200` with the full body, not `206`, and are not cached (same page). v86 only uses ranges for async disk images; we use the 9p filesystem (`fs.json` + whole-file `.zst` chunks), so this does not matter. If a future build switches to an async `hda` image, test it first.
- Cloudflare compresses only listed content types, which include `application/wasm` but not generic binary types ([compression](https://developers.cloudflare.com/speed/optimization/content/compression/)). `.zst` chunks are served as-is; we never set `Content-Encoding`, and v86 decompresses zstd itself.
- No COOP/COEP headers are needed: v86 does not use SharedArrayBuffer.
- Dashboard drag-and-drop allows only 1,000 files, so it cannot be used for this site; use Wrangler.
- Direct Upload projects cannot later be switched to Git integration.

## Do not
- Commit `tools/deploy/node_modules` or any Cloudflare token. In CI use an API token env var, never `wrangler login`.
