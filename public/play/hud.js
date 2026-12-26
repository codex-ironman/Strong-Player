/* hud.js - everything around the picture: buttons, seek bar, messages, lock, rotate, full screen, small window. */
import { Emitter, clamp, fmtTime } from './engine/util.js';
import { IS_APPLE, IS_PHONE } from './engine/direct.js';
import { h, ic } from './ui.js';
import { icon } from './icons.js';
import { KIND_NAMES } from './core.js';
import { Panels } from './panels.js';
import { Gestures } from './gestures.js';

export const LAYOUTS = [
  ['modern', 'Modern', 'Big buttons in the middle'], ['classic', 'Classic', 'Everything in one bottom bar'], ['cinema', 'Cinema', 'Large title, calm look'],
  ['minimal', 'Minimal', 'Only what you need'], ['compact', 'Compact', 'Small buttons'], ['big', 'Big', 'Large buttons, easy to see'],
  ['onehand', 'One hand', 'All buttons near your thumb'], ['floating', 'Floating', 'A glass bar']
];
const BTN = {
  back: ['back', 'Back'], hdr: ['hdr', 'HDR picture'], shot: ['shot', 'Screenshot'], pip: ['pip', 'Small window'], cast: ['cast', 'Play on TV or another device'],
  queue: ['list', 'Episodes and queue'], eye: ['eye', 'Hide the other buttons'], more: ['more', 'Tools'], lock: ['lock', 'Lock the screen'],
  prev: ['prev', 'Previous'], next: ['next', 'Next'], audio: ['audio', 'Sound'], subs: ['subs', 'Subtitles'], video: ['video', 'Picture'],
  speed: ['speed', 'Speed'], fit: ['fit', 'Picture size'], rotate: ['rotate', 'Rotate'], full: ['full', 'Full screen'], play: ['play', 'Play'], vol: ['vol', 'Mute']
};
export const FITS = [['fit', 'Fit'], ['fill', 'Fill'], ['stretch', 'Stretch'], ['16:9', '16:9'], ['4:3', '4:3'], ['18:9', '18:9'], ['21:9', '21:9'], ['orig', 'Original']];
export const isTouch = () => matchMedia('(pointer: coarse)').matches;
/** the page around the player when it runs inside Stremio (same site) */
export const root = (() => { try { return window.parent !== window && window.parent.document ? window.parent : window; } catch (e) { return window; } })();

const ERR = {
  http: (e) => (e.status === 404 || e.status === 410 ? ['This link is dead', 'The file is not there any more. Please choose another stream.'] :
    e.status === 401 || e.status === 403 ? ['The link was refused', 'It may be too old. Go back and open the stream again.'] :
      e.status === 429 || e.status === 503 ? ['The file server is busy', 'Please wait a moment and try again.'] : ['The file server has a problem', 'Answer from the server: ' + (e.status || 'none') + '.']),
  network: () => ['No connection to the file', 'Please check your internet, or choose another stream.'],
  timeout: () => ['The video does not start', 'The source is too slow. Please choose another stream.'],
  unsupported: (e) => ['This device cannot show this video', 'Picture type: ' + (e.codec || 'unknown') + '. Try another stream or open it in VLC.'],
  page: () => ['This link opens a web page', 'It is not a video file. Please choose another stream.'],
  dash: () => ['This kind of live list is not supported', 'Please choose another stream.'],
  p2poff: () => ['Torrents are switched off', 'Streams that need torrent downloads do not play here. Choose a direct stream, or switch torrents on in the control panel.'],
  direct: () => ['This stream does not play on this device', 'It would need the server, and that is switched off. Please choose another stream.'],
  nosource: () => ['Nothing to play', 'Please choose a stream.'],
  nostreams: () => ['No picture found', 'This file has no picture or sound.'],
  ffmpeg: () => ['This file is damaged or not a video', 'Please choose another stream.'],
  norange: () => ['This source does not allow jumping', 'Please choose another stream.']
};
export function explain(e) { const f = ERR[e && e.code]; return f ? f(e) : ['The video could not be played', (e && e.message) || 'Unknown problem']; }

/** the picture layers */
export function scene(app) {
  const video = h('video', { id: 'v', playsinline: true, preload: 'auto' });
  video.setAttribute('webkit-playsinline', '');
  video.setAttribute('x-webkit-airplay', 'allow');
  const d = { video, gl: h('canvas', { id: 'gl' }), pic: h('canvas', { id: 'pic' }), assBox: h('div', { id: 'ass' }), subBox: h('div', { id: 'subs' }) };
  d.stage = h('div', { id: 'stage' }, video, d.gl, h('div', { id: 'dim' }), d.pic, d.assBox, d.subBox);
  app.append(d.stage);
  return d;
}

