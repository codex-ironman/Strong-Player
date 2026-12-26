/* engines.js - the other ways to play, next to the direct engine:
 *   hw      the browser opens the link itself
 *   hls     live channels and .m3u8 links
 *   server  last resort: the server changes only what this device cannot play */
import { Emitter, sleep } from './engine/util.js';
import { IS_APPLE, mediaSourceClass } from './engine/direct.js';

/** wait until the <video> knows the film, or fails */
function ready(video, ms, signal) {
  return new Promise((ok, no) => {
    const off = () => { clearTimeout(t); video.removeEventListener('loadedmetadata', good); video.removeEventListener('error', bad); };
    const good = () => { off(); ok(); };
    const bad = () => { off(); const e = video.error; no({ code: e && e.code === 2 ? 'network' : 'unsupported', message: (e && e.message) || 'The browser cannot open this video' }); };
    const t = setTimeout(() => { off(); no({ code: 'timeout', message: 'The video did not start' }); }, ms);
    video.addEventListener('loadedmetadata', good);
    video.addEventListener('error', bad);
    if (signal) signal.push(() => { off(); no({ code: 'closed', message: 'closed' }); });
  });
}
/* The server has two addresses: a fast one straight to it, and the one of this page (through Cloudflare).
 * The fast one is tried once; when a network blocks it, everything goes through the other. */
