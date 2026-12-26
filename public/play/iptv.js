import { source } from './drm.js';
import { h, list, note } from './ui.js';

const optsForbidden = line => line.includes('|') && !/\|drm(?:scheme|license)=/i.test(line);
const systems = new Map([['com.widevine.alpha','widevine'],['org.w3.clearkey','clearkey'],['com.microsoft.playready','playready']]);
export function channels(text, base) {
  if (!/^#EXTM3U/i.test(text.trimStart())) throw Error('Expected an M3U playlist.');
  if (/^#EXT-X-(STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE|PART|MAP)\b/im.test(text)) return null;
  const items = [];
  let meta = '', scheme = '', license = '', mime = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#EXTINF:/i.test(line)) { meta = line; scheme = license = mime = ''; continue; }
    const prop = /^#KODIPROP:(?:inputstream\.adaptive\.)?(license_type|license_key|manifest_type)=(.*)$/i.exec(line);
    if (prop) {
      const value = prop[2].trim();
      switch (prop[1].toLowerCase()) {
        case 'license_type': scheme = systems.get(value.toLowerCase()) || value.toLowerCase(); break;
        case 'license_key': license = value.replace(/\|+$/, ''); break;
        case 'manifest_type': mime = value.toLowerCase(); break;
      }
      continue;
    }
    if (line.startsWith('#')) continue;
    const attr = k => (new RegExp(k+'="([^"]*)"','i').exec(meta)||[])[1] || '';
    const title = attr('tvg-name') || meta.slice(meta.lastIndexOf(',')+1).trim() || 'Channel '+(items.length+1);
    const group = attr('group-title'), language = attr('tvg-language');
    const item = { title, name:title, group, language, live:true, iptv:true, start:0 };
    try {
      const link = new URL(line.split('|')[0],base);
      if (!/^https?:$/.test(link.protocol) || link.username || link.password) throw Error();
      if (license.includes('|') || (optsForbidden(line))) throw Error();
      if (license.startsWith('/')) license = new URL(license,base).href;
      const opts = line.slice(line.split('|')[0].length);
      Object.assign(item,source({url:link.href+opts},scheme,license));
      if (item.drm && mime==='mpd') item.mime='application/dash+xml';
      if (mime==='hls') item.hls=true;
    } catch { item.invalid = true; }
    item.sub = [...new Set([group,language,item.invalid?'Unsupported options':item.drm?'DRM':''].filter(Boolean))].join(' · ');
    items.push(item);
    meta = scheme = license = mime = '';
  }
  if (!items.length) throw Error('No channels in this playlist.');
  return items;
}

export function directory(box, play, plain) {
  let active;
  const cancel = () => { active?.abort(); active = null; box.replaceChildren(); };
  function render(items) {
    const search = h('input',{type:'search',placeholder:'Search channels', 'aria-label':'Search channels'});
    const group = h('select',{'aria-label':'Channel group'},h('option',{value:''},'All groups'),
      ...[...new Set(items.map(i=>i.group).filter(Boolean))].sort().map(g=>h('option',{value:g},g)));
    const heading = h('strong'), rows = h('div');
    const draw = () => {
      const term = search.value.trim().toLowerCase();
      const matches = items.filter(x => (!group.value || x.group===group.value) && (x.title+' '+x.sub).toLowerCase().includes(term));
      heading.textContent = matches.length+' channels';
      rows.replaceChildren(list(matches.map((x,id)=>({id,title:x.title,sub:x.sub,icon:'play'})),-1,i=>{
        const entry = matches[i];
        if (entry.invalid) { heading.textContent='Unsupported channel or DRM options'; return; }
        const queue = matches.filter(x=>!x.invalid);
        play(queue,queue.indexOf(entry));
      }));
    };
    search.oninput = group.onchange = draw;
    box.replaceChildren(h('div.tvrow',null,heading,h('button.btn',{onclick:cancel},'Close')),h('div.tvrow',null,search,group),rows);
    draw();
  }
  return async function load(input) {
    cancel();
    const request = active = new AbortController();
    box.append(note('Loading channels…'));
    try {
      let body, base;
      if (typeof input === 'string') {
        for (let attempt=0;attempt<3;attempt++) {
          try {
            const res = await fetch(input,{signal:request.signal,credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer'});
            if (!res.ok) { if(res.status<500) break; throw Error(); }
            base=res.url; body=await res.text(); break;
          } catch {
            if (request.signal.aborted) return;
            if (attempt<2) await new Promise(resolve=>setTimeout(resolve,800*(attempt+1)));
          }
        }
        if (!body) throw Error('Cannot load playlist. Check the URL, provider and CORS access.');
      } else { body=await input.text(); base='file:///'; }
      if (active!==request) return;
      const items=channels(body,base);
      if (!items) { cancel(); return plain(input); }
      render(items);
    } catch (err) {
      if (active===request) box.replaceChildren(note(err.message),h('button.btn',{onclick:()=>load(input)},'Retry'));
    }
  };
}
