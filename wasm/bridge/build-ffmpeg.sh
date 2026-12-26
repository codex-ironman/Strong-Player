#!/bin/bash
# Runs inside the emscripten container. Builds FFmpeg static libs for WebAssembly.
set -e
export EM_CACHE=/work/emcache
SRC=/work/src/ffmpeg-8.1.4
B=/work/build-ff
mkdir -p $EM_CACHE/sysroot/lib/pkgconfig; rm -f "$B/ffbuild/config.mak.tmp"; mkdir -p "$B" && cd "$B"
[ -f $EM_CACHE/.zlib ] || { embuilder build zlib && touch $EM_CACHE/.zlib; }
CF="-O3 -msimd128 -mbulk-memory -mnontrapping-fptoint -sUSE_ZLIB=1 -DNDEBUG"
if [ ! -f ffbuild/config.mak ]; then
emconfigure "$SRC/configure" \
  --prefix=/work/ff \
  --target-os=none --arch=wasm32 --enable-cross-compile --pkg-config=false \
  --cc=emcc --cxx=em++ --objcc=emcc --dep-cc=emcc --ar=emar --ranlib=emranlib --nm=emnm \
  --host-cc=gcc --stdc=c17 \
  --extra-cflags="$CF" --extra-ldflags="$CF" \
  --disable-runtime-cpudetect --disable-stripping --disable-debug \
  --disable-programs --disable-doc --disable-autodetect --disable-network --disable-pthreads \
  --disable-avdevice --disable-avfilter --disable-iconv \
  --enable-zlib \
  --disable-encoders --enable-encoder=flac,aac \
  --disable-muxers --enable-muxer=mp4 \
  --disable-hwaccels --disable-protocols --disable-devices --disable-filters \
  --disable-decoder=png,apng,exr,tiff,psd,dds,sgi,targa,xwd,sunrast,pcx,jpegls,jpeg2000,jpegxs,webp,qoi,wbmp,xbm,xpm,photocd,phm,pfm,pgm,pgmyuv,ppm,pbm,pam,pictor,bmp,fits,gem,cri,dpx,vbn,hdr,svg \
  --logfile=/work/build-ff/config.log
fi
make -j2
make install
ls -la /work/ff/lib