export class Hud extends Emitter {
  constructor(app, player, prefs) {
    super();
    this.app = app; this.player = player; this.prefs = prefs;
    this.host = null;
    this.queue = [];
    this.qi = -1;
    this.dim = 0;
    this.b = {};
    this.build();
    this.panels = new Panels(this);
    this.gest = new Gestures(this);
    this.wire();
    this.look();
    this.size();
    new ResizeObserver(() => this.size()).observe(app);
    this.show();
  }
  btn(id, fn, cls) {
    const [i, t] = BTN[id];
    const b = h('button.ib.b-' + id + (cls ? '.' + cls : ''), { title: t, 'aria-label': t, onclick: (e) => { e.stopPropagation(); this.show(); fn(e); } }, ic(i));
    (this.b[id] = this.b[id] || []).push(b);
    return b;
  }
  setBtn(id, icn, title, on) {
    (this.b[id] || []).forEach((b) => {
      if (icn && b._i !== icn) { b._i = icn; b.innerHTML = icon(icn); }
      if (title) { b.title = title; b.setAttribute('aria-label', title); }
      if (on != null) b.classList.toggle('on', !!on);
    });
  }
  build() {
    const P = this.player, open = (n) => () => this.panels.toggle(n);
    const play = () => { P.toggle(); };
    this.touch = h('div', { id: 'touch' });
    this.title = h('b.t1'); this.sub = h('small.t2'); this.badges = h('div.badges');
    this.big = h('div.big', null, h('b'), h('small'));
    this.tNow = h('button.t.now', { title: 'Time', onclick: () => this.flipTime() }, '0:00');
    this.tEnd = h('button.t.end', { title: 'Time left or full length', onclick: () => this.flipTime() }, '0:00');
    this.t2 = h('span.t.both', null, '');
    this.buildSeek();
    const vol = this.volIn = h('input.vol', { type: 'range', min: 0, max: 2, step: 0.01, 'aria-label': 'Volume' });
    vol.addEventListener('input', () => { let x = +vol.value; if (Math.abs(x - 1) < 0.04) x = 1; P.setVolume(x); this.show(); });
    this.hudEl = h('div', { id: 'hud' },
      h('div.scrim.st'), h('div.scrim.sb'),
      this.top = h('div.top', null,
        this.btn('back', () => this.back()),
        h('div.ttl', null, this.title, this.sub, this.badges),
        h('div.acts', null,
          this.btn('hdr', () => this.cycleHdr(), 'x'), this.btn('shot', () => this.shot(), 'x'), this.btn('pip', () => this.pip(), 'x'),
          this.btn('queue', () => this.openQueue(), 'x'), this.btn('cast', open('cast'), 'x1'), this.btn('eye', () => this.clean()), this.btn('more', open('tools'), 'x1'))),
      this.mid = h('div.mid', null, this.btn('prev', () => this.prev()), h('button.ib.step', { title: 'Back', 'aria-label': 'Go back', onclick: () => this.step(-1) }, ic('rew'), h('i')),
        this.btn('play', play, 'pl'), h('button.ib.step', { title: 'Forward', 'aria-label': 'Go forward', onclick: () => this.step(1) }, ic('fwd'), h('i')), this.btn('next', () => this.next())),
      this.bot = h('div.bot', null, this.big, h('div.bar', null, this.tNow, this.seekEl, this.tEnd),
        h('div.ctl', null,
          h('div.l', null, this.btn('lock', () => this.lock(true), 'x1'), this.btn('prev', () => this.prev(), 'p2'), this.btn('play', play, 'p2'), this.btn('next', () => this.next(), 'p2'),
            h('div.volbox.x1', null, this.btn('vol', () => P.setMuted(!P.video.muted)), vol), this.t2),
          h('div.r', null, this.btn('audio', open('audio'), 'x1'), this.btn('subs', open('subs'), 'x1'), this.btn('video', open('video'), 'x'),
            this.speedB = this.btn('speed', open('speed'), 'x1'), this.btn('fit', () => this.nextFit(), 'x1'), this.btn('rotate', () => this.rotate(), 'x1'), this.btn('full', () => this.full(), 'fl')))));
    this.speedB.append(h('em'));
    this.lockB = h('button.unlock', { 'aria-label': 'Unlock', onclick: () => this.lock(false) }, ic('unlock'), h('span', null, 'Tap to unlock'));
    this.spin = h('div', { id: 'spin' }, h('i'));
    this.cover = h('div', { id: 'cover' }, h('canvas.cimg', { width: 96, height: 54, 'aria-hidden': 'true' }), h('div.cbox', null, h('img.clogo'), h('b'), h('p')));
    this.flashEl = h('div', { id: 'flash' });
    this.toastEl = h('div', { id: 'toast', role: 'status' });
    this.gestEl = h('div', { id: 'gest' }, h('span.gi'), h('div.gb', null, h('i')), h('b'));
    this.chip = h('button', { id: 'chip', onclick: () => { const c = this.chip._c; if (c) { P.seek(c.e); this.chip.classList.remove('on'); } } });
    this.err = h('div', { id: 'err' });
    this.tapB = h('button', { id: 'tap', 'aria-label': 'Play', onclick: () => { this.app.dataset.tap = ''; P.play(); } }, ic('play'), h('span', null, 'Tap to play'));
    this.splitEl = h('div', { id: 'split' }, h('span.a', null, 'With effects'), h('span.b', null, 'Original'), h('i'));
    this.statEl = h('div', { id: 'stat' });
    this.app.append(this.touch, this.splitEl, this.spin, this.cover, this.hudEl, this.flashEl, this.chip, this.tapB, this.gestEl, this.lockB, this.statEl, this.err, this.toastEl);
  }

