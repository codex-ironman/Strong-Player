#!/bin/bash
# usage: run-in-emsdk.sh <script inside /work/bridge>   (low priority, so other services are not slowed down)
cd "$(dirname "$0")/.." || exit 1
image=emscripten/emsdk:6.0.13
if [ "$(uname -m)" = aarch64 ]; then image+=-arm64; fi
exec docker run --rm --name "${DPNAME:-dpbuild}" -u "$(id -u):$(id -g)" -e HOME=/tmp -e ONLY="$2" -e EM_CACHE=/work/emcache \
  -v "$PWD:/work" --cpus 1.8 --cpu-shares 128 --memory 4g \
  "${EMSDK_IMAGE:-$image}" bash "/work/bridge/$1"
