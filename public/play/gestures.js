/* gestures.js - fingers, mouse, keyboard and head tracking */
import { clamp, fmtTime } from './engine/util.js';

const FAST = 4;

export class Gestures {
  constructor(hud) {
    this.u = hud; this.p = hud.player;
    this.g = (k) => hud.prefs.get(k);
    this.f = new Map();
    this.last = { t: 0 };
    this.sum = 0;
    const t = hud.touch;
    t.addEventListener('pointerdown', (e) => this.down(e));
    t.addEventListener('pointermove', (e) => this.move(e));
    t.addEventListener('pointerup', (e) => this.up(e, true));
    t.addEventListener('pointercancel', (e) => this.up(e, false));
    t.addEventListener('dblclick', (e) => { e.preventDefault(); });
    hud.app.addEventListener('contextmenu', (e) => { if (e.target.closest('input,textarea,pre')) return; e.preventDefault(); if (this.mouse) hud.panels.open('tools'); });
    hud.app.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    // Safari zooms the whole page with two fingers: the player does that itself
    for (const n of ['gesturestart', 'gesturechange']) document.addEventListener(n, (e) => e.preventDefault());
    hud.app.addEventListener('click', (e) => { const b = e.target.closest('button'); if (e.detail && b) b.blur(); }, true);
    addEventListener('keydown', (e) => this.key(e));
    this.line();
  }
  size() { return { W: this.u.app.clientWidth || 1, H: this.u.app.clientHeight || 1 }; }
  vr() { return this.g('vr') !== 'off'; }

