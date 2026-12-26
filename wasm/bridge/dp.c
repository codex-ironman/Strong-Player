/*
 * dp.c - "direct play" bridge between FFmpeg and a web page.
 *
 * Runs inside a Web Worker as WebAssembly. It opens any container FFmpeg knows,
 * hands the ORIGINAL video packets to the browser as fragmented MP4 (nothing is
 * re-encoded, the device's own hardware decoder does the picture) and turns any
 * sound format the browser cannot play (AC3, EAC3, DTS, TrueHD, ...) into
 * lossless FLAC (or AAC) on the user's own device.
 *
 * The same file also has a small software video decoder (vd_*) for old formats
 * that no browser can decode, and a picture-subtitle decoder (sd_*).
 *
 * Links against FFmpeg (LGPL v2.1 or later).
 */
#include <emscripten.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "libavcodec/avcodec.h"
#include "libavformat/avformat.h"
#include "libavformat/avio.h"
#include "libavutil/avstring.h"
#include "libavutil/bprint.h"
#include "libavutil/channel_layout.h"
#include "libavutil/display.h"
#include "libavutil/dovi_meta.h"
#include "libavutil/imgutils.h"
#include "libavutil/intreadwrite.h"
#include "libavutil/mastering_display_metadata.h"
#include "libavutil/opt.h"
#include "libavutil/pixdesc.h"
#include "libswresample/swresample.h"
#include "libswscale/swscale.h"

int ff_nal_parse_units_buf(const uint8_t *buf_in, uint8_t **buf, int *size);
int ff_hevc_annexb2mp4_buf(const uint8_t *buf_in, uint8_t **buf_out, int *size,
                           int filter_ps, int *ps_count);

/* ------------------------------------------------------------------ JS side */

EM_ASYNC_JS(int, js_read, (uint8_t *buf, int len, double pos), {
    return await Module.dpRead(buf, len, pos);
});
EM_JS(void, js_begin, (int track, int total, double start, double end, double dts, int key, int init), {
    Module.dpBegin(track, total, start, end, dts, key, init);
});
EM_JS(void, js_data, (int track, const uint8_t *p, int len), {
    Module.dpData(track, p, len);
});
EM_JS(void, js_vpkt, (const uint8_t *p, int len, double pts, double dur, int key), {
    Module.dpVideoPacket(p, len, pts, dur, key);
});
EM_JS(void, js_sub, (int st, int kind, double start, double dur, const uint8_t *p, int len), {
    Module.dpSub(st, kind, start, dur, p, len);
});
EM_JS(void, js_rect, (int n, int x, int y, int w, int h, const uint8_t *rgba, int forced), {
    Module.dpRect(n, x, y, w, h, rgba, forced);
});
EM_JS(void, js_log, (int lvl, const char *s), {
    Module.dpLog(lvl, UTF8ToString(s));
});

#define KEEP EMSCRIPTEN_KEEPALIVE
#define VSCALE 90000
#define OFFS 10.0          /* seconds added to decode times so they never go below 0 */
#define MAXCH 8
#define IOBUF (128 * 1024)

/* ------------------------------------------------------------------- state */

typedef struct Frag {
    int track;
    int scale;
    AVPacket **pk;         /* pts, dts, duration are in 'scale' units */
    int n, cap;
    int64_t bytes;
    uint32_t seq;
    int first;             /* first piece after a (re)start: keep it short */
    AVPacket *hold;        /* newest packet, waits for the next one to learn its duration */
    double end;            /* end time (s) of everything given to the page */
    double min_len;
} Frag;

typedef struct Vid {
    int idx;
    int annexb, nalsize, codec, strip_dv, p5;
    int wait_key, lead;
    int64_t key_pts;
    int own_dts, depth;
    AVPacket *q[40];
    int qn;
    int64_t h[96];
    int hn;
    int64_t shift, last;
    int64_t dur;           /* usual frame duration, 90 kHz */
    int raw;               /* 1: give packets to the software decoder instead */
    int64_t next;
    int hdr10plus, seen;
} Vid;

typedef struct Aud {
    int idx;
    int mode;              /* 0 none, 1 copy, 2 decode */
    int need_init;
    AVCodecContext *dec, *enc;
    SwrContext *swr;
    AVChannelLayout in_l, out_l;
    int in_fmt, in_rate, out_rate, out_ch, want_ch;
    float center, surround, lfe, gain;
    int limiter;
    float *fifo[MAXCH];
    int fn, fcap;
    int64_t next;          /* sample position of fifo[0] */
    int have_next;
    float g0;              /* limiter gain at the start of the next block */
    AVFrame *fr, *ef;
    AVPacket *ep;
    int frame_samples;     /* copy mode */
    int adts;
    int errs;
    double floor;          /* playback starts here: fill silence from this point if the sound starts later */
} Aud;

static struct {
    AVFormatContext *in;
    AVIOContext *pb;
    int64_t size, pos;
    int seekable, abort_;
    int64_t t0;            /* start time, AV_TIME_BASE units */
    Vid v;
    Aud a;
    Frag vf, af;
    AVPacket *pkt;
    int eof;
    AVBPrint info;
    AVCodecContext *subdec[64];
    int loglevel;
} g = { .v.idx = -1, .a.idx = -1 };

static void log_cb(void *avcl, int level, const char *fmt, va_list vl)
{
    char line[512];
    int prefix = 1;
    if (level > av_log_get_level())
        return;
    av_log_format_line2(avcl, level, fmt, vl, line, sizeof(line), &prefix);
    size_t n = strlen(line);
    while (n && (line[n - 1] == '\n' || line[n - 1] == '\r'))
        line[--n] = 0;
    if (n)
        js_log(level, line);
}

KEEP void dp_loglevel(int l)
{
    av_log_set_level(l);
    av_log_set_callback(log_cb);
}

KEEP void *dp_malloc(int n) { return av_mallocz(n + AV_INPUT_BUFFER_PADDING_SIZE); }
KEEP void dp_free(void *p) { av_free(p); }

static char errbuf[AV_ERROR_MAX_STRING_SIZE];
KEEP const char *dp_strerror(int e)
{
    av_strerror(e, errbuf, sizeof(errbuf));
    return errbuf;
}

/* ---------------------------------------------------------------- reading */

static int io_read(void *op, uint8_t *buf, int len)
{
    if (g.size > 0 && g.pos >= g.size)
        return AVERROR_EOF;
    int n = js_read(buf, len, (double)g.pos);
    if (n == 0)
        return AVERROR_EOF;
    if (n == -2)
        return AVERROR_EXIT;
    if (n < 0)
        return AVERROR(EIO);
    g.pos += n;
    return n;
}

static int64_t io_seek(void *op, int64_t off, int whence)
{
    int64_t p;
    if (whence & AVSEEK_SIZE)
        return g.size > 0 ? g.size : AVERROR(ENOSYS);
    whence &= ~AVSEEK_FORCE;
    if (whence == SEEK_SET) p = off;
    else if (whence == SEEK_CUR) p = g.pos + off;
    else if (whence == SEEK_END && g.size > 0) p = g.size + off;
    else return AVERROR(EINVAL);
    if (p < 0)
        return AVERROR(EINVAL);
    g.pos = p;
    return p;
}

/* ------------------------------------------------------- MP4 pieces (moof) */

static void frag_free(Frag *f)
{
    for (int i = 0; i < f->n; i++)
        av_packet_free(&f->pk[i]);
    f->n = 0;
    f->bytes = 0;
    av_packet_free(&f->hold);
}

static uint8_t *w32(uint8_t *p, uint32_t v) { AV_WB32(p, v); return p + 4; }
static uint8_t *wtag(uint8_t *p, uint32_t size, const char *t)
{
    AV_WB32(p, size);
    memcpy(p + 4, t, 4);
    return p + 8;
}

static int frag_flush(Frag *f)
{
    if (!f->n)
        return 0;
    int moof = 88 + 16 * f->n;
    uint8_t *b = av_malloc(moof + 8), *p = b;
    if (!b)
        return AVERROR(ENOMEM);
    int64_t offs = (int64_t)(OFFS * f->scale);
    int64_t lo = INT64_MAX, hi = INT64_MIN;

    p = wtag(p, moof, "moof");
    p = wtag(p, 16, "mfhd");
    p = w32(p, 0);
    p = w32(p, ++f->seq);
    p = wtag(p, moof - 24, "traf");
    p = wtag(p, 16, "tfhd");
    p = w32(p, 0x020000);               /* default-base-is-moof */
    p = w32(p, 1);
    p = wtag(p, 20, "tfdt");
    p = w32(p, 0x01000000);
    int64_t base = f->pk[0]->dts + offs;
    if (base < 0)
        base = 0;
    AV_WB64(p, base);
    p += 8;
    p = wtag(p, 20 + 16 * f->n, "trun");
    p = w32(p, 0x01000F01);             /* v1: signed composition offsets */
    p = w32(p, f->n);
    p = w32(p, moof + 8);
    for (int i = 0; i < f->n; i++) {
        AVPacket *k = f->pk[i];
        p = w32(p, (uint32_t)k->duration);
        p = w32(p, k->size);
        p = w32(p, (k->flags & AV_PKT_FLAG_KEY) ? 0x02000000 : 0x01010000);
        p = w32(p, (uint32_t)(int32_t)(k->pts - k->dts));
        lo = FFMIN(lo, k->pts);
        hi = FFMAX(hi, k->pts + k->duration);
    }
    wtag(p, (uint32_t)(f->bytes + 8), "mdat");

    f->end = (double)hi / f->scale;
    js_begin(f->track, moof + 8 + (int)f->bytes, (double)lo / f->scale, f->end,
             (double)f->pk[0]->dts / f->scale,
             !!(f->pk[0]->flags & AV_PKT_FLAG_KEY), 0);
    js_data(f->track, b, moof + 8);
    for (int i = 0; i < f->n; i++) {
        js_data(f->track, f->pk[i]->data, f->pk[i]->size);
        av_packet_free(&f->pk[i]);
    }
    av_free(b);
    f->n = 0;
    f->bytes = 0;
    f->first = 0;
    return 0;
}

