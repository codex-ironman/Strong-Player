const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const base = 'https://localhost';
const key = '112233445566778899aabbccddeeff00:00112233445566778899aabbccddeeff';
const manifest = base + '/fixture/test.mpd';

(async () => {
  const browser = await chromium.launch({args:['--autoplay-policy=no-user-gesture-required']});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(15000);
    const errors = [], api = [];
    let issued = false;
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== base) return route.abort();
      const name = url.pathname;
      if (name === '/fixture/list.m3u') {
        return route.fulfill({contentType:'audio/x-mpegurl',body:`#EXTM3U
#EXTINF:-1 group-title="News",Test News
news.m3u8
#EXTINF:-1 group-title="Movies",Protected sample
#KODIPROP:inputstream.adaptive.manifest_type=mpd
#KODIPROP:inputstream.adaptive.license_type=org.w3.clearkey
#KODIPROP:inputstream.adaptive.license_key=${key}
test.mpd`});
      }
      if (name === '/license') {
        issued = true;
        const [kid,k] = key.split(':').map(x => Buffer.from(x,'hex').toString('base64url'));
        return route.fulfill({json:{keys:[{kid,k,kty:'oct'}],type:'temporary'}});
      }
      if (name.startsWith('/x/')) api.push(name);
      const root = name.startsWith('/fixture/') ? __dirname : path.join(__dirname,'../public');
      const file = path.join(root, name, name.endsWith('/') ? 'index.html' : '');
      return fs.existsSync(file) ? route.fulfill({path:file}) : route.fulfill({status:404});
    });
    async function playing(kind) {
      await page.waitForFunction(expected => {
        const p = strong.player;
        return p.phase === 'ready' && p.kind === expected && p.video.currentTime > 0.3 &&
          p.video.videoWidth === 320 && p.video.getVideoPlaybackQuality().totalVideoFrames > 1;
      }, kind);
      console.log('Decoded frames using', kind);
    }
    await page.goto(base + '/');
    await page.fill('.lk input',base+'/fixture/list.m3u');
    await page.click('.lk button');
    await page.waitForSelector('.tv .item');
    assert.equal(await page.locator('.tv .item').count(),2);
    await page.selectOption('.tv select','News');
    await page.click('.tv .item');
    await playing('hls');
    await page.evaluate(()=>strong.hud.emit('back'));
    await page.selectOption('.tv select','');
    await page.fill('.tv input','Protected');
    await page.click('.tv .item');
    await playing('drm');
    await page.evaluate(()=>strong.hud.emit('back'));
    assert.equal(await page.evaluate(()=>localStorage.getItem('strong.recent.v1')),null);
    await page.click('.tv .btn');
    await page.click('.drm summary');
    await page.selectOption('[aria-label="DRM system"]','clearkey');
    await page.fill('[aria-label="DRM license"]',key);
    await page.fill('.lk input',manifest);
    await page.click('.lk button');
    await playing('drm');
    for (const license of [key, base + '/license']) {
      await page.evaluate(u => strong.open(u), manifest + '|drmScheme=clearkey&drmLicense=' + encodeURIComponent(license));
      await playing('drm');
    }
    assert(issued);
    assert.equal(await page.evaluate(k => JSON.stringify(localStorage).includes(k),key.split(':')[1]),false);
    await page.evaluate(u => strong.open({url:u,force:'hw',id:'plain',title:'plain'}),base+'/fixture/plain.mp4');
    await playing('hw');
    const gestureCheck = await page.evaluate(() => {
      const {hud, player, prefs} = strong;
      const surface = hud.touch;
      const snapshot = () => [player.video.style.filter, player.video.volume, player.video.muted,
        prefs.get('boost'), prefs.get('brightness'), !!document.querySelector('#dim')];
      const swipe = (x, direction) => {
        for (const [name,dy] of [['pointerdown',0], ['pointermove',24], ['pointermove',125], ['pointerup',125]]) {
          surface.dispatchEvent(new PointerEvent(name,{pointerId:9,pointerType:'touch',
            clientX:x, clientY:400 + direction*dy, bubbles:true}));
        }
      };
      const wheel = (x,dy) => surface.dispatchEvent(new WheelEvent('wheel',{
        clientX:x,clientY:400,deltaY:dy,cancelable:true,bubbles:true}));
      const before = snapshot();
      swipe(85,1);
      swipe(305,1);
      wheel(85,-120);
      wheel(305,120);
      const web = snapshot();
      const calls = [];
      strong.systemControls = { adjust(k,d) { calls.push([k,Math.sign(d)]); return true; } };
      swipe(85,-1);
      swipe(305,1);
      wheel(85,120);
      wheel(305,-120);
      delete strong.systemControls;
      return {before,web,after:snapshot(),calls};
    });
    assert.equal(gestureCheck.before.at(-1),false);
    assert.deepEqual(gestureCheck.web,gestureCheck.before);
    assert.deepEqual(gestureCheck.after,gestureCheck.before);
    assert.deepEqual(gestureCheck.calls,[
      ['brightness',1],['brightness',1],['volume',-1],['volume',-1],
      ['brightness',-1],['volume',1]
    ]);
    console.log('Swipe and wheel checks passed with and without a mock system host');
    await page.setInputFiles('input[type=file][multiple]', path.join(__dirname,'fixture/plain.mp4'));
    await playing('hw+');
    // Start with the legacy saved state that left touch devices silent.
    await page.evaluate(() => localStorage.setItem('strong.player.v1', JSON.stringify({volume:0,muted:true})));
    await page.reload();
    await page.waitForFunction(() => window.strong?.open !== undefined);
    await page.evaluate(u => strong.open({url:u, force:'hw', id:'tone', title:'Audio check'}),base+'/fixture/audio-check.mp4');
    await playing('hw');
    await page.click('#sound-on');
    assert.deepEqual(await page.evaluate(() => [strong.player.video.muted,strong.player.video.volume]),[false,0.5]);
    await page.evaluate(async () => {
      const context = new AudioContext();
      const meter = context.createAnalyser();
      context.createMediaElementSource(strong.player.video).connect(meter);
      await context.resume();
      window.hasTone = () => {
        const samples = new Float32Array(meter.fftSize);
        meter.getFloatTimeDomainData(samples);
        return samples.some(x=>Math.abs(x)>0.001);
      };
    });
    await page.waitForFunction(() => window.hasTone(),null,{timeout:3500});
    await page.evaluate(() => { strong.player.setVolume(0.32); strong.player.setVolume(0); });
    await page.keyboard.press('m');
    assert.deepEqual(await page.evaluate(() => [strong.player.video.muted,strong.player.video.volume]),[false,0.32]);
    await page.keyboard.press('m');
    await page.click('#sound-on');
    assert.equal(await page.evaluate(()=>strong.player.video.volume),0.32);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('strong.player.v1')).volume === 0.32);
    console.log('Unmute restored decoded audio and saved the previous nonzero volume');
    assert.deepEqual(api,[]);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