  /* ------------------------------------------------------------ seek bar */
  buildSeek() {
    const P = this.player;
    this.bufs = h('div.bufs'); this.doneEl = h('div.done'); this.marks = h('div.marks'); this.knob = h('div.knob'); this.tip = h('div.tip');
    const el = this.seekEl = h('div.seek', { role: 'slider', tabindex: 0, 'aria-label': 'Place in the video', 'aria-valuemin': 0 }, h('div.rail', null, this.bufs, this.doneEl, this.marks), this.knob, this.tip);
    const at = (e) => clamp(this.frac(e, el), 0, 1) * P.duration();
    let on = false, last = 0;
    const tip = (t) => {
      const d = P.duration();
      if (!d) return;
      const c = this.chapterAt(t);
      this.tip.replaceChildren(...(c && c.n ? [h('small', null, c.n), fmtTime(t, d >= 3600)] : [fmtTime(t, d >= 3600)]));
      el.style.setProperty('--h', t / d);
      el.classList.add('hov');
    };
    el.addEventListener('pointerdown', (e) => {
      if (!P.duration() || e.button > 0) return;
      e.preventDefault(); e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      on = true; this.holding = true;
      el.classList.add('drag');
      this.dragTo = at(e); tip(this.dragTo); this.time(); this.show();
    });
    el.addEventListener('pointermove', (e) => {
      if (!on) { if (e.pointerType === 'mouse') tip(at(e)); return; }
      this.dragTo = at(e); tip(this.dragTo); this.time();
      // show the picture while moving when this part is already loaded
      const now = performance.now();
      if (now - last > 160 && !P.video.seeking && this.loaded(this.dragTo)) { last = now; P.seek(this.dragTo); }
    });
    const end = (e, ok) => {
      if (!on) return;
      on = false; this.holding = false;
      el.classList.remove('drag', 'hov');
      const t = this.dragTo;
      this.dragTo = null;
      if (ok) P.seek(t);
      this.show();
    };
    el.addEventListener('pointerup', (e) => end(e, true));
    el.addEventListener('pointercancel', (e) => end(e, false));
    el.addEventListener('pointerleave', () => { if (!on) el.classList.remove('hov'); });
  }
  loaded(t) {
    const b = this.player.video.buffered, x = t - this.player.off;
    for (let i = 0; i < b.length; i++) if (x >= b.start(i) && x < b.end(i) - 0.5) return true;
    return false;
  }
  chapters() { const i = this.player.info; return (i && i.chapters) || []; }
  chapterAt(t) { return this.chapters().find((c) => t >= c.s && t < c.e) || null; }
  drawMarks() {
    const d = this.player.duration(), c = this.chapters(), [a, b] = this.player.ab, k = [];
    if (d > 0) {
      if (c.length > 1 && c.length < 120) c.slice(1).forEach((x) => k.push(h('i', { style: { left: x.s / d * 100 + '%' } })));
      if (a != null) k.push(h('i.ab', { style: { left: a / d * 100 + '%', width: (b != null ? Math.max(0.2, (b - a) / d * 100) : 0.3) + '%' } }));
    }
    this.marks.replaceChildren(...k);
  }
  drawBuf() {
    const P = this.player, d = P.duration(), v = P.video.buffered, out = [];
    if (d > 0) for (let i = 0; i < v.length; i++) out.push(h('i', { style: { left: (P.off + v.start(i)) / d * 100 + '%', width: (v.end(i) - v.start(i)) / d * 100 + '%' } }));
    this.bufs.replaceChildren(...out);
  }
  flipTime() { this.left = !this.left; this.time(); this.show(); }
  time() {
    const P = this.player, d = P.duration(), t = this.dragTo != null ? this.dragTo : P.time(), H = d >= 3600, live = P.live();
    const s = Math.floor(t) + '|' + Math.floor(d) + '|' + this.left + live;
    this.seekEl.style.setProperty('--p', d > 0 ? clamp(t / d, 0, 1) : live ? 1 : 0);
    if (s === this.lastT) return;
    this.lastT = s;
    this.tNow.textContent = live ? 'LIVE' : fmtTime(t, H);
    const end = live ? '' : this.left ? '-' + fmtTime(Math.max(0, d - t), H) : fmtTime(d, H);
    this.tEnd.textContent = end;
    this.t2.textContent = live ? '● LIVE' : fmtTime(t, H) + ' / ' + end;
    this.app.classList.toggle('live', live);
    this.seekEl.setAttribute('aria-valuemax', Math.floor(d));
    this.seekEl.setAttribute('aria-valuenow', Math.floor(t));
    this.seekEl.setAttribute('aria-valuetext', fmtTime(t, H));
    this.skipChip(t);
  }
  /* "Skip intro" from the names of the chapters, or from Stremio */
  skipChip(t) {
    const m = this.prefs.get('skipIntro');
    let c = m === 'off' ? null : (this.parts || []).find((x) => t >= x.s && t < x.e - 2);
    if (!c && m !== 'off') { const x = this.chapterAt(t); if (x && x.e - x.s > 8 && x.e - x.s < 300 && t < x.e - 2 && /^(op|opening|intro|recap|previously|avant|ed|ending|credits|outro|title)\b/i.test((x.n || '').trim())) c = { s: x.s, e: x.e, n: /ed|ending|credits|outro/i.test(x.n) ? 'Skip credits' : /recap|previous/i.test(x.n) ? 'Skip recap' : 'Skip intro' }; }
    const key = c ? c.s + c.n : '';
    if (key === this.chipKey) return;
    this.chipKey = key;
    if (c && m === 'auto' && !(this.skipped = this.skipped || new Set()).has(key)) { this.skipped.add(key); this.player.seek(c.e); this.toast(c.n.replace('Skip', 'Skipped')); return; }
    this.chip._c = c;
    if (c) this.chip.replaceChildren(ic('next'), h('span', null, c.n));
    this.chip.classList.toggle('on', !!c);
  }