static int frag_push(Frag *f, AVPacket *k)
{
    if (f->n == f->cap) {
        int c = f->cap ? f->cap * 2 : 64;
        AVPacket **n = av_realloc_array(f->pk, c, sizeof(*n));
        if (!n)
            return AVERROR(ENOMEM);
        f->pk = n;
        f->cap = c;
    }
    f->pk[f->n++] = k;
    f->bytes += k->size;
    return 0;
}

/* Takes ownership of k. fixed_dur: keep k->duration (audio). */
static int frag_add(Frag *f, AVPacket *k, int fixed_dur)
{
    int ret;
    if (f->hold) {
        AVPacket *h = f->hold;
        f->hold = NULL;
        if (!fixed_dur) {
            int64_t d = k->dts - h->dts;
            if (d > 0 && d < 60LL * f->scale)
                h->duration = d;
        }
        if ((ret = frag_push(f, h)) < 0)
            return ret;
        double len = (double)(k->dts - f->pk[0]->dts) / f->scale;
        double want = f->first ? f->min_len / 4 : f->min_len;
        if (len >= want || f->bytes > 3 * 1024 * 1024 ||
            (f->track == 0 && (k->flags & AV_PKT_FLAG_KEY)))
            if ((ret = frag_flush(f)) < 0)
                return ret;
    }
    f->hold = k;
    return 0;
}

static int frag_finish(Frag *f)
{
    if (f->hold) {
        AVPacket *h = f->hold;
        f->hold = NULL;
        int ret = frag_push(f, h);
        if (ret < 0)
            return ret;
    }
    return frag_flush(f);
}

/* ---------------------------------------------------- MP4 header (init) */

typedef struct Mem { uint8_t *p; int n, cap; } Mem;

static int mem_write(void *op, const uint8_t *buf, int len)
{
    Mem *m = op;
    if (m->n + len > m->cap) {
        int c = FFMAX(m->cap * 2, m->n + len + 4096);
        uint8_t *q = av_realloc(m->p, c);
        if (!q)
            return AVERROR(ENOMEM);
        m->p = q;
        m->cap = c;
    }
    memcpy(m->p + m->n, buf, len);
    m->n += len;
    return len;
}

/* Let FFmpeg's own MP4 writer make the header, keep only ftyp + moov. */
static int write_init(const AVCodecParameters *par, int track, int scale,
                      uint32_t tag, int dv, const AVPacket *first, AVRational first_tb)
{
    AVFormatContext *o = NULL;
    AVDictionary *opt = NULL;
    AVPacket *k = NULL;
    Mem m = { 0 };
    uint8_t *buf;
    int ret = avformat_alloc_output_context2(&o, NULL, "mp4", NULL);
    if (ret < 0)
        return ret;
    AVStream *st = avformat_new_stream(o, NULL);
    if (!st) { ret = AVERROR(ENOMEM); goto end; }
    if ((ret = avcodec_parameters_copy(st->codecpar, par)) < 0)
        goto end;
    st->codecpar->codec_tag = tag;
    st->time_base = (AVRational){ 1, scale };
    if (track == 0 && g.v.p5) {
        /* Dolby Vision 5 without a Dolby Vision device: name one fixed, full range matrix,
         * so that the page can undo it exactly and make the right colours itself. */
        st->codecpar->color_primaries = AVCOL_PRI_BT709;
        st->codecpar->color_trc = AVCOL_TRC_BT709;
        st->codecpar->color_space = AVCOL_SPC_BT709;
        st->codecpar->color_range = AVCOL_RANGE_JPEG;
    }
    if (!dv)
        av_packet_side_data_remove(st->codecpar->coded_side_data,
                                   &st->codecpar->nb_coded_side_data, AV_PKT_DATA_DOVI_CONF);
    buf = av_malloc(32768);
    o->pb = avio_alloc_context(buf, 32768, 1, &m, NULL, mem_write, NULL);
    o->flags |= AVFMT_FLAG_CUSTOM_IO | AVFMT_FLAG_BITEXACT;
    o->avoid_negative_ts = AVFMT_AVOID_NEG_TS_DISABLED;
    o->strict_std_compliance = FF_COMPLIANCE_EXPERIMENTAL;
    av_dict_set(&opt, "movflags", first ? "empty_moov+delay_moov+default_base_moof+frag_custom"
                                        : "empty_moov+default_base_moof+frag_custom", 0);
    av_dict_set(&opt, "use_editlist", "0", 0);
    if ((ret = avformat_write_header(o, &opt)) < 0)
        goto end;
    if (first) {
        k = av_packet_clone(first);
        if (!k) { ret = AVERROR(ENOMEM); goto end; }
        k->stream_index = 0;
        k->pts = k->dts = 0;
        k->duration = av_rescale_q(first->duration, first_tb, st->time_base);
        if ((ret = av_write_frame(o, k)) < 0)
            goto end;
        av_write_frame(o, NULL);
        av_write_frame(o, NULL);
    }
    avio_flush(o->pb);

    /* keep boxes up to the first moof / mdat */
    int off = 0, have_moov = 0;
    while (off + 8 <= m.n) {
        uint32_t s = AV_RB32(m.p + off);
        if (!memcmp(m.p + off + 4, "moof", 4) || !memcmp(m.p + off + 4, "mdat", 4) ||
            !memcmp(m.p + off + 4, "sidx", 4) || s < 8)
            break;
        if (!memcmp(m.p + off + 4, "moov", 4))
            have_moov = 1;
        off += s;
    }
    if (!have_moov || off > m.n) {
        ret = AVERROR_INVALIDDATA;
        goto end;
    }
    js_begin(track, off, 0, 0, 0, 1, 1);
    js_data(track, m.p, off);
    ret = 0;
end:
    av_dict_free(&opt);
    av_packet_free(&k);
    if (o) {
        if (o->pb) {
            av_freep(&o->pb->buffer);
            avio_context_free(&o->pb);
        }
        /* the trailer is never written, free the muxer's private data */
        if (o->oformat && ret >= 0) {
            Mem junk = { 0 };
            uint8_t *b2 = av_malloc(4096);
            o->pb = avio_alloc_context(b2, 4096, 1, &junk, NULL, mem_write, NULL);
            av_write_trailer(o);
            av_freep(&o->pb->buffer);
            avio_context_free(&o->pb);
            av_free(junk.p);
        }
        avformat_free_context(o);
    }
    av_free(m.p);
    return ret;
}

/* ------------------------------------------------------------------- video */

static int aud_quiet_to(double t);

static void vid_reset(void)
{
    for (int i = 0; i < g.v.qn; i++)
        av_packet_free(&g.v.q[i]);
    g.v.qn = g.v.hn = 0;
    g.v.wait_key = 1;
    g.v.lead = 0;
    g.v.last = INT64_MIN;
    g.v.next = AV_NOPTS_VALUE;
    frag_free(&g.vf);
    g.vf.first = 1;
    g.vf.end = -1;
}

/* Remove the Dolby Vision extra NAL units (62 = metadata, 63 = second layer) for
 * players that show the normal HDR10 picture. */
static int strip_dv_nals(AVPacket *k, int ls)
{
    uint8_t *d = k->data, *e = d + k->size;
    int drop = 0;
    for (uint8_t *p = d; p + ls < e;) {
        uint32_t n = 0;
        for (int i = 0; i < ls; i++)
            n = n << 8 | p[i];
        if (n > (uint32_t)(e - p - ls))
            return 0;
        int t = (p[ls] >> 1) & 0x3f;
        if (t == 62 || t == 63)
            drop = 1;
        p += ls + n;
    }
    if (!drop)
        return 0;
    int ret = av_packet_make_writable(k);
    if (ret < 0)
        return ret;
    d = k->data;
    e = d + k->size;
    uint8_t *w = d;
    for (uint8_t *p = d; p + ls < e;) {
        uint32_t n = 0;
        for (int i = 0; i < ls; i++)
            n = n << 8 | p[i];
        int t = (p[ls] >> 1) & 0x3f;
        if (t != 62 && t != 63) {
            memmove(w, p, ls + n);
            w += ls + n;
        }
        p += ls + n;
    }
    av_shrink_packet(k, (int)(w - d));
    return 0;
}

static int vid_emit(AVPacket *k, int64_t dts)
{
    if (g.v.last != INT64_MIN && dts <= g.v.last)
        dts = g.v.last + 1;
    g.v.last = dts;
    k->dts = dts;
    if (k->duration <= 0)
        k->duration = g.v.dur;
    return frag_add(&g.vf, k, 0);
}

/* Decode times run a few frames ahead of the display times, so the first ones are a little
 * below zero. The page adds an offset where a browser cannot take that (Safari). */
static int vid_pop(void)
{
    AVPacket *k = g.v.q[0];
    int64_t s = g.v.h[0];
    memmove(g.v.q, g.v.q + 1, (g.v.qn - 1) * sizeof(*g.v.q));
    g.v.qn--;
    memmove(g.v.h, g.v.h + 1, (g.v.hn - 1) * sizeof(*g.v.h));
    g.v.hn--;
    return vid_emit(k, s - g.v.shift);
}

