/* panels.js - all menus of the player */
import { h, ic, section, note, row, toggle, seg, slider, list, btn, grid, tile, select } from './ui.js';
import { clamp, fmtTime, fmtBytes, fmtRate, langName, langKey, langMatch, LANG_LIST } from './engine/util.js';
import { IS_APPLE } from './engine/direct.js';
import { MODES } from './sound.js';
import { KIND_NAMES } from './core.js';
import { FITS, LAYOUTS, isTouch } from './hud.js';
import * as cast from './cast.js';
import { applyConf } from './conf.js';

const TABS = [['audio', 'audio', 'Sound'], ['subs', 'subs', 'Subtitles'], ['video', 'video', 'Picture'], ['speed', 'speed', 'Speed'], ['tools', 'more', 'Tools'], ['settings', 'gear', 'Settings']];
const NAMES = { audio: 'Sound', subs: 'Subtitles', video: 'Picture', speed: 'Speed', tools: 'Tools', settings: 'Player settings', vr: 'VR', info: 'Media info', chapters: 'Chapters', queue: 'Queue', cast: 'Play on another device', keys: 'Keyboard', sleep: 'Sleep timer', loop: 'A-B loop', style: 'Subtitle style', conf: 'mpv.conf' };
const PARENT = { vr: 'tools', info: 'tools', chapters: 'tools', queue: 'tools', cast: 'tools', keys: 'tools', sleep: 'tools', loop: 'tools', conf: 'settings' };
const CODEC = { eac3: 'Dolby Digital Plus', ac3: 'Dolby Digital', truehd: 'Dolby TrueHD', mlp: 'Dolby MLP', dts: 'DTS', aac: 'AAC', opus: 'Opus', flac: 'FLAC', mp3: 'MP3', vorbis: 'Vorbis', alac: 'Apple Lossless', wmav2: 'Windows Media', cook: 'RealAudio', ac4: 'Dolby AC-4',
  hevc: 'HEVC (H.265)', h264: 'AVC (H.264)', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg2video: 'MPEG-2', mpeg4: 'MPEG-4', vc1: 'VC-1', vvc: 'VVC (H.266)', msmpeg4v3: 'DivX 3', wmv3: 'Windows Media 9', theora: 'Theora', rv40: 'RealVideo 4', prores: 'ProRes', mjpeg: 'Motion JPEG' };
const chName = (n) => ({ 1: 'Mono', 2: 'Stereo', 6: '5.1', 7: '6.1', 8: '7.1' }[n] || (n ? n + ' ch' : ''));
const HOW = {
  hw: 'Your browser opens the file itself.', 'hw+': 'Direct play. The original picture goes to the video chip of your device.', sw: 'Direct play. The processor of your device decodes the picture.',
  hls: 'Live stream or HLS link.', copy: 'The picture is the original. The server changed only the box and the sound.', full: 'The server made a new picture, because this device cannot show the original.', server: ''
};

export class Panels {
  constructor(hud) {
    this.u = hud; this.p = hud.player; this.prefs = hud.prefs;
    this.g = (k) => this.prefs.get(k);
    this.name = '';
    this.tabs = h('div.tabs', { role: 'tablist' }, TABS.map(([id, i, t]) => { const b = h('button', { role: 'tab', title: t, 'aria-label': t, onclick: () => this.open(id) }, ic(i)); b._id = id; return b; }), h('button.x', { 'aria-label': 'Close', title: 'Close', onclick: () => this.close() }, ic('close')));
    this.head = h('div.phead');
    this.body = h('div.pbody');
    this.el = h('div', { id: 'sheet', role: 'dialog', 'aria-label': 'Player menu' }, h('div.grab'), this.tabs, this.head, this.body);
    this.el.addEventListener('pointerdown', () => { this.busy = true; });
    addEventListener('pointerup', () => { if (this.busy) { this.busy = false; if (this.late) setTimeout(() => this.refresh(), 60); } });
    hud.app.append(this.el);
    this.swipe();
  }
  /** pull the sheet down with a finger to close it */
  swipe() {
    const g = [this.el.children[0], this.tabs];
    let y0 = null;
    g.forEach((x) => {
      x.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') y0 = this.u.pt(e).y; });
      x.addEventListener('pointermove', (e) => { if (y0 != null) this.el.style.setProperty('--dy', Math.max(0, this.u.pt(e).y - y0) + 'px'); });
      const end = (e) => { if (y0 == null) return; const d = this.u.pt(e).y - y0; y0 = null; this.el.style.setProperty('--dy', '0px'); if (d > 70) this.close(); };
      x.addEventListener('pointerup', end); x.addEventListener('pointercancel', end);
    });
  }
  toggle(n) { if (this.name === n) this.close(); else this.open(n); }
  open(n) {
    const was = this.name;
    this.name = n;
    this.render(was !== n);
    this.el.classList.add('on');
    this.u.app.classList.add('sheet');
    this.u.show();
  }
  close() {
    if (!this.name) return;
    this.name = '';
    this.el.classList.remove('on');
    this.u.app.classList.remove('sheet');
    clearInterval(this.iv);
    this.u.show();
    const f = this.u.onlyLeave;
    if (f) { this.u.onlyLeave = null; f(); }
  }
  refresh(what) {
    if (!this.name || (what === 'state' && !['speed', 'loop', 'sleep'].includes(this.name)) || (what === 'tracks' && !['audio', 'subs', 'video', 'info'].includes(this.name))) return;
    if (this.busy || (document.activeElement && document.activeElement.type === 'range' && what)) { this.late = true; return; }
    this.late = false;
    this.render(false);
  }
  render(fresh) {
    const n = this.name, top = this.body.scrollTop;
    clearInterval(this.iv);
    const tab = PARENT[n] || n;
    [...this.tabs.children].forEach((b) => { if (b._id) { b.classList.toggle('on', b._id === tab); b.setAttribute('aria-selected', String(b._id === tab)); } });
    this.head.replaceChildren(...(PARENT[n] ? [h('button.ib', { 'aria-label': 'Back', onclick: () => this.open(PARENT[n]) }, ic('back'))] : []), h('b', null, NAMES[n] || n));
    let kids;
    try { kids = this[n](); } catch (e) { console.error(e); kids = [note('This menu has a problem: ' + e.message)]; }
    this.body.replaceChildren(...kids.flat().filter(Boolean));
    this.body.scrollTop = fresh ? 0 : top;
    if (fresh) { const on = this.body.querySelector('.list .on'); if (on && on.offsetTop > this.body.clientHeight - 60) on.scrollIntoView({ block: 'center' }); }
  }
  pref(k) { return (v) => this.prefs.set(k, v); }
  sl(label, k, o) { return slider(label, Object.assign({ val: this.g(k), live: (v) => this.prefs.set(k, v) }, o)); }
  tg(label, k, sub, after) { return toggle(label, this.g(k), (v) => { this.prefs.set(k, v); after && after(v); }, sub); }

