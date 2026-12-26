/* soft.js - software picture path: frames from the FFmpeg worker are drawn at the time of the <video> clock. */
import { Emitter } from './util.js';
import { Rpc } from './direct.js';

export class SoftVideo extends Emitter {
  /** painter: Painter from gl.js, video: the clock */
  constructor(video, painter) {
    super();
    this.video = video;
    this.painter = painter;
    this.frames = [];
    this.gen = 0;
    this.dead = false;
    this.last = null;
    this.level = 0;
    this.late = 0; this.shown = 0; this.dropped = 0;
    this.max = 10;
  }
  async open(par, stream, port, mod) {
    this.rpc = new Rpc('aux');
    this.stream = stream;
    await this.rpc.call('load', mod);
    const px = (stream.w || 720) * (stream.h || 576);
    this.max = px > 3e6 ? 6 : px > 1e6 ? 10 : 20;
    await this.rpc.call('vopen', { par, port, credits: this.max }, [par, port]);
    this.rpc.on('frame', (f) => this.onFrame(f));
    this.rpc.on('vend', (m) => { if (m.gen === this.gen) this.ended = true; });
    this.rpc.on('vstat', (m) => { this.q = m.q; });
    this.rpc.on('error', (m) => this.emit('fatal', m.error));
    this.interval = 1 / (stream.fps || 25);
    const loop = () => { if (this.dead) return; this.raf = requestAnimationFrame(loop); this.draw(); };
    this.raf = requestAnimationFrame(loop);
    // a hidden tab has no animation frames: keep the queue moving so playback does not stop
    this.bg = setInterval(() => { if (document.hidden) this.draw(true); }, 250);
  }
  flush(gen, t) {
    this.gen = gen;
    this.frames = [];
    this.ended = false;
    this.fresh = true;
    if (this.rpc) this.rpc.tell('setcredit', { n: this.max });
  }
  finish(gen) { if (this.rpc) this.rpc.tell('vfinish', { gen }); }
  credit(n) { this.rpc.tell('credit', { n, gen: this.gen }); }
  onFrame(f) {
    if (f.gen !== this.gen || this.dead) return;
    let i = this.frames.length;
    while (i > 0 && this.frames[i - 1].pts > f.pts) i--;
    this.frames.splice(i, 0, f);
    if (this.fresh) { this.fresh = false; this.show(f, true); this.emit('first', f); }
  }
  show(f, keep) {
    this.last = f;
    this.shown++;
    this.painter.setFrame(f);
    this.emit('frame', f);
  }
  draw(noPaint) {
    const t = this.video.currentTime + 0.004;
    let n = 0, pick = null;
    while (this.frames.length && this.frames[0].pts <= t) { pick = this.frames.shift(); n++; }
    if (pick) {
      if (n > 1) this.dropped += n - 1;
      if (!noPaint) this.show(pick);
      this.credit(n);
      this.watch(t - pick.pts);
    } else if (!this.frames.length && !this.video.paused && this.last && !this.ended) this.watch(t - this.last.pts);
  }
  /** Too slow for this device: use cheaper decoding, and tell the player when nothing helps. */
  watch(lag) {
    const now = performance.now();
    if (this.video.paused || this.video.seeking) { this.lagSince = 0; return; }
    if (lag > 0.25) {
      if (!this.lagSince) this.lagSince = now;
      if (now - this.lagSince > 1500) {
        this.lagSince = now;
        if (this.level < 3) { this.level++; this.rpc.tell('speed', { level: this.level }); this.emit('slow', this.level); }
        else if (lag > 2) this.emit('tooslow', lag);
      }
    } else this.lagSince = 0;
  }
  step(dir) {                                  // frame by frame
    if (dir > 0 && this.frames.length) { const f = this.frames.shift(); this.show(f); this.credit(1); return f.pts; }
    return null;
  }
  buffered() { return this.frames.length ? this.frames[this.frames.length - 1].pts : 0; }
  destroy() {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    clearInterval(this.bg);
    this.frames = [];
    if (this.rpc) this.rpc.kill();
  }
}
