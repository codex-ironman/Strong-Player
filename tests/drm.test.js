import test from 'node:test';
import assert from 'node:assert/strict';
import {source} from '../public/play/drm.js';

const url = 'https://media.example/a.mpd?sig=a+b&exp=1';
const endpoint = 'https://license.example/path?a=b&c=d';
for (const [scheme, system] of Object.entries({
  Widevine:'com.widevine.alpha', PlayReady:'com.microsoft.playready', ClearKey:'org.w3.clearkey'
})) {
  test(scheme + ' preserves signed URLs', () => {
    const link = url + '|drmScheme=' + scheme + '&drmLicense=' + encodeURIComponent(endpoint);
    assert.deepEqual(source({url:link, id:link}), {url, drm:{system,licenseUrl:endpoint}});
    assert.deepEqual(source({url},scheme,endpoint), source({url:link}));
  });
}
test('ClearKey accepts multiple hex and base64url pairs', () => {
  const a = '00'.repeat(16), b = 'ff'.repeat(16);
  const encoded = Buffer.from(b,'hex').toString('base64url');
  assert.deepEqual(source({url},'clearkey',a+':'+encoded+', '+encoded+':'+a).drm.clearKeys,{[a]:b,[b]:a});
});
test('reject invalid settings and preserve ordinary links', () => {
  assert.throws(()=>source({url},'widevine','http://license.example/'));
  assert.throws(()=>source({url},'clearkey','123:456'));
  assert.throws(()=>source({url:url+'|drmLicense=x'}));
  assert.throws(()=>source({url},'other',endpoint));
  assert.deepEqual(source({url}),{url});
});
