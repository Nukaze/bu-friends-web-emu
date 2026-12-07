#!/usr/bin/env bash
# Build the production VM image -> build/app/{rootfs.tar,fs.json,rootfs-flat/,www/}
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
OUT=build/app
PY=$ROOT/.venv/Scripts/python
mkdir -p "$OUT"
docker build -f vm/Dockerfile . --platform linux/386 --rm --tag i386/bufriends-v86
docker rm bufriends-v86 2>/dev/null || true
docker create --platform linux/386 -t -i --name bufriends-v86 i386/bufriends-v86
docker export bufriends-v86 -o "$OUT/rootfs.tar"
docker rm bufriends-v86 >/dev/null
MSYS_NO_PATHCONV=1 wsl -d Ubuntu -- tar -f "/mnt/c/GitHubRepo/bu-friends-web-emu/build/app/rootfs.tar" --delete ".dockerenv" || true
rm -rf "$OUT/rootfs-flat" "$OUT/fs.json"
mkdir -p "$OUT/rootfs-flat"
$PY vendor/v86/tools/fs2json.py --zstd --out "$OUT/fs.json" "$OUT/rootfs.tar"
$PY vendor/v86/tools/copy-to-sha256.py --zstd "$OUT/rootfs.tar" "$OUT/rootfs-flat"
# local test page (same layout as build/smoke/www)
mkdir -p "$OUT/www"
cp build/smoke/www/libv86.js build/smoke/www/v86.wasm build/smoke/www/seabios.bin build/smoke/www/vgabios.bin "$OUT/www/"
cp tools/e2e/test-page.html "$OUT/www/index.html"
echo "files: $(ls "$OUT/rootfs-flat" | wc -l)"
ls -lS "$OUT/rootfs-flat" | head -3 || true   # head closes the pipe early (SIGPIPE 141 under pipefail)
du -sh "$OUT/rootfs-flat"
