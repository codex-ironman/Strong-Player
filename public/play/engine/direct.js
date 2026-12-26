/* direct.js - "direct play" engine.
 * HW+ : FFmpeg in the browser unpacks the file, the device's own chip decodes the untouched picture.
 * SW  : the same, but an old picture format is decoded by FFmpeg in the browser and drawn on a canvas.
 * The <video> element is always the clock, so play, pause, speed, volume and PiP keep working the normal way. */
import { Emitter, sleep, langMatch } from './util.js';

const BASE = new URL('./dp/', import.meta.url).href;
const WORKER = new URL('./dp-worker.js', import.meta.url).href;
export const DP_VERSION = '1';
const OFFS = 10;
const MSE_VIDEO = ['h264', 'hevc', 'av1', 'vp9'];
const COPY_AUDIO = { aac: 'mp4a.40.2', opus: 'opus', flac: 'flac', mp3: 'mp4a.69', ac3: 'ac-3', eac3: 'ec-3' };

export function mediaSourceClass() {
  if (self.MediaSource && typeof self.MediaSource.isTypeSupported === 'function') return self.MediaSource;
  if (self.ManagedMediaSource) return self.ManagedMediaSource;
  return null;
}
export function can(mime) {
  const MS = mediaSourceClass();
  try { return !!MS && MS.isTypeSupported(mime); } catch (e) { return false; }
}
/** Safari on Mac, and every browser on iPhone and iPad. */
export const IS_APPLE = /apple/i.test(navigator.vendor || '');
export const IS_PHONE = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || (IS_APPLE && navigator.maxTouchPoints > 1);
/** Edge on Windows with Dolby Vision switched on: Windows itself shows the picture and plays the sound. */
export const DV_WINDOWS = !IS_APPLE && /Windows/i.test(navigator.userAgent) && ['05', '08'].some((p) => can(`video/mp4; codecs="dvh1.${p}.06"`));
const HOLD = IS_APPLE && /linux/i.test(navigator.platform || '');
export function wasmOk() {
  try {
    // a tiny module that uses SIMD: very old browsers cannot run it
    return typeof WebAssembly === 'object' && WebAssembly.validate(new Uint8Array(
      [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
  } catch (e) { return false; }
}

/* ------------------------------------------------------------ worker call */

class Rpc extends Emitter {
  constructor(role) {
    super();
    this.role = role;
    this.w = new Worker(WORKER + '?v=' + DP_VERSION);
    this.n = 0;
    this.wait = new Map();
    this.dead = false;
    this.w.onmessage = (e) => {
      const m = e.data;
      if (m.ev === 'reply') {
        const p = this.wait.get(m.id);
        this.wait.delete(m.id);
        if (p) m.ok ? p[0](m.r) : p[1](m.error);
      } else this.emit(m.ev, m);
    };
    this.w.onerror = (e) => {
      e.preventDefault && e.preventDefault();
      const er = { code: 'crash', message: e.message || 'The video helper stopped' };
      this.wait.forEach((p) => p[1](er));
      this.wait.clear();
      if (!this.dead) this.emit('error', { error: er, gen: -1 });
    };
  }
  call(cmd, args, transfer) {
    if (this.dead) return Promise.reject({ code: 'closed', message: 'closed' });
    const id = ++this.n;
    return new Promise((ok, no) => {
      this.wait.set(id, [ok, no]);
      this.w.postMessage(Object.assign({}, args, { cmd, id, role: this.role }), transfer || []);
    });
  }
  tell(cmd, args, transfer) {
    if (!this.dead) this.w.postMessage(Object.assign({}, args, { cmd, role: this.role }), transfer || []);
  }
  kill() {
    if (this.dead) return;
    this.tell('close', {});
    this.dead = true;
    const w = this.w;
    setTimeout(() => w.terminate(), 400);
    this.wait.forEach((p) => p[1]({ code: 'closed', message: 'closed' }));
    this.wait.clear();
  }
}

/* one worker with the engine already loaded waits for the next film; on phones the memory is worth more */
let spare = null;
export function prepare() {
  if (spare || IS_PHONE || document.hidden) return;
  const s = spare = { rpc: new Rpc('main'), ok: false };
  s.rpc.call('load', { base: BASE, v: DP_VERSION, log: 16 }).then(() => { s.ok = true; }, () => { if (spare === s) spare = null; s.rpc.kill(); });
}
/** the waiting worker, also when it is still loading; a film that asks for another build gets a new one */
function worker(build) {
  const s = spare;
  if (!s || build || s.rpc.dead) return new Rpc('main');
  spare = null;
  return s.rpc;
}

/* ---------------------------------------------------- codec name from MP4 */

function findBox(d, path, from = 0, to = d.length) {
  const v = new DataView(d.buffer, d.byteOffset, d.length);
  let p = from;
  while (p + 8 <= to) {
    const s = v.getUint32(p), t = String.fromCharCode(d[p + 4], d[p + 5], d[p + 6], d[p + 7]);
    if (s < 8 || p + s > to) return null;
    if (t === path[0]) {
      if (path.length === 1) return { p: p + 8, e: p + s, t };
      const skip = t === 'stsd' ? 8 : 0;
      return findBox(d, path.slice(1), p + 8 + skip, p + s);
    }
    p += s;
  }
  return null;
}
const hex2 = (n) => n.toString(16).padStart(2, '0');

/** Reads the real codec name (RFC 6381) out of the MP4 header. */
export function codecFromInit(buf, dv) {
  const d = new Uint8Array(buf);
  const stsd = findBox(d, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd']);
  if (!stsd) return null;
  const e = stsd.p + 8;                      // first sample entry
  const v = new DataView(buf);
  const size = v.getUint32(e), fmt = String.fromCharCode(d[e + 4], d[e + 5], d[e + 6], d[e + 7]);
  const kids = (name, off) => findBox(d, [name], e + off, e + size);
  if (fmt === 'avc1' || fmt === 'avc3') {
    const b = kids('avcC', 86);
    return b ? 'avc1.' + hex2(d[b.p + 1]) + hex2(d[b.p + 2]) + hex2(d[b.p + 3]) : null;
  }
  if (fmt === 'hvc1' || fmt === 'hev1' || fmt === 'dvh1' || fmt === 'dvhe') {
    if (dv) return `dvh1.${String(dv.profile).padStart(2, '0')}.${String(dv.level).padStart(2, '0')}`;
    const b = kids('hvcC', 86);
    if (!b) return null;
    const q = b.p, sp = ['', 'A', 'B', 'C'][d[q + 1] >> 6], tier = (d[q + 1] >> 5) & 1 ? 'H' : 'L';
    let c = v.getUint32(q + 2), r = 0;
    for (let i = 0; i < 32; i++) { r = ((r << 1) | (c & 1)) >>> 0; c >>>= 1; }
    let cons = Array.from(d.subarray(q + 6, q + 12));
    while (cons.length && !cons[cons.length - 1]) cons.pop();
    return `hvc1.${sp}${d[q + 1] & 31}.${r.toString(16).toUpperCase()}.${tier}${d[q + 12]}` +
      cons.map((x) => '.' + x.toString(16).toUpperCase()).join('');
  }
  if (fmt === 'av01') {
    const b = kids('av1C', 86);
    if (!b) return null;
    const x = d[b.p + 1], y = d[b.p + 2];
    const bits = y & 0x40 ? (y & 0x20 ? 12 : 10) : 8;
    return `av01.${x >> 5}.${String(x & 31).padStart(2, '0')}${y & 0x80 ? 'H' : 'M'}.${String(bits).padStart(2, '0')}`;
  }
  if (fmt === 'vp09') {
    const b = kids('vpcC', 86);
    if (!b) return null;
    return `vp09.${String(d[b.p + 4]).padStart(2, '0')}.${String(d[b.p + 5]).padStart(2, '0')}.${String(d[b.p + 6] >> 4).padStart(2, '0')}`;
  }
  return null;
}

/* ------------------------------------------------------- one SourceBuffer */

class Track {
  constructor(eng, kind) {
    this.eng = eng; this.kind = kind; this.sb = null; this.q = []; this.mime = ''; this.init = null; this.offset = 0;
    this.bytes = []; this.busy = false; this.retry = 0;
  }
  create(ms, mime) {
    this.mime = mime;
    this.sb = ms.addSourceBuffer(mime);
    this.sb.addEventListener('updateend', () => { this.busy = false; this.pump(); });
    this.sb.addEventListener('error', () => { this.eng.fatal({ code: 'append', track: this.kind, message: 'The browser refused the ' + this.kind + ' data' }); });
  }
  push(op) { this.q.push(op); this.pump(); }
  clear() {
    this.q = [];
    this.bytes = [];
    if (!this.sb) return;
    try { if (this.eng.ms.readyState === 'open') this.sb.abort(); } catch (e) { /* a remove is running */ }
  }
  ranges() { try { return this.sb ? this.sb.buffered : null; } catch (e) { return null; } }
  end(t) {                                  // how far it is buffered from t on
    const b = this.ranges();
    if (!b) return t;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.35 && b.end(i) > t) return b.end(i);
    return t;
  }
  pump() {
    const sb = this.sb, ms = this.eng.ms;
    if (!sb || this.busy || sb.updating || !this.q.length || !ms || ms.readyState === 'closed') return;
    const op = this.q[0];
    try {
      if (op.t === 'append') {
        if (sb.timestampOffset !== op.off) sb.timestampOffset = op.off;
        this.busy = true;
        sb.appendBuffer(op.d);
        this.q.shift();
        this.retry = 0;
        if (op.m) this.bytes.push([op.m.start, op.d.byteLength]);
      } else if (op.t === 'remove') {
        this.q.shift();
        const b = sb.buffered;
        if (b.length && op.b > op.a) {
          this.busy = true;
          sb.remove(op.a, op.b);
        } else this.pump();
      } else if (op.t === 'type') {
        this.q.shift();
        if (op.mime !== this.mime) { sb.changeType(op.mime); this.mime = op.mime; }
        this.pump();
      } else if (op.t === 'fn') {
        this.q.shift();
        op.f();
        this.pump();
      }
    } catch (e) {
      this.busy = false;
      if (e.name === 'QuotaExceededError') {
        this.eng.full(this);
        if (this.retry++ < 400) setTimeout(() => this.pump(), 400);
        else this.eng.fatal({ code: 'memory', message: 'The browser has no room left for this video' });
        return;
      }
      this.eng.fatal({ code: 'append', track: this.kind, message: e.message || String(e) });
    }
  }
}

/* ---------------------------------------------------------------- engine */

export class DirectEngine extends Emitter {
  /** o: { url | file, relayUrl, start, mode:'auto'|'sw', prefs, soft (SoftVideo factory), allowSoft } */
  constructor(video, o) {
    super();
    this.video = video;
    this.o = o;
    this.name = 'hw+';
    this.gen = 1;
    this.info = null;
    this.ms = null;
    this.vt = new Track(this, 'picture');
    this.at = new Track(this, 'sound');
    this.vi = -1; this.ai = -1;
    this.dead = false;
    this.eof = false;
    this.ahead = 45;
    this.shrink = 1;
    this.audioDelay = o.audioDelay || 0;
    this.audioOpt = Object.assign({ channels: 2, center: 0.85, surround: 0.707, lfe: 0.25, gain: 1, night: false, device: false,
      bass: 0, treble: 0, voice: 0, mud: 0, width: 0, level: 0 }, o.audio || {});
    this.speed = 0;
    this.on_ = [];
    this.streaming = true;
    this.viaRelay = false;
    this.seekT = 0;
    this.segs = 0;
    this.held = null;
  }
  /** place in the film */
  get now() { return this.video.currentTime; }
  listen(t, e, f) { t.addEventListener(e, f); this.on_.push([t, e, f]); }
  check() { if (this.dead) throw { code: 'closed', message: 'closed' }; }

  async load() {
    if (!wasmOk()) throw { code: 'nowasm', message: 'This browser is too old for the built-in unpacker' };
    if (!mediaSourceClass()) throw { code: 'nomse', message: 'This browser has no Media Source support' };
    await this.openSource();
    this.check();
    this.pickTracks();
    this.emit('info', this.info);
    await this.setup(this.o.start || 0);
    this.timer = setInterval(() => this.tick(), 400);
    this.listen(this.video, 'seeking', () => this.onSeeking());
    this.listen(this.video, 'timeupdate', () => this.tick());
    this.listen(this.video, 'waiting', () => setTimeout(() => this.unstick(), 300));
    this.listen(this.video, 'error', () => {
      const e = this.video.error;
      if (e && this.ms) this.fatal({ code: 'decode', message: e.message || 'The device could not decode this video' });
    });
    return this.info;
  }

  async openSource() {
    const tries = [];
    if (this.o.file) tries.push({ file: this.o.file });
    else {
      if (this.o.url && !this.o.relayOnly) tries.push({ url: this.o.url });
      if (this.o.relayUrl) tries.push({ url: this.o.relayUrl, relay: true });
    }
    let last = null;
    for (const t of tries) {
      if (typeof t.url === 'function') {               // the relay address is made only when it is needed
        try { t.url = await t.url(); } catch (e) { last = last || { code: 'network', message: String(e && e.message || e) }; continue; }
        if (!t.url) continue;
        this.check();
      }
      const rpc = worker(this.o.build);
      this.rpc = rpc;
      this.wire(rpc);
      try {
        const phone = IS_PHONE;
        const r = await rpc.call('open', {
          base: BASE, v: DP_VERSION, url: t.url, file: t.file, build: this.o.build, log: this.o.log || 16,
          credentials: t.relay ? 'same-origin' : 'omit',
          cache: (phone ? 40 : 80) * 1048576, ahead: (phone ? 16 : 32) * 1048576
        });
        this.info = r.info;
        this.viaRelay = !!t.relay;
        return;
      } catch (e) {
        rpc.kill();
        last = e;
        this.emit('note', { step: t.relay ? 'relay' : 'direct', error: e });
        if (this.dead) throw { code: 'closed', message: 'closed' };
        if ((e.code === 'http' && e.status === 404) || e.code === 'hls' || e.code === 'dash') break;
      }
    }
    throw last || { code: 'nosource', message: 'There is nothing to play' };
  }

  wire(rpc) {
    rpc.on('seg', (m) => this.onSeg(m));
    rpc.on('eof', (m) => { if (m.gen === this.gen) { this.eof = true; this.release(); this.finish(); if (this.soft) this.soft.finish(this.gen); } });
    rpc.on('sub', (m) => { if (m.gen === this.gen) this.emit('sub', m); });
    rpc.on('net', (m) => { this.speed = m.speed; this.bytes = m.bytes; });
    rpc.on('log', (m) => this.emit('log', m));
    rpc.on('error', (m) => {
      if (m.gen !== -1 && m.gen !== this.gen) return;
      this.fatal(m.error);
    });
  }

  streams(t) { return this.info.streams.filter((s) => s.t === t); }

  pickTracks() {
    const p = this.o.prefs || {};
    const vs = this.streams('v').filter((s) => !s.cover);
    this.vi = vs.some((s) => s.i === this.info.best[0]) ? this.info.best[0] : vs.length ? vs[0].i : -1;
    const as = this.streams('a').filter((s) => s.candec || COPY_AUDIO[s.codec]);
    this.ai = -1;
    if (as.length) {
      if (p.audioIndex != null && as.some((s) => s.i === p.audioIndex)) this.ai = p.audioIndex;
      else this.ai = chooseAudio(as, p, this.info.best[1]).i;
    }
    if (this.vi < 0 && this.ai < 0) throw { code: 'nostreams', message: 'No picture or sound was found in this file' };
  }

  audioPlan(idx) {
    if (idx < 0) return { idx: this.soft ? -2 : -1, mode: this.soft ? 2 : 0, mime: 'audio/mp4; codecs="flac"' };
    const s = this.info.streams[idx], o = this.audioOpt;
    const flac = can('audio/mp4; codecs="flac"');
    const base = {
      idx, channels: o.channels, center: o.center, surround: o.surround, lfe: o.lfe, gain: o.gain, night: o.night,
      bass: o.bass, treble: o.treble, voice: o.voice, mud: o.mud, width: o.width, level: o.level
    };
    const fx = o.night || Math.abs(o.gain - 1) > 0.01 || o.bass || o.treble || o.voice || o.mud || o.width || o.level;
    const c = COPY_AUDIO[s.codec];
    let copy = false;
    if (c) {
      const simple = s.ch <= 2 && (s.codec === 'aac' || s.codec === 'opus' || s.codec === 'flac' || s.codec === 'mp3');
      copy = can(`audio/mp4; codecs="${c}"`) && !fx && !this.o.noCopy && (simple || o.device);
    }
    if (!s.candec) copy = true;
    if (copy) return Object.assign(base, { mode: 1, mime: `audio/mp4; codecs="${c}"` });
    return Object.assign(base, flac ? { mode: 2, mime: 'audio/mp4; codecs="flac"' } : { mode: 3, mime: 'audio/mp4; codecs="mp4a.40.2"' });
  }

  async setup(start) {
    const vs = this.vi >= 0 ? this.info.streams[this.vi] : null;
    this.raw = false;
    this.dv = false;
    let vmime = '';
    if (vs) {
      const wantSoft = this.o.mode === 'sw';
      if (!wantSoft && MSE_VIDEO.includes(vs.codec)) {
        let dvOk = false;
        if (vs.dv && (vs.dv.profile === 5 || vs.dv.profile === 8))
          dvOk = can(`video/mp4; codecs="dvh1.${String(vs.dv.profile).padStart(2, '0')}.${String(vs.dv.level).padStart(2, '0')}"`);
        for (const dv of dvOk && !this.o.noDv ? [true, false] : [false]) {
          const init = await this.getInit(dv);
          const codec = codecFromInit(init, dv ? vs.dv : null);
          if (codec && can(`video/mp4; codecs="${codec}"`)) {
            vmime = `video/mp4; codecs="${codec}"`;
            this.dv = dv;
            break;
          }
          this.badCodec = codec || vs.codec;
        }
      }
      if (!vmime) {
        const may = typeof this.o.allowSoft === 'function' ? this.o.allowSoft(vs) : this.o.allowSoft !== false;
        if (!this.o.soft || !may)
          throw { code: 'unsupported', message: `This device cannot decode ${vs.codec}`, codec: this.badCodec || vs.codec };
        this.raw = true;
        this.name = 'sw';
      }
    }
    this.vmime = vmime;
    // Dolby Vision profile 5 has its own colour system: without Dolby Vision support the page must fix the colours
    this.dvColor = !!(vs && vs.dv && vs.dv.profile === 5 && !this.dv);
    this.check();
    if (this.raw) {
      this.soft = this.o.soft(this);
      const par = (await this.rpc.call('codecpar', { idx: this.vi })).data;
      const ch = new MessageChannel();
      await this.soft.open(par, vs, ch.port2, { base: BASE, v: DP_VERSION, build: this.o.build });
      this.port = ch.port1;
    }
    await this.openMedia();
    this.check();
    const plan = this.audioPlan(this.ai);
    this.plan = plan;
    if (vmime) this.vt.create(this.ms, vmime);
    if (plan.mode) {
      try { this.at.create(this.ms, plan.mime); } catch (e) { throw { code: 'unsupported', message: 'This device refused the sound format' }; }
    }
    this.setDuration();
    this.seekT = start;
    this.first = true;
    if (start > 0.01) { try { this.video.currentTime = start; } catch (e) {} }
    await this.jump(start, true);
  }

  getInit(dv) {
    return new Promise((ok, no) => {
      this.initWait = ok;
      this.rpc.call('video', { idx: this.vi, dv }).catch(no);
    });
  }

  openMedia() {
    const MS = mediaSourceClass();
    const v = this.video;
    return new Promise((ok, no) => {
      const ms = this.ms = new MS();
      this.managed = !!self.ManagedMediaSource && ms instanceof self.ManagedMediaSource;
      if (this.managed) {
        v.disableRemotePlayback = true;
        this.streaming = false;
        ms.addEventListener('startstreaming', () => { this.streaming = true; this.tick(); });
        ms.addEventListener('endstreaming', () => { this.streaming = false; });
      }
      const t = setTimeout(() => no({ code: 'nomse', message: 'The browser did not open the video buffer' }), 12000);
      ms.addEventListener('sourceopen', () => { clearTimeout(t); ok(); }, { once: true });
      v.removeAttribute('src');
      v.removeAttribute('crossorigin');
      this.objUrl = URL.createObjectURL(ms);
      v.src = this.objUrl;
      v.load();
    });
  }

  setDuration() {
    const d = this.info.duration;
    try { this.ms.duration = d > 0 ? d : this.info.live ? Infinity : 6 * 3600; } catch (e) {}
  }

  onSeg(m) {
    if (this.dead) return;
    if (m.init && this.initWait) {
      const f = this.initWait;
      this.initWait = null;
      this.vinit = m.data;
      f(m.data);
      return;
    }
    if (m.gen !== this.gen) return;
    const t = m.track === 0 ? this.vt : this.at;
    if (!t.sb) return;
    if (m.track === 0 && !m.init && !this.landed) {
      this.landed = true;
      // some files (TS, no index) lead to the key frame after the wanted place: the picture would never come, so read from earlier
      const from = this.seekT - this.back;
      if (m.start > this.seekT + 0.1 && from > 0.01 && this.back < 120) {
        if (!this.vinit || (this.at.sb && this.ai >= 0 && !this.ainit)) this.resend = true;
        this.emit('log', { level: 24, text: `the picture starts at ${m.start.toFixed(1)}, wanted ${this.seekT.toFixed(1)}: reading from earlier` });
        this.jump(this.seekT, false, this.back ? this.back * 3 : Math.max(5, (m.start - this.seekT) * 1.5));
        return;
      }
    }
    const off = -OFFS + (m.track === 1 ? this.audioDelay : 0);
    if (m.init) {
      if (m.track === 0) this.vinit = m.data; else this.ainit = m.data;
      t.push({ t: 'append', d: m.data, off });
      return;
    }
    if (m.track === 0) this.vEnd = m.end; else this.aEnd = m.end;
    this.segs++;
    if (m.track === 0 && this.held) {
      this.held.push({ t: 'append', d: m.data, m, off });
      if (m.end > this.seekT + 3) this.release();
    } else t.push({ t: 'append', d: m.data, m, off });
    if (m.track === 1 && this.plan.mode === 1 && !this.gapChecked) {
      this.gapChecked = true;
      // copied sound that starts much later than the picture: decode it so the gap can be filled with silence
      if (m.start - this.seekT > 0.6 && this.info.streams[this.ai].candec) { this.o.noCopy = true; this.reselect(); }
    }
    this.emit('data');
  }

  /* Linux WebKit empties its decoder when the first pieces come slowly, so give it a few seconds at once */
  release() {
    const h = this.held;
    this.held = null;
    if (h) h.forEach((op) => this.vt.push(op));
  }

  /** Start reading at t. first = right after opening; back = begin so many seconds before it. */
  async jump(t, first, back = 0) {
    const gen = ++this.gen;
    this.eof = false;
    this.gapChecked = false;
    this.landed = false;
    this.back = back;
    this.seekT = t;
    this.vEnd = this.aEnd = t;
    this.held = HOLD && !this.raw ? [] : null;
    this.vt.clear();
    this.at.clear();
    if (!first) {
      this.vt.push({ t: 'remove', a: 0, b: Infinity });
      this.at.push({ t: 'remove', a: 0, b: Infinity });
    }
    const msg = { gen, t: Math.max(0, t - back), floor: t, first: !!first, until: t + 6 };
    const tr = [];
    if (first || this.resend) {
      msg.video = { idx: this.vi, dv: this.dv, raw: this.raw };
      if (this.raw && this.port) { msg.video.port = this.port; tr.push(this.port); this.port = null; }
      msg.audio = this.plan;
      this.resend = false;
      this.ainit = null;
    } else {
      // Safari forgets the header after a jump, so give it again (harmless for the others)
      if (this.vt.sb && this.vinit) this.vt.push({ t: 'append', d: this.vinit, off: -OFFS });
      if (this.at.sb && this.ainit) this.at.push({ t: 'append', d: this.ainit, off: -OFFS + this.audioDelay });
    }
    if (this.soft) this.soft.flush(gen, t);
    try {
      await this.rpc.call('seek', msg, tr);
    } catch (e) {
      if (gen !== this.gen || this.dead) return;
      if (e.code === 'closed') return;
      if (first) throw e;
      this.fatal(e);
    }
  }

  /** buffered up to which place, seen from place t */
  buffered(t) {
    const list = [];
    if (this.vt.sb) list.push(this.vt.end(t));
    if (this.at.sb && this.ai >= 0) list.push(this.at.end(t));
    else if (this.at.sb && !this.vt.sb) list.push(this.at.end(t));
    return list.length ? Math.min(...list) : t;
  }
  inBuffer(t) { return this.buffered(t) > t + 0.05; }

  onSeeking() {
    if (this.dead || !this.ms) return;
    const t = this.now;
    if (this.nudging) { this.nudging = false; return; }
    if (this.inBuffer(t) && !this.soft) { this.tick(); return; }
    if (this.soft && this.inBuffer(t) && Math.abs(t - this.seekT) < 0.001) return;
    clearTimeout(this.seekTimer);
    if (Math.abs(t - this.seekT) < 0.02 && !this.eof && this.first) { this.first = false; return; }
    this.first = false;
    this.seekTimer = setTimeout(() => { if (!this.dead) this.jump(Math.max(0, this.now), false); }, 120);
  }

  target() {
    const s = this.vi >= 0 ? this.info.streams[this.vi] : null;
    let br = (s && s.br) || this.info.br || 0;
    if (!br && this.info.size && this.info.duration) br = this.info.size * 8 / this.info.duration;
    const room = (IS_PHONE ? 55 : 110) * 1048576;
    let sec = this.ahead;
    if (br > 0) sec = Math.min(sec, room / (br / 8));
    if (this.soft) sec = Math.min(sec, 12);
    return Math.max(4, sec * this.shrink);
  }

  tick() {
    if (this.dead || !this.ms || this.eof) return;
    const t = this.now, rate = Math.max(1, this.video.playbackRate || 1);
    if (this.shrink < 1 && Date.now() - (this.fullAt || 0) > 60000) { this.shrink = Math.min(1, this.shrink * 1.15); this.fullAt = Date.now(); }   // read more ahead again, step by step
    if (this.managed && !this.streaming && this.buffered(t) - t > 8) return;
    const want = t + this.target() * Math.min(2, rate);
    const have = Math.min(this.vt.sb || this.raw ? this.vEnd : Infinity, this.at.sb && this.ai >= 0 ? this.aEnd : Infinity);
    const q = this.vt.q.length + this.at.q.length;
    if (q < 40 && have < want - 1.5) this.rpc.tell('until', { gen: this.gen, t: want });
    // throw away what was already watched
    if (t - (this.lastTrim || 0) > 10 || t < (this.lastTrim || 0)) {
      this.lastTrim = t;
      const keep = t - 25;
      if (keep > 1) for (const k of [this.vt, this.at]) {
        const b = k.ranges();
        if (b && b.length && b.start(0) < keep - 5) k.push({ t: 'remove', a: 0, b: keep });
      }
    }
  }

  full(track) {                              // the browser's buffer is full
    const t = this.video.currentTime;
    this.shrink = Math.max(0.25, this.shrink * 0.85);
    this.fullAt = Date.now();
    const b = track.ranges();
    if (b && b.length && b.start(0) < t - 6) track.q.unshift({ t: 'remove', a: 0, b: t - 5 });
  }

  unstick() {                                // small holes at the start of a jump
    const v = this.video;
    if (this.dead || !this.ms || v.paused && v.readyState > 2 || v.readyState > 2) return;
    const t = v.currentTime;
    let start = t;
    for (const k of [this.vt, this.at]) {
      const b = k.ranges();
      if (!b || !k.sb) continue;
      let s = Infinity;
      for (let i = 0; i < b.length; i++) if (b.end(i) > t + 0.05) { s = Math.max(t, b.start(i)); break; }
      if (s === Infinity) return;
      start = Math.max(start, s);
    }
    if (start > t + 0.001 && start - t < 1.2) { this.nudging = true; v.currentTime = start + 0.02; }
  }

  finish() {
    const done = () => {
      if (this.dead || !this.eof || !this.ms || this.ms.readyState !== 'open') return;
      if (this.vt.q.length || this.at.q.length || (this.vt.sb && this.vt.sb.updating) || (this.at.sb && this.at.sb.updating)) return setTimeout(done, 80);
      try {
        const e = Math.max(this.vEnd || 0, this.aEnd || 0);
        if (!(this.info.duration > 0) && e > 0) this.ms.duration = e;
        this.ms.endOfStream();
      } catch (e) {}
    };
    setTimeout(done, 30);
  }

  /** Reload from the current place with the current track choice. */
  async reselect() {
    this.plan = this.audioPlan(this.ai);
    // Edge with Dolby Vision cannot change the kind of sound while it plays: the film is opened again at the same place
    if (this.dv && DV_WINDOWS && this.plan.mode && this.at.sb && this.plan.mime !== this.at.mime) { this.emit('reopen'); return Promise.resolve(); }
    if (this.plan.mode && this.at.sb && this.plan.mime !== this.at.mime) this.at.push({ t: 'type', mime: this.plan.mime });
    this.resend = true;
    const q = this.at.q.slice();
    const p = this.jump(Math.max(0, this.now), false);
    const ty = q.find((x) => x.t === 'type');
    if (ty) this.at.q.unshift(ty);
    this.at.pump();
    return p;
  }
  selectAudio(i) { if (i === this.ai) return Promise.resolve(); this.ai = i; return this.reselect(); }
  setAudioOptions(o) { Object.assign(this.audioOpt, o); return this.ai >= 0 ? this.reselect() : Promise.resolve(); }
  setAudioDelay(s) { this.audioDelay = s; return this.ai >= 0 ? this.reselect() : Promise.resolve(); }

  async fonts() {
    const out = [];
    for (const s of this.info.streams)
      if (s.t === 't' && s.size > 0 && (/font|ttf|otf/i.test(s.mime || '') || /\.(ttf|otf|ttc|woff2?)$/i.test(s.file || ''))) {
        try { out.push(new Uint8Array((await this.rpc.call('extradata', { idx: s.i })).data)); } catch (e) {}
      }
    return out;
  }
  extradata(i) { return this.rpc.call('extradata', { idx: i }).then((r) => r.data); }
  codecpar(i) { return this.rpc.call('codecpar', { idx: i }).then((r) => r.data); }
  flags() { return this.rpc.call('flags', {}); }

  stats() {
    const t = this.now;
    return { ahead: Math.max(0, this.buffered(t) - t), speed: this.speed, bytes: this.bytes || 0, relay: this.viaRelay };
  }
  fatal(e) {
    if (this.dead || this.failed) return;
    this.failed = true;
    this.emit('fatal', e);
  }
  destroy() {
    if (this.dead) return;
    this.dead = true;
    clearInterval(this.timer);
    clearTimeout(this.seekTimer);
    this.on_.forEach(([t, e, f]) => t.removeEventListener(e, f));
    if (this.rpc) this.rpc.kill();
    if (this.soft) this.soft.destroy();
    this.vt.q = []; this.at.q = [];
    try { if (this.ms && this.ms.readyState === 'open') this.ms.endOfStream(); } catch (e) {}
    this.ms = null;
    if (this.objUrl) URL.revokeObjectURL(this.objUrl);
  }
}

/** Best sound track for the user's choices: wanted language first, never a commentary track. */
export function chooseAudio(list, p, best) {
  const score = (s) => {
    let n = 0;
    const title = (s.title || '').toLowerCase();
    if (/comment|descri/.test(title) || (s.disp & 0x8) || (s.disp & 0x100)) n -= 1000;
    const L = p.audioLangs || [];
    const k = L.findIndex((l) => langMatch(l, s.lang) || langMatch(l, title));
    if (k >= 0) n += 500 - k * 20;
    if (p.original && (s.disp & 0x4)) n += 40;
    if (s.disp & 1) n += 10;
    if (s.i === best) n += 5;
    if (s.candec) n += 3;
    // sound goes to the receiver: a browser can send out Dolby Digital Plus with Atmos, but not TrueHD
    if (p.device && s.codec === 'eac3' && /atmos|joc/.test(title) && can('audio/mp4; codecs="ec-3"')) n += 18;
    n += Math.min(8, s.ch || 0) * 0.2;
    return n;
  };
  return list.slice().sort((a, b) => score(b) - score(a) || a.i - b.i)[0];
}

export { Rpc, BASE };
/** which of the two engine files this browser uses (the same test as in dp-worker.js) */
export const buildName = () => (typeof WebAssembly === 'object' && typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function' ? 'jspi' : 'async');