static int vid_packet(AVPacket *p)
{
    AVStream *st = g.in->streams[g.v.idx];
    AVRational out = { 1, VSCALE };
    int64_t off = av_rescale_q(g.t0, AV_TIME_BASE_Q, out);
    int key = !!(p->flags & AV_PKT_FLAG_KEY);
    int64_t pts = p->pts, dts = p->dts;
    int ret;

    if (!p->size)
        return 0;
    if (pts == AV_NOPTS_VALUE)
        pts = dts;
    if (pts == AV_NOPTS_VALUE) {
        if (g.v.next == AV_NOPTS_VALUE)
            return 0;
        pts = g.v.next;
    } else
        pts = av_rescale_q(pts, st->time_base, out) - off;
    dts = dts == AV_NOPTS_VALUE ? AV_NOPTS_VALUE : av_rescale_q(dts, st->time_base, out) - off;
    int64_t dur = p->duration > 0 ? av_rescale_q(p->duration, st->time_base, out) : g.v.dur;
    g.v.next = pts + dur;

    if (g.v.wait_key) {
        if (!key)
            return 0;
        g.v.wait_key = 0;
        g.v.lead = 1;
        g.v.key_pts = pts;
    } else if (g.v.lead) {
        if (key)
            g.v.lead = 0;
        else if (pts < g.v.key_pts)
            return 0;          /* leading picture of an open GOP, not decodable here */
    }
    if (!g.v.seen) {
        static const uint8_t t35[] = { 0xB5, 0x00, 0x3C, 0x00, 0x01, 0x04 };
        g.v.seen = 1;
        for (int i = 0; i + 6 < FFMIN(p->size, 65536); i++)
            if (p->data[i] == 0xB5 && !memcmp(p->data + i, t35, 6)) {
                g.v.hdr10plus = 1;
                break;
            }
    }

    if (g.v.raw) {
        js_vpkt(p->data, p->size, (double)pts / VSCALE, (double)dur / VSCALE, key);
        g.vf.end = FFMAX(g.vf.end, (double)(pts + dur) / VSCALE);
        return g.a.idx == -2 && g.a.mode ? aud_quiet_to(g.vf.end) : 0;
    }

    AVPacket *k = av_packet_alloc();
    if (!k)
        return AVERROR(ENOMEM);
    if (g.v.annexb) {
        uint8_t *buf = NULL;
        int size = p->size;
        if (g.v.codec == AV_CODEC_ID_HEVC)
            ret = ff_hevc_annexb2mp4_buf(p->data, &buf, &size, 0, NULL);
        else
            ret = ff_nal_parse_units_buf(p->data, &buf, &size);
        if (ret < 0 || !size) {
            av_free(buf);
            av_packet_free(&k);
            return ret < 0 ? ret : 0;
        }
        /* give it padding + a reference */
        ret = av_new_packet(k, size);
        if (ret >= 0)
            memcpy(k->data, buf, size);
        av_free(buf);
        if (ret < 0) {
            av_packet_free(&k);
            return ret;
        }
    } else {
        if ((ret = av_packet_ref(k, p)) < 0) {
            av_packet_free(&k);
            return ret;
        }
        if (g.v.codec == AV_CODEC_ID_AV1 && k->size > 2 && ((k->data[0] >> 3) & 15) == 2) {
            k->data += 2;      /* temporal delimiter is not allowed in MP4 */
            k->size -= 2;
        }
    }
    if (g.v.strip_dv && g.v.nalsize)
        strip_dv_nals(k, g.v.nalsize);
    k->pts = pts;
    k->duration = dur;
    k->flags = key ? AV_PKT_FLAG_KEY : 0;

    if (!g.v.own_dts && dts != AV_NOPTS_VALUE)
        return vid_emit(k, dts);
    if (!g.v.own_dts)
        return vid_emit(k, g.v.last == INT64_MIN ? pts : g.v.last + dur);

    int i = g.v.hn++;
    while (i > 0 && g.v.h[i - 1] > pts) {
        g.v.h[i] = g.v.h[i - 1];
        i--;
    }
    g.v.h[i] = pts;
    g.v.q[g.v.qn++] = k;
    return g.v.qn > g.v.depth ? vid_pop() : 0;
}

/* Choose the video stream and send the MP4 header to the page.
 * dv: 1 = write the stream as Dolby Vision (dvh1), 0 = as normal HEVC. */
KEEP int dp_video(int idx, int dv, int raw)
{
    vid_reset();
    if (g.v.idx >= 0)
        g.in->streams[g.v.idx]->discard = AVDISCARD_ALL;
    g.v.idx = -1;
    if (idx < 0)
        return 0;
    AVStream *st = g.in->streams[idx];
    AVCodecParameters *par = st->codecpar;
    g.v.idx = idx;
    g.v.raw = raw;
    g.v.codec = par->codec_id;
    g.v.seen = 0;
    g.v.annexb = g.v.nalsize = 0;
    st->discard = AVDISCARD_DEFAULT;

    if (par->codec_id == AV_CODEC_ID_H264 || par->codec_id == AV_CODEC_ID_HEVC ||
        par->codec_id == AV_CODEC_ID_VVC) {
        g.v.annexb = par->extradata_size < 7 || par->extradata[0] != 1;
        if (par->codec_id == AV_CODEC_ID_VVC && par->extradata_size > 4 && AV_RB24(par->extradata) && AV_RB32(par->extradata) != 1)
            g.v.annexb = 0;
        if (!g.v.annexb && par->codec_id == AV_CODEC_ID_HEVC && par->extradata_size > 22)
            g.v.nalsize = (par->extradata[21] & 3) + 1;
        else if (g.v.annexb)
            g.v.nalsize = 4;
    }
    const AVPacketSideData *sd = av_packet_side_data_get(par->coded_side_data,
                                    par->nb_coded_side_data, AV_PKT_DATA_DOVI_CONF);
    g.v.strip_dv = par->codec_id == AV_CODEC_ID_HEVC && sd && !dv;
    g.v.p5 = g.v.strip_dv && ((const AVDOVIDecoderConfigurationRecord *)sd->data)->dv_profile == 5;

    AVRational fr = st->avg_frame_rate.num ? st->avg_frame_rate : st->r_frame_rate;
    g.v.dur = fr.num && fr.den ? av_rescale(VSCALE, fr.den, fr.num) : VSCALE / 25;
    if (g.v.dur <= 0 || g.v.dur > VSCALE)
        g.v.dur = VSCALE / 25;

    int reorder = par->codec_id == AV_CODEC_ID_H264 || par->codec_id == AV_CODEC_ID_HEVC ||
                  par->codec_id == AV_CODEC_ID_VVC || par->codec_id == AV_CODEC_ID_MPEG4 ||
                  par->codec_id == AV_CODEC_ID_MPEG2VIDEO;
    g.v.own_dts = reorder;
    g.v.depth = av_clip(par->video_delay, 4, 16);
    g.v.shift = (g.v.depth + 1) * g.v.dur;

    g.vf.track = 0;
    g.vf.scale = VSCALE;
    g.vf.min_len = 1.0;
    if (raw)
        return 0;
    uint32_t tag = 0;
    if (par->codec_id == AV_CODEC_ID_HEVC)
        tag = dv ? MKTAG('d', 'v', 'h', '1') : MKTAG('h', 'v', 'c', '1');
    return write_init(par, 0, VSCALE, tag, dv, NULL, (AVRational){ 1, 1 });
}

/* ------------------------------------------------------------------- audio */

static void fx_reset(void);

static void aud_reset(void)
{
    Aud *a = &g.a;
    a->fn = 0;
    a->have_next = 0;
    a->g0 = 1;
    if (a->dec)
        avcodec_flush_buffers(a->dec);
    if (a->swr)
        swr_free(&a->swr);
    frag_free(&g.af);
    g.af.first = 1;
    g.af.end = -1;
    fx_reset();
}

/* Media time where playback will start after the next jump. */
KEEP void dp_floor(double t) { g.a.floor = t; }

static void aud_close(void)
{
    Aud *a = &g.a;
    avcodec_free_context(&a->dec);
    avcodec_free_context(&a->enc);
    swr_free(&a->swr);
    for (int i = 0; i < MAXCH; i++)
        av_freep(&a->fifo[i]);
    a->fcap = a->fn = 0;
    av_frame_free(&a->fr);
    av_frame_free(&a->ef);
    av_packet_free(&a->ep);
    av_channel_layout_uninit(&a->in_l);
    av_channel_layout_uninit(&a->out_l);
    frag_free(&g.af);
    a->idx = -1;
    a->mode = 0;
}

static int fifo_room(Aud *a, int more)
{
    if (a->fn + more <= a->fcap)
        return 0;
    int c = FFMAX(a->fcap * 2, a->fn + more + 8192);
    for (int i = 0; i < a->out_ch; i++) {
        float *n = av_realloc_array(a->fifo[i], c, sizeof(float));
        if (!n)
            return AVERROR(ENOMEM);
        a->fifo[i] = n;
    }
    a->fcap = c;
    return 0;
}

static float block_gain(Aud *a, int from, int n)
{
    float pk = 0;
    for (int c = 0; c < a->out_ch; c++) {
        const float *s = a->fifo[c] + from;
        for (int i = 0; i < n; i++) {
            float v = fabsf(s[i]);
            if (v > pk)
                pk = v;
        }
    }
    pk *= a->gain;
    return pk > 0.97f ? 0.97f / pk : 1.0f;
}