  /* ------------------------------------------------------------ sound */
  audioName(s) {
    const l = langName(s.lang), t = (s.title || '').trim();
    const kind = CODEC[s.codec] || (/^pcm/.test(s.codec) ? 'PCM' : (s.codec || '').toUpperCase());
    const atmos = /atmos/i.test((s.profile || '') + t) ? 'Atmos' : '';
    const dts = s.codec === 'dts' && s.profile && s.profile !== 'DTS' ? s.profile : '';
    return { title: l || t || 'Track ' + (this.p.audioTracks().indexOf(s) + 1), sub: [dts || kind, atmos, chName(s.ch), s.br > 0 ? fmtRate(s.br) : '', l && t && !t.toLowerCase().startsWith(l.toLowerCase() + ' ') && t.toLowerCase() !== l.toLowerCase() ? t : ''].filter(Boolean).join(' · ') };
  }
  audio() {
    const P = this.p, ts = P.audioTracks(), on = P.audioTrack(), soft = !P.sound;
    const live = (k) => ({ val: this.g(k), live: soft ? null : (v) => this.prefs.set(k, v), done: (v) => this.prefs.set(k, v) });
    const mode = this.g('sound');
    return [
      ts.length > 0 && section('', list(ts.map((s) => ({ id: s.i, ...this.audioName(s), tag: s.disp & 1 ? 'Main' : '' })), on ? on.i : -1, (i) => P.setAudio(i))),
      !ts.length && P.phase === 'ready' && note(P.kind === 'hw' ? 'In HW mode the browser does not show the sound tracks. Choose HW+ to change them.' : 'This video has no sound.'),
      P.kind === 'hw' && !ts.length && btn('Use HW+ and show all tracks', 'swap', () => P.setEngine('hw+')),
      section('', toggle('Dubbed mode', this.g('dubbed'), (v) => { P.setDubbed(v); }, 'Always sound in ' + (langName(this.g('audioLangs')[0]) || 'your language') + ', without subtitles')),
      section('Loudness', slider(P.canVolume ? 'Volume' : 'Extra loud', { min: P.canVolume ? 0 : 1, max: 2, step: 0.01, bump: 0.05, def: 1, val: P.canVolume ? P.volume() : this.g('boost'), fmt: (v) => Math.round(v * 100) + '%', live: P.canVolume && !soft ? (v) => P.setVolume(v, true) : null, done: (v) => P.setVolume(v) }),
        !P.canVolume && note('iPhone: use the side buttons for the volume. This bar makes quiet films louder.')),
      section('Sound mode', h('div.chips', null, Object.keys(MODES).map((k) => h('button' + (k === mode ? '.on' : ''), { onclick: () => { this.prefs.set('sound', k); this.render(); } }, MODES[k].name))), MODES[mode] && MODES[mode].sub && note(MODES[mode].sub)),
      section('Fine tuning', slider('Bass', { min: -12, max: 12, step: 0.5, bump: 1, def: 0, zero: 0, fmt: db, ...live('bass') }), slider('Treble', { min: -12, max: 12, step: 0.5, bump: 1, def: 0, zero: 0, fmt: db, ...live('treble') }),
        slider('Spatial', { min: 0, max: 1, step: 0.05, bump: 0.1, def: 0, fmt: pc, ...live('spatial') }), this.tg('Volume leveler', 'leveler', 'Quiet parts louder, loud parts softer')),
      section('Sync', slider('Sound delay', { min: -5, max: 5, step: 0.05, bump: 0.05, def: 0, zero: 0, val: P.audioDelay, fmt: sec, done: (v) => P.setAudioDelay(v) }), P.kind === 'hw' && note('Sound delay works in HW+ and SW mode.')),
      section('Speakers', this.tg('Surround and Atmos to the device', 'surround', 'For a TV, soundbar or receiver. With headphones leave it off.', () => { if (P.phase === 'ready' && P.engine && P.engine.setAudioOptions) this.u.toast('Changed'); }),
        slider('Voices in the middle', { min: 0.4, max: 1.4, step: 0.05, bump: 0.1, def: 0.85, val: this.g('centerMix'), fmt: (v) => Math.round(v / 0.85 * 100) + '%', done: (v) => this.prefs.set('centerMix', v) })),
      btn('Reset the sound', 'loop', () => { this.prefs.reset(['sound', 'bass', 'treble', 'spatial', 'leveler', 'boost', 'surround', 'centerMix', 'dubbed']); P.setAudioDelay(0); P.applySound(true); this.render(); }, 'ghost')
    ];
  }

