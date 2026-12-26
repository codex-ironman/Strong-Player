'use strict';
/* pack.js <folder> - saves small copies (.br and .gz) beside every text file, so the server never has to compress */
const fs = require('fs'), path = require('path'), zlib = require('zlib');
let n = 0, before = 0, after = 0;
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) { walk(f); continue; }
    if (!/\.(js|mjs|css|html|json|svg|wasm|ttf|txt)$/.test(e.name)) continue;
    const b = fs.readFileSync(f);
    if (b.length < 1200) continue;
    const big = b.length > 3e6;
    const br = zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: big ? 9 : 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length } });
    if (br.length > b.length * 0.95) continue;
    fs.writeFileSync(f + '.br', br);
    fs.writeFileSync(f + '.gz', zlib.gzipSync(b, { level: 9 }));
    n++; before += b.length; after += br.length;
  }
})(path.resolve(process.argv[2]));
console.log(`packed ${n} files: ${(before / 1e6).toFixed(1)} MB -> ${(after / 1e6).toFixed(1)} MB`);
