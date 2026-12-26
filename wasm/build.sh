#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo '8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac  dl/ffmpeg-8.1.4.tar.xz' | sha256sum -c -
mkdir -p src
tar -xf dl/ffmpeg-8.1.4.tar.xz -C src
touch use-small
bash bridge/run-in-emsdk.sh build-ffmpeg-small.sh
bash bridge/run-in-emsdk.sh build-dp.sh
cp out/dp/dp-{async,jspi}.{js,wasm} ../public/play/engine/dp/