/* Encode everything that is ready. final: also the tail. */
static int aud_encode(int final)
{
    Aud *a = &g.a;
    int fs = a->enc->frame_size, ret;
    const int B = 256;

    for (;;) {
        /* the limiter looks one block ahead */
        int need = fs + B;
        const int n = fs;
        if (a->fn < need) {
            if (!final || !a->fn)
                break;
            if (a->fn < fs) {      /* fill the last piece with silence: encoders want full frames */
                if ((ret = fifo_room(a, fs - a->fn)) < 0)
                    return ret;
                for (int c = 0; c < a->out_ch; c++)
                    memset(a->fifo[c] + a->fn, 0, (fs - a->fn) * sizeof(float));
                a->fn = fs;
            }
        }
        AVFrame *f = a->ef;
        f->nb_samples = n;
        f->format = a->enc->sample_fmt;
        f->sample_rate = a->out_rate;
        av_channel_layout_copy(&f->ch_layout, &a->out_l);
        if ((ret = av_frame_get_buffer(f, 0)) < 0)
            return ret;
        int planar = a->enc->sample_fmt == AV_SAMPLE_FMT_FLTP;
        int nc = a->out_ch;
        for (int off = 0; off < n; off += B) {
            int m = FFMIN(B, n - off);
            float g0 = a->g0, g1 = 1;
            if (a->limiter) {
                g1 = block_gain(a, off, m);
                int nx = FFMIN(B, a->fn - off - m);
                if (nx > 0)
                    g1 = FFMIN(g1, block_gain(a, off + m, nx));
                float rel = g0 * 1.02f;       /* slow release, about 0.3 s for 6 dB */
                g1 = FFMIN(g1, rel);
                g1 = FFMIN(g1, 1.0f);
                g0 = FFMIN(g0, 1.0f);
            } else
                g0 = 1;
            float step = (g1 - g0) / m;
            for (int c = 0; c < nc; c++) {
                const float *s = a->fifo[c] + off;
                float gg = g0;
                if (planar) {
                    float *d = (float *)f->data[c] + off;
                    for (int i = 0; i < m; i++, gg += step)
                        d[i] = s[i] * a->gain * gg;
                } else {
                    int16_t *d = (int16_t *)f->data[0] + off * nc + c;
                    for (int i = 0; i < m; i++, gg += step, d += nc) {
                        float v = s[i] * a->gain * gg * 32767.0f;
                        *d = v > 32767 ? 32767 : v < -32768 ? -32768 : (int16_t)lrintf(v);
                    }
                }
            }
            a->g0 = g1;
        }
        f->pts = a->next;
        a->next += n;
        a->fn -= n;
        for (int c = 0; c < nc; c++)
            memmove(a->fifo[c], a->fifo[c] + n, a->fn * sizeof(float));
        ret = avcodec_send_frame(a->enc, f);
        av_frame_unref(f);
        if (ret < 0)
            return ret;
        while ((ret = avcodec_receive_packet(a->enc, a->ep)) >= 0) {
            AVPacket *k = av_packet_alloc();
            if (!k)
                return AVERROR(ENOMEM);
            av_packet_move_ref(k, a->ep);
            k->dts = k->pts;
            if (k->duration <= 0)
                k->duration = fs;
            k->flags = AV_PKT_FLAG_KEY;
            if ((ret = frag_add(&g.af, k, 1)) < 0)
                return ret;
        }
        if (ret != AVERROR(EAGAIN) && ret != AVERROR_EOF)
            return ret;
    }
    return 0;
}

static int aud_swr(const AVFrame *f)
{
    Aud *a = &g.a;
    AVChannelLayout in = { 0 };
    int ret;
    if (f->ch_layout.order == AV_CHANNEL_ORDER_UNSPEC || !f->ch_layout.nb_channels)
        av_channel_layout_default(&in, f->ch_layout.nb_channels ? f->ch_layout.nb_channels : 2);
    else
        av_channel_layout_copy(&in, &f->ch_layout);
    if (a->swr && a->in_fmt == f->format && a->in_rate == f->sample_rate &&
        !av_channel_layout_compare(&a->in_l, &in)) {
        av_channel_layout_uninit(&in);
        return 0;
    }
    swr_free(&a->swr);
    ret = swr_alloc_set_opts2(&a->swr, &a->out_l, AV_SAMPLE_FMT_FLTP, a->out_rate,
                              &in, f->format, f->sample_rate, 0, NULL);
    if (ret < 0)
        return ret;
    av_opt_set_double(a->swr, "center_mix_level", a->center, 0);
    av_opt_set_double(a->swr, "surround_mix_level", a->surround, 0);
    av_opt_set_double(a->swr, "lfe_mix_level", a->lfe, 0);
    av_opt_set_double(a->swr, "rematrix_maxval", 1000.0, 0);
    if ((ret = swr_init(a->swr)) < 0)
        return ret;
    a->in_fmt = f->format;
    a->in_rate = f->sample_rate;
    av_channel_layout_uninit(&a->in_l);
    a->in_l = in;
    return 0;
}

static int aud_silence(int64_t n)
{
    Aud *a = &g.a;
    while (n > 0) {
        int m = (int)FFMIN(n, a->out_rate), ret;
        if ((ret = fifo_room(a, m)) < 0)
            return ret;
        for (int c = 0; c < a->out_ch; c++)
            memset(a->fifo[c] + a->fn, 0, m * sizeof(float));
        a->fn += m;
        n -= m;
        if ((ret = aud_encode(0)) < 0)
            return ret;
    }
    return 0;
}

/* No sound in the file, but the page needs a clock: make silence up to time t. */
static int aud_quiet_to(double t)
{
    Aud *a = &g.a;
    if (!a->have_next) {
        a->next = llrint(a->floor * a->out_rate);
        a->have_next = 1;
    }
    return aud_silence(llrint(t * a->out_rate) - a->next - a->fn);
}

/* ------------------------------------------------------------ sound effects
 * Bass, treble, voice, stereo width and volume leveler, done while decoding.
 * Used where the browser's own Web Audio cannot reach the sound (Safari). */

typedef struct Bq { float b0, b1, b2, a1, a2, z[MAXCH][2]; int on; } Bq;
static struct {
    float bass, treble, voice, mud, width, level;   /* dB, dB, dB, dB, 0..1, 0..1 */
    Bq f[4];
    float env, gdb, sz;
    int on;
} fx;

static void bq_set(Bq *q, int type, float hz, float qf, float db)
{
    double A = pow(10, db / 40.0), w = 2 * M_PI * hz / g.a.out_rate, c = cos(w), sn = sin(w), a0;
    double b0, b1, b2, a1, a2;
    q->on = fabsf(db) > 0.05f;
    if (type == 1) {                    /* bell */
        double al = sn / (2 * qf);
        b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A;
        a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A;
    } else {                            /* 0 low shelf, 2 high shelf */
        double k = 2 * sqrt(A) * sn / 2 * M_SQRT2, m = type ? -1 : 1;
        b0 = A * ((A + 1) - m * (A - 1) * c + k);
        b1 = m * 2 * A * ((A - 1) - m * (A + 1) * c);
        b2 = A * ((A + 1) - m * (A - 1) * c - k);
        a0 = (A + 1) + m * (A - 1) * c + k;
        a1 = -m * 2 * ((A - 1) + m * (A + 1) * c);
        a2 = (A + 1) + m * (A - 1) * c - k;
    }
    q->b0 = b0 / a0; q->b1 = b1 / a0; q->b2 = b2 / a0; q->a1 = a1 / a0; q->a2 = a2 / a0;
}

static void fx_reset(void)
{
    for (int i = 0; i < 4; i++)
        memset(fx.f[i].z, 0, sizeof(fx.f[i].z));
    fx.env = 0;
    fx.gdb = 0;
    fx.sz = 0;
}

static void fx_setup(void)
{
    bq_set(&fx.f[0], 0, 110, 0.7f, fx.bass);
    bq_set(&fx.f[1], 1, 300, 0.9f, fx.mud);
    bq_set(&fx.f[2], 1, 2700, 0.8f, fx.voice);
    bq_set(&fx.f[3], 2, 7000, 0.7f, fx.treble);
    fx.on = fx.f[0].on || fx.f[1].on || fx.f[2].on || fx.f[3].on || fx.width > 0.01f || fx.level > 0.01f;
    fx_reset();
}

static void fx_run(Aud *a, int from, int n)
{
    if (!fx.on || n <= 0)
        return;
    for (int k = 0; k < 4; k++) {
        Bq *q = &fx.f[k];
        if (!q->on)
            continue;
        for (int c = 0; c < a->out_ch; c++) {
            if (a->out_ch >= 6 && c == 3)
                continue;               /* the bass speaker stays as it is */
            float *s = a->fifo[c] + from, z1 = q->z[c][0], z2 = q->z[c][1];
            for (int i = 0; i < n; i++) {
                float x = s[i], y = q->b0 * x + z1;
                z1 = q->b1 * x - q->a1 * y + z2 + 1e-20f;
                z2 = q->b2 * x - q->a2 * y;
                s[i] = y;
            }
            q->z[c][0] = z1;
            q->z[c][1] = z2;
        }
    }
    if (fx.width > 0.01f && a->out_ch == 2) {
        float *l = a->fifo[0] + from, *r = a->fifo[1] + from, z = fx.sz, w = fx.width * 1.1f;
        for (int i = 0; i < n; i++) {
            float d = (l[i] - r[i]) * 0.5f;
            z += (d - z) * 0.03f;       /* leave the deep tones in the middle */
            float e = (d - z) * w;
            l[i] += e;
            r[i] -= e;
        }
        fx.sz = z;
    }
    if (fx.level > 0.01f) {
        int front = a->out_ch >= 6 ? 3 : a->out_ch;
        for (int off = 0; off < n; off += 256) {
            int m = FFMIN(256, n - off);
            float e = 0;
            for (int c = 0; c < front; c++) {
                const float *s = a->fifo[c] + from + off;
                for (int i = 0; i < m; i++)
                    e += s[i] * s[i];
            }
            e /= m * front;
            fx.env += (e - fx.env) * (e > fx.env ? 0.22f : 0.012f);
            float db = 10 * log10f(fx.env + 1e-10f);
            float want = db < -55 ? fx.gdb * 0.995f : av_clipf(-21 - db, -10, 12) * fx.level;
            float old = fx.gdb;
            fx.gdb += (want - fx.gdb) * (want < fx.gdb ? 0.15f : 0.01f);
            float g0 = powf(10, old / 20), g1 = powf(10, fx.gdb / 20), st = (g1 - g0) / m;
            for (int c = 0; c < a->out_ch; c++) {
                float *s = a->fifo[c] + from + off, gg = g0;
                for (int i = 0; i < m; i++, gg += st)
                    s[i] *= gg;
            }
        }
    }
}

/* Used from the next dp_audio() on. */
KEEP void dp_fx(float bass, float treble, float voice, float mud, float width, float level)
{
    fx.bass = bass; fx.treble = treble; fx.voice = voice; fx.mud = mud;
    fx.width = width; fx.level = level;
}