  /* ------------------------------------------------------------ subtitles */
  subs() {
    const P = this.p, S = P.subs, sel = S.sel, want = this.g('subLangs');
    const rank = (t) => { const i = want.findIndex((l) => langMatch(l, t.lang)); return i < 0 ? 99 : i; };
    const all = S.tracks, mk = (t) => ({ id: t.id, ...S.label(t), tag: t.forced ? 'Forced' : '' });
    const mine = all.filter((t) => t.kind === 'file'), inn = all.filter((t) => t.kind === 'in'), ex = all.filter((t) => t.kind === 'ex');
    const langs = [...new Set(ex.map((t) => langKey(t.lang) || t.lang || ''))].sort((a, b) => rank({ lang: a }) - rank({ lang: b }) || (langName(a) || a).localeCompare(langName(b) || b));
    if (this.exLang == null || !langs.includes(this.exLang)) this.exLang = sel && sel.kind === 'ex' ? langKey(sel.lang) || sel.lang || '' : langs[0];
    const pick = (id) => P.setSub(id);
    const boxes = [];
    const group = (title, items, extra) => { if (!items.length) return null; const l = list(items.map(mk), sel ? sel.id : null, (id) => { boxes.forEach((b) => b !== l && b.mark(null)); off.classList.remove('on'); pick(id); }); boxes.push(l); return section(title, extra, l); };
    const off = h('button.item' + (sel ? '' : '.on'), { onclick: () => { boxes.forEach((b) => b.mark(null)); off.classList.add('on'); pick(null); } }, h('span.tx', null, h('b', null, 'Off')), h('span.ok', null, ic('check')));
    const file = h('input', { type: 'file', accept: '.srt,.vtt,.ass,.ssa,.sub,.smi,.sami,.ttml,.xml,.dfxp,.txt', style: { display: 'none' }, onchange: async () => { for (const f of file.files) { const id = S.addFile(f.name, await f.arrayBuffer()); P.setSub(id); } this.render(); } });
    return [
      h('div.list', null, off), group('Your files', mine), group('In this video', inn),
      group('From addons', ex.filter((t) => (langKey(t.lang) || t.lang || '') === this.exLang), langs.length > 1 && select(langs.map((l) => [l, `${langName(l) || l || 'Unknown'} (${ex.filter((t) => (langKey(t.lang) || t.lang || '') === l).length})`]), this.exLang, (v) => { this.exLang = v; this.render(); }, 'Language')),
      file, btn('Open subtitle file', 'file', () => file.click()),
      section('Sync', slider('Delay', { min: -30, max: 30, step: 0.1, bump: 0.1, def: 0, zero: 0, val: S.delay, fmt: sec, live: (v) => P.setSubDelay(v) }), h('div.chips.few', null, [-5, -1, -0.5, 0.5, 1, 5].map((d) => h('button', { onclick: () => { P.setSubDelay(S.delay + d); this.render(); } }, (d > 0 ? '+' : '−') + Math.abs(d)))), note('Plus: the text comes later. Minus: the text comes earlier.')),
      this.styleBox(),
      section('When to show', h('div.chips', null, [['smart', 'Smart'], ['always', 'Always'], ['off', 'Off']].map(([v, t]) => h('button' + (this.g('subAuto') === v ? '.on' : ''), { onclick: () => { this.prefs.set('subAuto', v); this.render(); } }, t))),
        note({ smart: 'Only when you do not understand the sound.', always: 'Every video starts with subtitles.', off: 'Only when you choose them.' }[this.g('subAuto')]), this.langs('Subtitle languages', 'subLangs'))
    ];
  }
  styleBox() {
    const bg = this.g('subBg') === 'box';
    return section('Look', this.sl('Size', 'subSize', { min: 50, max: 250, step: 5, bump: 10, def: 100, fmt: (v) => v + '%' }), this.sl('Position', 'subPos', { min: 0, max: 85, step: 1, bump: 2, def: 6, fmt: (v) => v + '%' }), this.tg('Bold', 'subBold'),
      toggle('Background box', bg, (v) => { this.prefs.set('subBg', v ? 'box' : 'none'); this.render(); }), bg && this.sl('Box darkness', 'subBgOpacity', { min: 0.1, max: 1, step: 0.05, bump: 0.1, def: 0.6, fmt: pc }),
      this.sl('Outline', 'subOutline', { min: 0, max: 5, step: 0.5, bump: 0.5, def: 2, fmt: (v) => String(v) }),
      row('Colour', h('div.cols', null, ['#ffffff', '#ffe45c', '#7dffb0', '#7ddcff', '#ffb0d0', '#c8c8c8'].map((c) => h('button' + (this.g('subColor') === c ? '.on' : ''), { style: { background: c }, 'aria-label': 'Colour ' + c, onclick: () => { this.prefs.set('subColor', c); this.render(); } })))),
      row('Letters', select([['system', 'Normal'], ['round', 'Round'], ['serif', 'Book'], ['mono', 'Typewriter']], this.g('subFont'), this.pref('subFont'), 'Letters')),
      this.tg('My look for styled subtitles too', 'subOwnStyle', 'Anime subtitles then lose their own colours and places'));
  }
  langs(label, k) {
    const cur = this.g(k), set = (v) => { this.prefs.set(k, v); this.render(); };
    return h('div.langs', null, h('b', null, label), h('div.chips', null, cur.map((l, i) => h('button.on', { title: 'Remove', onclick: () => cur.length > 1 && set(cur.filter((x) => x !== l)) }, `${i + 1}. ${langName(l) || l}`, cur.length > 1 && ic('close')))),
      select([['', 'Add a language'], ...LANG_LIST.filter(([x]) => !cur.includes(x)).sort((a, b) => a[1].localeCompare(b[1]))], '', (v) => v && set([...cur, v]), 'Add a language'));
  }

