#!/usr/bin/env bash
# Full pipeline: VM image -> fast-boot snapshot -> deployable site -> limit check.
# Run from the main checkout (needs vendor/, .venv/, Docker Desktop, WSL Ubuntu tar):
#   bash tools/build-site.sh            # everything
#   SKIP_IMAGE=1 bash tools/build-site.sh   # reuse build/app (snapshot + site only)
# Output: build/site/  (then: bash deploy/deploy.sh build/site)
set -euo pipefail
cd "$(dirname "$0")/.."

MEM_MB=256   # must equal CFG.MEMORY in web/app.js

if [ "${SKIP_IMAGE:-0}" != "1" ]; then
  bash vm/build.sh
fi

# Snapshot: guest waits in the restore handshake (see vm/rootfs/root/start-app.sh),
# built with init_on_free=on so freed pages are zero and omitted from the state.
rm -f build/app/state.bin.zst
node tools/snapshot/make-state.mjs --waitstate \
  --start-script vm/rootfs/root/start-app.sh \
  --mem "$MEM_MB" --cmdline-extra init_on_free=on \
  --app build/app \
  --v86 vendor/v86-npm/node_modules/v86/build \
  --bios vendor/v86/bios \
  --out build/snapshot/state.bin

# zstd -19, single frame, no long mode (v86's decoder is used on restore).
.venv/Scripts/python - <<'EOF'
import zstandard
raw = open("build/snapshot/state.bin", "rb").read()
out = zstandard.ZstdCompressor(level=19).compress(raw)
open("build/app/state.bin.zst", "wb").write(out)
print(f"state: raw {len(raw)/2**20:.1f} MiB -> zstd {len(out)/2**20:.1f} MiB")
EOF

rm -rf build/site
node tools/assemble-site.mjs --build build/app --out build/site
bash deploy/deploy.sh build/site --check-only