  down(e) {
    const u = this.u, p = u.pt(e);
    this.mouse = e.pointerType === 'mouse';
    if (this.mouse && e.button !== 0) return;
    if (u.host) u.host.event('touch');
    try { u.touch.setPointerCapture(e.pointerId); } catch (x) {}
    this.f.set(e.pointerId, { x: p.x, y: p.y, x0: p.x, y0: p.y, t: performance.now() });
    clearTimeout(this.long);
    if (this.f.size === 1) {
      this.mode = 'wait';
      const { W, H } = this.size();
      this.edge = !this.mouse && (p.y < 22 || p.y > H - 22 || p.x < 14 || p.x > W - 14);
      if (!u.locked && this.g('gestures') && this.p.phase === 'ready') this.long = setTimeout(() => this.hold(), 420);
    } else if (this.f.size === 2 && !u.locked && this.g('gestures')) {
      if (this.mode === 'fast') this.p.boostRate(0);
      const [a, b] = [...this.f.values()];
      this.mode = 'pinch';
      this.pin = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: this.p.zoom, fov: this.g('fov'), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, px: this.p.panX, py: this.p.panY };
    }
  }
  hold() {
    if (this.mode !== 'wait' || this.p.paused || this.p.live()) return;
    this.mode = 'fast';
    this.rate = this.g('longSpeed');
    this.p.boostRate(this.rate);
    this.u.buzz(20);
    this.u.hide();
    this.tell();
  }
  tell() { this.u.meter('fwd', null, this.rate + 'x' + (this.rate < FAST ? '   slide for ' + FAST + 'x' : '')); clearTimeout(this.u.gt); }

  move(e) {
    const a = this.f.get(e.pointerId), u = this.u, P = this.p;
    if (!a) return;
    const p = u.pt(e), dx = p.x - a.x, dy = p.y - a.y, X = p.x - a.x0, Y = p.y - a.y0, { W, H } = this.size();
    a.x = p.x; a.y = p.y;
    if (u.locked) return;
    if (this.mode === 'wait') {
      if (Math.hypot(X, Y) < (this.mouse ? 5 : 11)) return;
      clearTimeout(this.long);
      if (this.vr()) this.mode = 'look';
      else if (P.zoom > 1.01) this.mode = 'pan';
      else if (this.mouse || !this.g('gestures') || this.edge || P.phase !== 'ready') this.mode = 'none';
      else if (Math.abs(X) > Math.abs(Y) * 1.2) { this.mode = this.g('swipeSeek') && P.duration() > 0 ? 'seek' : 'none'; this.from = P.time(); this.to = this.from; }
      else {
        this.mode = 'none';
        const control = this.side(a.x0 < W / 2);
        if (control && this.adjustDevice(control, -Y / (H * 0.75))) {
          this.mode = 'device';
          this.control = control;
        }
      }
      a.x0 = p.x; a.y0 = p.y;
      return;
    }
    if (this.mode === 'fast') {
      const r = Math.max(X, -Y) > 55 ? FAST : this.g('longSpeed');
      if (r !== this.rate) { this.rate = r; P.boostRate(r); u.buzz(); this.tell(); }
    } else if (this.mode === 'pinch' && this.f.size >= 2) {
      const [m, n] = [...this.f.values()], d = Math.hypot(m.x - n.x, m.y - n.y), k = this.pin;
      if (this.vr()) { u.prefs.set('fov', clamp(Math.round(k.fov * k.d / d), 30, 140)); u.meter('vr', null, 'View ' + this.g('fov') + '°'); return; }
      let z = clamp(k.z * d / k.d, 0.5, 6);
      if (Math.abs(z - 1) < 0.05) z = 1;
      if (z !== 1 && P.zoom === 1) u.buzz(8);
      P.panX = k.px + (m.x + n.x) / 2 - k.cx; P.panY = k.py + (m.y + n.y) / 2 - k.cy;
      P.setZoom(z);
      u.meter('fit', null, Math.round(z * 100) + '%');
    } else if (this.mode === 'pan') P.setZoom(P.zoom, dx, dy);
    else if (this.mode === 'look') this.turn(dx, dy);
    else if (this.mode === 'seek') {
      // a full swipe over the screen = 90 seconds, a fast swipe goes further
      const span = Math.min(P.duration(), 90 + Math.max(0, Math.abs(X) - W * 0.45) * 1.6);
      this.to = clamp(this.from + X / W * span, 0, P.duration());
      const df = this.to - this.from;
      u.dragTo = this.to; u.time(); u.app.dataset.ui = 'on';
      u.meter(df < 0 ? 'rew' : 'fwd', null, `${fmtTime(this.to)}   ${df < 0 ? '−' : '+'}${fmtTime(Math.abs(df))}`);
    } else if (this.mode === 'device' && P.phase === 'ready' && dy) {
      if (!this.adjustDevice(this.control, -dy / (H * 0.75))) this.mode = 'none';
    }
  }
  side(left) {
    if (!this.g('gestures') || !this.g(left ? 'swipeBright' : 'swipeVolume')) return null;
    return left ? 'brightness' : 'volume';
  }
  deviceControls() {
    return this.u.host?.systemControls || window.strong?.systemControls;
  }
  adjustDevice(control, delta) {
    // Only a native host can change the device. Never emulate this with a media effect.
    try {
      if (this.deviceControls()?.adjust(control, clamp(delta, -1, 1)) === true) return true;
    } catch { /* The host may deny device access. */ }
    const left = control === 'brightness';
    if (this.hint !== control || performance.now() - this.hintedAt > 4000) {
      this.u.meter(left ? 'sun' : 'vol', null, left ? 'Use system brightness controls' : 'Use device volume buttons');
      this.hint = control;
      this.hintedAt = performance.now();
    }
    return false;
  }
  up(e, ok) {
    const a = this.f.get(e.pointerId), u = this.u, P = this.p;
    this.f.delete(e.pointerId);
    clearTimeout(this.long);
    if (!a) return;
    const m = this.mode;
    if (m === 'pinch') { if (this.f.size === 0) { this.mode = ''; if (P.zoom < 1.03 && P.zoom > 0.97) P.setZoom(1); } return; }
    this.mode = '';
    if (m === 'fast') { P.boostRate(0); u.gestEl.classList.remove('on'); return; }
    if (m === 'seek') { u.dragTo = null; if (ok && Math.abs(this.to - this.from) > 0.8) P.seek(this.to); u.time(); u.show(1200); return; }
    if (m !== 'wait' || !ok) return;
    if (this.mouse) this.click(e); else this.tap(a.x, a.y);
  }
  click(e) {
    const u = this.u, now = performance.now();
    if (u.locked) return u.show();
    if (u.panels.name) return u.panels.close();
    if (u.app.dataset.tap === 'on') { u.app.dataset.tap = ''; return this.p.play(); }
    if (now - this.last.t < 320) { this.last.t = 0; this.p.toggle(); u.full(); return; }
    this.last.t = now;
    this.p.toggle();
    u.flash(this.p.paused ? 'pause' : 'play');
    u.show();
  }
  tap(x, y) {
    const u = this.u, now = performance.now(), { W } = this.size();
    if (u.locked) return u.show();
    if (u.app.dataset.tap === 'on') { u.app.dataset.tap = ''; return this.p.play(); }
    if (u.panels.name) return u.panels.close();
    const zone = x < W * 0.36 ? -1 : x > W * 0.64 ? 1 : 0;
    if (!this.g('doubleTap') || !this.g('gestures')) return u.toggle();
    if (now - this.last.t < 290 && this.last.z === zone || (this.sum && now - this.last.t < 700 && this.last.z === zone && zone)) {
      clearTimeout(this.one);
      this.last = { t: now, z: zone };
      if (!zone) { this.last.t = 0; this.p.toggle(); u.flash(this.p.paused ? 'pause' : 'play'); return; }
      this.jump(zone);
      return;
    }
    this.sum = 0;
    this.last = { t: now, z: zone };
    clearTimeout(this.one);
    this.one = setTimeout(() => u.toggle(), 250);
  }
  /** double-tap: jump, every further tap adds one more step */
  jump(dir) {
    const u = this.u, s = this.g('seekStep');
    this.sum = Math.sign(this.sum) === dir ? this.sum + dir * s : dir * s;
    this.p.skip(dir * s);
    u.buzz();
    const b = document.createElement('div');
    b.className = 'ripple ' + (dir < 0 ? 'l' : 'r');
    b.innerHTML = `<b>${dir < 0 ? '−' : '+'}${Math.abs(this.sum)} s</b>`;
    u.app.querySelectorAll('.ripple').forEach((x) => x.remove());
    u.app.append(b);
    setTimeout(() => b.remove(), 700);
    clearTimeout(this.st);
    this.st = setTimeout(() => { this.sum = 0; }, 720);
  }
  wheel(e) {
    if (this.p.phase !== 'ready' || e.target.closest('#sheet, #home, input, textarea, select')) return;
    e.preventDefault();
    const u = this.u, P = this.p;
    if (u.locked) return;
    const d = clamp(e.deltaY * (e.deltaMode === 1 ? 20 : 1), -120, 120);
    if (this.vr()) { u.prefs.set('fov', clamp(this.g('fov') + d * 0.06, 30, 140)); return; }
    if (e.ctrlKey) { P.setZoom(clamp(P.zoom * Math.exp(-d * 0.006), 0.5, 6)); u.meter('fit', null, Math.round(P.zoom * 100) + '%'); return; }
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const control = this.side(u.pt(e).x < this.size().W / 2);
    if (control && d) this.adjustDevice(control, -d / 120 * 0.05);
  }
  loud(d) {
    const P = this.p;
    let v = clamp((P.video.muted ? 0 : P.volume()) + d, 0, 2);
    if (Math.abs(v - 1) < Math.abs(d) * 0.6) v = 1;
    P.setVolume(v);
    this.u.meter(v > 0.001 ? 'vol' : 'mute', v, Math.round(v * 100) + '%', 2);
  }

  /* ------------------------------------------------------------ keyboard */
  key(e) {
    const u = this.u, P = this.p, k = e.key.length === 1 ? e.key.toLowerCase() : e.key, el = document.activeElement;
    if (e.ctrlKey || e.metaKey || e.altKey || this.off) return;
    if (el && /^(TEXTAREA|SELECT)$/.test(el.tagName) || (el && el.tagName === 'INPUT' && el.type !== 'range')) return;
    if (P.phase === 'idle') return;
    const range = el && el.tagName === 'INPUT';
    if (el && el.tagName === 'BUTTON' && (k === 'Enter' || k === ' ')) return;
    if (range && /^Arrow|Home|End|Page/.test(k)) return;
    const done = () => { e.preventDefault(); e.stopPropagation(); };
    if (u.locked) { if (k === 'Escape' || k === 'l') u.lock(false); else u.show(); return done(); }
    const step = this.g('seekStep') * (e.shiftKey ? 3 : 1), say = (t, i) => u.meter(i || null, null, t);
    const go = (d) => { P.skip(d); u.show(); say(`${d < 0 ? '−' : '+'}${Math.abs(d)} s`, d < 0 ? 'rew' : 'fwd'); };
    const map = {
      ' ': () => { P.toggle(); u.flash(P.paused ? 'pause' : 'play'); }, k: () => map[' '](), Enter: () => map[' '](), MediaPlayPause: () => map[' '](),
      ArrowLeft: () => go(-step), ArrowRight: () => go(step), j: () => go(-step), l: () => go(step),
      ArrowUp: () => this.loud(0.05), ArrowDown: () => this.loud(-0.05), m: () => { P.setMuted(!P.video.muted); say(P.video.muted ? 'Sound off' : 'Sound on', P.video.muted ? 'mute' : 'vol'); },
      f: () => u.full(), Escape: () => { if (u.panels.name) u.panels.close(); else if (u.isFull()) u.full(false); else u.back(); }, Backspace: () => u.back(), GoBack: () => u.back(),
      a: () => this.cycleAudio(), v: () => this.cycleSubs(), c: () => { if (P.subs.sel) { this.lastSub = P.subs.sel.id; P.setSub(null); say('Subtitles off', 'subs'); } else if (this.lastSub) { P.setSub(this.lastSub); say('Subtitles on', 'subs'); } else this.cycleSubs(); },
      z: () => u.nextFit(), '+': () => P.setZoom(P.zoom + 0.1), '=': () => P.setZoom(P.zoom + 0.1), '-': () => P.setZoom(P.zoom - 0.1),
      '.': () => P.step1(1), ',': () => P.step1(-1), '>': () => this.speed(1), '<': () => this.speed(-1), ']': () => this.speed(1), '[': () => this.speed(-1), '\\': () => { P.setRate(1); say('1x', 'speed'); },
      g: () => { P.setSubDelay(P.subs.delay - 0.1); say('Subtitle delay ' + P.subs.delay.toFixed(1) + ' s', 'subs'); }, h: () => { P.setSubDelay(P.subs.delay + 0.1); say('Subtitle delay ' + P.subs.delay.toFixed(1) + ' s', 'subs'); },
      n: () => u.next(), p: () => u.prev(), s: () => u.shot(), i: () => u.panels.toggle('info'), d: () => u.setStat(!u.statOn), e: () => { const x = !this.g('enhance'); u.prefs.set('enhance', x); say('Smart Enhance ' + (x ? 'on' : 'off'), 'video'); },
      r: () => u.rotate(), b: () => u.panels.ab(), q: () => u.openQueue(), w: () => u.pip(), t: () => u.panels.toggle('tools'), y: () => u.panels.toggle('audio'), u: () => u.panels.toggle('subs'), '?': () => u.panels.open('keys'), '/': () => u.panels.open('keys'),
      Home: () => P.seek(0), End: () => P.seek(P.duration() - 5), PageUp: () => this.chapter(1), PageDown: () => this.chapter(-1), MediaTrackNext: () => u.next(), MediaTrackPrevious: () => u.prev()
    };
    if (/^[0-9]$/.test(k)) { P.seek(P.duration() * k / 10); u.show(); return done(); }
    const f = map[k];
    if (f) { f(); done(); u.show(); }
  }
  speed(d) {
    const a = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4], r = this.p.rate;
    const i = a.findIndex((x) => x >= r - 0.001), n = d > 0 ? a.find((x) => x > r + 0.001) || 4 : a.slice(0, i).pop() || 0.25;
    this.p.setRate(n);
    this.u.meter('speed', null, n + 'x');
  }
  cycleAudio() {
    const t = this.p.audioTracks(), i = t.findIndex((x) => x.i === (this.p.audioTrack() || {}).i);
    if (t.length < 2) return this.u.meter('audio', null, 'Only one sound track');
    const n = t[(i + 1) % t.length];
    this.p.setAudio(n.i);
    this.u.meter('audio', null, this.u.panels.audioName(n).title);
  }
  cycleSubs() {
    const s = this.p.subs, t = s.tracks, i = s.sel ? t.indexOf(s.sel) : -1, n = t[i + 1];
    this.p.setSub(n ? n.id : null);
    this.u.meter('subs', null, n ? s.label(n).title : t.length ? 'Subtitles off' : 'No subtitles');
  }
  chapter(d) {
    const c = this.u.chapters(), t = this.p.time();
    if (!c.length) return;
    const x = d > 0 ? c.find((y) => y.s > t + 0.5) : [...c].reverse().find((y) => y.s < t - 3);
    if (x) { this.p.seek(x.s); this.u.meter('book', null, x.n || fmtTime(x.s)); }
  }

  /* ------------------------------------------------------------ compare line */
  line() {
    const s = this.u.splitEl;
    let on = false;
    s.addEventListener('pointerdown', (e) => { on = true; s.setPointerCapture(e.pointerId); e.stopPropagation(); });
    s.addEventListener('pointermove', (e) => { if (on) { this.p.split = clamp(this.u.frac(e, s), 0.02, 0.98); s.style.setProperty('--x', this.p.split * 100 + '%'); this.p.painter && this.p.painter.set({ split: this.p.split }); if (this.p.video.paused) this.p.paint(); } });
    const off = () => { on = false; };
    s.addEventListener('pointerup', off); s.addEventListener('pointercancel', off);
  }

  /* ------------------------------------------------------------ VR */
  turn(dx, dy) {
    const v = this.p.view, k = this.g('fov') / this.size().H * Math.PI / 180 * 1.15;
    if (this.track) { this.yaw0 -= dx * k; return; }
    this.p.look(v.yaw - dx * k, v.pitch + dy * k, 0);
    if (this.p.video.paused) this.p.paint();
  }
  center() { this.yaw0 = null; this.p.look(0, 0, 0); if (this.p.video.paused) this.p.paint(); }
  async head(on) {
    if (this.track) { removeEventListener('deviceorientation', this.track); this.track = null; }
    if (!on) { this.p.look(this.p.view.yaw, this.p.view.pitch, 0); return true; }
    const D = window.DeviceOrientationEvent;
    if (!D) return false;
    if (D.requestPermission) { try { if (await D.requestPermission() !== 'granted') return false; } catch (e) { return false; } }
    let seen = false;
    this.yaw0 = null;
    this.track = (e) => {
      if (e.alpha == null) return;
      seen = true;
      const r = Math.PI / 180, or = ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * r;
      // turn the phone's angles into left/right, up/down and tilt
      const a = e.beta * r / 2, b = e.alpha * r / 2, c = -e.gamma * r / 2;
      const c1 = Math.cos(a), s1 = Math.sin(a), c2 = Math.cos(b), s2 = Math.sin(b), c3 = Math.cos(c), s3 = Math.sin(c);
      let q = [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 - s1 * s2 * c3, c1 * c2 * c3 + s1 * s2 * s3];
      q = mul(q, [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
      q = mul(q, [0, 0, Math.sin(-or / 2), Math.cos(-or / 2)]);
      const [x, y, z, w] = q;
      const pitch = Math.asin(clamp(2 * (x * w - y * z), -1, 1)), yaw = Math.atan2(2 * (x * z + y * w), 1 - 2 * (x * x + y * y)), roll = Math.atan2(2 * (x * y + z * w), 1 - 2 * (x * x + z * z));
      if (this.yaw0 == null) this.yaw0 = yaw;
      this.p.look(-(yaw - this.yaw0), pitch, roll);
    };
    addEventListener('deviceorientation', this.track);
    await new Promise((r) => setTimeout(r, 700));
    if (!seen) { removeEventListener('deviceorientation', this.track); this.track = null; return false; }
    return true;
  }
}
function mul(a, b) {
  return [a[0] * b[3] + a[3] * b[0] + a[1] * b[2] - a[2] * b[1], a[1] * b[3] + a[3] * b[1] + a[2] * b[0] - a[0] * b[2],
    a[2] * b[3] + a[3] * b[2] + a[0] * b[1] - a[1] * b[0], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
}
