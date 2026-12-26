#!/bin/bash
# Links dp.c with FFmpeg into two WebAssembly builds:
#   dp-jspi.*   small + fast, for browsers with JavaScript Promise Integration (Chrome, Edge, Android)
#   dp-async.*  works everywhere (Safari, iPhone, Firefox)
set -e
cd /work
mkdir -p out/dp obj
FF=${FF:-ff}; [ -f /work/use-small ] && FF=ff-small
CF="-O3 -msimd128 -mbulk-memory -mnontrapping-fptoint -DNDEBUG -I$FF/include"
LIBS="$FF/lib/libavformat.a $FF/lib/libavcodec.a $FF/lib/libswresample.a $FF/lib/libswscale.a $FF/lib/libavutil.a"
EXP=$(grep -oE '^KEEP [^(]*\(' bridge/dp.c | sed -E 's/.*[ *]([a-z_0-9]+)\($/\1/' | sort -u | sed 's/^/_/' | paste -sd,)
echo "exports: $EXP"
COMMON="-sUSE_ZLIB=1 -sMODULARIZE=1 -sEXPORT_NAME=DP -sENVIRONMENT=worker -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=33554432 \
 -sMAXIMUM_MEMORY=1610612736 -sSTACK_SIZE=2097152 -sFILESYSTEM=0 --no-entry -sEXPORTED_FUNCTIONS=$EXP \
 -sEXPORTED_RUNTIME_METHODS=ccall,UTF8ToString,HEAPU8,HEAP32,HEAPF64,stringToUTF8,lengthBytesUTF8"
emcc $CF -c bridge/dp.c -o obj/dp.o
ONLY=${1:-$ONLY}; set -- "$ONLY"
if [ "$1" != async ]; then
  emcc $CF obj/dp.o $LIBS $COMMON -sJSPI=1 -sJSPI_EXPORTS=dp_open,dp_seek,dp_pump -o out/dp/dp-jspi.js
fi
if [ "$1" != jspi ]; then
  # Decoders, encoders and resamplers never wait for the network, so they stay free of the (slow) Asyncify code.
  NM=/emsdk/upstream/bin/llvm-nm
  names() { $NM --defined-only "$@" 2>/dev/null | awk '$2=="T"||$2=="t"||$2=="W"||$2=="w"{print $3}' | sort -u; }
  names $FF/lib/libavcodec.a $FF/lib/libswresample.a $FF/lib/libswscale.a > obj/fast.txt
  names $FF/lib/libavformat.a $FF/lib/libavutil.a obj/dp.o > obj/slow.txt
  LC_ALL=C comm -23 <(LC_ALL=C sort -u obj/fast.txt) <(LC_ALL=C sort -u obj/slow.txt) > obj/remove.txt
  echo "asyncify leaves out $(wc -l < obj/remove.txt) functions"
  emcc $CF obj/dp.o $LIBS $COMMON -sASYNCIFY=1 -sASYNCIFY_STACK_SIZE=1048576 -sASYNCIFY_REMOVE=zz_keep_names -sBINARYEN_EXTRA_PASSES=--pass-arg=asyncify-removelist@@/work/obj/remove.txt $ASYNC_EXTRA -o out/dp/dp-async.js
fi
ls -la out/dp
