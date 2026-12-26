/* cast.js - TV, other devices of yours, other player apps */
import { IS_APPLE } from './engine/direct.js';

const UA = navigator.userAgent;
const OS = /Android/i.test(UA) ? 'android' : /iPhone|iPad|iPod/i.test(UA) || (IS_APPLE && navigator.maxTouchPoints > 1) ? 'ios' : /Mac/i.test(UA) ? 'mac' : /Windows/i.test(UA) ? 'win' : 'linux';
const post = async (u, b) => {
  const r = await fetch(u, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'The server did not answer');
  return j;
};
const pack = (s) => ({ url: s.url, headers: s.headers || undefined, name: s.name, title: s.title, sub: s.sub, poster: s.poster, logo: s.logo, id: s.id, memId: s.memId, hls: s.hls });

/** a link that other apps can open (also when the source needs a special login) */
export async function publicLink(P) {
  const s = P.src;
  if (!s || !s.url) throw new Error('This video has no link');
  if (!s.headers && /^https?:/i.test(s.url) && !s.url.startsWith(location.origin)) return s.url;
  return (await post('/x/share', { url: s.url, headers: s.headers, name: s.name })).url;
}
export async function copy(t) {
  try { await navigator.clipboard.writeText(t); } catch (e) {
    const a = document.createElement('textarea');
    a.value = t; a.style.cssText = 'position:fixed;opacity:0'; document.body.append(a); a.select();
    const ok = document.execCommand('copy');
    a.remove();
    if (!ok) throw new Error('Copying is not allowed here');
  }
}

const go = (u) => { const a = document.createElement('a'); a.href = u; a.target = '_top'; document.body.append(a); a.click(); a.remove(); };
const intent = (pkg) => (l, s, t) => {
  const u = new URL(l);
  go(`intent://${u.host}${u.pathname}${u.search}#Intent;scheme=${u.protocol.slice(0, -1)};action=android.intent.action.VIEW;type=video/*;${pkg ? 'package=' + pkg + ';' : ''}S.title=${encodeURIComponent(s.title || s.name || '')};i.position=${Math.round(t * 1000)};l.extra_start_time=${Math.round(t * 1000)};end`);
};
const m3u = (l, s, t, u) => {
  u.download(new Blob([`#EXTM3U\n#EXTINF:-1,${(s.title || s.name || 'Video').replace(/[\r\n]/g, ' ')}\n#EXTVLCOPT:start-time=${Math.floor(t)}\n${l}\n`], { type: 'audio/x-mpegurl' }), 'play.m3u');
  u.toast('Open the saved file play.m3u');
};
const E = encodeURIComponent;
/** is this page open in the browser of CineXDR? It may put its sign on the page around this frame only */
const inCine = () => [window, window.parent].some((w) => { try { return !!(w.cinexdr || w.chrome && w.chrome.webview); } catch (e) { return false; } });
export function apps() {
  if (OS === 'android') return [{ name: 'VLC', open: intent('org.videolan.vlc') }, { name: 'MX Player', open: intent('com.mxtech.videoplayer.ad') }, { name: 'mpv', open: intent('is.xyz.mpv') }, { name: 'Just Player', open: intent('com.brouken.player') }, { name: 'Another app', sub: 'Your phone asks which one', open: intent('') }];
  if (OS === 'ios') return [{ name: 'VLC', open: (l) => go('vlc-x-callback://x-callback-url/stream?url=' + E(l)) }, { name: 'Infuse', open: (l) => go('infuse://x-callback-url/play?url=' + E(l)) }, { name: 'Outplayer', open: (l) => go('outplayer://' + l) }, { name: 'nPlayer', open: (l) => go('nplayer-' + l) }];
  if (OS === 'mac') return [{ name: 'IINA', open: (l) => go('iina://weblink?url=' + E(l)) }, { name: 'Infuse', open: (l) => go('infuse://x-callback-url/play?url=' + E(l)) }, { name: 'VLC or another app', sub: 'Saves a small play.m3u file', open: m3u }];
  if (OS === 'win') return [...(inCine() ? [{ name: 'CineXDR', sub: 'Plays the film in CineXDR', open: (l) => go('vlc://' + l) }] : []), { name: 'PotPlayer', open: (l) => go('potplayer://' + l) }, { name: 'VLC, MPC or mpv', sub: 'Saves a small play.m3u file', open: m3u }];
  return [{ name: 'VLC or mpv', sub: 'Saves a small play.m3u file', open: m3u }];
}