static int aud_frame(AVFrame *f)
{
    Aud *a = &g.a;
    AVStream *st = g.in->streams[a->idx];
    int ret, skip = 0;
    int64_t ts = f->best_effort_timestamp != AV_NOPTS_VALUE ? f->best_effort_timestamp : f->pts;

    if (f->nb_samples <= 0 || f->sample_rate <= 0)
        return 0;
    if ((ret = aud_swr(f)) < 0)
        return ret;
    int64_t head = a->next + a->fn;
    if (ts != AV_NOPTS_VALUE) {
        int64_t pos = av_rescale_q(ts, st->time_base, (AVRational){ 1, a->out_rate }) -
                      av_rescale(g.t0, a->out_rate, AV_TIME_BASE);
        if (!a->have_next) {
            int64_t fp = llrint(a->floor * a->out_rate);
            a->next = pos;
            a->have_next = 1;
            if (a->floor >= 0 && pos > fp && pos - fp < a->out_rate * 7200LL) {
                a->next = fp;
                if ((ret = aud_silence(pos - fp)) < 0)
                    return ret;
            }
        } else {
            int64_t d = pos - head;
            if (d > a->out_rate / 20) {
                if (d > a->out_rate * 7200LL) {
                    if ((ret = aud_encode(1)) < 0)
                        return ret;
                    a->next = pos;
                } else if ((ret = aud_silence(d)) < 0)
                    return ret;
            } else if (d < -a->out_rate / 20)
                skip = (int)FFMIN(-d, INT_MAX / 2);
        }
    } else if (!a->have_next)
        return 0;

    int max = swr_get_out_samples(a->swr, f->nb_samples);
    if ((ret = fifo_room(a, max + 32)) < 0)
        return ret;
    uint8_t *out[MAXCH] = { 0 };
    for (int c = 0; c < a->out_ch; c++)
        out[c] = (uint8_t *)(a->fifo[c] + a->fn);
    int n = swr_convert(a->swr, out, max, (const uint8_t **)f->extended_data, f->nb_samples);
    if (n < 0)
        return n;
    if (skip > 0) {
        skip = FFMIN(skip, n);
        for (int c = 0; c < a->out_ch; c++)
            memmove(a->fifo[c] + a->fn, a->fifo[c] + a->fn + skip, (n - skip) * sizeof(float));
        n -= skip;
    }
    fx_run(a, a->fn, n);
    a->fn += n;
    return aud_encode(0);
}

static int aud_init_copy(AVPacket *p)
{
    Aud *a = &g.a;
    AVStream *st = g.in->streams[a->idx];
    AVCodecParameters *par = avcodec_parameters_alloc();
    int ret;
    if (!par)
        return AVERROR(ENOMEM);
    avcodec_parameters_copy(par, st->codecpar);
    a->adts = 0;
    if (par->codec_id == AV_CODEC_ID_AAC && p->size > 7 &&
        AV_RB16(p->data) >> 4 == 0xfff) {
        static const int rates[] = { 96000, 88200, 64000, 48000, 44100, 32000, 24000,
                                     22050, 16000, 12000, 11025, 8000, 7350, 0, 0, 0 };
        int aot = (p->data[2] >> 6) + 1, sfi = (p->data[2] >> 2) & 15;
        int ch = (p->data[2] & 1) << 2 | p->data[3] >> 6;
        a->adts = 1;
        if (!par->extradata_size) {
            av_freep(&par->extradata);
            par->extradata = av_mallocz(2 + AV_INPUT_BUFFER_PADDING_SIZE);
            par->extradata_size = 2;
            AV_WB16(par->extradata, aot << 11 | sfi << 7 | ch << 3);
            if (rates[sfi] && par->sample_rate != rates[sfi] && par->sample_rate != 2 * rates[sfi])
                par->sample_rate = rates[sfi];
        }
    }
    a->out_rate = par->sample_rate;
    a->frame_samples = av_get_audio_frame_duration2(par, p->size);
    if (a->frame_samples <= 0 && p->duration > 0)
        a->frame_samples = (int)av_rescale_q(p->duration, st->time_base, (AVRational){ 1, a->out_rate });
    if (a->frame_samples <= 0)
        a->frame_samples = 1024;
    g.af.scale = a->out_rate;
    int delay = par->codec_id == AV_CODEC_ID_AC3 || par->codec_id == AV_CODEC_ID_EAC3;
    AVPacket *q = delay ? av_packet_clone(p) : NULL;
    if (q)
        q->duration = av_rescale_q(a->frame_samples, (AVRational){ 1, a->out_rate }, st->time_base);
    ret = write_init(par, 1, a->out_rate, 0, 0, q, st->time_base);
    av_packet_free(&q);
    avcodec_parameters_free(&par);
    return ret;
}

static int aud_packet(AVPacket *p)
{
    Aud *a = &g.a;
    AVStream *st = g.in->streams[a->idx];
    int ret;
    if (!p->size)
        return 0;
    if (a->mode == 1) {
        if (a->need_init) {
            if ((ret = aud_init_copy(p)) < 0)
                return ret;
            a->need_init = 0;
        }
        AVPacket *k = av_packet_clone(p);
        if (!k)
            return AVERROR(ENOMEM);
        if (a->adts && k->size > 7 && AV_RB16(k->data) >> 4 == 0xfff) {
            int h = (k->data[1] & 1) ? 7 : 9;
            k->data += h;
            k->size -= h;
        }
        int dur = av_get_audio_frame_duration2(st->codecpar, k->size);
        if (dur <= 0 || st->codecpar->codec_id == AV_CODEC_ID_AAC)
            dur = a->frame_samples;
        int64_t ts = p->pts != AV_NOPTS_VALUE ? p->pts : p->dts;
        if (ts != AV_NOPTS_VALUE) {
            int64_t pos = av_rescale_q(ts, st->time_base, (AVRational){ 1, a->out_rate }) -
                          av_rescale(g.t0, a->out_rate, AV_TIME_BASE);
            if (!a->have_next || FFABS(pos - a->next) > a->out_rate / 16) {
                if (a->have_next && pos < a->next) {   /* overlap: skip this packet */
                    av_packet_free(&k);
                    return 0;
                }
                a->next = pos;
                a->have_next = 1;
            }
        } else if (!a->have_next) {
            av_packet_free(&k);
            return 0;
        }
        k->pts = k->dts = a->next;
        k->duration = dur;
        k->flags = AV_PKT_FLAG_KEY;
        a->next += dur;
        return frag_add(&g.af, k, 1);
    }

    ret = avcodec_send_packet(a->dec, p);
    if (ret < 0 && ret != AVERROR(EAGAIN)) {
        a->errs++;             /* a broken packet is not the end of the film */
        return 0;
    }
    for (;;) {
        ret = avcodec_receive_frame(a->dec, a->fr);
        if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF)
            return 0;
        if (ret < 0) {
            a->errs++;
            return 0;
        }
        ret = aud_frame(a->fr);
        av_frame_unref(a->fr);
        if (ret < 0)
            return ret;
    }
}

/* mode: 0 off, 1 copy, 2 decode to FLAC, 3 decode to AAC. */
KEEP int dp_audio(int idx, int mode, int channels, float center, float surround,
                  float lfe, float gain, int night)
{
    Aud *a = &g.a;
    int ret;
    if (a->idx >= 0)
        g.in->streams[a->idx]->discard = AVDISCARD_ALL;
    aud_close();
    g.af.track = 1;
    g.af.min_len = 0.6;
    if ((idx < 0 && idx != -2) || !mode)
        return 0;
    AVStream *st = idx >= 0 ? g.in->streams[idx] : NULL;
    AVCodecParameters *par = st ? st->codecpar : NULL;
    if (st)
        st->discard = AVDISCARD_DEFAULT;
    a->idx = idx;
    a->mode = mode == 1 && st ? 1 : 2;
    a->need_init = a->mode == 1;
    a->errs = 0;
    aud_reset();
    if (a->mode == 1)
        return 0;
    if (!st)
        goto encoder;

    const AVCodec *d = avcodec_find_decoder(par->codec_id);
    if (!d)
        return AVERROR_DECODER_NOT_FOUND;
    a->dec = avcodec_alloc_context3(d);
    if (!a->dec)
        return AVERROR(ENOMEM);
    if ((ret = avcodec_parameters_to_context(a->dec, par)) < 0)
        return ret;
    a->dec->pkt_timebase = st->time_base;
    AVDictionary *o = NULL;
    if (par->codec_id == AV_CODEC_ID_AC3 || par->codec_id == AV_CODEC_ID_EAC3)
        av_dict_set(&o, "drc_scale", night ? "1" : "0", 0);
    ret = avcodec_open2(a->dec, d, &o);
    av_dict_free(&o);
    if (ret < 0)
        return ret;

encoder:;
    int src_ch = par && par->ch_layout.nb_channels > 0 ? par->ch_layout.nb_channels : 2;
    int out_ch = channels >= 6 ? (src_ch >= 8 && channels >= 8 ? 8 : src_ch >= 6 ? 6 : FFMIN(src_ch, 2))
                               : FFMIN(src_ch, 2);
    if (out_ch < 1)
        out_ch = 2;
    if (out_ch == 6)
        av_channel_layout_from_mask(&a->out_l, AV_CH_LAYOUT_5POINT1_BACK);
    else
        av_channel_layout_default(&a->out_l, out_ch);
    a->out_ch = a->out_l.nb_channels;
    a->center = center;
    a->surround = surround;
    a->lfe = lfe;
    a->gain = gain > 0 ? gain : 1;
    a->limiter = 1;
    a->g0 = 1;
    int r = par ? par->sample_rate : 48000;
    a->out_rate = r == 44100 || r == 48000 ? r : r == 88200 || r == 176400 || r == 22050 || r == 11025 ? 44100 : 48000;

    fx_setup();

    const AVCodec *e = avcodec_find_encoder(mode == 3 ? AV_CODEC_ID_AAC : AV_CODEC_ID_FLAC);
    if (!e)
        return AVERROR_ENCODER_NOT_FOUND;
    a->enc = avcodec_alloc_context3(e);
    if (!a->enc)
        return AVERROR(ENOMEM);
    a->enc->sample_rate = a->out_rate;
    av_channel_layout_copy(&a->enc->ch_layout, &a->out_l);
    a->enc->time_base = (AVRational){ 1, a->out_rate };
    a->enc->flags |= AV_CODEC_FLAG_GLOBAL_HEADER | AV_CODEC_FLAG_BITEXACT;
    if (mode == 3) {
        a->enc->sample_fmt = AV_SAMPLE_FMT_FLTP;
        a->enc->bit_rate = 128000 * FFMAX(2, a->out_ch);
        av_opt_set(a->enc->priv_data, "aac_coder", "fast", 0);
    } else {
        a->enc->sample_fmt = AV_SAMPLE_FMT_S16;
        a->enc->compression_level = 1;
    }
    if ((ret = avcodec_open2(a->enc, e, NULL)) < 0)
        return ret;
    a->fr = av_frame_alloc();
    a->ef = av_frame_alloc();
    a->ep = av_packet_alloc();
    if (!a->fr || !a->ef || !a->ep)
        return AVERROR(ENOMEM);
    g.af.scale = a->out_rate;

    AVCodecParameters *op = avcodec_parameters_alloc();
    if (!op)
        return AVERROR(ENOMEM);
    avcodec_parameters_from_context(op, a->enc);
    ret = write_init(op, 1, a->out_rate, 0, 0, NULL, (AVRational){ 1, 1 });
    avcodec_parameters_free(&op);
    return ret;
}