  /* ------------------------------------------------------------ events */
  wire() {
    const P = this.player;
    P.on('time', () => this.time());
    P.on('progress', () => this.drawBuf());
    P.on('state', () => this.state());
    P.on('playing', () => { this.state(); this.cover.classList.remove('on'); this.app.dataset.tap = ''; this.show(); });
    P.on('volume', () => this.volume());
    P.on('buffering', (b) => { clearTimeout(this.sp); if (b) this.sp = setTimeout(() => this.spin.classList.add('on'), P.phase === 'loading' ? 0 : 250); else this.spin.classList.remove('on'); });
    P.on('phase', (p) => this.phase(p));
    P.on('source', (s) => this.source(s));
    P.on('info', () => { this.drawBadges(); this.drawMarks(); this.time(); this.panels.refresh(); });
    P.on('tracks', () => { this.drawBadges(); this.panels.refresh('tracks'); });
    P.on('video', () => { this.drawBadges(); this.split(); });
    P.on('failed', (e) => this.failed(e));
    P.on('needtap', () => { this.app.dataset.tap = 'on'; this.spin.classList.remove('on'); this.cover.classList.remove('on'); });
    P.on('toast', (t) => this.toast(t));
    P.on('slept', () => { this.toast('Good night: the sleep timer stopped the video', 8000); this.show(); });
    P.on('layout', () => this.split());
    P.on('ended', () => this.ended());
    P.subs.on('tracks', () => this.panels.refresh('tracks'));
    P.subs.on('select', (t) => { this.setBtn('subs', null, null, !!t); this.panels.refresh('tracks'); });
    P.subs.on('fail', () => this.toast('This subtitle could not be opened'));
    this.prefs.on('change', () => this.look());
    this.prefs.on('synced', () => this.look());
    const fs = () => { this.setBtn('full', this.isFull() ? 'unfull' : 'full'); this.size(); };
    for (const d of new Set([document, root.document])) { d.addEventListener('fullscreenchange', fs); d.addEventListener('webkitfullscreenchange', fs); }
    this.app.addEventListener('mousemove', (e) => { if (e.movementX || e.movementY) this.show(); });
    this.app.addEventListener('mouseleave', () => { if (this.canHide()) this.hide(); });
    this.app.addEventListener('focusin', (e) => { if (e.target.matches && e.target.matches(':focus-visible')) this.show(8000); });
    this.media();
    setInterval(() => { if (this.app.dataset.ui === 'on') this.drawBuf(); if (this.statOn) this.drawStat(); }, 1000);
  }
  phase(p) {
    this.app.dataset.phase = p;
    if (p === 'loading') { this.err.classList.remove('on'); this.app.dataset.tap = ''; this.show(); }
    if (p === 'ready') { this.state(); this.time(); this.drawMarks(); if (!this.player.wantPlay) this.cover.classList.remove('on'); }
    this.panels.refresh();
  }
  source(s) {
    this.parts = s.parts || null;
    this.skipped = null; this.chipKey = '';
    this.chip.classList.remove('on');
    this.names(s);
    this.badges.replaceChildren();
    this.cover.classList.add('on');
    this.nav();
    this.lastT = '';
    this.time();
    this.meta(s);
  }
  names(s) {
    this.title.textContent = this.big.children[0].textContent = s.title || s.name || '';
    this.sub.textContent = this.big.children[1].textContent = s.sub || '';
    document.title = s.title || 'Strong Player';
    const c = this.cover, lg = c.querySelector('.clogo'), b = c.querySelector('b'), name = s.title || s.name || '';
    if (this.bg !== (s.poster || '')) { this.bg = s.poster || ''; this.backdrop(this.bg); }
    if (this.lg !== s.logo) {
      this.lg = s.logo; this.lgOk = false;
      lg.style.display = 'none';
      if (s.logo) { lg.onload = () => { this.lgOk = true; lg.style.display = ''; b.textContent = ''; }; lg.src = s.logo; } else lg.removeAttribute('src');
    }
    b.textContent = this.lgOk ? '' : name;
    c.querySelector('p').textContent = s.sub || '';
  }
  /** the picture behind the title while loading: a tiny soft copy that is stretched, so it costs no drawing time */
  backdrop(url) {
    const c = this.cover.querySelector('.cimg'), g = c.getContext('2d'), W = c.width, H = c.height;
    c.classList.remove('on');
    if (!url || !g) return;
    const im = new Image();
    im.decoding = 'async';
    im.onload = () => {
      if (this.bg !== url || !im.naturalWidth) return;
      const k = Math.max(W / im.naturalWidth, H / im.naturalHeight), w = im.naturalWidth * k, h2 = im.naturalHeight * k;
      g.globalAlpha = 1; g.imageSmoothingQuality = 'high';
      g.drawImage(im, (W - w) / 2, (H - h2) / 2, w, h2);
      g.globalAlpha = 0.5;
      for (const d of [2, 1, 1]) for (const [x, y] of [[d, 0], [-d, 0], [0, d], [0, -d]]) g.drawImage(c, x, y);
      c.classList.add('on');
    };
    im.src = url;
  }
  nav() {
    const n = this.host ? this.host.hasNext : this.qi >= 0 && this.qi < this.queue.length - 1, p = this.host ? this.host.hasPrev : this.qi > 0;
    this.app.classList.toggle('no-next', !n);
    this.app.classList.toggle('no-prev', !p);
    this.app.classList.toggle('no-queue', !!this.host && !this.host.hasEpisodes);
  }
  state() {
    const P = this.player, p = P.paused;
    this.app.dataset.play = p ? 'no' : 'yes';
    this.setBtn('play', p ? 'play' : 'pause', p ? 'Play' : 'Pause');
    const r = P.video.playbackRate;
    this.speedB.lastChild.textContent = Math.abs(r - 1) > 0.01 ? +r.toFixed(2) + 'x' : '';
    this.setBtn('speed', null, null, Math.abs(r - 1) > 0.01);
    this.drawMarks();
    if (p) this.show(); else this.arm();
    try { if (navigator.mediaSession) navigator.mediaSession.playbackState = p ? 'paused' : 'playing'; } catch (e) {}
    this.panels.refresh('state');
    if (this.host) this.host.event('state', { paused: p, rate: P.video.playbackRate });
  }
  volume() {
    const P = this.player, v = P.video.muted ? 0 : P.volume();
    this.volIn.value = v;
    this.volIn.style.setProperty('--b', v / 2 * 100 + '%');
    this.volIn.classList.toggle('hot', v > 1.01);
    this.setBtn('vol', v > 0.001 ? 'vol' : 'mute', v > 0.001 ? 'Mute' : 'Sound on');
    if (this.host) this.host.event('volume', { volume: Math.min(1, P.video.volume), muted: P.video.muted });
  }
  /** settings that change the look */
  look() {
    const g = (k) => this.prefs.get(k), a = this.app;
    a.dataset.layout = g('layout');
    a.style.setProperty('--acc', g('accent'));
    a.style.setProperty('--us', g('uiScale'));
    a.classList.toggle('clean', !!g('clean'));
    this.setBtn('eye', g('clean') ? 'eyeoff' : 'eye', g('clean') ? 'Show all buttons' : 'Hide the other buttons', g('clean'));
    this.mid.querySelectorAll('.step i').forEach((x) => { x.textContent = g('seekStep'); });
    this.setBtn('hdr', null, null, g('hdrMode') !== 'auto');
    this.setBtn('fit', null, null, g('fit') !== 'fit');
    a.classList.toggle('novol', !this.player.canVolume);
    this.size();
  }
  size() {
    const a = this.app, W = a.clientWidth, H = a.clientHeight;
    a.dataset.w = W < 560 ? 's' : W < 920 ? 'm' : 'l';
    a.dataset.h = H < 430 ? 's' : 'l';
    a.classList.toggle('tall', H > W);
    a.classList.toggle('touch', isTouch());
    a.style.setProperty('--both', this.bot.offsetHeight + 'px');
  }

