/* ui.js - small building blocks for the panels */
import { icon } from './icons.js';
import { clamp } from './engine/util.js';

/** h('div.name', {props}, child, child...) */
export function h(tag, props, ...kids) {
  const [t, ...cls] = tag.split('.');
  const e = document.createElement(t || 'div');
  if (cls.length) e.className = cls.join(' ');
  if (props) for (const k in props) {
    const v = props[k];
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k === 'class') e.className += ' ' + v;
    else if (k in e && k !== 'list' && k !== 'type' && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  add(e, kids);
  return e;
}
function add(e, kids) {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) add(e, k); else e.append(k.nodeType ? k : document.createTextNode(k));
  }
}
export const ic = (n, c) => { const s = document.createElement('span'); s.innerHTML = icon(n, c); return s.firstChild; };

export function section(title, ...kids) { return h('section.sec', null, title && h('h4', null, title), kids); }
export function note(t) { return h('p.note', null, t); }

export function row(label, control, sub) {
  return h('div.row', null, h('div.lab', null, h('b', null, label), sub && h('small', null, sub)), control);
}
export function toggle(label, val, cb, sub) {
  const b = h('button.sw', { role: 'switch', 'aria-checked': String(!!val), 'aria-label': label });
  const set = (v) => { b.classList.toggle('on', v); b.setAttribute('aria-checked', String(v)); };
  set(!!val);
  const r = h('div.row.tap', { onclick: () => { val = !val; set(val); cb(val); } }, h('div.lab', null, h('b', null, label), sub && h('small', null, sub)), b);
  r.set = (v) => { val = v; set(v); };
  return r;
}
export function seg(options, val, cb, label) {
  const box = h('div.seg', { role: 'radiogroup', 'aria-label': label || '' });
  const mark = (v) => [...box.children].forEach((b) => { const on = b._v === v; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
  options.forEach(([v, t]) => {
    const b = h('button', { role: 'radio', onclick: () => { mark(v); cb(v); } }, t);
    b._v = v;
    box.append(b);
  });
  mark(val);
  box.set = mark;
  return box;
}
export function slider(label, o) {
  // o: min max step val fmt live(v) done(v) zero
  let v = o.val;
  const fmt = o.fmt || ((x) => String(x));
  const out = h('output', null, fmt(v));
  const inp = h('input', { type: 'range', min: o.min, max: o.max, step: o.step || 1, 'aria-label': label });
  inp.value = v;
  const paint = () => {
    const a = (v - o.min) / (o.max - o.min) * 100, z = ((o.zero == null ? o.min : o.zero) - o.min) / (o.max - o.min) * 100;
    inp.style.setProperty('--a', Math.min(a, z) + '%');
    inp.style.setProperty('--b', Math.max(a, z) + '%');
    out.textContent = fmt(v);
  };
  inp.addEventListener('input', () => { v = +inp.value; paint(); o.live && o.live(v); });
  inp.addEventListener('change', () => { v = +inp.value; paint(); o.done && o.done(v); });
  const bump = (d) => { v = clamp(Math.round((v + d) * 1000) / 1000, o.min, o.max); inp.value = v; paint(); o.live && o.live(v); o.done && o.done(v); };
  const reset = o.def != null && h('button.mini', { title: 'Reset', 'aria-label': 'Reset ' + label, onclick: () => { v = o.def; inp.value = v; paint(); o.live && o.live(v); o.done && o.done(v); } }, '↺');
  paint();
  const el = h('div.slide', null, h('div.top', null, h('b', null, label), h('span', null, out, reset)),
    h('div.ctl', null, h('button.mini', { 'aria-label': 'Less', onclick: () => bump(-(o.bump || o.step || 1)) }, '−'), inp, h('button.mini', { 'aria-label': 'More', onclick: () => bump(o.bump || o.step || 1) }, '+')));
  el.set = (x) => { v = x; inp.value = x; paint(); };
  return el;
}
/** items: [{ id, title, sub, tag }] */
export function list(items, sel, cb) {
  const box = h('div.list', { role: 'listbox' });
  const mark = (id) => [...box.children].forEach((b) => { const on = b._id === id; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
  items.forEach((x) => {
    const b = h('button.item', { role: 'option', onclick: () => { if (x.act) return x.act(); mark(x.id); cb(x.id, x); } },
      x.icon && ic(x.icon), h('span.tx', null, h('b', null, x.title), x.sub && h('small', null, x.sub)), x.tag && h('i.tag', null, x.tag), h('span.ok', { html: icon('check') }));
    b._id = x.id;
    box.append(b);
  });
  mark(sel);
  box.mark = mark;
  return box;
}
export function btn(label, icn, cb, cls) { return h('button.btn' + (cls ? '.' + cls : ''), { onclick: cb }, icn && ic(icn), h('span', null, label)); }
export function grid(...kids) { return h('div.tiles', null, kids); }
export function tile(label, icn, cb, on) {
  const b = h('button.tile' + (on ? '.on' : ''), { onclick: () => cb(b) }, ic(icn), h('span', null, label));
  return b;
}
export function select(options, val, cb, label) {
  const s = h('select', { 'aria-label': label || '', onchange: () => cb(s.value) });
  options.forEach(([v, t]) => { const o = h('option', { value: v }, t); if (v === val) o.selected = true; s.append(o); });
  return h('div.sel', null, s);
}