/* --------------------------------------------------------------- subtitles */

static int is_text_sub(enum AVCodecID id)
{
    const AVCodecDescriptor *d = avcodec_descriptor_get(id);
    return d && (d->props & AV_CODEC_PROP_TEXT_SUB);
}

static int sub_packet(AVPacket *p)
{
    int i = p->stream_index;
    AVStream *st = g.in->streams[i];
    AVCodecParameters *par = st->codecpar;
    double tb = av_q2d(st->time_base), t0 = (double)g.t0 / AV_TIME_BASE;
    int64_t ts = p->pts != AV_NOPTS_VALUE ? p->pts : p->dts;
    if (ts == AV_NOPTS_VALUE || !p->size)
        return 0;
    double start = ts * tb - t0, dur = p->duration > 0 ? p->duration * tb : 0;

    if (par->codec_id == AV_CODEC_ID_ASS || par->codec_id == AV_CODEC_ID_SSA) {
        js_sub(i, 1, start, dur, p->data, p->size);
        return 0;
    }
    if (!is_text_sub(par->codec_id)) {
        js_sub(i, 3, start, dur, p->data, p->size);
        return 0;
    }
    if (i >= 64)
        return 0;
    if (!g.subdec[i]) {
        const AVCodec *c = avcodec_find_decoder(par->codec_id);
        if (!c)
            return 0;
        AVCodecContext *x = avcodec_alloc_context3(c);
        if (!x)
            return AVERROR(ENOMEM);
        avcodec_parameters_to_context(x, par);
        x->pkt_timebase = st->time_base;
        if (avcodec_open2(x, c, NULL) < 0) {
            avcodec_free_context(&x);
            st->discard = AVDISCARD_ALL;
            return 0;
        }
        g.subdec[i] = x;
    }
    AVSubtitle s = { 0 };
    int got = 0;
    if (avcodec_decode_subtitle2(g.subdec[i], &s, &got, p) < 0 || !got)
        return 0;
    for (unsigned r = 0; r < s.num_rects; r++)
        if (s.rects[r]->ass) {
            double d2 = dur > 0 ? dur : (s.end_display_time && s.end_display_time != UINT32_MAX) ? s.end_display_time / 1000.0 : 0;
            js_sub(i, 2, start, d2, (const uint8_t *)s.rects[r]->ass, (int)strlen(s.rects[r]->ass));
        }
    avsubtitle_free(&s);
    return 0;
}

/* -------------------------------------------------------------- open / info */

static void jstr(AVBPrint *b, const char *s)
{
    av_bprint_chars(b, '"', 1);
    for (; s && *s; s++) {
        unsigned char c = *s;
        if (c == '"' || c == '\\')
            av_bprintf(b, "\\%c", c);
        else if (c < 32)
            av_bprintf(b, "\\u%04x", c);
        else
            av_bprint_chars(b, c, 1);
    }
    av_bprint_chars(b, '"', 1);
}

static void jkv(AVBPrint *b, const char *k, const char *v)
{
    if (v && *v) {
        av_bprintf(b, ",\"%s\":", k);
        jstr(b, v);
    }
}

static const char *tagv(AVDictionary *m, const char *k)
{
    AVDictionaryEntry *e = av_dict_get(m, k, NULL, 0);
    return e ? e->value : NULL;
}

static void stream_json(AVBPrint *b, AVStream *st)
{
    AVCodecParameters *p = st->codecpar;
    const AVCodecDescriptor *cd = avcodec_descriptor_get(p->codec_id);
    char t = p->codec_type == AVMEDIA_TYPE_VIDEO ? 'v' : p->codec_type == AVMEDIA_TYPE_AUDIO ? 'a' :
             p->codec_type == AVMEDIA_TYPE_SUBTITLE ? 's' : p->codec_type == AVMEDIA_TYPE_ATTACHMENT ? 't' : 'd';
    av_bprintf(b, "{\"i\":%d,\"t\":\"%c\",\"codec\":\"%s\"", st->index, t, cd ? cd->name : "unknown");
    jkv(b, "profile", avcodec_profile_name(p->codec_id, p->profile));
    if (p->bit_rate > 0)
        av_bprintf(b, ",\"br\":%"PRId64, p->bit_rate);
    else {
        const char *x = tagv(st->metadata, "BPS");
        if (!x) x = tagv(st->metadata, "BPS-eng");
        if (x) av_bprintf(b, ",\"br\":%lld", atoll(x));
    }
    jkv(b, "lang", tagv(st->metadata, "language"));
    jkv(b, "title", tagv(st->metadata, "title"));
    if (!tagv(st->metadata, "title"))
        jkv(b, "title", tagv(st->metadata, "handler_name"));
    av_bprintf(b, ",\"disp\":%d", st->disposition);
    if (st->disposition & AV_DISPOSITION_ATTACHED_PIC)
        av_bprintf(b, ",\"cover\":1");

    if (t == 'v') {
        AVRational fr = st->avg_frame_rate.num ? st->avg_frame_rate : st->r_frame_rate;
        const AVPixFmtDescriptor *pd = av_pix_fmt_desc_get(p->format);
        av_bprintf(b, ",\"w\":%d,\"h\":%d,\"fps\":%.4f", p->width, p->height, fr.den ? av_q2d(fr) : 0);
        if (p->sample_aspect_ratio.num > 0 && p->sample_aspect_ratio.den > 0)
            av_bprintf(b, ",\"sar\":%.5f", av_q2d(p->sample_aspect_ratio));
        if (pd)
            av_bprintf(b, ",\"pix\":\"%s\",\"bits\":%d", pd->name, pd->comp[0].depth);
        jkv(b, "trc", av_color_transfer_name(p->color_trc));
        jkv(b, "prim", av_color_primaries_name(p->color_primaries));
        jkv(b, "space", av_color_space_name(p->color_space));
        jkv(b, "range", av_color_range_name(p->color_range));
        av_bprintf(b, ",\"field\":%d,\"delay\":%d", p->field_order, p->video_delay);
        for (int i = 0; i < p->nb_coded_side_data; i++) {
            const AVPacketSideData *sd = &p->coded_side_data[i];
            if (sd->type == AV_PKT_DATA_DOVI_CONF) {
                const AVDOVIDecoderConfigurationRecord *d = (const void *)sd->data;
                av_bprintf(b, ",\"dv\":{\"profile\":%d,\"level\":%d,\"el\":%d,\"compat\":%d}",
                           d->dv_profile, d->dv_level, d->el_present_flag, d->dv_bl_signal_compatibility_id);
            } else if (sd->type == AV_PKT_DATA_DISPLAYMATRIX && sd->size >= 36) {
                double r = av_display_rotation_get((const int32_t *)sd->data);
                if (!isnan(r))
                    av_bprintf(b, ",\"rot\":%.1f", r);
            } else if (sd->type == AV_PKT_DATA_MASTERING_DISPLAY_METADATA) {
                const AVMasteringDisplayMetadata *m = (const void *)sd->data;
                if (m->has_luminance)
                    av_bprintf(b, ",\"maxlum\":%.1f", av_q2d(m->max_luminance));
            } else if (sd->type == AV_PKT_DATA_CONTENT_LIGHT_LEVEL) {
                const AVContentLightMetadata *m = (const void *)sd->data;
                av_bprintf(b, ",\"cll\":%u", m->MaxCLL);
            }
        }
    } else if (t == 'a') {
        char l[64] = "";
        av_channel_layout_describe(&p->ch_layout, l, sizeof(l));
        av_bprintf(b, ",\"sr\":%d,\"ch\":%d", p->sample_rate, p->ch_layout.nb_channels);
        jkv(b, "layout", l);
        if (p->bits_per_raw_sample > 0)
            av_bprintf(b, ",\"bits\":%d", p->bits_per_raw_sample);
        av_bprintf(b, ",\"candec\":%d", avcodec_find_decoder(p->codec_id) != NULL);
    } else if (t == 's') {
        av_bprintf(b, ",\"text\":%d,\"styled\":%d", is_text_sub(p->codec_id),
                   p->codec_id == AV_CODEC_ID_ASS || p->codec_id == AV_CODEC_ID_SSA);
        if (p->width)
            av_bprintf(b, ",\"w\":%d,\"h\":%d", p->width, p->height);
    } else if (t == 't') {
        jkv(b, "file", tagv(st->metadata, "filename"));
        jkv(b, "mime", tagv(st->metadata, "mimetype"));
        av_bprintf(b, ",\"size\":%d", p->extradata_size);
    }
    av_bprintf(b, "}");
}