let fast = null, fastAt = 0;
export async function reach(u, near) {
  if (!near || !/^https?:/i.test(u) || new URL(u).origin === location.origin) return near || u;
  if (!fast || Date.now() - fastAt > 900e3) {
    fastAt = Date.now();
    const c = new AbortController(), t = setTimeout(() => c.abort(), 5000);
    fast = fetch(new URL('/x/ok', u), { signal: c.signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' }).then((r) => r.ok, () => false).finally(() => clearTimeout(t));
  }
  return (await fast) ? u : near;
}
/** the relay address is made only when it is needed */
async function address(u) {
  if (typeof u !== 'function') return u;
  try { return await u(); } catch (e) { throw { code: 'network', message: String((e && e.message) || e) }; }
}
class Base extends Emitter {
  constructor(video, o) { super(); this.video = video; this.o = o; this.offset = 0; this.dead = false; this.stop_ = []; this.on_ = []; this.info = null; }
  listen(t, e, f) { t.addEventListener(e, f); this.on_.push([t, e, f]); }
  watch() {
    this.listen(this.video, 'error', () => {
      const e = this.video.error;
      if (e && !this.dead && this.info) this.emit('fatal', { code: e.code === 2 ? 'network' : 'decode', message: e.message || 'The device could not play this video' });
    });
  }
  buffered(t) {
    const b = this.video.buffered;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.3 && b.end(i) > t) return b.end(i);
    return t;
  }
  stats() { const t = this.video.currentTime; return { ahead: Math.max(0, this.buffered(t) - t), speed: 0, bytes: 0, relay: !!this.viaRelay }; }
  fonts() { return Promise.resolve([]); }
  destroy() {
    if (this.dead) return;
    this.dead = true;
    this.stop_.forEach((f) => f());
    this.on_.forEach(([t, e, f]) => t.removeEventListener(e, f));
  }
}
/* sound tracks that Safari shows for normal files and HLS */
function nativeTracks(video) {
  const a = video.audioTracks, out = [];
  if (a) for (let i = 0; i < a.length; i++) out.push({ i: 100 + i, t: 'a', codec: '', lang: a[i].language, title: a[i].label, disp: a[i].enabled ? 1 : 0, native: true });
  return out;
}
function nativeTexts(video) {
  const t = video.textTracks, out = [];
  if (t) for (let i = 0; i < t.length; i++) if (/subtitles|captions|forced/.test(t[i].kind)) out.push({ i: 500 + i, t: 's', codec: 'mov_text', lang: t[i].language, title: t[i].label, disp: t[i].kind === 'forced' ? 0x40 : 0, text: 1, styled: 0 });
  return out;
}
function pickNative(video, i) { const a = video.audioTracks; if (a) for (let k = 0; k < a.length; k++) a[k].enabled = 100 + k === i; }

export class NativeEngine extends Base {
  constructor(video, o) { super(video, o); this.name = 'hw'; }
  async load() {
    const v = this.video, o = this.o;
    const tries = [];
    if (o.file) { this.objUrl = URL.createObjectURL(o.file); tries.push([this.objUrl, false]); }
    else {
      if (o.url && !o.relayOnly) tries.push([o.url, false]);
      if (o.relayUrl) tries.push([o.relayUrl, true]);
    }
    let last;
    for (const [where, relay] of tries) {
      try {
        const u = await address(where);
        if (this.dead) throw { code: 'closed', message: 'closed' };
        v.removeAttribute('crossorigin');
        // sound effects need permission from the other site: ask for it when it is known to give it
        if (!relay && !o.file && o.cors) v.crossOrigin = 'anonymous';
        v.src = u;
        v.load();
        await ready(v, 30000, this.stop_);
        this.viaRelay = relay;
        last = null;
        break;
      } catch (e) { last = e; if (this.dead) throw { code: 'closed', message: 'closed' }; this.emit('note', { step: relay ? 'relay' : 'direct', error: e }); }
    }
    if (last || !tries.length) throw last || { code: 'nosource', message: 'There is nothing to play' };
    if (o.start > 0.5) v.currentTime = o.start;
    this.make();
    let wait;
    const again = () => { clearTimeout(wait); wait = setTimeout(() => { if (!this.dead) { this.make(); this.emit('info', this.info); } }, 80); };
    if (v.audioTracks) this.listen(v.audioTracks, 'addtrack', again);
    if (v.textTracks) this.listen(v.textTracks, 'addtrack', again);
    this.watch();
    this.emit('info', this.info);
    return this.info;
  }
  make() {
    const v = this.video, as = nativeTracks(v);
    this.info = { format: 'browser', duration: isFinite(v.duration) ? v.duration : 0, live: v.duration === Infinity, native: true, best: [0, -1], chapters: [],
      streams: [{ i: 0, t: 'v', codec: '', w: v.videoWidth, h: v.videoHeight, disp: 1 }, ...as, ...nativeTexts(v)] };
    const on = as.find((x) => x.disp);
    this.ai = on ? on.i : as.length ? as[0].i : -1;
  }
  /** subtitles inside the file: Safari draws them itself */
  useSub(st) { const t = this.video.textTracks; for (let i = 0; i < t.length; i++) t[i].mode = 500 + i === st ? 'showing' : 'disabled'; }
  selectAudio(i) { this.ai = i; pickNative(this.video, i); return Promise.resolve(); }
  destroy() { super.destroy(); if (this.objUrl) URL.revokeObjectURL(this.objUrl); }
}

let hlsLib;
const loadHls = () => (hlsLib = hlsLib || import('./vendor/hls.min.mjs').then((m) => m.default || m.Hls));

/** HLS: hls.js where possible, the browser itself on iPhone and in Safari */
export class HlsEngine extends Base {
  constructor(video, o) { super(video, o); this.name = o.server ? 'server' : 'hls'; this.offset = o.offset || 0; this.levels = []; }
  async load() {
    const urls = [];
    if (this.o.url && !this.o.relayOnly) urls.push([this.o.url, false]);
    if (this.o.relayUrl) urls.push([this.o.relayUrl, true]);
    let last;
    for (const [where, relay] of urls) {
      try {
        const u = await address(where);
        if (this.dead) throw { code: 'closed', message: 'closed' };
        this.viaRelay = relay;
        // Safari can also play HLS from other sites that give no permission, so it goes first there
        if (IS_APPLE && !this.o.forceJs && this.video.canPlayType('application/vnd.apple.mpegurl')) await this.native(u);
        else await this.js(u);
        last = null;
        break;
      } catch (e) { last = e; if (this.dead) throw { code: 'closed', message: 'closed' }; this.emit('note', { step: relay ? 'relay' : 'direct', error: e }); }
    }
    if (last || !urls.length) throw last || { code: 'nosource', message: 'There is nothing to play' };
    this.watch();
    this.emit('info', this.info);
    return this.info;
  }
  async native(u) {
    const v = this.video;
    v.disableRemotePlayback = false;
    v.removeAttribute('crossorigin');
    v.src = u;
    v.load();
    await ready(v, 30000, this.stop_);
    if (this.o.start > 0.5) v.currentTime = this.o.start;
    this.isNative = true;
    this.make(nativeTracks(v));
    if (v.audioTracks) this.listen(v.audioTracks, 'addtrack', () => { this.make(nativeTracks(v)); this.emit('info', this.info); });
  }
  make(as) {
    const v = this.video, live = v.duration === Infinity || !!this.live;
    this.info = Object.assign({ format: 'hls', duration: live ? 0 : v.duration || 0, live, best: [0, -1], chapters: [],
      streams: [{ i: 0, t: 'v', codec: '', w: v.videoWidth, h: v.videoHeight, disp: 1 }, ...as] }, this.o.info || {});
    if (this.o.info) this.ai = this.o.ai; else { const on = as.find((x) => x.disp); this.ai = on ? on.i : as.length ? as[0].i : -1; }
  }
  async js(u) {
    const Hls = await loadHls();
    if (!Hls || !Hls.isSupported()) throw { code: 'nomse', message: 'This browser cannot play HLS' };
    if (this.hls) this.hls.destroy();
    const hls = this.hls = new Hls({
      enableWorker: true, workerPath: new URL('./vendor/hls.worker.js', import.meta.url).href, renderTextTracksNatively: false,
      backBufferLength: 40, maxBufferLength: 40, maxMaxBufferLength: 90, maxBufferSize: 90 * 1048576, startPosition: this.o.start > 0.5 ? this.o.start : -1,
      manifestLoadingMaxRetry: 2, levelLoadingMaxRetry: 5, fragLoadingMaxRetry: 6, capLevelToPlayerSize: false, ...(this.o.hls || {})
    });
    await new Promise((ok, no) => {
      this.stop_.push(() => no({ code: 'closed', message: 'closed' }));
      let ups = 0, tries = [], calmDown = 0;
      this.stop_.push(() => clearTimeout(calmDown));
      hls.on(Hls.Events.ERROR, (e, d) => {
        this.emit('log', { level: d.fatal ? 16 : 24, text: 'hls ' + d.type + ' ' + d.details });
        if (!d.fatal) return;
        // live TV: a piece can be missing or broken for a moment, so go on at the newest place instead of giving up
        if ((this.live || (!this.info && /^frag/.test(d.details))) && !this.o.server) {
          const now = Date.now();
          tries = tries.filter((t) => now - t < 90000);
          if (tries.length < (this.info ? 8 : 3)) {
            tries.push(now);
            clearTimeout(calmDown);
            calmDown = setTimeout(() => {
              if (this.dead || this.hls !== hls) return;
              if (d.type === 'mediaError') hls.recoverMediaError();
              if (/^(manifest|level)/.test(d.details)) hls.loadSource(u);
              hls.startLoad(-1);
              if (this.info && !this.video.paused) this.video.play().catch(() => {});
            }, Math.min(500 * tries.length, 4000));
            return;
          }
        }
        if (d.type === 'mediaError' && ups++ < 2 && this.info) { hls.recoverMediaError(); return; }
        const er = { code: d.type === 'networkError' ? 'network' : /codec|bufferAdd/i.test(d.details) ? 'unsupported' : 'decode', message: d.details, status: d.response && d.response.code };
        if (this.info) this.emit('fatal', er); else no(er);
      });
      hls.on(Hls.Events.MANIFEST_PARSED, (e, d) => { this.levels = d.levels.map((l, i) => ({ id: i, h: l.height || 0, br: l.bitrate || 0, name: l.name || '' })); });
      hls.on(Hls.Events.LEVEL_LOADED, (e, d) => { this.live = d.details.live && !this.o.server; });
      hls.on(Hls.Events.LEVEL_SWITCHED, () => this.emit('quality'));
      hls.on(Hls.Events.INIT_PTS_FOUND, (e, d) => { if (this.shift == null) { this.shift = d.initPTS / d.timescale || 0; this.emit('shift', this.shift); } });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => { if (this.info && !this.o.info) { this.make(this.tracks()); this.emit('info', this.info); } });
      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (e, d) => { this.subs = d.subtitleTracks; if (this.info) { this.make(this.tracks()); this.emit('info', this.info); } });
      hls.on(Hls.Events.CUES_PARSED, (e, d) => {
        const n = /(\d+)$/.exec(d.track || '');
        const st = 500 + Math.max(0, hls.subtitleTrack >= 0 ? hls.subtitleTrack : n ? +n[1] : 0);
        for (const c of d.cues || []) this.emit('sub', { st, kind: 2, start: c.startTime, dur: c.endTime - c.startTime, text: '0,0,Default,,0,0,0,,' + (c.text || '').replace(/<[^>]*>/g, '').replace(/\n/g, '\\N') });
      });
      ready(this.video, 40000, this.stop_).then(ok, no);
      hls.loadSource(u);
      hls.attachMedia(this.video);
    });
    this.make(this.tracks());
  }
  tracks() {
    const h = this.hls;
    if (this.o.info || !h) return [];
    return (h.audioTracks || []).map((t, i) => ({ i: 100 + i, t: 'a', codec: t.audioCodec || '', lang: t.lang, title: t.name, disp: i === h.audioTrack ? 1 : 0, native: true }))
      .concat((h.subtitleTracks || []).map((t, i) => ({ i: 500 + i, t: 's', codec: 'webvtt', lang: t.lang, title: t.name, disp: t.forced ? 0x40 : 0, text: 1, styled: 0 })));
  }
  useSub(st) { if (this.hls) this.hls.subtitleTrack = st >= 500 ? st - 500 : -1; }
  selectAudio(i) { this.ai = i; if (this.hls) this.hls.audioTrack = i - 100; else pickNative(this.video, i); return Promise.resolve(); }
  setQuality(i) { if (this.hls) this.hls.currentLevel = i; }
  get quality() { return this.hls ? (this.hls.autoLevelEnabled ? -1 : this.hls.currentLevel) : -1; }
  stats() { const s = super.stats(); if (this.hls) s.speed = (this.hls.bandwidthEstimate || 0) / 8; return s; }
  destroy() { super.destroy(); if (this.hls) { this.hls.destroy(); this.hls = null; } }
}

