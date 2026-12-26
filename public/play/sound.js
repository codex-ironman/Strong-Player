/* sound.js - sound modes, bass, treble, spatial, volume leveler and boost up to 200%.
 * Two ways to do the same thing:
 *   Web Audio     changes are heard at once (Chrome, Edge, Firefox, Android)
 *   inside FFmpeg while the sound is decoded (Safari, iPhone: Web Audio cannot reach this kind of video there) */
import { IS_APPLE } from './engine/direct.js';

export const MODES = {
  normal: { name: 'Normal', bass: 0, mud: 0, voice: 0, treble: 0, width: 0, level: 0 },
  clarity: { name: 'Clarity', sub: 'Clear voices', bass: -2, mud: -2.5, voice: 4.5, treble: 1.5, width: 0, level: 0.35 },
  cinema: { name: 'Cinematic', sub: 'Deep and wide', bass: 4.5, mud: -1, voice: 1, treble: 2, width: 0.35, level: 0 },
  music: { name: 'Music', sub: 'Bass and sparkle', bass: 3, mud: -0.5, voice: 0.5, treble: 3, width: 0.2, level: 0 },
  night: { name: 'Night', sub: 'Quiet blasts, loud voices', bass: -5, mud: -1, voice: 3.5, treble: 0, width: 0, level: 0.85, night: true }
};

/** the settings of the user -> numbers for the filters */
export function soundPlan(get) {
  const m = MODES[get('sound')] || MODES.normal;
  return {
    bass: m.bass + get('bass'), treble: m.treble + get('treble'), voice: m.voice, mud: m.mud,
    width: Math.min(1, m.width + get('spatial')), level: Math.max(m.level, get('leveler') ? 0.7 : 0), night: !!m.night, gain: get('boost')
  };
}
export const isPlain = (p) => !p.bass && !p.treble && !p.voice && !p.mud && !p.width && !p.level && !p.night && Math.abs(p.gain - 1) < 0.01;

export class WebSound {
  static ok() { return !IS_APPLE && !!(window.AudioContext || window.webkitAudioContext); }
  constructor(video) { this.video = video; this.ctx = null; }
  build() {
    const C = this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'playback' });
    const src = this.src = C.createMediaElementSource(this.video);
    const f = (type, hz, q) => { const b = C.createBiquadFilter(); b.type = type; b.frequency.value = hz; if (q) b.Q.value = q; b.gain.value = 0; return b; };
    this.n = { bass: f('lowshelf', 110), mud: f('peaking', 300, 0.9), voice: f('peaking', 2700, 0.8), treble: f('highshelf', 7000) };
    // stereo width: the difference between left and right is made stronger, deep tones stay in the middle
    const inn = C.createGain(), split = C.createChannelSplitter(2), merge = C.createChannelMerger(2), side = C.createGain(), neg = C.createGain(), hp = C.createBiquadFilter();
    inn.channelCount = 2; inn.channelCountMode = 'explicit';
    const wide = this.wide = C.createGain();
    wide.gain.value = 0; neg.gain.value = -1; side.gain.value = 0.5;
    hp.type = 'highpass'; hp.frequency.value = 250;
    inn.connect(split);
    split.connect(side, 0); split.connect(neg, 1); neg.connect(side);
    side.connect(hp); hp.connect(wide);
    const inv = C.createGain(); inv.gain.value = -1;
    wide.connect(merge, 0, 0); wide.connect(inv); inv.connect(merge, 0, 1);
    split.connect(merge, 0, 0); split.connect(merge, 1, 1);
    // leveler: quiet parts up, loud parts down
    const comp = this.comp = C.createDynamicsCompressor(), dry = this.dry = C.createGain(), wet = this.wet = C.createGain();
    comp.threshold.value = -34; comp.knee.value = 16; comp.ratio.value = 4; comp.attack.value = 0.008; comp.release.value = 0.35;
    wet.gain.value = 0;
    const gain = this.gain = C.createGain(), lim = this.lim = C.createDynamicsCompressor();
    lim.threshold.value = -2; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.12;
    const n = this.n;
    src.connect(n.bass); n.bass.connect(n.mud); n.mud.connect(n.voice); n.voice.connect(n.treble); n.treble.connect(inn);
    merge.connect(dry); merge.connect(comp); comp.connect(wet);
    dry.connect(gain); wet.connect(gain); gain.connect(lim); lim.connect(C.destination);
  }
  /** returns false when this way cannot be used */
  apply(p) {
    if (!this.ctx) {
      if (isPlain(p)) return true;               // nothing to do: leave the sound untouched
      try { this.build(); } catch (e) { console.warn(e); return false; }
    }
    const t = this.ctx.currentTime, set = (a, v) => a.setTargetAtTime(v, t, 0.04);
    set(this.n.bass.gain, p.bass); set(this.n.mud.gain, p.mud); set(this.n.voice.gain, p.voice); set(this.n.treble.gain, p.treble);
    set(this.wide.gain, p.width * 1.1);
    set(this.dry.gain, 1 - p.level); set(this.wet.gain, p.level);
    set(this.gain.gain, p.gain);
    this.resume();
    return true;
  }
  get on() { return !!this.ctx; }
  resume() { if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {}); }
  latency() { return this.ctx ? (this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0) : 0; }
}