KEEP const char *dp_info(void)
{
    AVBPrint *b = &g.info;
    if (!b->str)
        av_bprint_init(b, 0, AV_BPRINT_SIZE_UNLIMITED);
    av_bprint_clear(b);
    av_bprintf(b, "{\"format\":\"%s\"", g.in->iformat->name);
    jkv(b, "formatLong", g.in->iformat->long_name);
    av_bprintf(b, ",\"duration\":%.3f", g.in->duration > 0 ? (double)g.in->duration / AV_TIME_BASE : 0.0);
    av_bprintf(b, ",\"start\":%.3f,\"br\":%"PRId64, (double)g.t0 / AV_TIME_BASE, g.in->bit_rate);
    jkv(b, "title", tagv(g.in->metadata, "title"));
    jkv(b, "encoder", tagv(g.in->metadata, "encoder"));
    av_bprintf(b, ",\"best\":[%d,%d]",
               av_find_best_stream(g.in, AVMEDIA_TYPE_VIDEO, -1, -1, NULL, 0),
               av_find_best_stream(g.in, AVMEDIA_TYPE_AUDIO, -1, -1, NULL, 0));
    av_bprintf(b, ",\"streams\":[");
    for (unsigned i = 0; i < g.in->nb_streams; i++) {
        if (i)
            av_bprintf(b, ",");
        stream_json(b, g.in->streams[i]);
    }
    av_bprintf(b, "],\"chapters\":[");
    for (unsigned i = 0; i < g.in->nb_chapters; i++) {
        AVChapter *c = g.in->chapters[i];
        av_bprintf(b, "%s{\"s\":%.3f,\"e\":%.3f,\"n\":", i ? "," : "",
                   c->start * av_q2d(c->time_base) - (double)g.t0 / AV_TIME_BASE,
                   c->end * av_q2d(c->time_base) - (double)g.t0 / AV_TIME_BASE);
        jstr(b, tagv(c->metadata, "title"));
        av_bprintf(b, "}");
    }
    av_bprintf(b, "]}");
    return b->str;
}

KEEP int dp_open(double size, int seekable, const char *fmt, int probe, int analyze_ms)
{
    AVDictionary *o = NULL;
    int ret;
    g.size = (int64_t)size;
    g.pos = 0;
    g.seekable = seekable;
    g.v.idx = g.a.idx = -1;
    g.in = avformat_alloc_context();
    uint8_t *buf = av_malloc(IOBUF);
    if (!g.in || !buf)
        return AVERROR(ENOMEM);
    g.pb = avio_alloc_context(buf, IOBUF, 0, NULL, io_read, NULL, seekable ? io_seek : NULL);
    if (!g.pb)
        return AVERROR(ENOMEM);
    g.pb->seekable = seekable ? AVIO_SEEKABLE_NORMAL : 0;
    g.in->pb = g.pb;
    g.in->flags |= AVFMT_FLAG_CUSTOM_IO;
    const AVInputFormat *f = fmt && *fmt ? av_find_input_format(fmt) : NULL;
    ret = avformat_open_input(&g.in, "", f, &o);
    av_dict_free(&o);
    if (ret < 0)
        return ret;
    const char *n = g.in->iformat->name;
    int header = !strncmp(n, "matroska", 8) || !strncmp(n, "mov", 3) || !strncmp(n, "asf", 3);
    if (!strcmp(n, "avi"))
        g.in->flags |= AVFMT_FLAG_GENPTS;
    g.in->probesize = probe > 0 ? probe : header ? 3 * 1024 * 1024 : 8 * 1024 * 1024;
    g.in->max_analyze_duration = analyze_ms > 0 ? analyze_ms * 1000LL : header ? 1500000 : 5000000;
    if ((ret = avformat_find_stream_info(g.in, NULL)) < 0)
        return ret;
    g.t0 = g.in->start_time != AV_NOPTS_VALUE ? g.in->start_time : 0;
    for (unsigned i = 0; i < g.in->nb_streams; i++) {
        AVStream *st = g.in->streams[i];
        int sub = st->codecpar->codec_type == AVMEDIA_TYPE_SUBTITLE;
        st->discard = sub ? AVDISCARD_DEFAULT : AVDISCARD_ALL;
    }
    g.pkt = av_packet_alloc();
    g.v.idx = g.a.idx = -1;
    return g.pkt ? (int)g.in->nb_streams : AVERROR(ENOMEM);
}

/* A codec description that a second copy of this module can open (see vd_open / sd_open). */
static uint8_t *g_par;
static int g_parsize;
KEEP uint8_t *dp_codecpar(int i)
{
    AVCodecParameters *p = g.in->streams[i]->codecpar;
    av_freep(&g_par);
    g_parsize = 16 * 4 + p->extradata_size;
    g_par = av_mallocz(g_parsize + AV_INPUT_BUFFER_PADDING_SIZE);
    if (!g_par)
        return NULL;
    int32_t *h = (int32_t *)g_par;
    h[0] = p->codec_id;      h[1] = p->codec_tag;
    h[2] = p->width;         h[3] = p->height;
    h[4] = p->format;        h[5] = p->profile;
    h[6] = p->level;         h[7] = p->bits_per_coded_sample;
    h[8] = p->field_order;   h[9] = p->color_range;
    h[10] = p->color_primaries; h[11] = p->color_trc;
    h[12] = p->color_space;  h[13] = p->video_delay;
    h[14] = p->codec_type;   h[15] = p->extradata_size;
    if (p->extradata_size)
        memcpy(g_par + 64, p->extradata, p->extradata_size);
    return g_par;
}
KEEP int dp_codecpar_size(void) { return g_parsize; }

KEEP const uint8_t *dp_extradata(int i) { return g.in->streams[i]->codecpar->extradata; }
KEEP int dp_extradata_size(int i) { return g.in->streams[i]->codecpar->extradata_size; }
KEEP int dp_hdr10plus(void) { return g.v.hdr10plus; }
KEEP int dp_audio_errors(void) { return g.a.errs; }
KEEP void dp_discard(int i, int off) { g.in->streams[i]->discard = off ? AVDISCARD_ALL : AVDISCARD_DEFAULT; }

/* -------------------------------------------------------------- seek / pump */

KEEP int dp_seek(double t)
{
    int ret, st = g.v.idx >= 0 ? g.v.idx : g.a.idx;
    int64_t us = (int64_t)llrint(t * 1e6) + g.t0;
    vid_reset();
    aud_reset();
    g.eof = 0;
    g.pb->error = 0;
    g.pb->eof_reached = 0;
    if (st < 0)
        return AVERROR(EINVAL);
    if (t <= 0.01)
        us = FFMIN(us, g.t0);
    ret = av_seek_frame(g.in, st, av_rescale_q(us, AV_TIME_BASE_Q, g.in->streams[st]->time_base),
                        AVSEEK_FLAG_BACKWARD);
    if (ret == AVERROR_EXIT)
        return ret;
    if (ret < 0)
        ret = avformat_seek_file(g.in, -1, INT64_MIN, us, INT64_MAX, 0);
    if (ret < 0 && ret != AVERROR_EXIT && t <= 0.01)
        ret = av_seek_frame(g.in, -1, 0, AVSEEK_FLAG_BYTE);
    return ret < 0 ? ret : 0;
}

static int finish_all(void)
{
    int ret;
    while (g.v.qn > 0)
        if ((ret = vid_pop()) < 0)
            return ret;
    if (g.v.idx >= 0 && !g.v.raw)
        if ((ret = frag_finish(&g.vf)) < 0)
            return ret;
    if (g.a.mode == 2 && !g.a.dec) {
        if ((ret = aud_encode(1)) < 0)
            return ret;
    } else if (g.a.mode == 2) {
        avcodec_send_packet(g.a.dec, NULL);
        while (avcodec_receive_frame(g.a.dec, g.a.fr) >= 0) {
            aud_frame(g.a.fr);
            av_frame_unref(g.a.fr);
        }
        if ((ret = aud_encode(1)) < 0)
            return ret;
        avcodec_flush_buffers(g.a.dec);
    }
    if (g.a.mode)
        if ((ret = frag_finish(&g.af)) < 0)
            return ret;
    return 0;
}

/* Read until video and audio reach 'until' seconds, or 'ms' milliseconds are used.
 * Returns 0 = call again, 1 = reached, 2 = end of file, < 0 = error. */
KEEP int dp_pump(double until, int ms)
{
    double t = emscripten_get_now();
    int ret;
    if (g.eof)
        return 2;
    for (int n = 0;; n++) {
        int vok = g.v.idx < 0 || g.vf.end >= until;
        int aok = !g.a.mode || g.af.end >= until;
        if (vok && aok)
            return 1;
        if (g.v.idx >= 0 && g.a.mode && g.vf.end >= until + 25)
            return 1;
        if ((n & 15) == 15 && emscripten_get_now() - t > ms)
            return 0;
        ret = av_read_frame(g.in, g.pkt);
        if (ret == AVERROR_EXIT)
            return ret;
        if (ret < 0) {
            if (g.pb->error && g.pb->error != AVERROR_EOF)
                return g.pb->error;
            if (ret != AVERROR_EOF && ret != AVERROR(EIO) && !g.pb->eof_reached)
                return ret;
            g.eof = 1;
            ret = finish_all();
            return ret < 0 ? ret : 2;
        }
        int i = g.pkt->stream_index;
        ret = 0;
        if (i == g.v.idx)
            ret = vid_packet(g.pkt);
        else if (i == g.a.idx && g.a.mode)
            ret = aud_packet(g.pkt);
        else if (g.in->streams[i]->codecpar->codec_type == AVMEDIA_TYPE_SUBTITLE)
            ret = sub_packet(g.pkt);
        av_packet_unref(g.pkt);
        if (ret < 0)
            return ret;
    }
}

KEEP double dp_vend(void) { return g.vf.end; }
KEEP double dp_aend(void) { return g.af.end; }

KEEP void dp_close(void)
{
    vid_reset();
    aud_close();
    av_freep(&g.vf.pk);
    av_freep(&g.af.pk);
    g.vf.cap = g.af.cap = 0;
    for (int i = 0; i < 64; i++)
        avcodec_free_context(&g.subdec[i]);
    av_packet_free(&g.pkt);
    if (g.in)
        avformat_close_input(&g.in);
    if (g.pb) {
        av_freep(&g.pb->buffer);
        avio_context_free(&g.pb);
    }
}

