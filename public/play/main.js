import { directory } from './iptv.js';
import { source } from './drm.js';
/* main.js - starts the player: inside Stremio, or alone on its own page */
import { Prefs, memory } from './prefs.js';
import { Player, host as hostOf } from './core.js';
import { Hud, scene, root } from './hud.js';
import { h, ic, btn, list, note } from './ui.js';
import { fmtTime } from './engine/util.js';
import { deviceName } from './cast.js';

const app = document.getElementById('app');
const prefs = new Prefs();
const player = new Player(Object.assign(scene(app), { prefs }));
player.noServer = new URLSearchParams(location.search).get('standalone') === '1';
const homePath = location.pathname + (player.noServer ? '?standalone=1' : '');
const hud = new Hud(app, player, prefs);
window.strong = { player, hud, prefs };
const synced = player.noServer ? Promise.resolve() : prefs.sync();

const outer = (() => { try { return window.frameElement && window.frameElement.strongHost; } catch (e) { return null; } })();

/* ------------------------------------------------------------ inside Stremio */
function inside(host) {
  hud.host = host;
  window.strongMe = host.me;
  app.classList.add('inside');
  edges();
  player.on('time', () => host.event('time', { time: player.time(), duration: player.duration(), ready: player.phase === 'ready' }));
  player.on('phase', (p) => { host.event('phase', p); if (p === 'idle') setTimeout(() => { if (player.phase === 'idle') warm(); }, 1500); });
  player.on('buffering', (b) => host.event('buffering', b));
  player.on('info', () => host.event('info', null));
  player.on('seek', (t) => host.event('seek', t));
  player.on('again', () => host.event('again', null));
  keepPlace();
  const soon = () => Promise.race([synced, new Promise((r) => setTimeout(r, 1200))]);
  let open = 0;
  const api = {
    player, hud, prefs,
    async load(src) {
      const n = ++open;
      only(false);
      await soon();
      if (n !== open) return;
      if (src.keep && !src.start && prefs.get('resume')) { const m = memory.get(src.id); if (m.pos > 5) src.start = m.pos; }
      return player.open(src);
    },
    /** the address of the film is not known yet: show its picture */
    wait(src) { open++; only(false); player.wait(src); },
    /** the film cannot be played, and why */
    refuse(src, e) { open++; only(false); player.refuse(src, e); },
    unload() { open++; hud.panels.close(); player.close(); only(false); },
    /** nobody sees the player any more */
    hidden() { if (hud.madeFull) { hud.madeFull = false; if (hud.isFull()) hud.full(false); } },
    subtitles(l) { player.addSubtitles(l); },
    file(name, buf) { player.setSub(player.subs.addFile(name, buf)); },
    update(o) {
      if (!player.src) return;
      Object.assign(player.src, o);
      hud.names(player.src);
      if ('parts' in o) hud.parts = o.parts;
      hud.nav();
    },
    /** Safari allows sound only after a tap: a tap on the page around counts for this video element too */
    unlock() { if (!unlocked && player.phase === 'idle') { unlocked = true; try { player.video.load(); } catch (e) { /* then it asks for one more tap */ } } },
    /** only the settings, without a film */
    settings(leave) { only(true); hud.panels.open('settings'); hud.onlyLeave = leave; },
    /** a film that another device has sent */
    async handoff(id) {
      const r = await fetch('/x/handoff/' + encodeURIComponent(id), { credentials: 'same-origin' });
      if (!r.ok) throw new Error('gone');
      const j = await r.json();
      return api.load(Object.assign({ id: idOf(j.src.url), name: nameOf(j.src.url), title: nice(nameOf(j.src.url)) }, j.src, { start: j.time || 0 }));
    }
  };
  host.ready(api);
  // the engine comes from the browser's memory then, when the first film is opened
  const save = navigator.connection && navigator.connection.saveData;
  if (!save) setTimeout(() => warm(), 1500);
}
let unlocked = false;
/** settings view: no buttons of the player around it */
function only(on) { app.classList.toggle('only', on); if (!on) hud.onlyLeave = null; }
/** the frame does not know the notch of the phone: ask the page around */
function edges() {
  const D = root.document, p = D.createElement('div');
  p.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;width:0;height:0;overflow:hidden;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
  D.body.append(p);
  const read = () => { const c = root.getComputedStyle(p), e = document.documentElement.style; for (const [k, v] of [['--et', c.paddingTop], ['--er', c.paddingRight], ['--eb', c.paddingBottom], ['--el', c.paddingLeft]]) e.setProperty(k, v || '0px'); };
  read();
  for (const n of ['resize', 'orientationchange']) root.addEventListener(n, () => { read(); setTimeout(read, 400); });
}
/** loads the engine ahead, quietly */
async function warm() {
  try {
    const { buildName, DP_VERSION, prepare, IS_PHONE } = await import('./engine/direct.js');
    if (!IS_PHONE) { prepare(); return; }
    for (const f of [`dp-${buildName()}.wasm`, `dp-${buildName()}.js`]) await (await fetch(`engine/dp/${f}?v=${DP_VERSION}`, { credentials: 'same-origin', priority: 'low' })).arrayBuffer();
  } catch (e) { /* it loads later */ }
}
/** remember where a film without a library entry was left */
function keepPlace() {
  let saved = 0;
  player.on('time', () => {
    const s = player.src, t = player.time(), d = player.duration();
    if (!s || !s.id || (hud.host && !s.keep) || player.phase !== 'ready' || Math.abs(t - saved) < 4 || !(d > 60)) return;
    saved = t;
    memory.put(s.id, { pos: t > d * 0.96 ? 0 : t, dur: d });
  });
}