  /* ------------------------------------------------------------ show, hide, lock */
  canHide() { return !this.player.paused && this.player.phase === 'ready' && !this.panels.name && !this.holding && !this.player.buffering; }
  show(ms) {
    if (this.locked) { this.lockB.classList.add('on'); clearTimeout(this.lt); this.lt = setTimeout(() => this.lockB.classList.remove('on'), 2500); return; }
    if (this.app.dataset.ui !== 'on') {
      this.app.dataset.ui = 'on';
      this.app.style.setProperty('--both', this.bot.offsetHeight + 'px');
      this.drawBuf();
      if (this.host) this.host.event('ui', true);
    }
    this.arm(ms);
  }
  arm(ms) { clearTimeout(this.ht); this.ht = setTimeout(() => { if (this.canHide()) this.hide(); else if (this.app.dataset.ui === 'on') this.arm(); }, ms || this.prefs.get('hudTime') * 1000); }
  hide() {
    clearTimeout(this.ht);
    this.app.dataset.ui = 'off';
    if (this.host) this.host.event('ui', false);
  }
  toggle() { if (this.locked || this.app.dataset.ui !== 'on') this.show(); else this.hide(); }
  lock(on) {
    this.locked = on;
    this.app.classList.toggle('locked', on);
    if (on) { this.panels.close(); this.app.dataset.ui = 'off'; this.show(); } else { this.lockB.classList.remove('on'); this.show(); }
    this.buzz();
  }
  clean() { this.prefs.set('clean', !this.prefs.get('clean')); if (this.prefs.get('clean')) this.panels.close(); }
  buzz(ms) { if (this.prefs.get('haptic') && navigator.vibrate) try { navigator.vibrate(ms || 12); } catch (e) {} }

