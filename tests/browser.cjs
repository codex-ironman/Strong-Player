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
    await page.setInputFiles('input[type=file][multiple]', path.join(__dirname,'fixture/plain.mp4'));
    await playing('hw+');
    assert.deepEqual(api,[]);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