/* ------------------------------------------------------------ your other open devices */
export async function devices() {
  try { const r = await fetch('/x/devices', { credentials: 'same-origin' }); return r.ok ? ((await r.json()).devices || []).filter((d) => d.id !== window.strongMe) : []; } catch (e) { return []; }
}
export const sendTo = (to, P, time) => post('/x/handoff', { to, time, src: pack(P.src) });
export function deviceName() {
  const b = /Edg\//.test(UA) ? 'Edge' : /OPR\//.test(UA) ? 'Opera' : /Firefox|FxiOS/.test(UA) ? 'Firefox' : /SamsungBrowser/.test(UA) ? 'Samsung Internet' : /CriOS|Chrome/.test(UA) ? 'Chrome' : 'Safari';
  const o = { android: /TV|AFT|BRAVIA/i.test(UA) ? 'Android TV' : /Mobile/.test(UA) ? 'Android phone' : 'Android tablet', ios: /iPhone/.test(UA) ? 'iPhone' : 'iPad', mac: 'Mac', win: 'Windows PC', linux: /Tizen|Web0S|SmartTV/i.test(UA) ? 'TV' : 'Linux PC' }[OS];
  return { name: o, sub: b, kind: OS === 'android' && /Mobile/.test(UA) || /iPhone/.test(UA) ? 'phone' : 'pc' };
}

/* ------------------------------------------------------------ AirPlay */
export function airplay(P, u) {
  const v = P.video;
  if (['hw', 'hls', 'copy', 'full'].includes(P.kind) && !v.disableRemotePlayback) { v.webkitShowPlaybackTargetPicker(); return; }
  // the direct engine cannot be sent to a TV by Safari: open the file in a way that can
  P.src.force = /mp4|mov/.test((P.info && P.info.format) || '') ? 'hw' : 'server';
  P.video.disableRemotePlayback = false;
  P.setWay();
  u.toast('Getting ready for AirPlay. Tap AirPlay again in a moment.', 5000);
}

/* ------------------------------------------------------------ Google Cast */
let G = null;
export function google() {
  if (G) return G;
  const chromium = !!window.chrome && !IS_APPLE && OS !== 'ios' && isSecureContext;
  let state = chromium ? 'Tap to look for your TV' : 'Works in Chrome and Edge';
  const F = () => window.cast && window.cast.framework;
  const ses = () => { try { return F().CastContext.getInstance().getCurrentSession(); } catch (e) { return null; } };
  G = {
    ready: false, why: () => state,
    load() {
      if (!chromium) return Promise.reject(new Error(state));
      return (G.p = G.p || new Promise((ok, no) => {
        const t = setTimeout(() => { state = 'No answer from Google Cast'; no(new Error(state)); }, 12000);
        window.__onGCastApiAvailable = (good) => {
          clearTimeout(t);
          if (!good) { state = 'Casting is not available in this browser'; return no(new Error(state)); }
          F().CastContext.getInstance().setOptions({ receiverApplicationId: window.chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID, autoJoinPolicy: window.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED });
          G.ready = true;
          ok();
        };
        const s = document.createElement('script');
        s.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
        s.onerror = () => { clearTimeout(t); state = 'Google Cast could not be loaded'; G.p = null; no(new Error(state)); };
        document.head.append(s);
      }));
    },
    on: () => !!ses(), name: () => { const s = ses(); return s ? s.getCastDevice().friendlyName : 'your TV'; },
    async play(P, pos) {
      const C = window.chrome.cast, s = P.src, i = P.info || {}, v = P.vinfo() || {}, a = P.audioTrack() || {};
      const er = await F().CastContext.getInstance().requestSession();
      if (er) throw new Error('No TV was chosen');
      let url = s.url, type = 'video/mp4', hls = false, start = pos;
      const simple = /mp4|mov/.test(i.format || '') && ['h264', 'hevc'].includes(v.codec) && ['aac', 'mp3', 'ac3', 'eac3', undefined].includes(a.codec) && !s.headers && /^https:/.test(s.url);
      if (!simple) {
        const j = await post('/x/convert/start', { url: s.url, headers: s.headers, start: pos, what: v.codec === 'h264' ? 'copy' : 'full', audio: a.i, height: 1080, tv: true });
        url = new URL(j.url, location.origin).href; type = 'application/x-mpegURL'; hls = true; start = 0;
      }
      const m = new C.media.MediaInfo(url, type);
      m.streamType = C.media.StreamType.BUFFERED;
      if (hls) { m.hlsSegmentFormat = 'fmp4'; m.hlsVideoSegmentFormat = 'fmp4'; }
      m.metadata = new C.media.GenericMediaMetadata();
      m.metadata.title = s.title || s.name || 'Video';
      m.metadata.subtitle = s.sub || '';
      if (s.poster) m.metadata.images = [new C.Image(s.poster)];
      const r = new C.media.LoadRequest(m);
      r.currentTime = start; r.autoplay = true;
      const e2 = await ses().loadMedia(r);
      if (e2) throw new Error('The TV could not open this video');
    },
    remote() { if (!G.r) { G.rp = new (F().RemotePlayer)(); G.r = new (F().RemotePlayerController)(G.rp); } return { p: G.rp, c: G.r }; },
    stop() { const s = ses(); if (s) s.endSession(true); }
  };
  return G;
}
