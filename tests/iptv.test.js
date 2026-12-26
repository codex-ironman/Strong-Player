import test from 'node:test';
import assert from 'node:assert/strict';
import {channels} from '../public/play/iptv.js';

const base = 'https://example.org/live/list.m3u';
const parse = text => channels('#EXTM3U\r\n' + text, base);

test('preserves groups, Unicode names and signed relative URLs', () => {
  const [item] = parse('#EXTINF:-1 tvg-name="समाचार" group-title="News" tvg-language="Hindi",News\nfeed.m3u8?a=1&b=2');
  assert.equal(item.title,'समाचार');
  assert.equal(item.group,'News');
  assert.equal(item.language,'Hindi');
  assert.equal(item.url,'https://example.org/live/feed.m3u8?a=1&b=2');
});
for (const system of ['com.widevine.alpha','com.microsoft.playready','org.w3.clearkey']) {
  test(system + ' applies only to the tagged entry', () => {
    const [a,b] = parse(`#EXTINF:-1,First
#KODIPROP:inputstream.adaptive.manifest_type=mpd
#KODIPROP:inputstream.adaptive.license_type=${system}
#KODIPROP:inputstream.adaptive.license_key=/license?sig=abc&expires=123
/live/mpd/42
#EXTINF:-1,Second
stream.m3u8`);
    assert.equal(a.mime,'application/dash+xml');
    assert.deepEqual(a.drm,{system,licenseUrl:'https://example.org/license?sig=abc&expires=123'});
    assert.equal(b.drm,undefined);
    assert.equal(b.mime,undefined);
  });
}
test('distinguishes HLS media and master playlists from channel directories', () => {
  assert.equal(parse('#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nchunk.ts'),null);
  assert.equal(parse('#EXT-X-STREAM-INF:BANDWIDTH=800000\nvariant.m3u8'),null);
});
test('rejects bad playlists and isolates unsupported entries', () => {
  assert.throws(()=>channels('<html>Sign in</html>',base));
  assert.throws(()=>parse(''));
  const items = parse('#EXTINF:-1,Invalid\njavascript:void(0)\n#EXTINF:-1,OK\nhttps://media.example/live.m3u8');
  assert.equal(items[0].invalid,true);
  assert.equal(items[1].url,'https://media.example/live.m3u8');
});