  /* ------------------------------------------------------------ picture */
  video() {
    const P = this.p, g = this.g, vs = P.vinfo() || {}, lv = (P.engine && P.engine.levels) || [];
    const eng = P.src && P.src.force || g('engine');
    const chips = (k, opts, after) => h('div.chips', null, opts.map(([v, t]) => h('button' + (g(k) === v ? '.on' : ''), { onclick: () => { this.prefs.set(k, v); after && after(v); this.render(); } }, t)));
    return [
      section('Size', h('div.chips', null, FITS.map(([v, t]) => h('button' + (g('fit') === v ? '.on' : ''), { onclick: () => { P.setFit(v); this.prefs.emit('change', 'fit'); this.render(); } }, t))),
        slider('Zoom', { min: 0.5, max: 4, step: 0.01, bump: 0.05, def: 1, zero: 1, val: P.zoom, fmt: pc, live: (v) => P.setZoom(v) }),
        row('Frame by frame', h('div.fr', null, h('button.ib', { 'aria-label': 'One frame back', onclick: () => P.step1(-1) }, ic('frameB')), h('button.ib', { 'aria-label': 'One frame forward', onclick: () => P.step1(1) }, ic('frameF'))))),
      lv.length > 1 && section('Quality', list([{ id: -1, title: 'Automatic' }, ...lv.slice().sort((a, b) => b.h - a.h || b.br - a.br).map((l) => ({ id: l.id, title: l.h ? l.h + 'p' : l.name || 'Level ' + (l.id + 1), sub: l.br ? fmtRate(l.br) : '' }))], P.engine.quality, (i) => P.engine.setQuality(i))),
      section('Smart Enhance', this.tg('Smart Enhance', 'enhance', 'Clearer dark scenes, more depth and colour', () => this.render()), g('enhance') && this.sl('Strength', 'enhanceK', { min: 0.1, max: 1, step: 0.05, bump: 0.1, def: 0.6, fmt: pc }),
        toggle('Compare', P.compare, (v) => { P.compare = v; P.applyVideo(); }, 'Move the line on the picture')),
      section('Upscale', chips('upscale', [['off', 'Off'], ['sharp', 'Sharp'], ['hq', 'HQ'], ['anime', 'Anime']]), note({ off: 'Makes small videos sharper on a big screen.', sharp: 'Quick and crisp.', hq: 'Best for films and series.', anime: 'Clean lines for cartoons.' }[g('upscale')])),
      section('Motion', this.tg('Smooth motion', 'smooth', 'Builds extra pictures between two frames. Needs a strong device.', () => { P.noSmooth = false; P.applyVideo(); })),
      section('Colours', this.sl('Brightness', 'brightness', { min: -0.5, max: 0.5, step: 0.01, bump: 0.05, def: 0, zero: 0, fmt: sg }), this.sl('Contrast', 'contrast', { min: 0.5, max: 1.6, step: 0.01, bump: 0.05, def: 1, zero: 1, fmt: pc }),
        this.sl('Saturation', 'saturation', { min: 0, max: 2, step: 0.01, bump: 0.05, def: 1, zero: 1, fmt: pc }), this.sl('Gamma', 'gamma', { min: 0.5, max: 2, step: 0.01, bump: 0.05, def: 1, zero: 1, fmt: (v) => v.toFixed(2) }),
        this.sl('Warm or cool', 'warmth', { min: -1, max: 1, step: 0.05, bump: 0.1, def: 0, zero: 0, fmt: sg }), this.sl('Sharpen', 'sharpen', { min: 0, max: 1, step: 0.05, bump: 0.1, def: 0, fmt: pc }), this.sl('Eye comfort', 'night', { min: 0, max: 1, step: 0.05, bump: 0.1, def: 0, fmt: pc })),
      section('Debanding', chips('deband', [[0, 'Off'], [0.4, 'Low'], [0.7, 'Middle'], [1, 'High']]), note('Removes stripes in skies and dark scenes.')),
      section('HDR', chips('hdrMode', P.isHdr ? [['auto', 'Automatic'], ['look', 'HDR look'], ['sdr', 'Normal colours']] : [['auto', 'Off'], ['look', 'HDR look']]), g('hdrMode') === 'look' && slider('Strength', { min: 0.1, max: 1, step: 0.05, bump: 0.1, def: 0.8, val: g('hdrLook') || 0.8, fmt: pc, live: (v) => this.prefs.set('hdrLook', v) }),
        vs.dv && this.tg('Dolby Vision', 'dolbyVision', 'When it is off, the HDR10 part is shown')),
      section('Decoder', h('div.chips', null, [['auto', 'Auto'], ['hw', 'HW'], ['hw+', 'HW+'], ['sw', 'SW'], ...(P.noServer ? [] : [['server', 'Server']])].map(([v, t]) => h('button' + (eng === v ? '.on' : ''), { onclick: () => { P.setEngine(v); this.render(); } }, t))),
        note(`Now: ${KIND_NAMES[P.kind] || '-'}. ${HOW[P.kind] || ''}`)),
      btn('Reset the picture', 'loop', () => { this.prefs.reset(['brightness', 'contrast', 'saturation', 'gamma', 'warmth', 'night', 'enhance', 'enhanceK', 'upscale', 'sharpen', 'deband', 'smooth', 'hdrLook', 'hdrMode', 'fit']); P.compare = false; P.setZoom(1); P.applyVideo(); this.render(); }, 'ghost')
    ];
  }

