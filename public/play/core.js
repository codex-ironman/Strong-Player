import { source } from './drm.js';
/* core.js - the player without any buttons: picks the best way to play, repairs problems, keeps the settings. */
import { Emitter, clamp, sleep, langMatch, langName } from './engine/util.js';
import { DirectEngine, IS_APPLE, IS_PHONE, DV_WINDOWS, chooseAudio, can } from './engine/direct.js';
import { SoftVideo } from './engine/soft.js';
import { Painter } from './engine/gl.js';
import { DrmEngine, NativeEngine, HlsEngine, ServerEngine, reach } from './engines.js';
import { Subs } from './subs.js';
import { WebSound, soundPlan, isPlain } from './sound.js';
import { memory } from './prefs.js';

const q = new URLSearchParams(location.search);
export const KIND_NAMES = { drm: 'DRM', hw: 'HW', 'hw+': 'HW+', sw: 'SW', hls: 'HLS', server: 'Server', copy: 'Server', full: 'Server' };
/** links and keys never go into the log */
export const safe = (s) => String(s).replace(/\b(https?|magnet|blob):\/?\/?([^/\s"'?]*)[^\s"']*/gi, (m, p, h) => p + '://' + h + '/…');

/** what this device can decode, so the server never sends a picture that stays black */
const CODECS = () => [['h264', 'avc1.640028'], ['h26410', 'avc1.6e0028'], ['hevc', 'hvc1.2.4.L153.B0'], ['av1', 'av01.0.08M.10']].filter(([, c]) => can(`video/mp4; codecs="${c}"`)).map(([n]) => n);
const HOSTS = 'strong.relayhosts.v1';
const hosts = {
  all() { try { return JSON.parse(localStorage.getItem(HOSTS) || '{}'); } catch (e) { return {}; } },
  // one failure can be a short Wi-Fi problem: 10 minutes through the server, 3 days only when it happens again
  has(h) { const x = this.all()[h]; return Array.isArray(x) && Date.now() - x[0] < (x[1] > 1 ? 3 * 86400e3 : 600e3); },
  add(h) { const a = this.all(), x = a[h]; a[h] = [Date.now(), Array.isArray(x) && Date.now() - x[0] < 3 * 86400e3 ? x[1] + 1 : 1]; try { localStorage.setItem(HOSTS, JSON.stringify(a)); } catch (e) {} }
};
const host = (u) => { try { return new URL(u, location.href).host; } catch (e) { return ''; } };

export class Player extends Emitter {
  /** o: { stage, video, gl, subBox, assBox, pic, prefs } */
  constructor(o) {
    super();
    Object.assign(this, o);
    this.phase = 'idle';
    this.engine = null;
    this.src = null;
    this.zoom = 1; this.panX = 0; this.panY = 0;
    this.view = { yaw: 0, pitch: 0, roll: 0 };
    this.logs = [];
    this.box = { W: 0, H: 0 };
    this.ab = [null, null];
    this.compare = false; this.split = 0.5;
    this.rate = 1;
    this.buffering = false;
    this.errors = [];
    this.audioDelay = 0;
    this.me = Math.random().toString(36).slice(2) + Date.now().toString(36);
    this.subs = new Subs({
      box: this.subBox, assBox: this.assBox, picCanvas: this.pic, get: (k) => this.prefs.get(k),
      load: (u) => this.fetchFile(u), fps: () => (this.vinfo() || {}).fps || 0
    });
    this.subs.on('select', (t) => { const e = this.engine; if (e && e.info && e.useSub) e.useSub(t && t.kind === 'in' ? t.st : -1); });
    this.sound = WebSound.ok() && q.get('fx') !== 'wasm' ? new WebSound(this.video) : null;
    this.wire();
    this.prefs.on('change', (k) => this.onPref(k));
    new ResizeObserver(() => this.layout()).observe(this.stage);
    this.loop = this.loop.bind(this);
    this.vfc();
    setInterval(() => this.watchdog(), 1000);
  }
  /** everything about the picture right now, for the log */
  state() {
    const v = this.video, e = this.engine, r = [], f = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : {};
    for (let i = 0; i < v.buffered.length; i++) r.push(v.buffered.start(i).toFixed(1) + '-' + v.buffered.end(i).toFixed(1));
    return `phase ${this.phase} time ${v.currentTime.toFixed(1)} paused ${v.paused} ready ${v.readyState} net ${v.networkState} seeking ${v.seeking} size ${v.videoWidth}x${v.videoHeight} frames ${f.totalVideoFrames}/${f.droppedVideoFrames} loaded ${r.join(' ') || 'nothing'}${v.error ? ` error ${v.error.code} ${v.error.message}` : ''} picture ${(e && e.vmime) || ''} sound ${(e && e.plan && e.plan.mime) || ''} dv ${!!(e && e.dv)} effects ${!!this.fxOn} webaudio ${!!(this.sound && this.sound.on)} buffer ${(e && e.ms && e.ms.readyState) || ''}`;
  }
  /** some browsers hang without any error: find that out, tell the log, and try another way */
  watchdog() {
    const v = this.video, now = Date.now(), w = this.dog || (this.dog = {});
    if (!this.src || document.hidden || !['ready', 'loading'].includes(this.phase)) { w.run = null; return; }
    if (w.run !== this.run) { Object.assign(w, { run: this.run, t: v.currentTime, at: now, told: false, phase: this.phase, from: v.currentTime, fine: false }); return; }
    if (Math.abs(v.currentTime - w.t) > 0.05) {
      w.t = v.currentTime; w.at = now;
      // the first Dolby Vision on Windows is worth a line in the log: is it really shown?
      if (!w.fine && this.engine && this.engine.dv && !IS_APPLE && !this.dvTold && v.currentTime - w.from > 10) { w.fine = this.dvTold = true; this.log('Dolby Vision plays: ' + this.state()); this.tellLog(); }
      return;
    }
    if (this.phase === 'ready' && (v.paused && !this.wantPlay || v.ended || this.userPaused)) { w.at = now; return; }
    // the time for opening the file does not count as a hang: start counting when it is ready
    if (w.phase !== this.phase) { w.phase = this.phase; w.at = now; return; }
    // opening: as long as new data comes it is only slow
    const got = (this.engine && this.engine.bytes) || 0;
    if (this.phase === 'loading' && got !== w.got) { w.got = got; w.at = now; return; }
    const quiet = now - w.at;
    let ahead = 0;
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.3 && v.buffered.end(i) > v.currentTime) ahead = v.buffered.end(i) - v.currentTime;
    // the player of Windows can need more than 8 seconds to start
    const stuck = this.phase === 'ready' && !v.paused && ahead > 2 && quiet > (DV_WINDOWS ? 20000 : 8000);
    if (!w.told && (stuck || quiet > 25000)) { w.told = true; this.log((stuck ? 'the picture hangs: ' : 'nothing happens: ') + this.state()); this.tellLog(); }
    if (this.phase === 'loading' && quiet > 45000 && this.src.url && !['server', 'copy', 'full'].includes(this.plans[this.step]) && this.plans.length > this.step + 1) { this.log('opening hangs, trying another way'); this.nextWay(); return; }
    if (!stuck) return;
    if (this.dvFailed({ code: 'hang', message: 'the picture hangs' })) { this.emit('toast', 'Dolby Vision does not work here, going on with HDR10'); this.attempt(this.run = {}, this.time()); }
    else if (this.kind !== 'server' && this.plans.length > this.step + 1 && !(this.hangs > 1)) { this.hangs = (this.hangs || 0) + 1; this.nextWay(); }
    w.at = now;
  }
  log(s) {
    const l = new Date().toISOString().slice(11, 23) + ' ' + safe(typeof s === 'string' ? s : JSON.stringify(s));
    this.logs.push(l);
    if (this.logs.length > 600) this.logs.splice(0, 200);
    if (q.get('debug')) console.log(l);
  }

  /* ---------------------------------------------------------- the <video> */
  wire() {
    const v = this.video, on = (e, f) => v.addEventListener(e, f);
    on('play', () => { this.wantPlay = true; this.emit('state'); if (this.sound) this.sound.resume(); this.wake(true); });
    on('pause', () => { this.emit('state'); this.wake(false); this.onHiddenPause(); });
    on('playing', () => { this.setBuffering(false); this.emit('playing'); });
    on('waiting', () => { if (this.phase === 'ready') this.setBuffering(true); });
    on('seeking', () => { this.emit('time'); clearTimeout(this.seekT); this.seekT = setTimeout(() => { if (this.video.seeking) this.setBuffering(true); }, 180); });
    on('seeked', () => { this.seekTo = null; if (v.readyState > 2) this.setBuffering(false); this.emit('time'); });
    on('canplay', () => this.setBuffering(false));
    on('timeupdate', () => { this.emit('time'); this.checkTimes(); });
    on('durationchange', () => this.emit('time'));
    on('progress', () => this.emit('progress'));
    on('volumechange', () => this.emit('volume'));
    on('ratechange', () => this.emit('state'));
    on('resize', () => { this.layout(); this.emit('video'); });
    on('loadedmetadata', () => this.layout());
    on('ended', () => this.onEnded());
    on('enterpictureinpicture', () => this.emit('state'));
    on('leavepictureinpicture', () => this.emit('state'));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { this.wake(!v.paused); this.layout(); } });
  }
  setBuffering(b) { if (this.buffering !== b) { this.buffering = b; this.emit('buffering', b); } }
  async wake(on) {
    if (!('wakeLock' in navigator)) return;
    try {
      if (on && !this.lock) { this.lock = await navigator.wakeLock.request('screen'); this.lock.addEventListener('release', () => { this.lock = null; }); }
      else if (!on && this.lock) { const l = this.lock; this.lock = null; await l.release(); }
    } catch (e) { /* not allowed now */ }
  }
  onHiddenPause() {
    // the browser stops a video when you leave the page: go on when "play in background" is on
    if (document.hidden && this.prefs.get('background') && !this.userPaused && this.phase === 'ready') setTimeout(() => { if (document.hidden && !this.userPaused) this.video.play().catch(() => {}); }, 60);
  }

  /* ---------------------------------------------------------- opening */
  plan(src) {
    if (src.drm) return ['drm'];
    const m = src.force || this.prefs.get('engine'), u = (src.url || '').split(/[?#]/)[0].toLowerCase(), full = (src.url || '').toLowerCase();
    const srv = src.file || this.noServer ? [] : ['copy', 'full'];
    const hls = src.hls || /\.m3u8?$/.test(u) || /[/=.]m3u8([?&#]|$)/.test(full) || /mpegurl/i.test(src.mime || '');
    if (hls) return m === 'server' && srv.length ? srv : ['hls', ...srv];
    if (/\.mpd$/.test(u)) return srv.length ? srv : ['hw'];
    // Safari plays MP4 best by itself (Dolby Vision, Atmos, AirPlay); everything else goes through the direct engine
    const own = IS_APPLE && !src.headers && /\.(mp4|m4v|mov)$/i.test(src.name || u) && isPlain(soundPlan((k) => this.prefs.get(k)));
    const a = { auto: own ? ['hw', 'hw+'] : ['hw+', 'hw'], hw: ['hw', 'hw+'], 'hw+': ['hw+', 'hw'], sw: ['sw', 'hw+', 'hw'], server: srv.length ? [] : ['hw+', 'hw'] }[m] || ['hw+', 'hw'];
    return [...a, ...srv];
  }
  /** src: { url | file, name, title, sub, headers, start, id, memId, poster, live, subtitles } */
  async open(src) {
    try { src = source(src); }
    catch (error) { return this.refuse({title:'DRM'}, {code:'drm', message:error.message}); }
    const run = this.run = {};
    this.drop();
    this.src = src;
    this.hangs = 0;
    this.info = null;
    this.errors = [];
    this.step = 0;
    this.recovers = [];
    this.ab = [null, null];
    this.zoom = 1; this.panX = this.panY = 0;
    this.compare = false;
    this.mem = memory.get(src.memId || src.id);
    this.audioDelay = this.mem.audioDelay || 0;
    this.picked = false;
    this.userSub = false;
    this.subs.reset();
    this.subs.delay = this.mem.subDelay || 0;
    this.subs.addExternal(src.subtitles, true);
    this.rate = this.prefs.get('keepSpeed') ? this.prefs.get('speed') : 1;
    this.wantPlay = src.autoplay != null ? !!src.autoplay : this.prefs.get('autoplay');
    this.plans = this.plan(src);
    this.log(`open ${src.file ? 'file' : safe(src.url)} at ${Math.round(src.start || 0)} s, plan ${this.plans.join(' > ')}`);
    this.emit('source', src);
    await this.attempt(run, src.start || 0);
  }
  async attempt(run, t) {
    this.setPhase('loading');
    this.at = t;
    while (this.step < this.plans.length) {
      const kind = this.plans[this.step];
      const t0 = performance.now();
      try {
        await this.start(kind, t, run);
        if (run !== this.run) return;
        this.log(`${kind} opened in ${Math.round(performance.now() - t0)} ms${this.engine.viaRelay ? ' through the server' : ''}`);
        this.kind = this.engine.name === 'sw' ? 'sw' : kind;
        const want = this.at;
        this.setPhase('ready');
        this.applyAll();
        if (Math.abs(want - t) > 0.5) this.seek(want);       // the user moved on while the video was opening
        if (this.wantPlay) this.play();
        return;
      } catch (e) {
        if (run !== this.run || (e && e.code === 'closed')) return;
        const er = e && e.code ? e : { code: 'crash', message: String((e && e.message) || e) };
        // Dolby Vision was refused after all: the same film as HDR10
        if (this.dvFailed(er)) continue;
        this.errors.push(Object.assign({ kind }, er));
        this.log(`${kind} failed: ${er.code} ${er.status || ''} ${er.message}`);
        if (q.get('debug') && !(e && e.code)) console.error(e);
        // a live list without ".m3u8" in the link: play it as one
        if (er.code === 'hls' && !this.src.hls) { this.src.hls = true; this.errors.pop(); this.plans = this.plan(this.src); this.step = 0; continue; }
        // the link itself is gone: no other way can help
        if (er.code === 'http' && (er.status === 404 || er.status === 410)) break;
        this.step++;
      }
    }
    if (run === this.run) this.fail();
  }
  fail() {
    this.tellLog();
    this.drop();
    this.setPhase('error');
    this.emit('failed', this.errors.find((x) => x.code === 'direct') || this.errors[0] || { code: 'nosource', message: 'There is nothing to play' });
  }
  /** the control panel shows why a video did not play */
  tellLog() { if (!this.noServer) fetch('/x/log', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'text/plain' }, body: this.report() }).catch(() => {}); }
  /** and what is playing now */
  beat(off) {
    clearTimeout(this.beatT);
    if (this.noServer || (!off && (this.phase !== 'ready' || !this.src))) return;
    const v = this.vinfo() || {}, a = this.audioTrack() || {}, s = this.src || {};
    const o = off ? { id: this.me, off: true } : { id: this.me, title: s.title || s.name || '', sub: s.sub || '', way: KIND_NAMES[this.kind] || '', video: [v.codec, v.w && `${v.w}x${v.h}`, this.isHdr && (v.dv ? 'Dolby Vision' : 'HDR')].filter(Boolean).join(' '), sound: [a.codec, a.ch && a.ch + ' ch', a.lang].filter(Boolean).join(' '), from: s.file ? 'this device' : host(s.url), time: Math.round(this.time()), dur: Math.round(this.duration()), paused: this.paused, relay: !!(this.engine && this.engine.viaRelay) };
    fetch('/x/beat', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) }).then((r) => { if (r.ok && !off) this.beatT = setTimeout(() => this.beat(), 30000); }, () => { this.beatT = setTimeout(() => this.beat(), 60000); });
  }
  setPhase(p) { if (p === 'ready') { clearTimeout(this.beatT); this.beatT = setTimeout(() => this.beat(), 1500); } else if (this.phase === 'ready' && p === 'idle') this.beat(true); this.phase = p; if (p !== 'ready') this.setBuffering(p === 'loading'); else if (!this.looping) { this.looping = true; requestAnimationFrame(this.loop); } this.emit('phase', p); }

  relayer(src) {
    return async () => {
      if (src.relay) return src.relay;
      const r = await fetch('/x/open', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: src.url, headers: src.headers || undefined, name: src.name }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'relay ' + r.status);
      return (src.relay = await reach(j.url, j.near));
    };
  }
  async start(kind, t, run) {
    this.drop();
    await this.detaching;
    if (run !== this.run) throw {code:"closed"};
    const src = this.src, P = this.prefs, h = src.url ? host(src.url) : '';
    const mixed = location.protocol === 'https:' && /^http:/i.test(src.url || '');
    const only = !!src.headers || mixed || !!src.relayOnly || (h && h !== location.host && hosts.has(h));
    const base = { url: src.url, file: src.file, relayUrl: src.file || this.noServer ? null : this.relayer(src), relayOnly: only && !this.noServer, start: t, headers: src.headers };
    let e;
    if (kind === 'drm') e = new DrmEngine(this.video, { url:src.url, drm:src.drm, mime:src.mime, start:t });
    else if (kind === 'hw+' || kind === 'sw') {
      e = new DirectEngine(this.video, Object.assign(base, {
        mode: kind === 'sw' ? 'sw' : 'auto', build: q.get('build') || undefined, noDv: !P.get('dolbyVision') || !!src.noDv,
        prefs: this.audioWish(), audio: this.engineAudio(), audioDelay: this.audioDelay, noCopy: this.recovers.length > 1,
        soft: () => this.makeSoft(),
        allowSoft: (vs) => kind === 'sw' || this.softCan(vs)
      }));
    } else if (kind === 'hw') e = new NativeEngine(this.video, base);
    else if (kind === 'hls') e = new HlsEngine(this.video, base);
    else e = new ServerEngine(this.video, Object.assign(base, { what: kind, name: src.name, title: src.title, can: CODECS(), audioIndex: this.audioWish().audioIndex, langs: P.get('audioLangs') }));
    this.engine = e;
    const mine = (f) => (x) => { if (this.engine === e && run === this.run) f(x); };
    e.on('note', mine((n) => { this.log(`${n.step}: ${n.error.code} ${n.error.status || ''} ${n.error.message}`); if (n.step === 'direct' && n.error.code === 'network' && h) this.tryRelayHost = h; }));
    e.on('log', mine((l) => { if (l.level <= 16) this.log('engine: ' + l.text); }));
    e.on('sub', mine((m) => this.subs.push(m)));
    e.on('info', mine((i) => this.onInfo(i)));
    e.on('fatal', mine((x) => this.onFatal(x)));
    e.on('busy', mine(() => this.setBuffering(true)));
    e.on('quality', mine(() => this.emit('tracks')));
    // a moment later: the new sound choice is stored first
    e.on('reopen', mine(() => { const t = this.time(); setTimeout(() => { if (this.engine === e && run === this.run) this.attempt(this.run = {}, t); }, 0); }));
    await e.load();
    if (e.viaRelay && this.tryRelayHost) hosts.add(this.tryRelayHost);
    this.tryRelayHost = null;
  }
  /** may the software decoder try this picture? (old formats always, new ones only when they are small) */
  softCan(vs) {
    if (!Painter.supported()) return false;
    if (!['hevc', 'av1', 'vp9', 'h264', 'vvc'].includes(vs.codec)) return true;
    const px = vs.w * vs.h, fps = vs.fps || 25;
    return px * fps <= (IS_PHONE ? 1280 * 720 * 31 : 1920 * 1088 * 31) || this.noServer;
  }
  makeSoft() {
    this.needPainter();
    const s = this.soft = new SoftVideo(this.video, this.painter);
    const vs = this.vinfo() || {};
    this.painter.set({ dv5: !!(vs.dv && vs.dv.profile === 5) });
    s.on('frame', () => { this.softFrame(); });
    s.on('first', () => this.layout());
    s.on('slow', (l) => this.log('software decoder is slow, level ' + l));
    s.on('tooslow', () => {
      if (this.plans.length > this.step + 1 && !this.prefsForcesSoft()) { this.emit('toast', 'Too heavy for this device, trying another way'); this.nextWay(); }
      else if (!this.toldSlow) { this.toldSlow = true; this.emit('toast', 'This device is too slow for this video'); }
    });
    s.on('fatal', (x) => this.onFatal(x));
    return s;
  }
  prefsForcesSoft() { return (this.src.force || this.prefs.get('engine')) === 'sw'; }
  drop() {
    const e = this.engine;
    this.engine = null;
    this.soft = null;
    if (e instanceof DrmEngine) this.detaching = e.destroy();
    else if (e) e.destroy();
    clearTimeout(this.seekT);
    this.seekTo = null;
    if (this.video.src || this.video.srcObject) { this.video.removeAttribute('src'); try { this.video.load(); } catch (x) {} }
    this.painterOff();
  }
  /** show the picture of the film while its address is being made */
  wait(src) {
    this.run = {};
    this.drop();
    if (!src && !this.src) return this.setPhase('idle');
    // without a new film: the next episode is on its way, only the names are known
    this.src = src || Object.assign({}, this.src, { url: undefined, file: undefined, start: 0, parts: null });
    this.info = null;
    this.subs.reset();
    this.errors = [];
    this.at = this.src.start || 0;
    this.wantPlay = true;
    this.emit('source', this.src);
    this.setPhase('loading');
  }
  /** this film cannot be opened at all, and why */
  refuse(src, e) {
    this.run = {};
    this.drop();
    this.src = src;
    this.info = null;
    this.subs.reset();
    this.errors = [Object.assign({ kind: '' }, e)];
    this.emit('source', src);
    this.setPhase('error');
    this.emit('failed', this.errors[0]);
  }
  close() {
    this.run = {};
    this.drop();
    this.src = null;
    this.info = null;
    this.subs.reset();
    this.setPhase('idle');
  }
  dvFailed(x) {
    if (!this.engine || !this.engine.dv || !this.src || this.src.noDv || x.track === 'sound' || ['http', 'network', 'timeout', 'closed'].includes(x.code)) return false;
    this.src.noDv = true;
    this.log(`Dolby Vision did not work (${x.code} ${x.message}), going on with HDR10`);
    return true;
  }
  onFatal(x) {
    const t = this.time(), now = Date.now();
    // no room left in the browser: that alone does not mean that Dolby Vision fails, so open the film again first
    if (!(x.code === 'memory' && !this.recovers.length) && this.dvFailed(x)) return void this.attempt(this.run = {}, t);
    this.errors.push(Object.assign({ kind: this.kind }, x));
    this.log(`stopped at ${t.toFixed(1)}: ${x.code} ${x.status || ''} ${x.message}`);
    this.recovers = this.recovers.filter((r) => now - r.at < 90000);
    const here = this.recovers.filter((r) => Math.abs(r.t - t) < 2).length;
    const again = ['decode', 'append', 'crash', 'network', 'memory', 'ffmpeg', 'timeout', 'http', 'server'].includes(x.code);
    if (again && this.recovers.length < 4 && here < 2) {
      // most hiccups are gone after opening the film again at the same place
      this.recovers.push({ at: now, t });
      if (x.code === 'http' && this.src.refresh) this.src.refresh();
    } else { this.step++; this.recovers = []; }
    this.attempt(this.run = {}, Math.max(0, t + here * 0.7));
  }
  /** the user asked for another way, or this one is too heavy */
  nextWay() { const t = this.time(); this.step++; this.recovers = []; this.attempt(this.run = {}, t); }
  retry() { if (this.src && !this.src.url && !this.src.file) { this.emit('again'); return; } this.errors = []; this.step = 0; this.recovers = []; if (this.src) this.attempt(this.run = {}, this.at || this.src.start || 0); }
  setEngine(k) {
    this.prefs.set('engine', k, true);
    if (this.src) this.src.force = null;
    this.setWay();
  }
  /** open the film again at the same place, by the way that is chosen now */
  setWay() {
    if (!this.src) return;
    const t = this.time();
    this.plans = this.plan(this.src);
    this.step = 0; this.recovers = []; this.errors = [];
    this.attempt(this.run = {}, t);
  }

  onInfo(i) {
    this.info = i;
    this.subs.setEngine(this.engine);
    const vs = this.vinfo();
    this.isHdr = !!vs && (vs.trc === 'smpte2084' || vs.trc === 'arib-std-b67' || !!vs.dv);
    if (!this.userSub) this.autoSubs();
    this.emit('info', i);
    this.emit('tracks');
  }
  autoSubs() {
    const a = this.audioTrack();
    this.subs.auto(a ? a.lang : '', this.mem.sub);
  }
  /** subtitles from addons arrive later */
  addSubtitles(list) {
    const n = this.subs.addExternal(list);
    if (n && !this.userSub && !this.subs.sel && this.phase === 'ready') this.autoSubs();
    return n;
  }
  async fetchFile(u) {
    // first directly, then through the server
    if (!(location.protocol === 'https:' && /^http:/i.test(u))) {
      try { const r = await fetch(u, { credentials: 'omit', referrerPolicy: 'no-referrer' }); if (r.ok) return await r.arrayBuffer(); } catch (e) { /* no permission */ }
    }
    if (this.noServer) throw new Error('Check subtitle URL and CORS access.');
    const r = await fetch('/x/file', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: u }) });
    if (!r.ok) throw new Error('The subtitle could not be loaded');
    return r.arrayBuffer();
  }

  /* ---------------------------------------------------------- time */
  get off() { return (this.engine && this.engine.offset) || 0; }
  time() { return this.seekTo != null ? this.seekTo : this.phase === 'ready' ? this.off + this.video.currentTime : this.at || 0; }
  duration() {
    const i = this.info || {};
    if (this.phase !== 'ready') return i.duration || 0;
    if (i.duration > 0) return i.duration;
    const d = this.video.duration;
    return isFinite(d) ? this.off + d : 0;
  }
  live() { return !!(this.info && this.info.live) && !(this.info.duration > 0); }
  seek(t) {
    if (this.phase !== 'ready') { this.at = Math.max(0, t); return; }
    const d = this.duration();
    if (this.live()) {
      const s = this.video.seekable;
      if (!s.length) return;
      t = clamp(t, s.start(0), s.end(s.length - 1));
    } else t = clamp(t, 0, d ? Math.max(0, d - 0.25) : t);
    this.seekTo = t;
    if (this.engine.seek) this.engine.seek(t); else this.video.currentTime = t - this.off;
    this.emit('time');
    this.emit('seek', t);
  }
  skip(s) { this.seek(this.time() + s); }
  async play() {
    this.userPaused = false;
    if (this.sound) this.sound.resume();
    if (this.phase !== 'ready') { this.wantPlay = true; return; }
    if (this.video.ended) this.seek(0);
    try { await this.video.play(); this.emit('state'); } catch (e) {
      if (e.name === 'NotAllowedError') this.emit('needtap');
      else if (e.name !== 'AbortError') this.log('play: ' + e.message);
    }
  }
  pause() { this.userPaused = true; this.wantPlay = false; this.video.pause(); }
  toggle() { if (this.phase !== 'ready') { this.wantPlay = !this.wantPlay; return; } if (this.video.paused || this.video.ended) this.play(); else this.pause(); }
  get paused() { return this.phase === 'ready' ? this.video.paused : !this.wantPlay; }
  setRate(r, keep) {
    this.rate = clamp(r, 0.25, 4);
    this.video.preservesPitch = true;
    this.video.defaultPlaybackRate = this.rate;
    this.video.playbackRate = this.rate;
    if (keep) { this.prefs.set('speed', this.rate, true); this.prefs.set('keepSpeed', true, true); }
    this.emit('state');
  }
  /** hold to go faster */
  boostRate(r) { this.video.playbackRate = r || this.rate; }
  fps() { const v = this.vinfo(); return (v && v.fps > 1 && v.fps < 250 && v.fps) || this.seenFps || 25; }
  step1(dir) {
    if (!this.video.paused) this.pause();
    const f = 1 / this.fps();
    if (this.soft && dir > 0) { const t = this.soft.step(1); if (t != null) { this.softAt = t; this.video.currentTime = t - this.off + 0.001; this.emit('time'); return; } }
    const now = this.mt != null && Math.abs(this.mt - this.video.currentTime) < 0.3 ? this.mt : this.video.currentTime;
    this.video.currentTime = Math.max(0, now + dir * f + 0.002);
    this.emit('time');
  }
  checkTimes() {
    const t = this.time(), [a, b] = this.ab;
    if (a != null && b != null && (t >= b || t < a - 1) && !this.video.seeking) this.seek(a);
    if (this.sleepAt && Date.now() > this.sleepAt) { this.sleepAt = 0; this.pause(); this.emit('slept'); }
  }
  onEnded() {
    const r = this.prefs.get('repeat');
    if (r === 'one') { this.seek(0); this.play(); return; }
    if (this.sleepEnd) { this.sleepEnd = false; this.emit('slept'); this.emit('state'); return; }
    this.emit('state');
    this.emit('ended');
  }

  /* ---------------------------------------------------------- sound */
  audioWish() {
    const P = this.prefs, m = this.mem.audio;
    const langs = (P.get('audioLangs') || []).slice();
    if (m && m.lang && !P.get('dubbed')) langs.unshift(m.lang);
    return { device: !!P.get('surround'), audioLangs: P.get('original') && !P.get('dubbed') ? (m && m.lang ? [m.lang] : []) : langs, original: P.get('original'), audioIndex: m && m.same === (this.src.id || '') ? m.i : undefined };
  }
  audioTracks() { return (this.info ? this.info.streams : []).filter((s) => s.t === 'a'); }
  audioTrack() { const i = this.engine ? this.engine.ai : -1; return this.audioTracks().find((s) => s.i === i) || null; }
  setAudio(i, remember) {
    const s = this.audioTracks().find((x) => x.i === i);
    if (!s || !this.engine) return;
    this.setBuffering(true);
    this.engine.selectAudio(i).then(() => { this.emit('tracks'); if (!this.userSub) this.autoSubs(); });
    this.emit('tracks');
    if (remember !== false) {
      this.mem.audio = { lang: s.lang, title: s.title || '', i, same: this.src.id || '' };
      memory.put(this.src.memId || this.src.id, { audio: this.mem.audio });
    }
    this.log(`sound: ${s.codec} ${s.lang || ''}`);
  }
  /** Dubbed mode: sound in your language, no subtitles */
  setDubbed(on) {
    this.prefs.set('dubbed', on);
    if (!on) return;
    const as = this.audioTracks();
    if (!as.length) return;
    const l = this.prefs.get('audioLangs')[0];
    const t = as.filter((s) => langMatch(l, s.lang) || langMatch(l, s.title));
    if (!t.length) { this.emit('toast', `No ${langName(l) || l} sound in this video`); return; }
    const best = chooseAudio(t, { audioLangs: [l] }, -1);
    if (this.engine.ai !== best.i) this.setAudio(best.i);
    this.setSub(null);
  }
  channels() { return this.prefs.get('surround') ? 8 : 2; }
  engineAudio() {
    const p = soundPlan((k) => this.prefs.get(k)), P = this.prefs, own = !this.sound;
    const o = { channels: this.channels(), center: P.get('centerMix'), surround: 0.707, lfe: 0.25, gain: 1, night: false, device: P.get('surround') || IS_APPLE, bass: 0, treble: 0, voice: 0, mud: 0, width: 0, level: 0 };
    if (own) Object.assign(o, p);
    return o;
  }
  applySound(now) {
    if (this.sound) {
      const ok = this.sound.apply(soundPlan((k) => this.prefs.get(k)));
      if (!ok) this.sound = null;
      else return;
    }
    if (this.engine instanceof NativeEngine && this.phase === 'ready' && !isPlain(soundPlan((k) => this.prefs.get(k)))) {
      // Safari gives no access to the sound of a file it plays itself: change to the direct engine
      clearTimeout(this.soundT);
      this.soundT = setTimeout(() => { if (this.engine instanceof NativeEngine) { this.src.force = 'hw+'; this.setWay(); } }, now ? 0 : 500);
      return;
    }
    // inside the engine: a short pause is needed, so wait until the slider rests
    if (!(this.engine instanceof DirectEngine)) return;
    const o = this.engineAudio(), key = JSON.stringify(o);
    if (this.soundKey === key) return;
    clearTimeout(this.soundT);
    this.soundT = setTimeout(() => { if (this.engine instanceof DirectEngine) { this.soundKey = key; this.engine.setAudioOptions(o); } }, now ? 0 : 350);
  }
  get canVolume() { return !(IS_APPLE && IS_PHONE); }
  /** 0 .. 2, above 1 is boost */
  setVolume(x, quiet) {
    x = clamp(x, 0, 2);
    if (this.canVolume && x === 0 && this.video.volume > 0) this.lastAudible = this.video.volume;
    const v = Math.min(1, x), b = Math.max(1, x);
    if (this.canVolume) { this.video.volume = v; this.prefs.set('volume', v, true); }
    if (Math.abs(this.prefs.get('boost') - b) > 0.001) { this.prefs.set('boost', Math.round(b * 100) / 100, true); this.applySound(); }
    if (x > 0 && this.video.muted) this.setMuted(false);
    else if (!quiet) this.emit('volume');
  }
  volume() { return (this.canVolume ? this.video.volume : 1) * Math.max(1, this.prefs.get('boost')); }
  get silent() { return this.video.muted || this.volume() <= 0; }
  toggleMute() { this.setMuted(!this.silent); }
  setMuted(m) {
    // Clearing the mute flag alone cannot restore a zero media volume.
    if (!m && this.canVolume && this.video.volume === 0) {
      const level = this.lastAudible || 0.5;
      this.video.volume = level;
      this.prefs.set('volume', level, true);
    }
    this.video.muted = m;
    this.prefs.set('muted', m, true);
    if (!m && this.sound) this.sound.resume();
    this.emit('volume');
  }
  setAudioDelay(s) {
    s = clamp(Math.round(s * 100) / 100, -10, 10);
    this.audioDelay = s;
    memory.put(this.src && (this.src.memId || this.src.id), { audioDelay: s || undefined });
    if (this.engine && this.engine.setAudioDelay) { clearTimeout(this.adT); this.adT = setTimeout(() => this.engine && this.engine.setAudioDelay && this.engine.setAudioDelay(s), 400); }
    this.emit('state');
  }

  /* ---------------------------------------------------------- subtitles */
  setSub(id) {
    this.userSub = true;
    const t = id ? this.subs.tracks.find((x) => x.id === id) : null;
    if (t) this.subs.select(id); else this.subs.off();
    this.mem.sub = t ? { id: t.id, lang: t.lang, title: t.title || '' } : { off: true };
    if (this.src) memory.put(this.src.memId || this.src.id, { sub: this.mem.sub });
    this.emit('tracks');
  }
  setSubDelay(s) {
    this.subs.delay = clamp(Math.round(s * 100) / 100, -300, 300);
    this.subs.shown = ''; this.subs.lastAss = -1;
    if (this.src) memory.put(this.src.memId || this.src.id, { subDelay: this.subs.delay || undefined });
    this.emit('state');
  }

  /* ---------------------------------------------------------- picture */
  vinfo() {
    const i = this.engine && this.engine.info || this.info;
    if (!i) return null;
    const vi = this.engine && this.engine.vi != null ? this.engine.vi : -1;
    return i.streams.find((s) => s.t === 'v' && (vi < 0 || s.i === vi)) || null;
  }
  size() {
    const vs = this.vinfo() || {}, p = this.painter;
    let w = this.video.videoWidth, h = this.video.videoHeight;
    if (this.soft || !w) { w = (this.soft && p && p.w ? p.w * (p.sar || 1) : 0) || (vs.w || 0) * (vs.sar || 1); h = (this.soft && p && p.h) || vs.h || 0; }
    return { w: w || 16, h: h || 9 };
  }
  layout() {
    const r = this.stage.getBoundingClientRect(), W = this.stage.clientWidth || r.width, H = this.stage.clientHeight || r.height;
    if (!W || !H) return;
    this.box = { W, H };
    const { w: vw, h: vh } = this.size(), P = this.prefs, m = this.mem && this.mem.fit || P.get('fit');
    const vr = P.get('vr') !== 'off';
    let ar = vw / vh, w, h;
    const forced = { '16:9': 16 / 9, '4:3': 4 / 3, '18:9': 2, '21:9': 64 / 27 }[m];
    if (forced) ar = forced;
    if (vr || m === 'stretch') { w = W; h = H; }
    else if (m === 'orig') { const d = window.devicePixelRatio || 1; w = vw / d; h = vh / d; }
    else {
      const cover = m === 'fill';
      if ((W / H > ar) !== cover) { h = H; w = H * ar; } else { w = W; h = W / ar; }
    }
    const z = vr ? 1 : this.zoom;
    w *= z; h *= z;
    const mx = Math.max(0, (w - W) / 2), my = Math.max(0, (h - H) / 2);
    this.panX = clamp(this.panX, -mx, mx); this.panY = clamp(this.panY, -my, my);
    const x = (W - w) / 2 + (z > 1 || w > W ? this.panX : 0), y = (H - h) / 2 + (z > 1 || h > H ? this.panY : 0);
    this.rect = { x, y, w, h, W, H };
    const css = { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' };
    Object.assign(this.video.style, css);
    Object.assign(this.gl.style, css);
    this.subs.layout(z === 1 && !vr ? this.rect : { x: 0, y: 0, w: W, h: H, W, H });
    if (this.painter) { const d = window.devicePixelRatio || 1; this.painter.size(w * d, h * d); if (this.video.paused || this.soft) this.paint(true); }
    this.emit('layout', this.rect);
  }
  setFit(m) { this.zoom = 1; this.panX = this.panY = 0; this.prefs.set('fit', m, true); if (this.mem) this.mem.fit = undefined; this.layout(); this.emit('state'); }
  setZoom(z, dx, dy) { this.zoom = clamp(z, 0.25, 6); if (dx) this.panX += dx; if (dy) this.panY += dy; if (this.zoom <= 1) this.panX = this.panY = 0; this.layout(); }

  painterOptions() {
    const P = this.prefs, vs = this.vinfo() || {}, sdr = P.get('hdrMode') === 'sdr' && this.isHdr;
    return {
      brightness: clamp(P.get('brightness'), -1, 1), contrast: P.get('contrast'), saturation: P.get('saturation'), gamma: P.get('gamma'), warmth: P.get('warmth'),
      night: P.get('night'), enhance: P.get('enhance') ? P.get('enhanceK') : 0, upscale: P.get('upscale'), sharpen: P.get('sharpen'), deband: P.get('deband'),
      smooth: P.get('smooth') && !this.noSmooth, hdr: P.get('hdrMode') === 'look' ? P.get('hdrLook') || 0.8 : 0, compare: this.compare, split: this.split,
      vr: P.get('vr'), stereo: P.get('stereo'), fov: P.get('fov'), yaw: this.view.yaw, pitch: this.view.pitch, roll: this.view.roll,
      dv5: !!(this.engine && this.engine.dvColor) || !!(this.soft && vs.dv && vs.dv.profile === 5), force: sdr
    };
  }
  applyVideo() {
    const o = this.painterOptions(), need = !!this.soft || (Painter.needed(o) && !(this.engine && this.engine.dv && !IS_APPLE));   // Windows shows Dolby Vision itself, a copy of the picture would lose it
    if (need && !(this.src && this.src.drm) && this.phase !== 'idle') {
      if (!this.needPainter()) return;
      this.painter.set(o);
      this.fxOn = true;
      this.gl.style.display = 'block';
      this.video.style.filter = '';
      if (this.video.paused || this.video.readyState < 3) this.paint(true);
    } else {
      this.painterOff();
      const f = [];
      if (Math.abs(o.brightness) > 0.004) f.push(`brightness(${(1 + o.brightness * 0.8).toFixed(3)})`);
      if (Math.abs(o.contrast - 1) > 0.004) f.push(`contrast(${o.contrast.toFixed(3)})`);
      if (Math.abs(o.saturation - 1) > 0.004) f.push(`saturate(${o.saturation.toFixed(3)})`);
      this.video.style.filter = f.join(' ');
    }
    this.emit('video');
  }
  needPainter() {
    if (this.painter) return true;
    try { this.painter = new Painter(this.gl); } catch (e) {
      this.log('no WebGL2: ' + e.message);
      this.emit('toast', 'Picture effects do not work in this browser');
      return false;
    }
    const d = window.devicePixelRatio || 1, r = this.rect || { w: 640, h: 360 };
    this.painter.size(r.w * d, r.h * d);
    return true;
  }
  painterOff() {
    this.fxOn = false;
    this.gl.style.display = 'none';
    if (this.painter) this.painter.set({ dv5: false });
  }
  softFrame() {
    if (!this.fxOn) { this.fxOn = true; this.gl.style.display = 'block'; }
    this.frameTime(performance.now());
    if (!this.painter.o.smooth) this.paint();
  }
  /** draw what the <video> shows now */
  paint(grab) {
    if (!this.painter || !this.fxOn) return;
    try {
      if (!this.soft && grab && !this.painter.grab(this.video)) return;
      this.painter.paint(1);
      this.painted = true;
    } catch (e) {
      this.log('picture effects: ' + e.message);
      if (/insecure|taint|cross-origin/i.test(e.message)) this.emit('toast', 'This link does not allow picture effects in HW mode, use HW+');
      ['enhance', 'smooth'].forEach((k) => this.prefs.set(k, false, true));
      this.prefs.set('upscale', 'off', true);
      this.painterOff();
    }
  }
  frameTime(now) {
    if (this.lastF) { const d = now - this.lastF; if (d > 4 && d < 200) this.gap = this.gap ? this.gap * 0.9 + d * 0.1 : d; }
    this.lastF = now;
  }
  /** called for every new video frame */
  vfc() {
    const v = this.video;
    const each = (now, m) => {
      if (this.mt != null && m.mediaTime > this.mt && m.presentedFrames - this.pf === 1) { const d = m.mediaTime - this.mt; if (d > 0.004 && d < 0.2) this.seenFps = this.seenFps ? this.seenFps * 0.95 + 0.05 / d : 1 / d; }
      this.missed(m);
      this.mt = m.mediaTime; this.pf = m.presentedFrames;
      if (this.fxOn && !this.soft && this.painter) {
        this.frameTime(performance.now());
        try { if (this.painter.o.smooth) this.painter.grab(v); else this.paint(true); } catch (e) { this.paint(true); }
      }
      this.rv = v.requestVideoFrameCallback(each);
    };
    // Edge on Windows shows Dolby Vision only while nobody asks for its frames: the drawing loop does the work then
    if (v.requestVideoFrameCallback && !DV_WINDOWS) this.rv = v.requestVideoFrameCallback(each);
    else this.noVfc = true;
  }
  /** effects too heavy? switch the heaviest ones off */
  missed(m) {
    if (!this.fxOn || this.soft || this.video.paused) { this.miss = null; return; }
    const x = this.miss = this.miss || { n: 0, all: 0, t: performance.now(), c: m.presentedFrames };
    x.n++;
    const dt = performance.now() - x.t;
    if (dt < 5000) return;
    const lost = 1 - x.n / Math.max(1, m.presentedFrames - x.c);
    this.miss = null;
    if (lost > 0.35 && document.visibilityState === 'visible') {
      const P = this.prefs;
      if (P.get('smooth') && !this.noSmooth) { this.noSmooth = true; this.emit('toast', 'Smooth motion is off: too heavy for this device'); }
      else if (P.get('upscale') !== 'off') { P.set('upscale', 'off', true); this.emit('toast', 'Upscale is off: too heavy for this device'); }
      else return;
      this.log('effects too heavy, lost ' + Math.round(lost * 100) + '%');
      this.applyVideo();
    }
  }
  loop(now) {
    this.looping = this.phase === 'ready';
    if (!this.looping) return;
    requestAnimationFrame(this.loop);
    const v = this.video;
    if (this.fxOn && this.painter) {
      if (this.painter.o.smooth) { if (!v.paused || this.painter.fresh) { try { this.painter.paint(clamp((performance.now() - (this.lastF || 0)) / (this.gap || 40), 0, 1)); } catch (e) { this.paint(true); } } }
      else if (this.painter.o.vr !== 'off' && this.viewMoved) { this.viewMoved = false; this.painter.paint(1); }
      if (this.noVfc && !this.soft && v.currentTime !== this.lastCt) { this.lastCt = v.currentTime; this.frameTime(performance.now()); if (this.painter.o.smooth) this.painter.grab(v); else this.paint(true); }
    }
    if (this.subs.sel) this.subs.tick(this.soft && v.paused && this.softAt != null && Math.abs(this.softAt - v.currentTime) < 0.05 ? this.softAt : this.off + v.currentTime, !v.paused);
  }
  look(yaw, pitch, roll) {
    this.view = { yaw, pitch: clamp(pitch, -1.5, 1.5), roll: roll || 0 };
    if (this.painter) this.painter.set(this.view);
    this.viewMoved = true;
  }
  async screenshot() {
    const { w, h } = this.size(), c = document.createElement('canvas');
    if (this.fxOn && this.painter) { this.paint(!this.soft); c.width = this.gl.width; c.height = this.gl.height; c.getContext('2d').drawImage(this.gl, 0, 0); }
    else { c.width = this.video.videoWidth || w; c.height = this.video.videoHeight || h; c.getContext('2d').drawImage(this.video, 0, 0, c.width, c.height); }
    return new Promise((ok, no) => { try { c.toBlob((b) => (b ? ok(b) : no(new Error('empty'))), 'image/png'); } catch (e) { no(e); } });
  }

  /* ---------------------------------------------------------- settings */
  applyAll() {
    const P = this.prefs, v = this.video;
    if (this.canVolume) v.volume = P.get('volume');
    v.muted = P.get('muted');
    this.emit('volume');
    this.setRate(this.rate);
    this.soundKey = JSON.stringify(this.engineAudio());
    if (this.sound) this.applySound();
    this.toldSlow = false; this.noSmooth = false;
    this.layout();
    this.applyVideo();
  }
  onPref(k) {
    if (/^(sound|bass|treble|spatial|leveler|boost|surround|centerMix)$/.test(k)) {
      if ((k === 'surround' || k === 'centerMix') && this.engine instanceof DirectEngine) { const o = this.engineAudio(); this.soundKey = JSON.stringify(o); this.engine.setAudioOptions(o); } else this.applySound();
    } else if (/^sub(Size|Pos|Bold|Bg|BgOpacity|Color|Outline|Font)$/.test(k)) { this.subs.style(); this.subs.shown = ''; }
    else if (k === 'subOwnStyle') { if (this.subs.sel) this.subs.select(this.subs.sel.id, true); }
    else if (/^(vr|fit)$/.test(k)) { this.layout(); this.applyVideo(); }
    else if (k === 'dolbyVision') { if (this.phase === 'ready' && (this.vinfo() || {}).dv) this.attempt(this.run = {}, this.time()); }
    else if (k === '*') { this.applyAll(); this.subs.style(); }
    else this.applyVideo();
  }
  stats() { return this.engine && this.engine.stats && this.engine.info ? this.engine.stats() : { ahead: 0, speed: 0 }; }
  report() {
    const vs = this.vinfo() || {}, a = this.audioTrack() || {};
    return ['Strong player log', navigator.userAgent, `way: ${this.kind} build ${this.info && this.info.build} relay ${!!(this.engine && this.engine.viaRelay)}`,
      `screen: hdr ${matchMedia('(dynamic-range: high)').matches}, dolby vision used ${!!(this.engine && this.engine.dv)}`,
      `video: ${vs.codec} ${vs.w}x${vs.h} ${vs.fps} fps ${vs.bits || ''} bit ${vs.trc || ''} dv ${vs.dv ? vs.dv.profile : 'no'}`, `sound: ${a.codec} ${a.ch || ''} ch ${a.lang || ''}`,
      `support: hevc ${can('video/mp4; codecs="hvc1.2.4.L153.B0"')} av1 ${can('video/mp4; codecs="av01.0.08M.10"')} dv5 ${can('video/mp4; codecs="dvh1.05.06"')} dv8 ${can('video/mp4; codecs="dvh1.08.06"')} eac3 ${can('audio/mp4; codecs="ec-3"')} flac ${can('audio/mp4; codecs="flac"')}`,
      '', ...this.logs].join('\n');
  }
}
export { isPlain, sleep, host };
