#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
ROOT=../..
OUT=$ROOT/build/smoke
PY=$ROOT/.venv/Scripts/python
mkdir -p "$OUT"
docker build . --platform linux/386 --rm --tag i386/smoke-v86
docker rm smoke-v86 2>/dev/null || true
docker create --platform linux/386 -t -i --name smoke-v86 i386/smoke-v86
docker export smoke-v86 -o "$OUT/rootfs.tar"
MSYS_NO_PATHCONV=1 wsl -d Ubuntu -- tar -f "/mnt/c/GitHubRepo/bu-friends-web-emu/build/smoke/rootfs.tar" --delete ".dockerenv" || true
rm -rf "$OUT/rootfs-flat" "$OUT/fs.json"
mkdir -p "$OUT/rootfs-flat"
$PY $ROOT/vendor/v86/tools/fs2json.py --zstd --out "$OUT/fs.json" "$OUT/rootfs.tar"
$PY $ROOT/vendor/v86/tools/copy-to-sha256.py --zstd "$OUT/rootfs.tar" "$OUT/rootfs-flat"