  /* ------------------------------------------------------------ speed */
  speed() {
    const P = this.p, r = P.rate, set = (v) => { P.setRate(v, this.g('keepSpeed')); };
    return [
      h('div.speedbig', null, h('b', null, +r.toFixed(2) + 'x'), h('small', null, P.duration() > 0 ? 'Ends in ' + fmtTime((P.duration() - P.time()) / r) : '')),
      slider('Speed', { min: 0.25, max: 4, step: 0.05, bump: 0.05, def: 1, zero: 1, val: r, fmt: (v) => (+v).toFixed(2) + 'x', live: set }),
      h('div.chips', null, [0.25, 0.5, 0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4].map((v) => h('button' + (Math.abs(v - r) < 0.01 ? '.on' : ''), { onclick: () => { set(v); this.render(); } }, v + 'x'))),
      section('', toggle('Use this speed for every video', this.g('keepSpeed'), (v) => { this.prefs.set('keepSpeed', v); this.prefs.set('speed', v ? P.rate : 1); this.u.toast(v ? `Every video starts with ${+P.rate.toFixed(2)}x` : 'New videos start with 1x'); })),
      section('Hold your finger on the picture', h('div.chips', null, [1.5, 2, 3, 4].map((v) => h('button' + (this.g('longSpeed') === v ? '.on' : ''), { onclick: () => { this.prefs.set('longSpeed', v); this.render(); } }, v + 'x'))), note('Hold = fast. Slide right while holding = 4x.'))
    ];
  }

