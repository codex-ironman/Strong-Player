/* dp-worker.js - FFmpeg (WebAssembly) in a Web Worker.
 * Two jobs, one file:
 *   role "main": open the video, hand over the original picture data as MP4 pieces, make browser-friendly sound.
 *   role "aux":  software video decoder for old formats, and picture subtitles (Blu-ray / DVD).
 */
'use strict';

var M = null;            // the WebAssembly module
var io = null;           // current byte source
var gen = 0;             // goes up on every seek; old pieces are thrown away by the page
var target = -1;
var pumping = false;
var closed = false;
var lockChain = Promise.resolve();
var part = [null, null];
var td = new TextDecoder('utf-8');

function post(m, t) { self.postMessage(m, t || []); }
function lock(fn) {
  var p = lockChain.then(fn, fn);
  lockChain = p.catch(function () {});
  return p;
}
var yieldPort = new MessageChannel();
var yieldQ = [];
yieldPort.port1.onmessage = function () { var f = yieldQ.shift(); if (f) f(); };
function breathe() { return new Promise(function (r) { yieldQ.push(r); yieldPort.port2.postMessage(0); }); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

/* ---------------------------------------------------------------- network */

var BS = 256 * 1024;

function HttpSource(url, opt) {
  this.url = url;
  this.headers = opt.headers || {};
  this.credentials = opt.credentials || 'omit';
  this.max = opt.cache || 48 * 1048576;
  this.ahead = opt.ahead || 24 * 1048576;
  this.size = 0;
  this.seekable = false;
  this.live = false;
  this.type = '';
  this.blocks = new Map();
  this.bytes = 0;
  this.want = 0;
  this.cur = null;
  this.aborted = false;
  this.waiters = [];
  this.fails = 0;
  this.err = null;
  this.sp = { b: 0, t: 0, v: 0 };
}
HttpSource.prototype = {
  wake: function () { var w = this.waiters; this.waiters = []; w.forEach(function (f) { f(); }); },
  wait: function (ms) {
    var s = this;
    return new Promise(function (r) {
      var done = false, f = function () { if (!done) { done = true; clearTimeout(t); r(); } };
      var t = setTimeout(f, ms || 1000);
      s.waiters.push(f);
    });
  },
  fetchAt: async function (pos, ctrl) {
    var h = {};
    for (var k in this.headers) h[k] = this.headers[k];
    if (pos > 0 || !this.noRange) h.Range = 'bytes=' + pos + '-';
    return fetch(this.url, {
      headers: h, credentials: this.credentials, signal: ctrl.signal, redirect: 'follow',
      referrerPolicy: 'no-referrer', cache: 'no-store', mode: 'cors'
    });
  },
  open: async function () {
    var ctrl = new AbortController(), r, tries = 0;
    for (;;) {
      try {
        var to = setTimeout(function () { ctrl.abort(); }, 45000);
        r = await this.fetchAt(0, ctrl);
        clearTimeout(to);
      } catch (e) {
        clearTimeout(to);
        if (this.aborted) throw { code: 'aborted', message: 'stopped' };
        if (++tries >= 2) throw { code: 'network', message: String(e && e.message || e) };
        ctrl = new AbortController();
        await sleep(600);
        continue;
      }
      if ((r.status === 429 || r.status >= 500) && ++tries < 5) {
        try { r.body && r.body.cancel(); } catch (e) {}
        await sleep(700 * tries * tries);
        continue;
      }
      if (r.status === 416 && !this.noRange) { this.noRange = true; continue; }
      break;
    }
    if (!r.ok) throw { code: 'http', status: r.status, message: 'The link answered with error ' + r.status };
    var cr = r.headers.get('content-range'), cl = +r.headers.get('content-length') || 0;
    this.type = (r.headers.get('content-type') || '').toLowerCase();
    this.finalUrl = r.redirected ? r.url : '';
    if (r.status === 206) {
      this.seekable = true;
      var m = cr && /\/(\d+)\s*$/.exec(cr);
      this.size = m ? +m[1] : cl;
    } else {
      this.size = r.headers.get('content-encoding') ? 0 : cl;
      this.seekable = false;
      if (this.size && (r.headers.get('accept-ranges') || '').toLowerCase() === 'bytes') this.seekable = true;
    }
    if (!this.size) { this.seekable = false; this.live = true; }
    this.start(0, r, ctrl);
    // live channels often come without ".m3u8" in the link, and dead links as a web page: look at the first letters
    for (var i = 0, b; i < 40 && !this.aborted && !this.err; i++) {
      b = this.blocks.get(0);
      if ((b && b.n >= 16) || (this.cur && this.cur.eof)) break;
      await this.wait(300);
    }
    b = this.blocks.get(0);
    var head = b ? String.fromCharCode.apply(null, b.d.subarray(0, Math.min(b.n, 600))).replace(/^(\xef\xbb\xbf)?\s*/, '') : '';
    if (/^#EXTM3U/.test(head)) { this.close(); throw { code: 'hls', message: 'This is a live list (HLS)' }; }
    if (/^<(\?xml[^>]*>\s*(<!--[\s\S]*?-->\s*)?<)?MPD/i.test(head)) { this.close(); throw { code: 'dash', message: 'This is a DASH list' }; }
    if (/^<(!doctype html|html|head|script)/i.test(head)) { this.close(); throw { code: 'page', message: 'The link opens a web page, not a video' }; }
    return this;
  },
  start: function (pos, resp, ctrl) {
    this.stopCur();
    var s = { pos: pos, stop: false, ctrl: ctrl || new AbortController(), resp: resp, reader: null };
    this.cur = s;
    this.run(s);
  },
  stopCur: function () {
    var c = this.cur;
    if (!c) return;
    c.stop = true;
    try { c.ctrl.abort(); } catch (e) {}
    this.cur = null;
  },
  run: async function (s) {
    var self_ = this;
    while (!s.stop) {
      try {
        if (!s.resp) {
          var guard = setTimeout(function () { s.ctrl.abort(); }, 45000);
          try { s.resp = await this.fetchAt(s.pos, s.ctrl); } finally { clearTimeout(guard); }
          if (s.stop) return;
          if (s.resp.status === 416) { s.eof = true; this.wake(); return; }
          if (!s.resp.ok) {
            var st = s.resp.status;
            if (st === 429 || st >= 500) throw new Error('http ' + st);
            this.err = { code: 'http', status: st, message: 'The link answered with error ' + st };
            this.wake();
            return;
          }
          if (s.pos > 0 && s.resp.status !== 206) {
            this.err = { code: 'norange', message: 'This link does not allow jumping' };
            this.wake();
            return;
          }
        }
        s.reader = s.resp.body.getReader();
        for (;;) {
          while (!s.stop && !this.live && s.pos - this.want > this.ahead) { this.sp.t = 0; await this.wait(1000); }
          if (s.stop) return;
          var t0 = performance.now();
          var watchdog = setTimeout(function () { try { s.ctrl.abort(); } catch (e) {} }, 25000);
          var x;
          try { x = await s.reader.read(); } finally { clearTimeout(watchdog); }
          if (s.stop) return;
          if (x.done) {
            if (this.size && s.pos < this.size) throw new Error('cut');
            s.eof = true;
            this.wake();
            return;
          }
          this.meter(x.value.length, performance.now() - t0);
          this.store(s.pos, x.value);
          s.pos += x.value.length;
          this.fails = 0;
          this.wake();
        }
      } catch (e) {
        if (s.stop) return;
        this.fails++;
        if (this.fails > 8 || (!this.seekable && s.pos > 0)) {
          if (this.live) { s.eof = true; }
          else this.err = { code: 'network', message: 'The connection to the video was lost' };
          this.wake();
          return;
        }
        s.resp = null;
        s.ctrl = new AbortController();
        await sleep(Math.min(8000, 300 * Math.pow(2, this.fails - 1)));
      }
    }
  },
  meter: function (n, ms) {
    var p = this.sp;
    this.bytes += n;
    p.b += n; p.t += ms;
    if (p.t > 700) {
      var v = p.b / p.t * 1000;
      p.v = p.v ? p.v * 0.6 + v * 0.4 : v;
      p.b = 0; p.t = 0;
    }
  },
  store: function (pos, u8) {
    var off = 0;
    while (off < u8.length) {
      var idx = Math.floor((pos + off) / BS), o = (pos + off) - idx * BS;
      var n = Math.min(BS - o, u8.length - off);
      var b = this.blocks.get(idx);
      if (!b) { b = { d: new Uint8Array(BS), n: 0 }; this.blocks.set(idx, b); }
      if (o <= b.n) {
        b.d.set(u8.subarray(off, off + n), o);
        if (o + n > b.n) b.n = o + n;
      }
      off += n;
    }
    if (this.blocks.size * BS > this.max) this.evict();
  },
  evict: function () {
    var w = Math.floor(this.want / BS), arr = [];
    this.blocks.forEach(function (b, i) { arr.push(i); });
    // farthest behind the reading point goes first, then farthest ahead
    arr.sort(function (a, b) {
      var da = a < w ? w - a : (a - w) / 4, db = b < w ? w - b : (b - w) / 4;
      return db - da;
    });
    var cur = this.cur ? Math.floor(this.cur.pos / BS) : -1;
    for (var k = 0; k < arr.length && this.blocks.size * BS > this.max * 0.85; k++)
      if (arr[k] !== cur && arr[k] !== w) this.blocks.delete(arr[k]);
  },
  read: async function (pos, len, put) {
    this.want = pos;
    for (;;) {
      if (this.aborted) return -2;
      if (this.size && pos >= this.size) return 0;
      var idx = Math.floor(pos / BS), o = pos - idx * BS, b = this.blocks.get(idx);
      if (b && b.n > o) {
        var n = Math.min(len, b.n - o);
        put(b.d.subarray(o, o + n));
        this.want = pos + n;
        if (this.cur && this.cur.pos - this.want < this.ahead) this.wake();
        return n;
      }
      if (this.err) { var e = this.err; this.lastErr = e; this.err = null; this.stopCur(); return -1; }
      var c = this.cur;
      if (c && c.eof && pos >= c.pos) return 0;
      var near = c && !c.eof && c.pos <= pos && pos - c.pos < 1.5 * 1048576;
      if (!near) {
        if (!this.seekable && c) { this.lastErr = { code: 'norange', message: 'This link does not allow jumping' }; return -1; }
        this.fails = 0;
        this.start(idx * BS + (b ? b.n : 0));
      }
      await this.wait(2000);
    }
  },
  abort: function () { this.aborted = true; this.wake(); },
  resume: function () { this.aborted = false; this.err = null; },
  close: function () { this.aborted = true; this.stopCur(); this.blocks.clear(); this.wake(); },
  speed: function () { return this.sp.v; }
};

function FileSource(file) {
  this.file = file; this.size = file.size; this.seekable = true; this.bytes = 0; this.aborted = false;
  this.a = -1; this.b = null; this.type = file.type || '';
}
FileSource.prototype = {
  open: async function () { return this; },
  read: async function (pos, len, put) {
    if (this.aborted) return -2;
    if (pos >= this.size) return 0;
    if (!this.b || pos < this.a || pos >= this.a + this.b.length) {
      try {
        this.b = new Uint8Array(await this.file.slice(pos, pos + 2097152).arrayBuffer());
      } catch (e) { this.lastErr = { code: 'file', message: 'The file cannot be read any more' }; return -1; }
      this.a = pos;
      this.bytes += this.b.length;
    }
    var o = pos - this.a, n = Math.min(len, this.b.length - o);
    put(this.b.subarray(o, o + n));
    return n;
  },
  abort: function () { this.aborted = true; }, resume: function () { this.aborted = false; },
  close: function () { this.aborted = true; this.b = null; }, speed: function () { return 0; }
};

/* ------------------------------------------------------ WebAssembly module */

function hasJspi() {
  return typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function';
}

/* once only, also when a film is opened while the engine is still loading */
var loading = null;
function loadModule(m) {
  if (!loading) loading = loadNow(m).catch(function (e) { loading = null; throw e; });
  return loading;
}
async function loadNow(m) {
  var kind = m.build || (hasJspi() ? 'jspi' : 'async');
  var file = m.base + 'dp-' + kind + '.js' + (m.v ? '?v=' + m.v : '');
  importScripts(file);
  M = await self.DP({
    locateFile: function (p) { return m.base + p + (m.v ? '?v=' + m.v : ''); },
    dpRead: function (buf, len, pos) {
      return io.read(pos, len, function (u8) { M.HEAPU8.set(u8, buf); });
    },
    dpBegin: function (tr, total, start, end, dts, key, init) {
      part[tr] = { b: new Uint8Array(total), o: 0, m: { ev: 'seg', gen: gen, track: tr, init: !!init, start: start, end: end, dts: dts, key: !!key } };
    },
    dpData: function (tr, p, len) {
      var s = part[tr];
      s.b.set(M.HEAPU8.subarray(p, p + len), s.o);
      s.o += len;
      if (s.o >= s.b.length) {
        part[tr] = null;
        s.m.data = s.b.buffer;
        post(s.m, [s.m.data]);
      }
    },
    dpVideoPacket: function (p, len, pts, dur, key) {
      var d = M.HEAPU8.slice(p, p + len);
      var m = { cmd: 'vpkt', gen: gen, pts: pts, dur: dur, key: !!key, data: d.buffer };
      if (vport) vport.postMessage(m, [d.buffer]); else post(m, [d.buffer]);
    },
    dpSub: function (st, kind, start, dur, p, len) {
      var u = M.HEAPU8.subarray(p, p + len);
      if (kind === 3) {
        var c = u.slice();
        post({ ev: 'sub', gen: gen, st: st, kind: kind, start: start, dur: dur, data: c.buffer }, [c.buffer]);
      } else
        post({ ev: 'sub', gen: gen, st: st, kind: kind, start: start, dur: dur, text: td.decode(u) });
    },
    dpRect: function (n, x, y, w, h, p, forced) {
      var d = new Uint8ClampedArray(w * h * 4);
      d.set(M.HEAPU8.subarray(p, p + w * h * 4));
      rects.push({ x: x, y: y, w: w, h: h, d: d.buffer, forced: !!forced });
    },
    dpLog: function (l, s) { post({ ev: 'log', level: l, text: s }); },
    print: function (s) { post({ ev: 'log', level: 32, text: s }); },
    printErr: function (s) { post({ ev: 'log', level: 16, text: s }); }
  });
  M._dp_loglevel(m.log || 16);
  M.kind = kind;
}

/* functions that may have to wait for the network */
function acall(name, args) {
  if (M.kind === 'jspi') return M['_' + name].apply(null, args);
  return M.ccall(name, 'number', args.map(function () { return 'number'; }), args, { async: true });
}
function errText(r) { return M.UTF8ToString(M._dp_strerror(r)); }
function errObj(r, what) {
  var e = io && io.lastErr;
  if (io) io.lastErr = null;
  if (e) return { code: e.code, status: e.status, message: e.message };
  return { code: 'ffmpeg', num: r, message: (what ? what + ': ' : '') + errText(r) };
}
function cstr(s) {
  var n = M.lengthBytesUTF8(s) + 1, p = M._dp_malloc(n);
  M.stringToUTF8(s, p, n);
  return p;
}
function withBytes(buf, fn) {
  var u = new Uint8Array(buf), p = M._dp_malloc(u.length);
  M.HEAPU8.set(u, p);
  try { return fn(p, u.length); } finally { M._dp_free(p); }
}

/* -------------------------------------------------------------- main role */

async function openIt(m) {
  await loadModule(m);
  io = m.file ? new FileSource(m.file) : new HttpSource(m.url, m);
  await io.open();
  var f = m.format || '';
  var p = cstr(f);
  var r = await acall('dp_open', [io.size, io.seekable ? 1 : 0, p, m.probe || 0, m.analyze || 0]);
  M._dp_free(p);
  if (r < 0) throw errObj(r, 'open');
  var info = JSON.parse(M.UTF8ToString(M._dp_info()));
  info.size = io.size; info.seekable = io.seekable; info.live = !!io.live;
  info.mimeFromServer = io.type; info.build = M.kind; info.speed = io.speed();
  return info;
}

function audioArgs(a) {
  return [a.idx, a.mode, a.channels || 2, a.center == null ? 0.707 : a.center, a.surround == null ? 0.707 : a.surround,
    a.lfe == null ? 0 : a.lfe, a.gain || 1, a.night ? 1 : 0];
}

function setAudio(a) {
  if (M._dp_fx) M._dp_fx(a.bass || 0, a.treble || 0, a.voice || 0, a.mud || 0, a.width || 0, a.level || 0);
  var r = M._dp_audio.apply(null, audioArgs(a));
  if (r < 0) throw errObj(r, 'audio');
}

async function pump() {
  if (pumping || closed) return;
  pumping = true;
  try {
    while (!closed && target >= 0) {
      var g0 = gen, r;
      r = await lock(function () {
        if (g0 !== gen || closed || io.aborted) return -9999;
        return acall('dp_pump', [target, 30]);
      });
      if (closed) break;
      if (g0 !== gen || r === -9999) { if (io.aborted) break; continue; }
      if (r === 1) break;
      if (r === 2) { post({ ev: 'eof', gen: gen }); target = -1; break; }
      if (r < 0) {
        if (io.aborted) break;
        post({ ev: 'error', gen: gen, error: errObj(r, 'read') });
        target = -1;
        break;
      }
      await breathe();
    }
  } catch (e) {
    post({ ev: 'error', gen: gen, error: { code: 'crash', message: String(e && e.message || e) } });
  }
  pumping = false;
}

var statTimer = 0;
var vport = null;

var main = {
  open: async function (m) {
    // before opening: the page must see that data comes, or a slow film looks like a hanging one
    if (!statTimer) statTimer = setInterval(function () {
      if (io) post({ ev: 'net', bytes: io.bytes, speed: io.speed() });
    }, 1000);
    var info = await lock(function () { return openIt(m); });
    return { info: info };
  },
  video: function (m) {
    return lock(function () {
      if (m.port) { vport = m.port; }
      var r = M._dp_video(m.idx, m.dv ? 1 : 0, m.raw ? 1 : 0);
      if (r < 0) throw errObj(r, 'video');
      return {};
    });
  },
  audio: function (m) {
    return lock(function () {
      setAudio(m);
      return {};
    });
  },
  // jump: also used to start and to change tracks (m.audio / m.video)
  seek: async function (m) {
    gen = m.gen;
    target = -1;
    io.abort();
    return lock(async function () {
      if (m.gen !== gen) return { stale: true };
      io.resume();
      var r;
      if (m.video) {
        if (m.video.port) vport = m.video.port;
        r = M._dp_video(m.video.idx, m.video.dv ? 1 : 0, m.video.raw ? 1 : 0);
        if (r < 0) throw errObj(r, 'video');
      }
      if (m.audio) setAudio(m.audio);
      if (vport) vport.postMessage({ cmd: 'vflush', gen: gen, t: m.t });
      M._dp_floor(m.floor == null ? m.t : m.floor);
      if (!m.first || m.t > 0.01) {
        r = await acall('dp_seek', [m.t]);
        if (io.aborted || m.gen !== gen) return { stale: true };
        if (r < 0) throw errObj(r, 'jump');
      }
      target = m.until;
      setTimeout(pump, 0);
      return {};
    });
  },
  until: function (m) {
    if (m.gen !== gen) return {};
    target = m.t;
    pump();
    return {};
  },
  codecpar: function (m) {
    return lock(function () {
      var p = M._dp_codecpar(m.idx), n = M._dp_codecpar_size();
      var d = M.HEAPU8.slice(p, p + n);
      return { data: d.buffer };
    });
  },
  extradata: function (m) {
    return lock(function () {
      var p = M._dp_extradata(m.idx), n = M._dp_extradata_size(m.idx);
      return { data: n > 0 ? M.HEAPU8.slice(p, p + n).buffer : new ArrayBuffer(0) };
    });
  },
  flags: function () {
    return lock(function () { return { hdr10plus: !!M._dp_hdr10plus(), audioErrors: M._dp_audio_errors() }; });
  },
  close: function () {
    closed = true;
    target = -1;
    clearInterval(statTimer);
    if (io) io.close();
    setTimeout(function () { self.close(); }, 50);
    return {};
  }
};

/* --------------------------------------------------------------- aux role */

var rects = [];
var vq = [], vgen = 0, credits = 0, vbusy = false, vopen = false, vmin = -1, vnow = 0, vspeed = 0, vlate = 0, vwaitKey = true, vend = false;

function grab(ptr, bytes) { return M.HEAPU8.slice(ptr, ptr + bytes).buffer; }

function takeFrames() {
  var n = 0;
  for (;;) {
    var r = M._vd_recv();
    if (r === 2) return -2;
    if (r <= 0) return n;
    var o = M._vd_out() >> 2, H = M.HEAP32;
    var pts = M._vd_pts();
    if (pts >= 0 && pts < vmin - 0.001) continue;        // before the jump target
    var w = H[o], h = H[o + 1], ch = -(-h >> H[o + 4]);
    var l0 = H[o + 8], l1 = H[o + 9], l2 = H[o + 10];
    if (l0 < 0 || l1 < 0 || l2 < 0) continue;
    var y = grab(H[o + 5], l0 * h), u = grab(H[o + 6], l1 * ch), v = grab(H[o + 7], l2 * ch);
    credits--;
    n++;
    post({
      ev: 'frame', gen: vgen, pts: pts, w: w, h: h, bits: H[o + 2], sx: H[o + 3], sy: H[o + 4],
      l: [l0, l1, l2], range: H[o + 11], space: H[o + 12], trc: H[o + 13], prim: H[o + 14],
      il: !!H[o + 15], tff: !!H[o + 16], sar: H[o + 18] > 0 && H[o + 17] > 0 ? H[o + 17] / H[o + 18] : 1, y: y, u: u, v: v
    }, [y, u, v]);
  }
}

async function vrun() {
  if (vbusy || !vopen) return;
  vbusy = true;
  while (credits > 0 && (vq.length || vend)) {
    var p = vq.shift(), t0 = performance.now(), r;
    if (!p) {
      vend = false;
      M._vd_send(0, 0, 0, 0);
      takeFrames();
      M._vd_flush();
      post({ ev: 'vend', gen: vgen });
      break;
    }
    if (p.gen !== vgen) continue;
    if (vwaitKey) { if (!p.key) continue; vwaitKey = false; }
    r = withBytes(p.data, function (ptr, len) { return M._vd_send(ptr, len, p.pts, p.key ? 1 : 0); });
    takeFrames();
    post({ ev: 'vstat', q: vq.length, ms: performance.now() - t0, pts: p.pts });
    await breathe();
  }
  vbusy = false;
}

function vport_msg(m) {
  if (m.cmd === 'vpkt') { if (m.gen === vgen || m.gen > vgen) { vgen = m.gen; vq.push(m); vrun(); } }
  else if (m.cmd === 'vflush') {
    vgen = m.gen; vq = []; vmin = m.t; vwaitKey = true; vend = false;
    if (vopen) M._vd_flush();
    post({ ev: 'vreset', gen: vgen });
  }
}

var aux = {
  load: async function (m) { await loadModule(m); return { build: M.kind }; },
  vopen: function (m) {
    if (vopen) M._vd_close();
    var r = withBytes(m.par, function (p, n) { return M._vd_open(p, n); });
    if (r < 0) throw { code: 'decoder', message: 'No software decoder for this format' };
    vopen = true;
    credits = m.credits || 10;
    if (m.port) { m.port.onmessage = function (e) { vport_msg(e.data); }; }
    return {};
  },
  credit: function (m) { if (m.gen === vgen) { credits += m.n; vrun(); } return {}; },
  setcredit: function (m) { credits = m.n; vrun(); return {}; },
  speed: function (m) { vspeed = m.level; M._vd_speed(m.level); return {}; },
  vfinish: function (m) { if (m.gen === vgen) { vend = true; vrun(); } return {}; },
  sopen: function (m) {
    var r = withBytes(m.par, function (p, n) { return M._sd_open(p, n); });
    if (r < 0) throw { code: 'decoder', message: 'This subtitle type is not supported' };
    return {};
  },
  sdec: function (m) {
    rects = [];
    var n = withBytes(m.data, function (p, l) { return M._sd_decode(p, l, m.pts); });
    var t = M._sd_times() >> 3, F = M.HEAPF64;
    return { n: n, from: F[t], to: F[t + 1], w: F[t + 2], h: F[t + 3], rects: rects, pts: m.pts,
      _t: rects.map(function (r) { return r.d; }) };
  },
  sflush: function () { M._sd_flush(); return {}; },
  close: function () { setTimeout(function () { self.close(); }, 20); return {}; }
};

self.onmessage = function (e) {
  var m = e.data, h = main[m.cmd] || null;
  if (m.role === 'aux') h = aux[m.cmd];
  if (!h) return;
  Promise.resolve().then(function () { return h(m); }).then(function (r) {
    if (m.id == null) return;
    var t = [];
    if (r && r._t) { t = r._t; delete r._t; }
    else if (r && r.data instanceof ArrayBuffer) t = [r.data];
    post({ ev: 'reply', id: m.id, ok: true, r: r }, t);
  }, function (er) {
    var x = er && er.code ? er : { code: 'crash', message: String(er && er.message || er) };
    if (m.id != null) post({ ev: 'reply', id: m.id, ok: false, error: x });
    else post({ ev: 'error', gen: m.gen, error: x });
  });
};