  /* ------------------------------------------------------------ small messages */
  toast(t, ms) {
    this.toastEl.textContent = t;
    this.toastEl.classList.add('on');
    clearTimeout(this.tt);
    this.tt = setTimeout(() => this.toastEl.classList.remove('on'), ms || 2600);
  }
  flash(i) {
    this.flashEl.innerHTML = icon(i);
    this.flashEl.classList.remove('go');
    void this.flashEl.offsetWidth;
    this.flashEl.classList.add('go');
  }
  /** picture + bar + text in the middle of the screen, for gestures and keys */
  meter(i, v, text, max) {
    const g = this.gestEl;
    if (g._i !== i) { g._i = i; g.children[0].innerHTML = i ? icon(i) : ''; }
    g.classList.toggle('nobar', v == null);
    if (v != null) g.querySelector('.gb i').style.width = clamp(v / (max || 1), 0, 1) * 100 + '%';
    g.classList.toggle('hot', !!max && v > 1.005);
    g.lastChild.textContent = text;
    g.classList.add('on');
    clearTimeout(this.gt);
    this.gt = setTimeout(() => g.classList.remove('on'), 750);
  }

  /* ------------------------------------------------------------ actions */
  back() {
    if (this.panels.name) return this.panels.close();
    if (this.host) { if (this.isFull()) this.full(false); return this.host.back(); }
    if (this.isFull()) this.full(false);
    this.emit('back');
  }
  step(dir, n) { const s = this.prefs.get('seekStep') * dir * (n || 1); this.player.skip(s); this.show(); }
  next() { if (this.host) this.host.next(); else this.emit('go', this.qi + 1); }
  prev() { if (this.host) this.host.prev(); else if (this.qi > 0) this.emit('go', this.qi - 1); else this.player.seek(0); }
  openQueue() { if (this.host && this.host.hasEpisodes) { this.panels.close(); this.host.episodes(); } else this.panels.toggle('queue'); }
  ended() {
    if (this.host) return this.host.event('ended');
    if (this.prefs.get('repeat') === 'all' && this.queue.length) return this.emit('go', (this.qi + 1) % this.queue.length);
    if (this.qi >= 0 && this.qi < this.queue.length - 1) this.emit('go', this.qi + 1); else this.show();
  }
  nextFit() {
    const k = FITS.map((x) => x[0]), i = (k.indexOf(this.prefs.get('fit')) + 1) % k.length;
    this.player.setFit(k[i]);
    this.prefs.emit('change', 'fit');
    this.meter('fit', null, FITS[i][1]);
  }
  cycleHdr() {
    const k = ['auto', 'look', 'sdr'], P = this.prefs, hdr = this.player.isHdr;
    const list = hdr ? k : ['auto', 'look'], m = list[(list.indexOf(P.get('hdrMode')) + 1) % list.length];
    P.set('hdrMode', m);
    this.meter('hdr', null, { auto: hdr ? 'HDR: as your screen can' : 'HDR look: off', look: 'HDR look: on', sdr: 'HDR off: normal colours' }[m]);
  }
  async shot() {
    try {
      const b = await this.player.screenshot(), t = this.player.time();
      const name = `${(this.title.textContent || 'video').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 60)} ${fmtTime(t).replace(/:/g, '-')}.png`;
      const file = new File([b], name, { type: 'image/png' });
      if (isTouch() && navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
      this.download(b, name);
      this.toast('Screenshot saved');
    } catch (e) { this.toast(/insecure|taint|cross-origin/i.test(e.message || '') ? 'This source does not allow screenshots. Set the decoder to HW+.' : 'No picture to save'); }
  }
  download(blob, name) {
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
  }
  async pip() {
    const P = this.player, v = P.video;
    try {
      if (document.pictureInPictureElement) return await document.exitPictureInPicture();
      if (v.webkitPresentationMode === 'picture-in-picture') return v.webkitSetPresentationMode('inline');
      let el = v;
      if ((P.soft || P.fxOn) && P.gl.captureStream) {
        // the picture is on a canvas: send that to the small window
        el = this.pv = this.pv || h('video', { muted: true, playsinline: true, class: 'pv' });
        if (!el.isConnected) document.body.append(el);
        el.muted = true;
        el.srcObject = P.gl.captureStream();
        await el.play();
        el.onleavepictureinpicture = () => { el.srcObject.getTracks().forEach((t) => t.stop()); el.srcObject = null; el.remove(); this.pv = null; };
      }
      v.disablePictureInPicture = false;
      if (el.requestPictureInPicture) await el.requestPictureInPicture();
      else if (v.webkitSupportsPresentationMode && v.webkitSupportsPresentationMode('picture-in-picture')) v.webkitSetPresentationMode('picture-in-picture');
      else this.toast('This browser has no small window. In Firefox use the button on the video.');
    } catch (e) { this.toast('The small window did not open'); P.log('pip: ' + e.message); }
  }
  isFull() { const d = root.document; return !!(d.fullscreenElement || d.webkitFullscreenElement); }
  async full(on) {
    const d = root.document, el = d.documentElement, req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (on == null) on = !this.isFull();
    if (!req) return this.rotate();                // iPhone: the page is already as big as Safari allows, so turn it
    try {
      if (on) { await req.call(el, { navigationUI: 'hide' }); this.madeFull = true; this.orient(); }
      else { try { root.screen.orientation.unlock(); } catch (e) {} await (d.exitFullscreen || d.webkitExitFullscreen).call(d); }
    } catch (e) { this.player.log('full screen: ' + e.message); }
  }
  async orient(want) {
    const o = this.prefs.get('orientation'), s = root.screen.orientation;
    if (!s || !s.lock || !isTouch()) return false;
    const { w, h: hh } = this.player.size();
    const m = want || (o === 'auto' ? (w >= hh ? 'landscape' : 'portrait') : o);
    try { if (m === 'sensor') s.unlock(); else await s.lock(m); return true; } catch (e) { return false; }
  }
  async rotate() {
    const land = this.app.clientWidth > this.app.clientHeight;
    if (!this.rot && root.document.documentElement.requestFullscreen && root.screen.orientation && root.screen.orientation.lock && isTouch()) {
      if (!this.isFull()) try { await root.document.documentElement.requestFullscreen({ navigationUI: 'hide' }); this.madeFull = true; } catch (e) {}
      if (await this.orient(land ? 'portrait' : 'landscape')) return;
    }
    this.rot = !this.rot;
    this.app.classList.toggle('rot', this.rot);
    this.fitRot();
    if (!this.rotW) { this.rotW = () => this.fitRot(); addEventListener('resize', this.rotW); }
  }
  fitRot() {
    const s = this.app.style;
    if (this.rot) { s.width = innerHeight + 'px'; s.height = innerWidth + 'px'; s.left = innerWidth + 'px'; } else s.width = s.height = s.left = '';
    this.size();
    this.player.layout();
  }
  /** place of a pointer inside the player, also when the page is turned */
  pt(e) {
    const r = this.app.getBoundingClientRect();
    return this.rot ? { x: e.clientY - r.top, y: r.right - e.clientX } : { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  frac(e, el) { const r = el.getBoundingClientRect(); return this.rot ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width; }
  setDim(x) {                                        // -1 dark ... +1 bright
    this.dim = clamp(x, -1, 1);
    document.getElementById('dim').style.opacity = this.dim < 0 ? -this.dim * 0.88 : 0;
    this.player.extraBright = Math.max(0, this.dim) * 0.5;
    this.player.applyVideo();
  }

  /* ------------------------------------------------------------ compare line */
  split() {
    const P = this.player, on = P.compare && P.fxOn && P.rect;
    this.splitEl.classList.toggle('on', !!on);
    if (!on) return;
    const r = P.rect;
    Object.assign(this.splitEl.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
    this.splitEl.style.setProperty('--x', P.split * 100 + '%');
  }

  /* ------------------------------------------------------------ badges, info */
  facts() {
    const P = this.player, v = P.vinfo() || {}, a = P.audioTrack() || {}, out = [];
    const w = v.w || P.video.videoWidth, hh = v.h || P.video.videoHeight;
    if (w > 0 && hh > 1) out.push(w >= 7000 ? '8K' : w >= 3200 ? '4K' : w >= 2400 ? '1440p' : w >= 1800 || hh >= 1000 ? '1080p' : w >= 1200 || hh >= 700 ? '720p' : hh + 'p');
    if (v.dv) out.push('Dolby Vision'); else if (v.trc === 'smpte2084') out.push('HDR10'); else if (v.trc === 'arib-std-b67') out.push('HLG');
    if (v.fps > 45) out.push(Math.round(v.fps) + ' fps');
    const atmos = /atmos/i.test((a.profile || '') + (a.title || ''));
    if (atmos) out.push('Atmos'); else if (/^dts|dca/.test(a.codec || '') && a.ch > 2) out.push(/x/i.test(a.profile || '') && /dts:?x/i.test(a.profile) ? 'DTS:X' : /ma/i.test(a.profile || '') ? 'DTS-HD' : 'DTS');
    if (a.ch >= 6) out.push(a.ch >= 8 ? '7.1' : '5.1');
    return out;
  }
  drawBadges() {
    if (this.player.phase === 'idle') return;
    const k = KIND_NAMES[this.player.kind];
    this.badges.replaceChildren(...this.facts().map((x) => h('i', { class: /dolby|hdr|hlg/i.test(x) ? 'hd' : '' }, x)), ...(k && this.player.phase === 'ready' ? [h('i.way', { title: 'Decoder' }, k)] : []));
    const has = this.player.audioTracks().length;
    this.app.classList.toggle('silent', !has && this.player.phase === 'ready' && this.player.kind !== 'hw');
  }
  drawStat() {
    const P = this.player, v = P.vinfo() || {}, s = P.stats(), q = P.video.getVideoPlaybackQuality ? P.video.getVideoPlaybackQuality() : {};
    const soft = P.soft ? ` drawn ${P.soft.shown}, lost ${P.soft.dropped}` : ` drawn ${q.totalVideoFrames || 0}, lost ${q.droppedVideoFrames || 0}`;
    const r = P.rect || {};
    this.statEl.textContent = [`${KIND_NAMES[P.kind] || ''}${P.engine && P.engine.viaRelay ? ' through the server' : P.src && P.src.file ? ' own file' : ' direct'}  ${v.codec || ''} ${v.w || P.video.videoWidth}x${v.h || P.video.videoHeight} ${v.fps ? (+v.fps).toFixed(2) + ' fps' : ''}`,
      `screen ${Math.round(r.w || 0)}x${Math.round(r.h || 0)}  effects ${P.fxOn && !P.soft ? 'on' : 'off'} `, `frames${soft}`, `loaded ahead ${(s.ahead || 0).toFixed(0)} s   ${s.speed ? (s.speed * 8 / 1e6).toFixed(1) + ' Mbit/s' : ''}`].join('\n');
  }
  setStat(on) { this.statOn = on; this.statEl.classList.toggle('on', on); if (on) this.drawStat(); }

  /* ------------------------------------------------------------ errors */
  failed(e) {
    const P = this.player, [t, d] = explain(e), again = () => { this.err.classList.remove('on'); P.retry(); };
    this.spin.classList.remove('on');
    this.cover.classList.add('on');
    const b = (label, i, f, c) => h('button.btn' + (c ? '.' + c : ''), { onclick: f }, ic(i), h('span', null, label));
    this.err.replaceChildren(h('div.ecard', null, h('b', null, t), h('p', null, d),
      h('div.ebtns', null, b('Try again', 'loop', again, 'main'), this.host && b('Other streams', 'list', () => this.host.back()),
        this.host && this.host.normal && b('Normal player', 'swap', () => this.host.normal()), P.src && P.src.url && b('Open in another app', 'out', () => { this.panels.open('cast'); }),
        b('Send log', 'log', () => this.shareLog())),
      h('details', null, h('summary', null, 'What was tried'), h('pre', null, P.errors.map((x) => `${KIND_NAMES[x.kind] || x.kind}: ${x.code} ${x.status || ''} ${x.message}`).join('\n')))));
    this.err.classList.add('on');
    this.show();
    if (this.host) this.host.event('failed', { code: e.code, message: t });
  }
  async shareLog() {
    const text = this.player.report();
    const file = new File([text], 'strong-player-log.txt', { type: 'text/plain' });
    try {
      if (isTouch() && navigator.canShare && navigator.canShare({ files: [file] })) return await navigator.share({ files: [file], title: 'Player log' });
      if (isTouch() && navigator.share) return await navigator.share({ text, title: 'Player log' });
    } catch (e) { if (e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(text); this.toast('Log copied'); } catch (e) { this.download(file, file.name); this.toast('Log saved as a file'); }
  }

  /* ------------------------------------------------------------ buttons of the phone and the keyboard */
  media() {
    const m = navigator.mediaSession, P = this.player;
    if (!m) return;
    const on = (n, f) => { try { m.setActionHandler(n, f); } catch (e) { /* not known here */ } };
    on('play', () => P.play()); on('pause', () => P.pause()); on('stop', () => P.pause());
    on('seekbackward', (d) => P.skip(-(d.seekOffset || this.prefs.get('seekStep')))); on('seekforward', (d) => P.skip(d.seekOffset || this.prefs.get('seekStep')));
    on('seekto', (d) => P.seek(d.seekTime));
    on('nexttrack', () => this.next()); on('previoustrack', () => this.prev());
    on('enterpictureinpicture', () => this.pip());
    P.on('time', () => {
      const now = performance.now();
      if (now - (this.mpt || 0) < 2000 || P.phase !== 'ready') return;
      this.mpt = now;
      const d = P.duration();
      try { if (d > 0 && m.setPositionState) m.setPositionState({ duration: d, position: clamp(P.time(), 0, d), playbackRate: P.video.playbackRate || 1 }); } catch (e) {}
    });
  }
  meta(s) {
    if (!navigator.mediaSession || !window.MediaMetadata) return;
    try { navigator.mediaSession.metadata = new MediaMetadata({ title: s.title || s.name || 'Video', artist: s.sub || '', artwork: s.poster ? [{ src: s.poster }] : [] }); } catch (e) {}
  }
}
export { IS_APPLE, IS_PHONE };