  /* ------------------------------------------------------------ tools */
  tools() {
    const P = this.p, u = this.u, g = this.g, go = (n) => () => this.open(n), rep = g('repeat');
    const t = (label, i, f, on) => tile(label, i, f, on);
    const left = P.sleepAt ? Math.max(1, Math.round((P.sleepAt - Date.now()) / 60000)) + ' min' : P.sleepEnd ? 'At the end' : '';
    return [
      grid(t('Open in another app', 'out', go('cast')), t('TV, PC, phone', 'cast', go('cast')), t(left ? 'Sleep: ' + left : 'Sleep timer', 'moon', go('sleep'), !!left), t('A-B loop', 'ab', go('loop'), P.ab[0] != null),
        t({ off: 'Repeat', one: 'Repeat: this one', all: 'Repeat: all' }[rep], 'loop', () => { this.prefs.set('repeat', { off: 'one', one: 'all', all: 'off' }[rep]); this.render(); }, rep !== 'off'),
        t('Play in background', 'audio', () => { const v = !g('background'); this.prefs.set('background', v); u.toast(v ? 'The sound goes on when you leave the page' : 'The video stops when you leave the page'); this.render(); }, g('background')),
        t('Media info', 'info', go('info')), t('Chapters', 'book', go('chapters')), t('VR', 'vr', go('vr'), g('vr') !== 'off'), t('Episodes and queue', 'list', () => u.openQueue()),
        t('Screenshot', 'shot', () => u.shot()), t('Small window', 'pip', () => u.pip()), t('HDR look', 'hdr', () => { u.cycleHdr(); this.render(); }, g('hdrMode') !== 'auto'), t('Rotate', 'rotate', () => { this.close(); u.rotate(); }),
        t('Lock', 'lock', () => u.lock(true)), t('Numbers on screen', 'video', () => { u.setStat(!u.statOn); this.render(); }, u.statOn), t('Send log', 'log', () => u.shareLog()), !isTouch() && t('Keyboard', 'kbd', go('keys')),
        u.host && u.host.normal && t('Normal player', 'swap', () => u.host.normal())),
      note('Decoder: change it under Picture.')
    ];
  }
  sleep() {
    const P = this.p, set = (m) => { P.sleepEnd = m === 'end'; P.sleepAt = m > 0 ? Date.now() + m * 60000 : 0; this.u.toast(m === 'end' ? 'Stops at the end of this video' : m ? `Stops in ${m} minutes` : 'Sleep timer is off'); this.render(); };
    const left = P.sleepAt ? Math.round((P.sleepAt - Date.now()) / 1000) : 0;
    this.iv = setInterval(() => { const e = this.body.querySelector('.left'); if (e && P.sleepAt) e.textContent = fmtTime(Math.max(0, (P.sleepAt - Date.now()) / 1000)); }, 1000);
    return [P.sleepAt ? h('div.speedbig', null, h('b.left', null, fmtTime(left)), h('small', null, 'until the video stops')) : P.sleepEnd ? note('The video stops at its end.') : note('The video stops by itself when you fall asleep.'),
      h('div.chips', null, [10, 15, 20, 30, 45, 60, 90, 120].map((m) => h('button', { onclick: () => set(m) }, m + ' min')), h('button' + (P.sleepEnd ? '.on' : ''), { onclick: () => set('end') }, 'End of the video')),
      P.sleepAt && btn('5 minutes more', 'moon', () => { P.sleepAt += 300000; this.render(); }), (P.sleepAt || P.sleepEnd) && btn('Turn off', 'close', () => set(0), 'ghost')];
  }
  ab() {
    const P = this.p, t = P.time(), [a, b] = P.ab;
    if (a == null) { P.ab = [t, null]; this.u.meter('ab', null, 'A: ' + fmtTime(t)); } else if (b == null && t > a + 0.3) { P.ab = [a, t]; this.u.meter('ab', null, 'A-B loop on'); P.seek(a); } else { P.ab = [null, null]; this.u.meter('ab', null, 'A-B loop off'); }
    this.u.drawMarks();
    this.refresh();
  }
  loop() {
    const P = this.p, [a, b] = P.ab, set = (x, y) => { if (x != null && y != null && y < x) [x, y] = [y, x]; P.ab = [x, y]; this.u.drawMarks(); this.render(); };
    const ed = (label, v, f) => row(label, h('div.fr', null, h('b.tm', null, v == null ? 'not set' : fmtTime(v) + (v % 1).toFixed(1).slice(1)), v != null && h('button.mini', { onclick: () => f(Math.max(0, v - 0.5)) }, '−'), v != null && h('button.mini', { onclick: () => f(v + 0.5) }, '+')));
    return [note('Plays one part again and again.'), ed('Start (A)', a, (v) => set(v, b)), ed('End (B)', b, (v) => set(a, v)), h('div.two', null, btn('A = now', 'ab', () => set(P.time(), b)), btn('B = now', 'ab', () => set(a == null ? 0 : a, P.time()))), (a != null || b != null) && btn('Turn off', 'close', () => set(null, null), 'ghost')];
  }
  vr() {
    const P = this.p, g = this.g, G = this.u.gest, on = g('vr') !== 'off';
    const chips = (k, opts) => h('div.chips', null, opts.map(([v, t]) => h('button' + (g(k) === v ? '.on' : ''), { onclick: () => { this.prefs.set(k, v); if (k === 'vr') G.center(); this.render(); } }, t)));
    return [
      section('Mode', chips('vr', [['off', 'Off'], ['360', '360°'], ['180', '180°'], ['fisheye', 'Fisheye']])), section('Picture in the file', chips('stereo', [['mono', 'One picture'], ['sbs', 'Side by side'], ['tb', 'Top and bottom']])),
      section('View', this.sl('Picture size (field of view)', 'fov', { min: 30, max: 140, step: 1, bump: 5, def: 90, fmt: (v) => v + '°' }), toggle('Head tracking', !!G.track, async (v) => { const ok = await G.head(v); if (v && !ok) this.u.toast('This device gives no movement data'); this.prefs.set('headTrack', v && ok, true); this.render(); }, 'Move the phone to look around')),
      on && btn('Look straight ahead', 'vr', () => G.center()), note('Move the picture with your finger or mouse. Two fingers change the size.')
    ];
  }
  chapters() {
    const c = this.u.chapters(), now = this.u.chapterAt(this.p.time());
    if (!c.length) return [note('This video has no chapters.')];
    return [list(c.map((x, i) => ({ id: i, title: x.n || 'Chapter ' + (i + 1), sub: fmtTime(x.s) + '  ·  ' + fmtTime(x.e - x.s) + ' long' })), now ? c.indexOf(now) : -1, (i) => { this.p.seek(c[i].s); this.u.show(); })];
  }
  queue() {
    const u = this.u, q = u.queue, file = h('input', { type: 'file', multiple: true, accept: 'video/*,audio/*,.mkv,.avi,.ts,.m2ts,.flv,.wmv,.rmvb,.vob,.mpg,.webm,.mp4,.mov,.3gp,.ogv', style: { display: 'none' }, onchange: () => u.emit('files', [...file.files]) });
    return [q.length ? list(q.map((x, i) => ({ id: i, title: x.title || x.name || 'Video ' + (i + 1), sub: x.sub || '' })), u.qi, (i) => u.emit('go', i)) : note('The queue is empty.'), file, btn('Add files', 'file', () => file.click()),
      !u.host && btn('Add a link', 'link', () => { const l = prompt('Link to the video'); if (l) u.emit('link', l.trim()); })];
  }

