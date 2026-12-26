const systems = new Map([['widevine','com.widevine.alpha'], ['playready','com.microsoft.playready'], ['clearkey','org.w3.clearkey']]);
function hex(s) {
  if (/^[a-f\d]{32}$/i.test(s)) return s.toLowerCase();
  if (/^[\w-]{22}(==)?$/.test(s)) {
    return Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c => c.charCodeAt(0).toString(16).padStart(2,'0')).join('');
  }
  throw Error('Use 16-byte ClearKey IDs and keys in hex or base64url.');
}
export function source(src, scheme = '', license = '') {
  const input = src.url || '';
  const marker = input.search(/\|(?=(?:cookie|user-agent|referer|origin|drmscheme|drmlicense)=)/i);
  let url = input;
  if (marker >= 0 && /(?:\||&)drm(?:scheme|license)=/i.test(input.slice(marker))) {
    url = input.slice(0, marker).replace(/\?$/, '');
    for (const part of input.slice(marker+1).split('&')) {
      const i = part.indexOf('='), name = part.slice(0,i).toLowerCase(), raw = part.slice(i+1);
      if (name === 'drmscheme') scheme = decodeURIComponent(raw);
      else if (name === 'drmlicense') license = /^https:\/\//i.test(raw) ? raw : decodeURIComponent(raw);
      else throw Error('Encode the license URL and remove custom headers for browser DRM.');
    }
    if (!scheme || !license) throw Error('Check DRM scheme and license.');
  }
  if (!scheme && !license) return src;
  const system = systems.get(scheme.toLowerCase());
  if (!system || !license) throw Error('Choose a DRM system and enter its license.');
  if (!/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/i.test(url)) throw Error('Use an HTTPS stream for DRM.');
  const drm = { system };
  if (/^https:\/\//i.test(license)) {
    const endpoint = new URL(license);
    if (endpoint.username || endpoint.password) throw Error('Remove credentials from the license URL.');
    drm.licenseUrl = endpoint.href;
  } else {
    if (system !== 'org.w3.clearkey') throw Error('Enter an HTTPS license URL.');
    drm.clearKeys = {};
    for (const pair of license.trim().split(/[,;\s]+/)) {
      const parts = pair.split(':');
      if (parts.length !== 2) throw Error('Enter ClearKey pairs as KID:KEY.');
      drm.clearKeys[hex(parts[0])] = hex(parts[1]);
    }
  }
  const clean = { ...src, url, drm };
  for (const field of ['id','memId','title','name','sub']) {
    if (/drmlicense(?:=|%3d)/i.test(clean[field] || '')) delete clean[field];
  }
  return clean;
}