/* ------------------------------------------- software video decoder (vd_*) */

static struct {
    AVCodecContext *c;
    AVFrame *f, *conv;
    struct SwsContext *sws;
    AVPacket *p;
    int32_t out[24];
    double pts;
} d;

static AVCodecContext *open_par(const uint8_t *par, int size)
{
    const int32_t *h = (const int32_t *)par;
    const AVCodec *c = avcodec_find_decoder(h[0]);
    if (!c || size < 64)
        return NULL;
    AVCodecContext *x = avcodec_alloc_context3(c);
    AVCodecParameters *p = avcodec_parameters_alloc();
    if (!x || !p)
        return NULL;
    p->codec_type = h[14];
    p->codec_id = h[0];      p->codec_tag = h[1];
    p->width = h[2];         p->height = h[3];
    p->format = h[4];        p->profile = h[5];
    p->level = h[6];         p->bits_per_coded_sample = h[7];
    p->field_order = h[8];   p->color_range = h[9];
    p->color_primaries = h[10]; p->color_trc = h[11];
    p->color_space = h[12];  p->video_delay = h[13];
    if (h[15] > 0) {
        p->extradata = av_mallocz(h[15] + AV_INPUT_BUFFER_PADDING_SIZE);
        p->extradata_size = h[15];
        memcpy(p->extradata, par + 64, h[15]);
    }
    avcodec_parameters_to_context(x, p);
    avcodec_parameters_free(&p);
    x->pkt_timebase = (AVRational){ 1, 1000000 };
    if (avcodec_open2(x, c, NULL) < 0)
        avcodec_free_context(&x);
    return x;
}

KEEP int vd_open(const uint8_t *par, int size)
{
    d.c = open_par(par, size);
    d.f = av_frame_alloc();
    d.conv = av_frame_alloc();
    d.p = av_packet_alloc();
    return d.c && d.f && d.conv && d.p ? 0 : -1;
}

/* 0 best quality ... 3 fastest */
KEEP void vd_speed(int l)
{
    if (!d.c)
        return;
    d.c->skip_loop_filter = l >= 2 ? AVDISCARD_ALL : l == 1 ? AVDISCARD_NONREF : AVDISCARD_DEFAULT;
    d.c->skip_frame = l >= 3 ? AVDISCARD_NONREF : AVDISCARD_DEFAULT;
    if (l >= 1) d.c->flags2 |= AV_CODEC_FLAG2_FAST;
    else d.c->flags2 &= ~AV_CODEC_FLAG2_FAST;
}

KEEP int vd_send(const uint8_t *data, int len, double pts, int key)
{
    int ret;
    if (!data)
        return avcodec_send_packet(d.c, NULL);
    if ((ret = av_new_packet(d.p, len)) < 0)
        return ret;
    memcpy(d.p->data, data, len);
    d.p->pts = d.p->dts = (int64_t)llrint(pts * 1e6);
    d.p->dts = AV_NOPTS_VALUE;
    if (key)
        d.p->flags |= AV_PKT_FLAG_KEY;
    ret = avcodec_send_packet(d.c, d.p);
    av_packet_unref(d.p);
    return ret;
}

/* Layouts the page can draw by itself: planar YUV, 8 to 16 bits, 4:2:0 / 4:2:2 / 4:4:4, grey. */
static int drawable(int fmt)
{
    const AVPixFmtDescriptor *p = av_pix_fmt_desc_get(fmt);
    if (!p || (p->flags & (AV_PIX_FMT_FLAG_BE | AV_PIX_FMT_FLAG_PAL | AV_PIX_FMT_FLAG_BITSTREAM |
                           AV_PIX_FMT_FLAG_HWACCEL | AV_PIX_FMT_FLAG_RGB | AV_PIX_FMT_FLAG_FLOAT)))
        return 0;
    if (!(p->flags & AV_PIX_FMT_FLAG_PLANAR) || p->nb_components < 3)
        return 0;
    if (p->comp[1].plane != 1 || p->comp[2].plane != 2 || p->comp[0].shift)
        return 0;
    return p->log2_chroma_w <= 2 && p->log2_chroma_h <= 2;
}

/* 1 = a picture is ready (see vd_out), 0 = needs more data, 2 = finished, < 0 error */
KEEP int vd_recv(void)
{
    int ret = avcodec_receive_frame(d.c, d.f);
    if (ret == AVERROR(EAGAIN))
        return 0;
    if (ret == AVERROR_EOF)
        return 2;
    if (ret < 0)
        return ret;
    AVFrame *f = d.f;
    if (!drawable(f->format)) {
        AVFrame *c = d.conv;
        if (c->width != f->width || c->height != f->height || !c->data[0]) {
            av_frame_unref(c);
            c->format = AV_PIX_FMT_YUV420P;
            c->width = f->width;
            c->height = f->height;
            if ((ret = av_frame_get_buffer(c, 32)) < 0)
                return ret;
        }
        d.sws = sws_getCachedContext(d.sws, f->width, f->height, f->format, f->width, f->height,
                                     AV_PIX_FMT_YUV420P, SWS_FAST_BILINEAR, NULL, NULL, NULL);
        if (!d.sws)
            return AVERROR(EINVAL);
        sws_scale(d.sws, (const uint8_t *const *)f->data, f->linesize, 0, f->height, c->data, c->linesize);
        c->color_range = AVCOL_RANGE_MPEG;
        c->colorspace = AVCOL_SPC_SMPTE170M;
        c->color_trc = AVCOL_TRC_UNSPECIFIED;
        c->color_primaries = AVCOL_PRI_UNSPECIFIED;
        c->flags = f->flags;
        c->sample_aspect_ratio = f->sample_aspect_ratio;
        c->best_effort_timestamp = f->best_effort_timestamp;
        c->pts = f->pts;
        f = c;
    }
    const AVPixFmtDescriptor *p = av_pix_fmt_desc_get(f->format);
    int64_t ts = f->best_effort_timestamp != AV_NOPTS_VALUE ? f->best_effort_timestamp : f->pts;
    d.pts = ts == AV_NOPTS_VALUE ? -1 : ts / 1e6;
    int32_t *o = d.out;
    o[0] = f->width;            o[1] = f->height;
    o[2] = p->comp[0].depth;    o[3] = p->log2_chroma_w;
    o[4] = p->log2_chroma_h;
    o[5] = (int32_t)(intptr_t)f->data[0]; o[6] = (int32_t)(intptr_t)f->data[1]; o[7] = (int32_t)(intptr_t)f->data[2];
    o[8] = f->linesize[0];      o[9] = f->linesize[1];  o[10] = f->linesize[2];
    o[11] = f->color_range;     o[12] = f->colorspace;  o[13] = f->color_trc;
    o[14] = f->color_primaries;
    o[15] = !!(f->flags & AV_FRAME_FLAG_INTERLACED);
    o[16] = !!(f->flags & AV_FRAME_FLAG_TOP_FIELD_FIRST);
    o[17] = f->sample_aspect_ratio.num; o[18] = f->sample_aspect_ratio.den;
    o[19] = d.f->format;
    return 1;
}
KEEP int32_t *vd_out(void) { return d.out; }
KEEP double vd_pts(void) { return d.pts; }
KEEP void vd_flush(void) { if (d.c) avcodec_flush_buffers(d.c); }
KEEP void vd_close(void)
{
    avcodec_free_context(&d.c);
    av_frame_free(&d.f);
    av_frame_free(&d.conv);
    av_packet_free(&d.p);
    sws_freeContext(d.sws);
    d.sws = NULL;
}

/* --------------------------------------------- picture subtitles (sd_*) */

static AVCodecContext *sdc;
static double sd_t[4];

KEEP int sd_open(const uint8_t *par, int size)
{
    avcodec_free_context(&sdc);
    sdc = open_par(par, size);
    return sdc ? 0 : -1;
}

/* Returns the number of pictures (0 = clear the screen), -1 = nothing yet. */
KEEP int sd_decode(const uint8_t *data, int len, double pts)
{
    AVSubtitle s = { 0 };
    int got = 0, n = 0;
    AVPacket *p = av_packet_alloc();
    if (!p || !sdc || av_new_packet(p, len) < 0) {
        av_packet_free(&p);
        return -2;
    }
    memcpy(p->data, data, len);
    p->pts = p->dts = (int64_t)llrint(pts * 1e6);
    int ret = avcodec_decode_subtitle2(sdc, &s, &got, p);
    av_packet_free(&p);
    if (ret < 0 || !got)
        return -1;
    sd_t[0] = s.start_display_time / 1000.0;
    sd_t[1] = s.end_display_time == UINT32_MAX ? 0 : s.end_display_time / 1000.0;
    sd_t[2] = sdc->width;
    sd_t[3] = sdc->height;
    for (unsigned i = 0; i < s.num_rects; i++) {
        AVSubtitleRect *r = s.rects[i];
        if (r->type != SUBTITLE_BITMAP || r->w <= 0 || r->h <= 0 || !r->data[0])
            continue;
        uint8_t *px = av_malloc((size_t)r->w * r->h * 4), *o = px;
        if (!px)
            break;
        const uint32_t *pal = (const uint32_t *)r->data[1];
        for (int y = 0; y < r->h; y++) {
            const uint8_t *l = r->data[0] + y * r->linesize[0];
            for (int x = 0; x < r->w; x++, o += 4) {
                uint32_t c = pal[l[x]];
                o[0] = c >> 16; o[1] = c >> 8; o[2] = c; o[3] = c >> 24;
            }
        }
        js_rect(n++, r->x, r->y, r->w, r->h, px, !!(r->flags & AV_SUBTITLE_FLAG_FORCED));
        av_free(px);
    }
    avsubtitle_free(&s);
    return n;
}
KEEP double *sd_times(void) { return sd_t; }
KEEP void sd_flush(void) { if (sdc) avcodec_flush_buffers(sdc); }