  /* ------------------------------------------------------------ media info */
  info() {
    const P = this.p, i = P.info, v = P.vinfo(), src = P.src || {};
    if (!i) return [note('Nothing is open.')];
    const L = (a, b) => b ? h('div.kv', null, h('span', null, a), h('b', null, b)) : null;
    const st = h('div'), draw = () => { const s = P.stats(), q = P.video.getVideoPlaybackQuality ? P.video.getVideoPlaybackQuality() : {}; st.replaceChildren(...[L('Loaded ahead', (s.ahead || 0).toFixed(0) + ' s'), L('Download speed', s.speed ? (s.speed * 8 / 1e6).toFixed(1) + ' Mbit/s' : ''), L('Frames', P.soft ? `${P.soft.shown} drawn, ${P.soft.dropped} lost` : q.totalVideoFrames ? `${q.totalVideoFrames} drawn, ${q.droppedVideoFrames} lost` : '')].filter(Boolean)); };
    draw();
    this.iv = setInterval(draw, 1000);
    const hdr = v && (v.dv ? `Dolby Vision, profile ${v.dv.profile}` + (P.engine && P.engine.dv ? '' : P.engine && P.engine.dvColor ? ' (colours made by the player)' : ' (shown as HDR10)') : { smpte2084: 'HDR10', 'arib-std-b67': 'HLG' }[v.trc] || 'No');
    const subs = P.subs.tracks.filter((t) => t.kind === 'in');
    return [
      section('File', L('Name', src.name || src.title), L('Size', i.size > 0 ? fmtBytes(i.size) : ''), L('Length', i.duration > 0 ? fmtTime(i.duration) : i.live ? 'Live' : ''), L('Box', i.formatLong || i.format), L('Total bitrate', i.br > 0 ? fmtRate(i.br) : i.size > 0 && i.duration > 0 ? fmtRate(i.size * 8 / i.duration) : ''), L('Made with', i.encoder)),
      v && section('Picture', L('Format', [CODEC[v.codec] || v.codec, v.profile].filter(Boolean).join(', ')), L('Size', v.w ? `${v.w} × ${v.h}` : ''), L('Frames per second', v.fps ? String(+(+v.fps).toFixed(3)) : ''), L('Colour depth', v.bits ? v.bits + ' bit' : ''), L('HDR', v.codec ? hdr : ''), L('Brightest point', v.maxlum ? Math.round(v.maxlum) + ' nits' : ''), L('Bitrate', v.br > 0 ? fmtRate(v.br) : '')),
      ...P.audioTracks().map((a, n) => { const x = this.audioName(a), on = a.i === (P.audioTrack() || {}).i; return section('Sound ' + (n + 1) + (on ? ' (playing)' : ''), L('Language', langName(a.lang)), L('Format', x.sub), L('Rate', a.sr ? a.sr / 1000 + ' kHz' : '')); }),
      subs.length > 0 && section('Subtitles in the file', h('p.note', null, subs.map((t) => { const l = P.subs.label(t); return l.title + (l.sub ? ` (${l.sub})` : ''); }).join(', '))),
      section('Playing now', L('Decoder', KIND_NAMES[P.kind]), L('Way', P.engine && P.engine.viaRelay ? 'Through the server' : src.file ? 'File on this device' : P.kind === 'copy' || P.kind === 'full' ? 'Server' : 'Straight from the source'), note(HOW[P.kind] || ''), st)
    ];
  }

  /* ------------------------------------------------------------ another device or app */
  cast() {
    const P = this.p, u = this.u, src = P.src || {}, body = [], pos = P.time();
    if (src.file) return [note('This is a file on your device. It can only play here.')];
    const gc = cast.google();
    const run = (f) => async () => { try { await f(); } catch (e) { u.toast((e && e.message) || 'This did not work'); } };
    body.push(section('TV', h('div.list', null,
      gc.ready && item('cast', gc.on() ? 'Stop on the TV' : 'Chromecast or Google TV', gc.on() ? gc.name() : 'Choose your TV', run(async () => { if (gc.on()) { gc.stop(); return; } P.pause(); await gc.play(P, pos); u.toast('Playing on ' + gc.name()); this.render(); })),
      IS_APPLE && P.video.webkitShowPlaybackTargetPicker && item('cast', 'AirPlay', 'Apple TV and other AirPlay screens', run(() => cast.airplay(P, u))),
      !gc.ready && !IS_APPLE && item('cast', 'Chromecast', gc.why(), run(async () => { await gc.load(); if (!gc.ready) throw new Error(gc.why()); this.render(); })))));
    const dev = h('div.list', null, note('Looking for your other devices…'));
    body.push(section('Your PC, phone or TV browser', dev, note('Open this portal there too. Then it shows up here.')));
    cast.devices().then((d) => { if (this.name !== 'cast') return; dev.replaceChildren(...(d.length ? d.map((x) => item(x.kind === 'phone' ? 'shot' : 'video', x.name, x.sub, run(async () => { await cast.sendTo(x.id, P, pos); P.pause(); u.toast('Sent to ' + x.name); }))) : [note('No other device is open now.')])); });
    const apps = cast.apps();
    body.push(section('Other player apps', h('div.list', null, apps.map((a) => item('out', a.name, a.sub, run(async () => { const link = await cast.publicLink(P); P.pause(); a.open(link, src, pos, u); }))), item('link', 'Copy the video link', 'For any other app', run(async () => { await cast.copy(await cast.publicLink(P)); u.toast('Link copied'); })))));
    return body;
    function item(i, t, s, f) { return h('button.item', { onclick: f }, ic(i), h('span.tx', null, h('b', null, t), s && h('small', null, s)), ic('right', 'go')); }
  }

