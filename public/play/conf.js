/* conf.js - reads an mpv.conf and takes over the lines that a browser can do */
import { clamp, langKey } from './engine/util.js';

const yes = (v) => !/^(no|off|0|false)$/i.test(v);
const num = (v) => parseFloat(v) || 0;
const col = (v) => { let m = /^#?([0-9a-f]{8}|[0-9a-f]{6})$/i.exec(v.trim()); if (m) return { c: '#' + m[1].slice(-6).toLowerCase(), a: m[1].length === 8 ? parseInt(m[1].slice(0, 2), 16) / 255 : 1 }; m = v.split('/').map(Number); if (m.length > 2 && !m.some(isNaN)) return { c: '#' + m.slice(0, 3).map((x) => Math.round(clamp(x, 0, 1) * 255).toString(16).padStart(2, '0')).join(''), a: m[3] == null ? 1 : m[3] }; return null; };

const MAP = {
  volume: (v, s) => { const x = clamp(num(v) / 100, 0, 2); s('volume', Math.min(1, x)); s('boost', Math.max(1, x)); }, mute: (v, s) => s('muted', yes(v)), speed: (v, s) => { s('speed', clamp(num(v), 0.25, 4)); s('keepSpeed', num(v) !== 1); },
  alang: (v, s) => s('audioLangs', langs(v)), slang: (v, s) => s('subLangs', langs(v)), 'sub-scale': (v, s) => s('subSize', clamp(Math.round(num(v) * 100), 50, 250)), 'sub-font-size': (v, s) => s('subSize', clamp(Math.round(num(v) / 45 * 100), 50, 250)),
  'sub-pos': (v, s) => s('subPos', clamp(100 - num(v), 0, 85)), 'sub-margin-y': (v, s) => s('subPos', clamp(Math.round(num(v) / 7.2), 0, 85)), 'sub-bold': (v, s) => s('subBold', yes(v)), 'sub-border-size': (v, s) => s('subOutline', clamp(num(v) / 1.5, 0, 5)), 'sub-outline-size': (v, s) => s('subOutline', clamp(num(v) / 1.5, 0, 5)),
  'sub-color': (v, s) => { const c = col(v); if (!c) return false; s('subColor', c.c); }, 'sub-back-color': (v, s) => { const c = col(v); if (!c) return false; s('subBg', c.a > 0.05 ? 'box' : 'none'); if (c.a > 0.05) s('subBgOpacity', Math.round(c.a * 100) / 100); },
  'sub-border-style': (v, s) => s('subBg', /box/.test(v) ? 'box' : 'none'), 'sub-ass-override': (v, s) => s('subOwnStyle', /force|strip/.test(v)), 'sub-visibility': (v, s) => s('subAuto', yes(v) ? 'smart' : 'off'), sid: (v, s) => (v === 'no' ? s('subAuto', 'off') : v === 'auto' ? undefined : false),
  brightness: (v, s) => s('brightness', clamp(num(v) / 100, -0.5, 0.5)), contrast: (v, s) => s('contrast', clamp(1 + num(v) / 100, 0.5, 1.6)), saturation: (v, s) => s('saturation', clamp(1 + num(v) / 100, 0, 2)), gamma: (v, s) => s('gamma', clamp(Math.pow(8, num(v) / 100), 0.5, 2)),
  deband: (v, s) => s('deband', yes(v) ? 0.7 : 0), 'deband-iterations': (v, s) => s('deband', clamp(num(v) / 4, 0, 1)), sharpen: (v, s) => s('sharpen', clamp(num(v), 0, 1)), interpolation: (v, s) => s('smooth', yes(v)),
  scale: (v, s) => s('upscale', /bilinear|nearest/.test(v) ? 'off' : /ewa|lanczos|spline|jinc/.test(v) ? 'hq' : 'sharp'), 'glsl-shaders': (v, s) => (/anime|a4k/i.test(v) ? s('upscale', 'anime') : /fsr|cas|ravu|nnedi|fsrcnn/i.test(v) ? s('upscale', 'hq') : false), 'glsl-shader': (v, s) => MAP['glsl-shaders'](v, s),
  hwdec: (v, s) => s('engine', v === 'no' ? 'sw' : /mediacodec$|vaapi$|^auto/.test(v) ? 'auto' : 'hw+'), profile: (v, s) => (/gpu-hq|high-quality/.test(v) ? s('upscale', 'hq') : false), panscan: (v, s) => s('fit', num(v) > 0.5 ? 'fill' : 'fit'), keepaspect: (v, s) => s('fit', yes(v) ? 'fit' : 'stretch'),
  'video-unscaled': (v, s) => s('fit', yes(v) ? 'orig' : 'fit'), 'video-aspect-override': (v, s) => { const r = /^(\d+):(\d+)$/.test(v) ? v : { '1.7777': '16:9', '1.7778': '16:9', '1.3333': '4:3', '2': '18:9', '2.0': '18:9', '2.3333': '21:9', '2.35': '21:9' }[v]; if (!['16:9', '4:3', '18:9', '21:9'].includes(r)) return false; s('fit', r); },
  'save-position-on-quit': (v, s) => s('resume', yes(v)), 'loop-file': (v, s) => s('repeat', yes(v) ? 'one' : 'off'), loop: (v, s) => s('repeat', yes(v) ? 'one' : 'off'), 'loop-playlist': (v, s) => s('repeat', yes(v) ? 'all' : 'off'), pause: (v, s) => s('autoplay', !yes(v)),
  'audio-channels': (v, s) => s('surround', /5\.1|7\.1|^auto$/.test(v)), 'audio-spdif': (v, s) => s('surround', !!v), 'target-trc': (v, s) => s('hdrMode', /srgb|bt\.?1886|gamma/.test(v) ? 'sdr' : 'auto'), 'target-colorspace-hint': (v, s) => s('hdrMode', yes(v) ? 'auto' : 'sdr'), 'hdr-compute-peak': () => undefined
};
function langs(v) { const a = v.split(',').map((x) => langKey(x)).filter(Boolean); return a.length ? [...new Set(a)] : ['eng']; }

export function applyConf(text, prefs) {
  const used = [], no = [];
  for (const line of String(text).split('\n')) {
    const l = line.replace(/(^|\s)#.*$/, '').trim();
    if (!l || l[0] === '[') continue;
    let [, k, v] = /^(?:--)?([a-z0-9-]+)(?:-append|-add|-set)?\s*(?:=\s*(.*))?$/i.exec(l) || [];
    if (!k) { no.push(l.slice(0, 30)); continue; }
    v = v == null ? 'yes' : v.replace(/^"(.*)"$|^'(.*)'$/, '$1$2').trim();
    if (!MAP[k] && k.startsWith('no-') && MAP[k.slice(3)]) { k = k.slice(3); v = 'no'; }
    let r = false;
    if (Object.prototype.hasOwnProperty.call(MAP, k)) r = MAP[k](v, (a, b) => { prefs.set(a, b, true); });
    if (r === false) no.push(k); else used.push(k);
  }
  if (used.length) prefs.emit('change', '*');
  return { used, no };
}
