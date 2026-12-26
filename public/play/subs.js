/* subs.js - subtitles of every kind.
 *   text  (SRT, VTT, MP4 text ...)     drawn as normal page text, follows the user's style
 *   ass   (styled anime subtitles)     drawn by libass (jassub), or as plain text when "my own style" is on
 *   image (Blu-ray PGS, DVD, DVB)      decoded by the FFmpeg helper, drawn on a canvas */
import { Emitter, clamp, langKey, langMatch, langName } from './engine/util.js';
import { Rpc, BASE, DP_VERSION } from './engine/direct.js';

const VENDOR = new URL('./vendor/jassub/', import.meta.url).href;

/* ------------------------------------------------------------ reading files */

const LEGACY = {
  ara: 'windows-1256', fas: 'windows-1256', urd: 'windows-1256', rus: 'windows-1251', ukr: 'windows-1251', bul: 'windows-1251', srp: 'windows-1251',
  ell: 'windows-1253', heb: 'windows-1255', tha: 'windows-874', kor: 'euc-kr', jpn: 'shift_jis', zho: 'gb18030', tur: 'windows-1254',
  pol: 'windows-1250', ces: 'windows-1250', hun: 'windows-1250', ron: 'windows-1250', hrv: 'windows-1250', slk: 'windows-1250', slv: 'windows-1250',
  vie: 'windows-1258', est: 'windows-1257', lav: 'windows-1257', lit: 'windows-1257'
};
export function decodeText(buf, lang) {
  const u = new Uint8Array(buf);
  if (u[0] === 0xff && u[1] === 0xfe) return new TextDecoder('utf-16le').decode(u);
  if (u[0] === 0xfe && u[1] === 0xff) return new TextDecoder('utf-16be').decode(u);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u); } catch (e) { /* an old text file */ }
  let enc = LEGACY[langKey(lang)] || '';
  if (!enc) {
    // many bytes in the Cyrillic letter area and almost no plain letters: Russian
    let hi = 0, lo = 0;
    for (let i = 0; i < Math.min(u.length, 6000); i++) { if (u[i] >= 0xc0) hi++; else if ((u[i] | 32) >= 97 && (u[i] | 32) <= 122) lo++; }
    enc = hi > lo ? 'windows-1251' : 'windows-1252';
  }
  try { return new TextDecoder(enc).decode(u); } catch (e) { return new TextDecoder('utf-8').decode(u); }
}

const tc = (s) => {
  const p = s.trim().replace(',', '.').split(':');
  let t = 0;
  for (const x of p) t = t * 60 + (parseFloat(x) || 0);
  return t;
};
const TIMES = /((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)\s*-+>\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)([^\n]*)/;