  /* ------------------------------------------------------------ settings */
  settings() {
    const g = this.g, P = this.p;
    const chips = (k, opts) => h('div.chips', null, opts.map(([v, t]) => h('button' + (g(k) === v ? '.on' : ''), { onclick: () => { this.prefs.set(k, v); this.render(); } }, t)));
    return [
      section('Layout', h('div.lays', null, LAYOUTS.map(([id, n, s]) => h('button' + (g('layout') === id ? '.on' : ''), { title: s, onclick: () => { this.prefs.set('layout', id); this.render(); } }, h('span.mock', { 'data-l': id }, h('i'), h('i'), h('i'), h('i')), h('b', null, n)))), note(LAYOUTS.find((x) => x[0] === g('layout'))[2])),
      section('Look', row('Colour', h('div.cols', null, ['#7c63ff', '#34e7ff', '#a3ff5f', '#ff5d68', '#ffb02e', '#ff6bd6', '#ffffff'].map((c) => h('button' + (g('accent') === c ? '.on' : ''), { style: { background: c }, 'aria-label': 'Colour ' + c, onclick: () => { this.prefs.set('accent', c); this.render(); } })))),
        this.sl('Button size', 'uiScale', { min: 0.8, max: 1.5, step: 0.05, bump: 0.05, def: 1, fmt: pc }), this.sl('Hide buttons after', 'hudTime', { min: 1.5, max: 10, step: 0.5, bump: 0.5, def: 3.5, fmt: (v) => v + ' s' })),
      section('Playing', this.tg('Go on where I stopped', 'resume'), this.tg('Start by itself', 'autoplay'), this.tg('Play in background', 'background', 'The sound goes on when you leave the page'), h('div.sub', null, h('b', null, 'Skip intro')), chips('skipIntro', [['button', 'Show button'], ['auto', 'By itself'], ['off', 'Off']]),
        h('div.sub', null, h('b', null, 'Step for double-tap and arrows')), chips('seekStep', [[5, '5 s'], [10, '10 s'], [15, '15 s'], [20, '20 s'], [30, '30 s'], [60, '60 s']]), h('div.sub', null, h('b', null, 'Full screen direction')), chips('orientation', [['auto', 'Automatic'], ['landscape', 'Wide'], ['portrait', 'Tall'], ['sensor', 'Follow phone']])),
      section('Fingers', this.tg('Gestures', 'gestures'), g('gestures') && [this.tg('Double-tap to jump', 'doubleTap'), this.tg('Swipe left and right to jump', 'swipeSeek'), ...(this.u.gest.deviceControls() ? [this.tg('Left swipe · system brightness', 'swipeBright'), this.tg('Right swipe · system media volume', 'swipeVolume')] : [note('Use your device controls for screen brightness and media volume.')]), this.tg('Small vibration', 'haptic')]),
      section('Decoder at the start', chips('engine', [['auto', 'Auto'], ['hw', 'HW'], ['hw+', 'HW+'], ['sw', 'SW'], ...(P.noServer ? [] : [['server', 'Server']])]), note(P.noServer ? 'Auto tries the available browser decoders.' : 'Auto is best: direct play first, the server only when nothing else works.')),
      section('Dolby Vision, HDR, Atmos', this.tg('Dolby Vision', 'dolbyVision', 'Use it when the screen can show it'), h('div.sub', null, h('b', null, 'HDR videos')), chips('hdrMode', [['auto', 'Automatic'], ['look', 'HDR look'], ['sdr', 'Normal colours']]), this.tg('Surround and Atmos to the device', 'surround', 'For a TV, soundbar or receiver')),
      section('Languages', this.langs('Sound', 'audioLangs'), this.tg('Prefer the original language', 'original'), this.langs('Subtitles', 'subLangs')),
      btn('Paste my mpv.conf', 'file', () => this.open('conf')),
      btn('Reset all player settings', 'trash', () => { if (confirm('Set everything back to normal on this device?')) { this.prefs.reset(); P.applyAll(); this.render(); } }, 'ghost')
    ];
  }
  conf() {
    const t = h('textarea', { rows: 9, spellcheck: 'false', placeholder: 'alang=hi,en\nsub-scale=1.2\ndeband=yes' }), out = h('div');
    return [note('Paste the lines from your mpv.conf. The player takes over what a browser can do.'), t, btn('Use these settings', 'check', () => {
      const r = applyConf(t.value, this.prefs);
      out.replaceChildren(section('Used', note(r.used.join(', ') || 'nothing')), r.no.length ? section('Not possible in a browser', note(r.no.join(', '))) : '');
    }), out];
  }
  keys() {
    const K = [['Space, K', 'Play or pause'], ['← →', 'Jump'], ['Shift + ← →', 'Jump 3 steps'], ['↑ ↓', 'Volume'], ['M', 'Sound off'], ['F', 'Full screen'], ['A', 'Next sound track'], ['V', 'Next subtitle'], ['C', 'Subtitles on or off'], ['G  H', 'Subtitle delay'], ['[  ]', 'Speed'], ['\\', 'Normal speed'], [',  .', 'Frame by frame'], ['0 – 9', 'Go to 0 – 90 %'], ['PgUp  PgDn', 'Chapter'], ['N  P', 'Next, previous'], ['Z', 'Picture size'], ['+  −', 'Zoom'], ['E', 'Smart Enhance'], ['B', 'A-B loop'], ['S', 'Screenshot'], ['W', 'Small window'], ['R', 'Rotate'], ['I', 'Media info'], ['D', 'Numbers on screen'], ['Esc', 'Back']];
    return [h('div.keys', null, K.map(([a, b]) => h('div.kv', null, h('kbd', null, a), h('span', null, b))))];
  }
}
const db = (v) => (v > 0 ? '+' : '') + v + ' dB';
const pc = (v) => Math.round(v * 100) + '%';
const sg = (v) => (v > 0 ? '+' : '') + Math.round(v * 100);
const sec = (v) => (v > 0 ? '+' : '') + (+v).toFixed(2).replace(/0$/, '') + ' s';
