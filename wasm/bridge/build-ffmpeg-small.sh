#!/bin/bash
# Same as build-ffmpeg.sh but only with formats that real video files use (smaller download).
set -e
export EM_CACHE=/work/emcache
SRC=/work/src/ffmpeg-8.1.4
B=/work/build-ff-small
mkdir -p $EM_CACHE/sysroot/lib/pkgconfig "$B" && cd "$B"
CF="-O3 -msimd128 -mbulk-memory -mnontrapping-fptoint -sUSE_ZLIB=1 -DNDEBUG"
AUD=aac,aac_latm,ac3,eac3,truehd,mlp,dca,mp1float,mp2float,mp3float,mp3adufloat,mp3on4float,flac,alac,opus,vorbis,wmav1,wmav2,wmapro,wmalossless,cook,ra_144,ra_288,sipr,amrnb,amrwb,tta,wavpack,ape,tak,mpc7,mpc8,speex,gsm,gsm_ms,nellymoser,truespeech,qdm2,atrac3,s302m,dvaudio,adpcm_ms,adpcm_ima_wav,adpcm_ima_qt,adpcm_swf,adpcm_yamaha,adpcm_g722,adpcm_g726,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_s32be,pcm_f32le,pcm_f32be,pcm_f64le,pcm_u8,pcm_s8,pcm_alaw,pcm_mulaw,pcm_bluray,pcm_dvd,pcm_u16le,pcm_u24le,pcm_s16le_planar
VID=h264,hevc,mpeg1video,mpeg2video,mpegvideo,mpeg4,msmpeg4v1,msmpeg4v2,msmpeg4v3,h261,h263,h263i,h263p,flv,wmv1,wmv2,wmv3,vc1,rv10,rv20,rv30,rv40,vp3,theora,vp6,vp6a,vp6f,vp7,vp8,vp9,mjpeg,mjpegb,svq1,svq3,cinepak,msvideo1,msrle,dvvideo,prores,dnxhd,huffyuv,ffvhuff,ffv1,rawvideo,indeo3,indeo5,cavs
SUB=ass,ssa,subrip,srt,webvtt,movtext,text,microdvd,mpl2,sami,realtext,subviewer,pgssub,dvdsub,dvbsub,ccaption,xsub
DEM=matroska,mov,mpegts,mpegps,mpegvideo,avi,flv,live_flv,asf,asf_o,rm,ogg,wav,w64,mp3,aac,ac3,eac3,dts,dtshd,truehd,mlp,flac,ape,wv,tta,tak,amr,amrnb,amrwb,caf,aiff,au,m4v,h261,h263,h264,hevc,av1,obu,ivf,vc1,vc1t,dv,nut,mxf,mxf_opatom,nsv,wtv,mpc,mpc8,mjpeg,rawvideo,srt,ass,webvtt,sup,microdvd,vobsub,loas,yuv4mpegpipe,cavsvideo,avs,rso,xwma,oma,rtp_mpegts,concat
if [ ! -f ffbuild/config.mak ]; then
emconfigure "$SRC/configure" \
  --prefix=/work/ff-small \
  --target-os=none --arch=wasm32 --enable-cross-compile --pkg-config=false \
  --cc=emcc --cxx=em++ --objcc=emcc --dep-cc=emcc --ar=emar --ranlib=emranlib --nm=emnm \
  --host-cc=gcc --stdc=c17 \
  --extra-cflags="$CF" --extra-ldflags="$CF" \
  --disable-runtime-cpudetect --disable-stripping --disable-debug \
  --disable-programs --disable-doc --disable-autodetect --disable-network --disable-pthreads \
  --disable-avdevice --disable-avfilter --disable-iconv --enable-zlib \
  --disable-encoders --enable-encoder=flac,aac --disable-muxers --enable-muxer=mp4 \
  --disable-hwaccels --disable-protocols --disable-devices --disable-filters \
  --disable-decoders --enable-decoder=$AUD,$VID,$SUB --disable-demuxers --enable-demuxer=$DEM \
  --logfile=/work/build-ff-small/config.log
fi
make -j2
make install
ls -la /work/ff-small/lib