/** text -> { type:'text'|'ass', cues:[{s,e,t,an}], ass:text } */
export function parseSubtitles(txt, fps) {
  const src = txt.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  if (/\[Script Info\]/i.test(src.slice(0, 4000)) || /^Dialogue:/m.test(src)) return { type: 'ass', ass: src, cues: parseAss(src) };
  const cues = [];
  if (/<tt[\s>]/i.test(src.slice(0, 3000))) {
    const d = new DOMParser().parseFromString(src, 'text/xml');
    const tm = (v) => (/^[\d.]+s$/.test(v) ? parseFloat(v) : /^\d+t$/.test(v) ? parseFloat(v) / 1e7 : tc((v || '').replace(/:(\d+)$/, (m, a) => (v.split(':').length === 4 ? '.' + String(Math.round(a / (fps || 25) * 1000)).padStart(3, '0') : m))));
    d.querySelectorAll('p').forEach((p) => {
      const s = tm(p.getAttribute('begin') || '0s'), e = p.getAttribute('end') ? tm(p.getAttribute('end')) : s + tm(p.getAttribute('dur') || '3s');
      p.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
      const t = p.textContent.replace(/[ \t]+/g, ' ').trim();
      if (t) cues.push({ s, e, t: esc(t) });
    });
  } else if (/^\{\d+\}\{\d+\}/m.test(src.slice(0, 2000))) {
    let f = fps || 23.976;
    src.split('\n').forEach((l) => {
      const m = /^\{(\d+)\}\{(\d+)\}(.*)$/.exec(l);
      if (!m) return;
      if (+m[1] <= 1 && /^[\d.]+$/.test(m[3].trim())) { f = parseFloat(m[3]) || f; return; }
      cues.push({ s: m[1] / f, e: m[2] / f, t: esc(m[3].replace(/\{[^}]*\}/g, '')).replace(/\|/g, '\n') });
    });
  } else if (/<SAMI/i.test(src.slice(0, 2000))) {
    const re = /<SYNC\s+Start\s*=\s*"?(\d+)"?[^>]*>([\s\S]*?)(?=<SYNC|<\/BODY|$)/gi;
    let m, last = null;
    while ((m = re.exec(src))) {
      const s = m[1] / 1000, t = m[2].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
      if (last) { last.e = s; last = null; }
      if (t) cues.push(last = { s, e: s + 5, t: esc(unent(t)) });
    }
  } else {
    // SRT and WebVTT
    for (const b of src.split(/\n[ \t]*\n+/)) {
      const m = TIMES.exec(b);
      if (!m) continue;
      const body = b.slice(m.index + m[0].length).replace(/^\n/, '');
      const set = m[3] || '';
      let an = 0;
      const ln = /line:\s*(-?[\d.]+)(%?)/.exec(set);
      if (ln && (ln[2] ? +ln[1] < 40 : +ln[1] >= 0 && +ln[1] < 6)) an = 8;
      const s = tc(m[1]), e = tc(m[2]);
      if (body.trim() && e > s) cues.push({ s, e, t: cleanTags(body.trim()), an });
    }
  }
  cues.sort((a, b) => a.s - b.s);
  return { type: 'text', cues };
}
function parseAss(src) {
  const out = [];
  let fmt = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'], ev = false;
  for (const l of src.split('\n')) {
    if (/^\s*\[/.test(l)) { ev = /events/i.test(l); continue; }
    if (ev && /^Format:/i.test(l)) fmt = l.slice(7).split(',').map((x) => x.trim());
    if (!/^Dialogue:/i.test(l)) continue;
    const p = l.slice(9).split(','), n = fmt.length;
    const v = p.slice(0, n - 1).concat(p.slice(n - 1).join(','));
    const g = (k) => v[fmt.findIndex((x) => x.toLowerCase() === k)] || '';
    const c = assToHtml(g('text'));
    if (c.t) out.push({ s: tc(g('start')), e: tc(g('end')), t: c.t, an: c.an });
  }
  return out.sort((a, b) => a.s - b.s);
}
function esc(s) { return s.replace(/&(?!(amp|lt|gt|quot|#\d+);)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function unent(s) { return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'); }
/* keep only <i>, <b>, <u> and font colours; everything else becomes plain text */
function cleanTags(s) {
  let an = '';
  s = s.replace(/\{\\an?(\d+)\}/g, (m, a) => { an = a; return ''; }).replace(/\{\\[^}]*\}/g, '');
  const parts = s.split(/(<[^<>]*>)/);
  let out = an ? `\u0001${an}\u0001` : '';
  for (const p of parts) {
    const m = /^<(\/?)(i|b|u|em|strong|font)(\s[^>]*)?>$/i.exec(p);
    if (m) {
      const t = { em: 'i', strong: 'b' }[m[2].toLowerCase()] || m[2].toLowerCase();
      if (t !== 'font') out += `<${m[1]}${t}>`;
      else if (m[1]) out += '</span>';
      else { const c = /color\s*=\s*"?'?(#?[a-z0-9]+)/i.exec(m[3] || ''); out += `<span${c ? ` style="color:${c[1].replace(/[^#a-z0-9]/gi, '')}"` : ''}>`; }
    } else if (/^<\/?[a-z\d.:]/i.test(p)) out += '';        // VTT voice, class and time tags
    else out += esc(unent(p));
  }
  return out;
}
/** the text of one ASS line -> simple html */
export function assToHtml(s) {
  if (/\{[^}]*\\p[1-9]/.test(s)) return { t: '', an: 0 };       // a drawing, not text
  let an = 0, i = false, b = false, u = false, out = '';
  s.split(/(\{[^}]*\})/).forEach((p) => {
    if (p[0] === '{') {
      const m = /\\an(\d)/.exec(p); if (m) an = +m[1];
      if (/\\pos\(|\\move\(/.test(p) && !an) an = 0;
      const set = (re, was, tag) => { const x = re.exec(p); if (!x) return was; const on = x[1] !== '0'; if (on && !was) out += `<${tag}>`; if (!on && was) out += `</${tag}>`; return on; };
      i = set(/\\i([01])/, i, 'i'); b = set(/\\b(\d+)/, b, 'b'); u = set(/\\u([01])/, u, 'u');
      return;
    }
    out += esc(p.replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' '));
  });
  if (u) out += '</u>'; if (b) out += '</b>'; if (i) out += '</i>';
  return { t: out.trim(), an };
}

/* ------------------------------------------------------------------ player */

export class Subs extends Emitter {
  /** o: { box (html layer), ass (canvas holder), pic (canvas), get(key) prefs, load(url) -> ArrayBuffer, fps() } */
  constructor(o) {
    super();
    Object.assign(this, o);
    this.tracks = [];
    this.sel = null;
    this.data = new Map();          // embedded lines per stream
    this.delay = 0;
    this.rate = 1;
    this.shown = '';
    this.rect = { x: 0, y: 0, w: 0, h: 0, W: 0, H: 0 };
    this.engine = null;
  }
  /* ---- tracks ---- */
  reset() {
    this.off();
    this.tracks = [];
    this.data = new Map();
    this.engine = null;
    this.sel = null;
    this.delay = 0; this.rate = 1;
    this.emit('tracks');
  }
  setEngine(engine) {
    this.engine = engine;
    const keep = this.tracks.filter((t) => t.kind !== 'in');
    const mine = (engine.info.streams || []).filter((s) => s.t === 's').map((s) => ({
      id: 'in:' + s.i, kind: 'in', st: s.i, lang: s.lang, title: s.title || '', codec: s.codec, type: !s.text ? 'image' : s.styled ? 'ass' : 'text',
      forced: !!(s.disp & 0x40) || /forced|foreign|signs/i.test(s.title || ''), def: !!(s.disp & 1), sdh: !!(s.disp & 0x80) || /\bsdh\b|\bcc\b/i.test(s.title || '')
    }));
    this.tracks = mine.concat(keep);
    this.data = new Map();
    this.emit('tracks');
    if (this.sel) { const s = this.tracks.find((t) => t.id === this.sel.id); if (s) this.select(s.id, true); else this.off(); }
  }
  addExternal(list, quiet) {
    let n = 0;
    for (const x of list || []) {
      if (!x || this.tracks.some((t) => t.id === 'ex:' + x.id || (x.url && t.url === x.url))) continue;
      this.tracks.push({ id: 'ex:' + x.id, kind: 'ex', url: x.url, buf: x.buffer, lang: x.lang, title: x.label && x.label !== x.url && !/^https?:/.test(x.label) ? x.label : '', origin: x.origin || '', type: 'text', forced: false });
      n++;
    }
    if (n && !quiet) this.emit('tracks');
    return n;
  }
  addFile(name, buffer) {
    const base = name.replace(/\.[a-z0-9]+$/i, '');
    const lg = (/[._ -]([a-z]{2,3}|hindi|english)$/i.exec(base) || [])[1] || '';
    const t = { id: 'file:' + name + ':' + buffer.byteLength, kind: 'file', buf: buffer, lang: langKey(lg) || '', title: name, type: 'text', forced: false };
    this.tracks = this.tracks.filter((x) => x.id !== t.id).concat(t);
    this.emit('tracks');
    return t.id;
  }
  /** name for menus */
  label(t) {
    const l = langName(t.lang);
    if (t.kind === 'file') return { title: t.title, sub: 'Your file' };
    const kind = t.type === 'image' ? 'Picture' : t.type === 'ass' ? 'Styled' : '';
    return {
      title: l || t.title || 'Subtitle',
      sub: [l && t.title && t.title.toLowerCase() !== l.toLowerCase() ? t.title : '', t.origin, t.forced ? 'Forced' : '', t.sdh ? 'SDH' : '', kind].filter((x, i, a) => x && !a.slice(0, i).some((y) => y && y.toLowerCase().includes(x.toLowerCase()))).join(' · ')
    };
  }
  /** choose by the user's rules; audioLang = language of the sound that plays */
  auto(audioLang, remembered) {
    const mode = this.get('subAuto');
    if (remembered) {
      if (remembered.off) return this.off();
      const t = this.tracks.find((x) => x.id === remembered.id) || this.tracks.find((x) => langMatch(remembered.lang, x.lang) && (x.title || '') === (remembered.title || '')) ||
        this.tracks.find((x) => remembered.lang && langMatch(remembered.lang, x.lang) && !x.forced);
      if (t) return this.select(t.id);
    }
    if (mode === 'off') return null;
    const langs = this.get('subLangs') || [];
    const inner = this.tracks;
    const knows = (this.get('audioLangs') || []).some((l) => langMatch(l, audioLang));
    if (mode === 'smart' && knows) {
      // you understand the sound: only "forced" lines (foreign parts)
      const f = inner.find((t) => t.forced && langs.concat(audioLang).some((l) => langMatch(l, t.lang)));
      return f ? this.select(f.id) : this.off();
    }
    for (const l of langs) {
      const c = inner.filter((t) => langMatch(l, t.lang) && !t.forced);
      if (c.length) return this.select(c.sort((a, b) => (a.kind === 'in' ? 0 : 1) - (b.kind === 'in' ? 0 : 1) || (a.type === 'image') - (b.type === 'image') || !!a.sdh - !!b.sdh)[0].id);
    }
    return null;
  }
  off() {
    this.sel = null;
    this.cues = null;
    this.clear();
    this.closeAss();
    this.closePic();
    this.emit('select', null);
    return null;
  }
  async select(id, again) {
    const t = this.tracks.find((x) => x.id === id);
    if (!t) return this.off();
    if (this.sel === t && !again) return t;
    this.clear(); this.closeAss(); this.closePic();
    this.sel = t;
    this.cues = null;
    this.emit('select', t);
    const token = this.token = {};
    const live = () => this.token === token && this.sel === t;
    try {
      if (t.kind === 'in') {
        if (t.type === 'image') await this.openPic(t, live);
        else {
          this.cues = this.lines(t.st).cues;
          if (t.type === 'ass' && !this.get('subOwnStyle')) await this.openAss(t, live);
        }
      } else {
        if (!t.parsed) {
          t.loading = true;
          this.emit('loading', t);
          const buf = t.buf || await this.load(t.url);
          t.loading = false;
          t.parsed = parseSubtitles(decodeText(buf, t.lang), this.fps());
          t.type = t.parsed.type;
          if (!t.parsed.cues.length) throw new Error('empty');
        }
        if (!live()) return t;
        this.cues = t.parsed.cues;
        if (t.type === 'ass' && !this.get('subOwnStyle')) await this.openAss(t, live);
      }
      this.emit('ready', t);
    } catch (e) {
      t.loading = false;
      if (live()) { this.emit('fail', { track: t, error: e }); this.off(); }
    }
    return t;
  }
  lines(st) {
    let d = this.data.get(st);
    if (!d) this.data.set(st, d = { cues: [], seen: new Set(), raw: [] });
    return d;
  }
  /** one subtitle packet from the engine */
  push(m) {
    const d = this.lines(m.st);
    const key = m.start.toFixed(3) + '|' + (m.kind === 3 ? m.data.byteLength : m.text);
    if (d.seen.has(key)) return;
    d.seen.add(key);
    if (m.kind === 3) {
      const p = { s: m.start, dur: m.dur, data: m.data };
      let i = d.raw.length;
      while (i > 0 && d.raw[i - 1].s > p.s) i--;
      d.raw.splice(i, 0, p);
      if (d.raw.length > 900) d.raw.splice(0, 300).forEach((x) => d.seen.delete(x.s.toFixed(3) + '|' + x.data.byteLength));
      if (this.picSt === m.st) this.feedPic();
      return;
    }
    // "ReadOrder,Layer,Style,Name,L,R,V,Effect,Text"
    const f = m.text.split(','), c = assToHtml(f.slice(8).join(','));
    if (c.t) {
      const cue = { s: m.start, e: m.start + (m.dur > 0 ? m.dur : 4), t: c.t, an: c.an, open: !(m.dur > 0) };
      let i = d.cues.length;
      while (i > 0 && d.cues[i - 1].s > cue.s) i--;
      if (i > 0 && d.cues[i - 1].open && d.cues[i - 1].e > cue.s) d.cues[i - 1].e = cue.s;
      d.cues.splice(i, 0, cue);
    }
    if (this.assSt === m.st && this.ass) this.assLine(m);
    else if (m.kind === 1) (d.ass = d.ass || []).push(m);
    if (m.kind === 1 && this.assSt === m.st) (d.ass = d.ass || []).push(m);
  }

  /* ---- styled (libass) ---- */
  async openAss(t, live) {
    if (!HTMLCanvasElement.prototype.transferControlToOffscreen) return;
    const { default: JASSUB } = await import(VENDOR + 'jassub.js');
    let header = '', fonts = [];
    if (t.kind === 'in') {
      header = new TextDecoder().decode(await this.engine.extradata(t.st));
      if (!t.fonts) t.fonts = this.engine._fonts = this.engine._fonts || await this.engine.fonts();
      fonts = t.fonts.map((f) => f.slice());
    } else header = t.parsed.ass;
    if (!live()) return;
    // letters that the small built-in font does not have, and no font in the file: plain text looks better
    if (!fonts.length && this.needsPlain(t)) return;
    const c = document.createElement('canvas');
    c.className = 'asscanvas';
    this.assBox.replaceChildren(c);
    this.assCanvas = c;
    this.place();
    const j = new JASSUB({
      canvas: c, workerUrl: VENDOR + 'worker.js', wasmUrl: VENDOR + 'jassub-worker.wasm', modernWasmUrl: VENDOR + 'jassub-worker-modern.wasm',
      wasmWorkerUrl: VENDOR + 'jassub-worker.js', modernWasmWorkerUrl: VENDOR + 'jassub-worker-modern.js', subContent: header || '[Script Info]\n\n[Events]\n',
      fonts, availableFonts: { 'liberation sans': VENDOR + 'default.woff2' }, defaultFont: 'liberation sans', queryFonts: false
    });
    await Promise.race([j.ready, new Promise((r, no) => setTimeout(() => no(new Error('slow')), 15000))]);
    if (!live()) { j.destroy(); return; }
    this.ass = j;
    this.assSt = t.kind === 'in' ? t.st : -1;
    if (t.kind === 'in') (this.lines(t.st).ass || []).forEach((m) => this.assLine(m));
    this.box.textContent = '';
    this.shown = '';
    this.lastAss = -1;
  }
  needsPlain(t) {
    const c = t.kind === 'in' ? this.lines(t.st).cues : t.parsed.cues;
    return c.slice(0, 200).some((x) => /[֐-႟ក-៿⺀-鿿가-힯]/.test(x.t));
  }
  assLine(m) { this.ass.renderer.processChunk(m.text, Math.round(m.start * 1000), Math.round((m.dur > 0 ? m.dur : 4) * 1000)); }
  closeAss() {
    if (this.ass) { const j = this.ass; this.ass = null; j.destroy().catch(() => {}); }
    this.assSt = null;
    this.assBox.replaceChildren();
    this.assCanvas = null;
  }

  /* ---- pictures ---- */
  async openPic(t, live) {
    const par = await this.engine.codecpar(t.st);
    const rpc = new Rpc('aux');
    this.pic = { rpc, q: [], shows: [], next: 0, busy: false, w: 0, h: 0 };
    this.picSt = t.st;
    await rpc.call('load', { base: BASE, v: DP_VERSION });
    await rpc.call('sopen', { par }, [par]);
    if (!live()) return;
    this.feedPic();
  }
  async feedPic() {
    const p = this.pic;
    if (!p || p.busy) return;
    p.busy = true;
    const raw = this.lines(this.picSt).raw;
    try {
      while (this.pic === p) {
        const t = this.now || 0;
        const k = raw.find((x) => !x.done && x.s > t - 25);
        if (!k) break;
        k.done = true;
        const r = await p.rpc.call('sdec', { data: k.data.slice(0), pts: k.s });
        if (this.pic !== p) return;
        if (r.n < 0) continue;
        if (r.w > 0) { p.w = r.w; p.h = r.h; }
        const s = k.s + r.from, e = r.n === 0 ? s : r.to > r.from ? k.s + r.to : k.dur > 0 ? k.s + k.dur : 0;
        const show = { s, e, open: !e, rects: [] };
        for (const x of r.rects) show.rects.push({ x: x.x, y: x.y, w: x.w, h: x.h, img: new ImageData(new Uint8ClampedArray(x.d), x.w, x.h) });
        let i = p.shows.length;
        while (i > 0 && p.shows[i - 1].s > s) i--;
        p.shows.splice(i, 0, show);
        // a new picture (or an empty one) ends the one before it
        if (i > 0 && (p.shows[i - 1].open || p.shows[i - 1].e > s)) p.shows[i - 1].e = s;
        if (show.open) show.e = i + 1 < p.shows.length ? p.shows[i + 1].s : s + 12;
        if (p.shows.length > 400) p.shows.splice(0, 100);
        this.shown = '';
      }
    } catch (e) { /* the helper was closed */ }
    p.busy = false;
  }
  closePic() {
    if (this.pic) { this.pic.rpc.kill(); this.lines(this.picSt).raw.forEach((x) => { x.done = false; }); }
    this.pic = null;
    this.picSt = null;
    const c = this.picCanvas;
    c.width = c.width; // clears it
    c.style.display = 'none';
  }

  /* ---- drawing ---- */
  clear() {
    this.box.textContent = '';
    this.shown = '';
    const c = this.picCanvas;
    if (c.style.display !== 'none') { c.getContext('2d').clearRect(0, 0, c.width, c.height); }
  }
  /** r: picture place on the screen, W/H: size of the player */
  layout(r) { this.rect = r; this.place(); this.style(); this.shown = ''; this.lastAss = -1; }
  place() {
    const r = this.rect;
    for (const c of [this.assCanvas, this.picCanvas]) if (c)
      Object.assign(c.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
  }
  style() {
    const g = this.get, r = this.rect;
    const ref = Math.min(r.H || 400, (r.W || 700) * 0.72);
    const px = clamp(ref * 0.052, 15, 72) * g('subSize') / 100;
    const s = this.box.style;
    s.setProperty('--ss', px.toFixed(1) + 'px');
    s.setProperty('--sc', g('subColor'));
    s.setProperty('--sw', g('subBold') ? 700 : 500);
    s.setProperty('--so', (px * 0.028 * g('subOutline')).toFixed(2) + 'px');
    s.setProperty('--sbg', g('subBg') === 'box' ? `rgba(0,0,0,${g('subBgOpacity')})` : 'transparent');
    s.setProperty('--sf', { system: 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif', serif: 'Georgia, "Noto Serif", serif', round: '"SF Pro Rounded", "Nunito", "Varela Round", ui-rounded, system-ui, sans-serif', mono: 'ui-monospace, Menlo, Consolas, monospace' }[g('subFont')]);
    s.setProperty('--sp', g('subPos') + '%');
  }
  active(cues, t) {
    // first cue that starts after t
    let a = 0, b = cues.length;
    while (a < b) { const m = (a + b) >> 1; if (cues[m].s <= t) a = m + 1; else b = m; }
    const out = [];
    for (let i = a - 1; i >= 0 && i > a - 40; i--) if (cues[i].e > t) out.unshift(cues[i]);
    return out;
  }
  tick(time, playing) {
    this.now = time;
    if (!this.sel) return;
    const t = (time - this.delay) * this.rate;
    if (this.pic) return this.drawPic(t);
    if (this.ass) {
      if (Math.abs(t - this.lastAss) < 0.004) return;
      this.lastAss = t;
      this.ass.manualRender({ mediaTime: Math.max(0, t), width: Math.round(this.rect.w) || 16, height: Math.round(this.rect.h) || 9 }).catch(() => {});
      return;
    }
    if (!this.cues) return;
    const act = this.active(this.cues, t);
    const key = act.map((c) => c.s + c.t).join('\u0002');
    if (key === this.shown) return;
    this.shown = key;
    const top = [], low = [];
    for (const c of act) {
      let html = c.t, an = c.an || 0;
      const m = /^\u0001(\d+)\u0001/.exec(html);
      if (m) { an = +m[1]; html = html.slice(m[0].length); }
      const p = document.createElement('div');
      p.className = 'cue' + (an % 3 === 1 && an ? ' al' : an && an % 3 === 0 ? ' ar' : '');
      const sp = document.createElement('span');
      sp.innerHTML = html.replace(/\n/g, '<br>');       // html was cleaned: only i, b, u, br, coloured span
      p.append(sp);
      (an >= 7 ? top : low).push(p);
    }
    const mk = (cls, list) => { const d = document.createElement('div'); d.className = cls; d.append(...list); return d; };
    this.box.replaceChildren(...(top.length ? [mk('ctop', top)] : []), ...(low.length ? [mk('clow', low)] : []));
  }
  drawPic(t) {
    this.feedPic();
    const p = this.pic;
    let s = null;
    for (let i = p.shows.length - 1; i >= 0; i--) if (p.shows[i].s <= t) { if (p.shows[i].e > t && p.shows[i].rects.length) s = p.shows[i]; break; }
    const key = s ? 'p' + s.s : 'none';
    if (key === this.shown) return;
    this.shown = key;
    const c = this.picCanvas, W = p.w || 1920, H = p.h || 1080;
    if (!s) { c.style.display = 'none'; return; }
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const x = c.getContext('2d');
    x.clearRect(0, 0, W, H);
    const k = this.get('subSize') / 100;
    for (const r of s.rects) {
      const im = document.createElement('canvas');
      im.width = r.w; im.height = r.h;
      im.getContext('2d').putImageData(r.img, 0, 0);
      const w = r.w * k, h = r.h * k, cx = r.x + r.w / 2, low = r.y + r.h / 2 > H / 2;
      x.drawImage(im, clamp(cx - w / 2, 0, Math.max(0, W - w)), clamp(low ? r.y + r.h - h : r.y, 0, Math.max(0, H - h)), w, h);
    }
    // the picture is often wider than the video (black bars were cut off): keep its real shape
    const R = this.rect, sh = R.w * H / W;
    Object.assign(c.style, { display: 'block', left: R.x + 'px', width: R.w + 'px', height: sh + 'px', top: clamp(R.y + (R.h - sh) / 2, -sh, R.H) + 'px' });
  }
}
