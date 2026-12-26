/* small helpers shared by the player files */
export class Emitter {
  constructor() { this._h = {}; }
  on(e, f) { (this._h[e] = this._h[e] || []).push(f); return () => this.off(e, f); }
  off(e, f) { this._h[e] = (this._h[e] || []).filter((x) => x !== f); }
  emit(e, a) { (this._h[e] || []).slice().forEach((f) => { try { f(a); } catch (x) { console.error(x); } }); }
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const LANGS = {
  hin: ['hi', 'hin', 'hindi'], eng: ['en', 'eng', 'english'], ben: ['bn', 'ben', 'bengali', 'bangla'], tam: ['ta', 'tam', 'tamil'],
  tel: ['te', 'tel', 'telugu'], mal: ['ml', 'mal', 'malayalam'], kan: ['kn', 'kan', 'kannada'], mar: ['mr', 'mar', 'marathi'],
  guj: ['gu', 'guj', 'gujarati'], pan: ['pa', 'pan', 'punjabi'], ori: ['or', 'ori', 'ory', 'odia', 'oriya'], urd: ['ur', 'urd', 'urdu'],
  asm: ['as', 'asm', 'assamese'], bho: ['bho', 'bhojpuri'], nep: ['ne', 'nep', 'nepali'], sin: ['si', 'sin', 'sinhala'],
  jpn: ['ja', 'jp', 'jpn', 'japanese'], kor: ['ko', 'kor', 'korean'], zho: ['zh', 'zho', 'chi', 'cmn', 'yue', 'chinese', 'mandarin', 'cantonese'],
  spa: ['es', 'spa', 'spanish', 'español', 'latino'], fra: ['fr', 'fra', 'fre', 'french', 'français'], deu: ['de', 'deu', 'ger', 'german', 'deutsch'],
  ita: ['it', 'ita', 'italian', 'italiano'], por: ['pt', 'por', 'portuguese', 'português', 'pob'], rus: ['ru', 'rus', 'russian'], ara: ['ar', 'ara', 'arabic'],
  tur: ['tr', 'tur', 'turkish'], pol: ['pl', 'pol', 'polish'], nld: ['nl', 'nld', 'dut', 'dutch'], swe: ['sv', 'swe', 'swedish'],
  dan: ['da', 'dan', 'danish'], nor: ['no', 'nor', 'nob', 'norwegian'], fin: ['fi', 'fin', 'finnish'], ell: ['el', 'ell', 'gre', 'greek'],
  heb: ['he', 'heb', 'hebrew'], tha: ['th', 'tha', 'thai'], vie: ['vi', 'vie', 'vietnamese'], ind: ['id', 'ind', 'indonesian'],
  msa: ['ms', 'msa', 'may', 'malay'], fas: ['fa', 'fas', 'per', 'persian', 'farsi'], ukr: ['uk', 'ukr', 'ukrainian'], ces: ['cs', 'ces', 'cze', 'czech'],
  hun: ['hu', 'hun', 'hungarian'], ron: ['ro', 'ron', 'rum', 'romanian'], bul: ['bg', 'bul', 'bulgarian'], hrv: ['hr', 'hrv', 'croatian'],
  srp: ['sr', 'srp', 'scc', 'serbian'], slk: ['sk', 'slk', 'slo', 'slovak'], slv: ['sl', 'slv', 'slovenian'], fil: ['tl', 'fil', 'tgl', 'filipino', 'tagalog'],
  cat: ['ca', 'cat', 'catalan'], est: ['et', 'est', 'estonian'], lav: ['lv', 'lav', 'latvian'], lit: ['lt', 'lit', 'lithuanian'], isl: ['is', 'isl', 'ice', 'icelandic']
};
const BY = {};
for (const k in LANGS) LANGS[k].forEach((a) => { BY[a] = k; });
const NICE = {
  hin: 'Hindi', eng: 'English', ben: 'Bengali', tam: 'Tamil', tel: 'Telugu', mal: 'Malayalam', kan: 'Kannada', mar: 'Marathi', guj: 'Gujarati',
  pan: 'Punjabi', ori: 'Odia', urd: 'Urdu', asm: 'Assamese', bho: 'Bhojpuri', nep: 'Nepali', sin: 'Sinhala', jpn: 'Japanese', kor: 'Korean',
  zho: 'Chinese', spa: 'Spanish', fra: 'French', deu: 'German', ita: 'Italian', por: 'Portuguese', rus: 'Russian', ara: 'Arabic', tur: 'Turkish',
  pol: 'Polish', nld: 'Dutch', swe: 'Swedish', dan: 'Danish', nor: 'Norwegian', fin: 'Finnish', ell: 'Greek', heb: 'Hebrew', tha: 'Thai',
  vie: 'Vietnamese', ind: 'Indonesian', msa: 'Malay', fas: 'Persian', ukr: 'Ukrainian', ces: 'Czech', hun: 'Hungarian', ron: 'Romanian',
  bul: 'Bulgarian', hrv: 'Croatian', srp: 'Serbian', slk: 'Slovak', slv: 'Slovenian', fil: 'Filipino', cat: 'Catalan', est: 'Estonian',
  lav: 'Latvian', lit: 'Lithuanian', isl: 'Icelandic'
};
/** 'hi', 'hin', 'Hindi', 'hi-IN' -> 'hin' */
export function langKey(s) {
  if (!s) return '';
  const x = String(s).toLowerCase().trim();
  if (BY[x]) return BY[x];
  const y = x.split(/[-_ (\[|,.]/)[0];
  return BY[y] || '';
}
export function langName(s) {
  const k = langKey(s);
  if (k) return NICE[k];
  if (!s || /^(und|unk|mis|zxx|mul)$/i.test(s)) return '';
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(s) || s; } catch (e) { return s; }
}
export const LANG_LIST = Object.keys(NICE).map((k) => [k, NICE[k]]);
export function langMatch(want, have) {
  if (!want || !have) return false;
  const a = langKey(want) || String(want).toLowerCase();
  const b = langKey(have);
  if (b) return a === b;
  const h = String(have).toLowerCase();
  return (LANGS[a] || []).some((w) => w.length > 3 && h.includes(w));
}
export function fmtTime(s, forceH) {
  if (!isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
  return (h || forceH ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
}
export function fmtBytes(n) {
  if (!(n > 0)) return '0';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < 4) { n /= 1000; i++; }
  return n.toFixed(n < 10 && i > 1 ? 2 : n < 100 && i ? 1 : 0) + ' ' + u[i];
}
export function fmtRate(bits) { return bits >= 1e6 ? (bits / 1e6).toFixed(1) + ' Mbps' : Math.round(bits / 1e3) + ' kbps'; }