/* ------------------------------------------------------------ alone */
const RKEY = 'strong.recent.v1';
const recent = {
  all() { try { return JSON.parse(localStorage.getItem(RKEY) || '[]') || []; } catch (e) { return []; } },
  add(x) { const a = this.all().filter((y) => y.id !== x.id); a.unshift(x); this.save(a.slice(0, 30)); },
  save(a) { try { localStorage.setItem(RKEY, JSON.stringify(a)); } catch (e) {} }
};
function nameOf(u) {
  try {
    const x = new URL(u), q = x.searchParams.get('filename') || x.searchParams.get('name') || '';
    return decodeURIComponent(q || x.pathname.split('/').filter(Boolean).pop() || x.host);
  } catch (e) { return u; }
}
const nice = (n) => n.replace(/\.(mkv|mp4|avi|webm|mov|ts|m2ts|flv|wmv|m3u8|mpd|mpg|m4v)$/i, '').replace(/[._]+/g, ' ').trim();
const idOf = (u) => { try { const x = new URL(u); return x.host + x.pathname; } catch (e) { return u; } };

function alone() {
  const inp = h('input', { type: 'url', placeholder: 'Paste video or M3U link', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Video link' });
  const file = h('input', { type: 'file', multiple: true, accept: 'video/*,audio/*,.mkv,.avi,.ts,.m2ts,.flv,.wmv,.rmvb,.vob,.mpg,.webm,.mp4,.mov,.3gp,.ogv,.srt,.ass,.m3u,.m3u8', style: { display: 'none' }, onchange: () => { files([...file.files]); file.value = ''; } });
  const rec = h('div.rec');
  const tv = h('div.tv');
  const loadTV = directory(tv, go, u => typeof u === 'string' ? link(u,false,true) : files([u],true));
  function playlist(u) {
    if (!/^https?:\/\//i.test(u)) return hud.toast('Paste an M3U URL first');
    inp.value = '';
    if (!app.classList.contains('home')) home();
    loadTV(u);
  }
  const license = h('input', {type:'password', autocomplete:'off', hidden:true, 'aria-label':'DRM license'});
  const scheme = h('select', {'aria-label':'DRM system', onchange: () => {
    license.hidden = !scheme.value;
    license.value = '';
    license.placeholder = scheme.value === 'clearkey' ? 'KID:KEY or HTTPS license URL' : 'HTTPS license URL';
  }}, ...['Off','Widevine','PlayReady','ClearKey'].map((x,i) => h('option',{value:i ? x.toLowerCase() : ''},x)));
  const options = h('details.drm', null, h('summary',null,'DRM settings'), scheme, license,
    h('small',null,'For protected DASH or HLS links. Use your provider’s license. ClearKey accepts comma-separated KID:KEY pairs. Settings apply to one stream.'));
  const form = h('form.lk', { onsubmit: (e) => { e.preventDefault(); if (inp.value.trim()) link(inp.value.trim(), true); } }, inp, h('button.btn.main', { type: 'submit' }, ic('play'), h('span', null, 'Play')));
  const page = h('div', { id: 'home' }, h('div.hbox', null, h('div.logo', null, h('img', { src: 'icon.svg', alt: '' }), h('div', null, h('b', null, 'Strong Player'), h('small', null, 'Plays every kind of video, straight from the source'))), form, h('button.btn', {onclick:()=>playlist(inp.value.trim())}, ic('list'), 'Open IPTV playlist'), tv, options,
    h('div.two', null, btn('Open files', 'file', () => file.click()), btn('Paste', 'link', async () => { try { const t = (await navigator.clipboard.readText()).trim(); if (t) { inp.value = t; link(t); } } catch (e) { inp.focus(); hud.toast('Please paste into the box'); } })), file, rec, h('div.hl', null, !player.noServer && h('a', { href: '/' }, 'Stremio'), h('a', { href: '/admin/', hidden: !prefs.admin, id: 'panel' }, 'Control panel'), h('button', { onclick: () => { hud.panels.open('settings'); } }, 'Player settings'))));
  app.append(page);
  const draw = () => {
    const a = recent.all();
    rec.replaceChildren(...(a.length ? [h('h4', null, 'Last played', h('button.mini', { title: 'Clear the list', 'aria-label': 'Clear the list', onclick: () => { recent.save([]); draw(); } }, '✕')), list(a.slice(0, 12).map((x, i) => { const m = memory.get(x.id); return { id: i, icon: 'play', title: x.title, sub: m.pos > 5 ? `${fmtTime(m.pos)} of ${fmtTime(m.dur || 0)}` : hostOf(x.url) }; }), -1, (i) => go([Object.assign({}, a[i])], 0))] : [note('You can also drop files here.')]));
  };
  const home = () => { player.close(); hud.queue = []; hud.panels.close(); app.classList.add('home'); app.dataset.ui = 'off'; history.replaceState(null, '', homePath); document.title = 'Strong Player'; draw(); };

  const yt = (u) => (/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/.exec(u) || [])[1];
  function link(u, manual = false, single = false) {
    if (/^magnet:/i.test(u)) return hud.toast('Please open torrents with an addon in Stremio');
    if (!/^https?:\/\//i.test(u)) { if (/^[\w-]+(\.[\w-]+)+/.test(u)) u = 'https://' + u; else return hud.toast('This is not a link'); }
    if (!single && !(manual && scheme.value) && !/\|drm/i.test(u) &&
      (/\.m3u(?:[?#]|$)/i.test(u) || /[?&](type|output)=m3u(?:_plus)?(?:&|$)/i.test(u))) return playlist(u);
    let parsed;
    try { parsed = source({url:u}, manual ? scheme.value : '', manual ? license.value.trim() : ''); }
    catch (error) { return hud.toast(error.message); }
    u = parsed.url;
    if (parsed.drm) {
      inp.value = license.value = scheme.value = '';
      license.hidden = true;
      options.open = false;
    }
    const v = !parsed.drm && yt(u);
    if (v) return tube(v);
    const n = nameOf(u);
    go([{ ...parsed, id: idOf(u), name: n, title: nice(n) }], 0);
  }
  function tube(id) {
    // YouTube allows only its own player on other pages; quality and sound language are in its gear menu
    const x = h('div', { id: 'tube' }, h('iframe', { src: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1&rel=0`, allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen', allowfullscreen: true, referrerpolicy: 'strict-origin-when-cross-origin' }), h('button.ib', { 'aria-label': 'Back', onclick: () => { x.remove(); home(); } }, ic('back')));
    app.classList.remove('home');
    app.append(x);
  }
  async function files(fs, single = false) {
    if (!single && fs.length === 1 && /\.m3u8?$/i.test(fs[0].name)) {
      if (!app.classList.contains('home')) home();
      return loadTV(fs[0]);
    }
    const subs = fs.filter((f) => /\.(srt|vtt|ass|ssa|sub|smi|ttml)$/i.test(f.name)), vids = fs.filter((f) => !subs.includes(f));
    if (!vids.length) { if (player.src) for (const f of subs) player.setSub(player.subs.addFile(f.name, await f.arrayBuffer())); else hud.toast('Please choose a video too'); return; }
    vids.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const items = await Promise.all(vids.map(async (f) => {
      const base = f.name.replace(/\.[^.]+$/, ''), own = subs.filter((s) => vids.length === 1 || s.name.startsWith(base));
      return { file: f, id: 'file:' + f.name + ':' + f.size, name: f.name, title: nice(f.name), subtitles: await Promise.all(own.map(async (s) => ({ id: s.name, buffer: await s.arrayBuffer(), label: s.name, lang: (/[._ -]([a-z]{2,3})\.[a-z]+$/i.exec(s.name) || [])[1] }))) };
    }));
    go(items, 0);
  }
  async function go(items, i) {
    if (items) { hud.queue = items; hud.qi = i; } else hud.qi = i;
    const s = hud.queue[hud.qi];
    if (!s) return;
    app.classList.remove('home');
    const m = memory.get(s.id);
    if (s.url && !s.iptv && !s.drm && !/drmlicense=/i.test(s.url)) recent.add({ url: s.url, id: s.id, name: s.name, title: s.title, sub: s.sub, poster: s.poster, headers: s.headers });
    await Promise.race([synced, new Promise((r) => setTimeout(r, 1200))]);
    if (prefs.get('hudTime')) hud.nav();
    player.open(Object.assign(s, { start: s.iptv ? 0 : s.start != null ? s.start : prefs.get('resume') && m.pos > 5 ? m.pos : 0 }));
    s.start = null;
  }
  keepPlace();
  hud.on('back', home);
  hud.on('go', (i) => go(null, i));
  hud.on('files', files);
  hud.on('link', link);
  addEventListener('dragover', (e) => { e.preventDefault(); app.classList.add('drop'); });
  addEventListener('dragleave', (e) => { if (!e.relatedTarget) app.classList.remove('drop'); });
  addEventListener('drop', (e) => { e.preventDefault(); app.classList.remove('drop'); const f = [...e.dataTransfer.files]; if (f.length) files(f); else { const t = e.dataTransfer.getData('text'); if (t) link(t.trim()); } });

  const q = new URLSearchParams(location.search), hs = new URLSearchParams(location.hash.slice(1));
  const hand = async (id) => {
    try {
      const r = await fetch('/x/handoff/' + encodeURIComponent(id), { credentials: 'same-origin' });
      if (!r.ok) throw new Error();
      const j = await r.json();
      go([Object.assign({ id: idOf(j.src.url), name: nameOf(j.src.url), title: nice(nameOf(j.src.url)) }, j.src, { start: j.time || 0 })], 0);
    } catch (e) { home(); hud.toast('This video is not there any more'); }
  };
  if (!player.noServer && q.get('h')) { history.replaceState(null, '', homePath); hand(q.get('h')); }
  else if (hs.get('u')) { const u = hs.get('u'); history.replaceState(null, '', homePath); link(u); }
  else home();

  /* other devices can send a video to this page */
  if (!player.noServer && window.EventSource && !q.get('test')) {
    const n = deviceName();
    const es = new EventSource(`/x/events?name=${encodeURIComponent(n.name)}&sub=${encodeURIComponent(n.sub)}&kind=${n.kind}`);
    es.addEventListener('hello', (e) => { try { window.strongMe = JSON.parse(e.data).id; } catch (x) {} });
    es.addEventListener('play', (e) => { try { hand(JSON.parse(e.data).id); } catch (x) {} });
    es.onerror = () => { if (es.readyState === 2) es.close(); };
  }
  window.strong.open = (x) => (typeof x === 'string' ? link(x) : go([x], 0));
  window.strong.files = files;
}

if (outer) inside(outer); else { alone(); if (!(navigator.connection && navigator.connection.saveData)) warm(); }
