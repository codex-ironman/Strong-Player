/* prefs.js - all player settings.
 * Order: built-in defaults < defaults from the control panel < what was changed on this device. */
import { Emitter } from './engine/util.js';

export const DEF = {
  // look and handling
  layout: 'modern', accent: '#7c63ff', uiScale: 1, hudTime: 3.5, clean: false,
  orientation: 'auto', seekStep: 10, longSpeed: 2, gestures: true, swipeSeek: true, swipeVolume: true, swipeBright: true, doubleTap: true, haptic: true,
  // playing
  engine: 'auto', resume: true, autoplay: true, background: false, repeat: 'off', speed: 1, keepSpeed: false, skipIntro: 'button',
  // sound
  volume: 1, boost: 1, muted: false, sound: 'normal', bass: 0, treble: 0, spatial: 0, leveler: false, audioLangs: ['hin', 'eng'], dubbed: false,
  original: false, surround: false, centerMix: 0.85, audioDelay: 0,
  // subtitles
  subAuto: 'smart', subLangs: ['eng', 'hin'], subSize: 100, subPos: 6, subBold: false, subBg: 'none', subBgOpacity: 0.6, subColor: '#ffffff',
  subOutline: 2, subFont: 'system', subOwnStyle: false, subDelay: 0,
  // picture
  fit: 'fit', brightness: 0, contrast: 1, saturation: 1, gamma: 1, warmth: 0, night: 0, enhance: false, enhanceK: 0.6, upscale: 'off', sharpen: 0,
  deband: 0, smooth: false, hdrLook: 0, hdrMode: 'auto', dolbyVision: true,
  // vr
  vr: 'off', stereo: 'mono', fov: 90, headTrack: false,
  showLogButton: true
};
const KEY = 'strong.player.v1';

export class Prefs extends Emitter {
  constructor() {
    super();
    this.base = Object.assign({}, DEF);
    this.own = {};
    try { this.own = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { this.own = {}; }
  }
  /** defaults set in the control panel (same for every device) */
  async sync() {
    try {
      const r = await fetch('/x/prefs', { credentials: 'same-origin' });
      if (!r.ok) return;
      const j = await r.json();
      for (const k in j.player || {}) if (k in DEF && typeof j.player[k] === typeof DEF[k]) this.base[k] = j.player[k];
      const p = document.getElementById('panel');
      this.admin = !!j.admin;
      if (p) p.hidden = !j.admin;
      this.emit('synced');
    } catch (e) { /* works without the server too */ }
  }
  get(k) { return k in this.own ? this.own[k] : this.base[k]; }
  set(k, v, quiet) {
    if (JSON.stringify(v) === JSON.stringify(this.base[k])) delete this.own[k]; else this.own[k] = v;
    this.save();
    if (!quiet) this.emit('change', k);
  }
  reset(keys) { (keys || Object.keys(this.own)).forEach((k) => delete this.own[k]); this.save(); this.emit('change', '*'); }
  save() {
    clearTimeout(this.t);
    this.t = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(this.own)); } catch (e) {} }, 150);
  }
}

/* What was chosen for one film or series: sound language, subtitles, delays, picture size. */
const MKEY = 'strong.memory.v1';
export const memory = {
  all() { try { return JSON.parse(localStorage.getItem(MKEY) || '{}') || {}; } catch (e) { return {}; } },
  get(id) { return id ? this.all()[id] || {} : {}; },
  put(id, o) {
    if (!id) return;
    const a = this.all();
    a[id] = Object.assign(a[id] || {}, o, { t: Date.now() });
    const k = Object.keys(a);
    if (k.length > 250) k.sort((x, y) => a[x].t - a[y].t).slice(0, k.length - 250).forEach((x) => delete a[x]);
    try { localStorage.setItem(MKEY, JSON.stringify(a)); } catch (e) {}
  }
};