/** The server opens the file and sends it in a form every device can play.
 *  what: 'copy' (picture untouched, new box and sound) or 'full' (new picture, at most 1080p) */
export class ServerEngine extends Emitter {
  constructor(video, o) { super(); this.video = video; this.o = o; this.name = 'server'; this.offset = 0; this.ai = -1; this.info = null; this.dead = false; }
  async api(path, body) {
    const r = await fetch('/x/convert' + path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw { code: j.code || 'server', message: j.error || 'The server could not open this video' };
    return j;
  }
  async load() { this.want = this.o.audioIndex; await this.begin(this.o.start || 0); return this.info; }
  async begin(t) {
    const old = this.id, n = this.n = (this.n || 0) + 1;
    if (this.hls) { this.hls.destroy(); this.hls = null; }
    clearTimeout(this.subT);
    const j = await this.api('/start', { url: this.o.url, headers: this.o.headers, name: this.o.name, title: this.o.title, start: t, what: this.o.what, audio: this.want, langs: this.o.langs, can: this.o.can, height: this.o.height || 1080, apple: IS_APPLE && !mediaSourceClass(), old });
    if (this.dead || n !== this.n) { this.api('/stop', { id: j.id }).catch(() => {}); throw { code: 'closed', message: 'closed' }; }
    this.id = j.id;
    this.job = j;
    this.offset = j.start;
    // picture subtitles stay behind: only text can travel next to the picture
    this.info = Object.assign({ chapters: [], best: [0, -1] }, j.info, { server: j.what, streams: j.info.streams.filter((s) => s.t !== 's' || j.subs.includes(s.i)) });
    this.ai = j.audio;
    const url = await reach(j.url, j.near), at = Math.max(0, t - j.start);
    this.base = new URL('.', new URL(url, location.href)).href;
    if (this.dead || n !== this.n) throw { code: 'closed', message: 'closed' };
    const e = this.hls = new HlsEngine(this.video, { url, server: true, start: at, info: this.info, ai: j.audio, offset: j.start, hls: { liveSyncDurationCount: 1e6, liveMaxLatencyDurationCount: Infinity, startPosition: at, maxBufferLength: 60 } });
    e.on('fatal', (x) => { if (this.hls === e) this.emit('fatal', x); });
    e.on('log', (x) => this.emit('log', x));
    // hls.js puts the first piece at 0, whatever time is written inside: keep our clock exact
    e.on('shift', (x) => { if (this.hls === e) this.offset = e.offset = j.start + x; });
    await e.load();
    this.emit('info', this.info);
    if (this.st >= 0) this.useSub(this.st);
  }
  /** text subtitles: the server writes them while it reads the film, so ask again now and then */
  useSub(st) {
    clearTimeout(this.subT);
    this.st = st;
    const j = this.job, i = j ? j.subs.indexOf(st) : -1;
    if (st < 0 || i < 0) return;
    let have = 0;
    const next = async () => {
      if (this.dead || this.st !== st || this.job !== j) return;
      let more = 4000;
      try {
        const r = await fetch(this.base + 's' + st + '.srt', { credentials: 'omit', cache: 'no-store', headers: have ? { Range: `bytes=${have}-` } : {} });
        if (r.status === 200 || r.status === 206) {
          const b = new Uint8Array(await r.arrayBuffer());
          // only whole blocks; the last one may still be growing
          let e = b.length;
          while (e > 1 && !(b[e - 1] === 10 && b[e - 2] === 10)) e--;
          if (e > 1 && this.st === st && this.job === j) {
            have += e;
            for (const x of new TextDecoder().decode(b.subarray(0, e)).split(/\n\n+/)) {
              const m = /(\d+):(\d\d):(\d\d)[,.](\d{3}) --> (\d+):(\d\d):(\d\d)[,.](\d{3})[^\n]*\n([\s\S]+)/.exec(x);
              if (!m) continue;
              const a = +m[1] * 3600 + +m[2] * 60 + +m[3] + m[4] / 1000, z = +m[5] * 3600 + +m[6] * 60 + +m[7] + m[8] / 1000;
              this.emit('sub', { st, kind: 2, start: j.subStart + a, dur: z - a, text: '0,0,Default,,0,0,0,,' + m[9].replace(/<(\/?)([ibu])>/gi, (y, c, k) => `{\\${k.toLowerCase()}${c ? 0 : 1}}`).replace(/<[^>]*>/g, '').trim().replace(/\n/g, '\\N') });
            }
          }
        } else if (r.status !== 204) more = 8000;
      } catch (e) { more = 8000; }
      this.subT = setTimeout(next, more);
    };
    next();
  }
  /** true when the browser can jump there itself */
  inside(t) {
    const x = t - this.offset, s = this.video.seekable;
    for (let i = 0; i < s.length; i++) if (x >= s.start(i) - 0.1 && x <= s.end(i) - 0.5) return true;
    return false;
  }
  async seek(t) {
    if (this.inside(t)) { this.video.currentTime = t - this.offset; return; }
    clearTimeout(this.wait);
    await new Promise((r) => { this.wait = setTimeout(r, 250); });
    if (this.dead) return;
    const play = !this.video.paused;
    this.emit('busy', t);
    try { await this.begin(t); if (play) await this.video.play().catch(() => {}); } catch (e) { if (e.code !== 'closed') this.emit('fatal', e); }
  }
  selectAudio(i) { this.want = i; return this.seek2(); }
  async seek2() { const t = this.offset + this.video.currentTime, play = !this.video.paused; this.emit('busy', t); try { await this.begin(t); if (play) await this.video.play().catch(() => {}); } catch (e) { if (e.code !== 'closed') this.emit('fatal', e); } }
  buffered(t) { return this.hls ? this.hls.buffered(t) : t; }
  stats() { return this.hls ? this.hls.stats() : { ahead: 0, speed: 0 }; }
  fonts() { return Promise.resolve([]); }
  destroy() {
    if (this.dead) return;
    this.dead = true;
    clearTimeout(this.wait);
    clearTimeout(this.subT);
    if (this.hls) this.hls.destroy();
    if (this.id) navigator.sendBeacon ? navigator.sendBeacon('/x/convert/stop', new Blob([JSON.stringify({ id: this.id })], { type: 'application/json' })) : this.api('/stop', { id: this.id }).catch(() => {});
  }
}
export { sleep };

// EME owns the protected frames. Never pass DRM configuration to a relay.
export class DrmEngine extends Base {
  async load() {
    const { drm, url, start } = this.o;
    if (!window.isSecureContext || !navigator.requestMediaKeySystemAccess)
      throw { code: 'drm', message: 'DRM needs HTTPS and a browser with protected playback enabled.' };
    try {
      await import('./vendor/shaka.js');
      if (this.dead) return;
      const shaka = window.shaka;
      shaka.polyfill.installAll();
      const p = this.player = new shaka.Player();
      await p.attach(this.video);
      if (this.dead) return;
      const config = { preferredKeySystems: [drm.system] };
      if (drm.clearKeys) config.clearKeys = drm.clearKeys;
      else config.servers = { [drm.system]: drm.licenseUrl };
      if (!p.configure({ drm: config })) throw Error();
      p.getNetworkingEngine().registerRequestFilter((type, req) => {
        if (type === shaka.net.NetworkingEngine.RequestType.LICENSE && drm.licenseUrl)
          req.uris = [drm.licenseUrl];
      });
      this.listen(p, 'error', e => {
        if (this.info && e.detail.severity === 2) this.emit('fatal', this.failure(e.detail));
      });
      const path = new URL(url).pathname;
      await p.load(url, start || null, this.o.mime || (/\.mpd$/i.test(path) ? 'application/dash+xml' :
        /\.m3u8$/i.test(path) ? 'application/x-mpegurl' : undefined));
      if (this.dead) return;
      this.listen(p, 'variantchanged', () => this.update());
      this.listen(p, 'adaptation', () => this.update());
      this.update();
    } catch (err) { throw this.failure(err); }
  }
  failure(err) {
    const code = Number(err.code) || 0;
    return { code: 'drm', message: 'DRM playback failed (' + code + '). ' +
      (code === 6001 || code === 6000 ? 'Check browser support for this DRM system.' :
       'Check the stream, license, access rights and CORS permissions.') };
  }
  update() {
    const p = this.player, tracks = p.getVariantTracks(), active = tracks.find(t => t.active) || {};
    this.audio = [...new Map(tracks.filter(t => t.audioId != null).map(t => [t.audioId,t])).values()];
    this.ai = this.audio.findIndex(t => t.audioId === active.audioId) + 100;
    const streams = this.audio.map((t,i) => ({ i:100+i,t:'a',lang:t.language,title:t.label,codec:t.audioCodec,ch:t.channelsCount,disp:t.audioId === active.audioId }));
    streams.unshift({ i:0,t:'v',codec:active.videoCodec || '',w:active.width,h:active.height,disp:1 });
    this.info = { format:'drm', live:p.isLive(), duration:p.isLive() ? 0 : this.video.duration, streams, best:[0,-1], chapters:[] };
    this.emit('info', this.info);
  }
  async selectAudio(i) {
    const track = this.audio[i-100];
    if (track) this.player.selectAudioLanguage(track.language, track.roles[0], track.channelsCount);
  }
  destroy() {
    super.destroy();
    if (this.player) return this.player.destroy();
  }
}
