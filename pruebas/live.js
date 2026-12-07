const fs = require('fs'); const path = require('path');
global.self = global; const posted = [];
global.importScripts = (...f) => f.forEach(x => require(path.resolve('/home/user/repo/js', x)));
global.postMessage = (m) => posted.push(m); global.self.postMessage = global.postMessage;
global.cv = require('/home/user/repo/vendor/opencv.js');
require('/home/user/repo/js/worker.js');
const G = JSON.parse(fs.readFileSync(process.argv[2] + "/gt.json")); const W = G.W, H = G.H;
function gray(i, max = 480) { const buf = fs.readFileSync(`${process.argv[2]}/foto_${String(i).padStart(2,"0")}.rgba`); const r = Pipeline.resizeRGBA(new Uint8ClampedArray(buf), W, H, max); return { gray: Pipeline.gray(r.rgba, r.w * r.h), w: r.w, h: r.h }; }
(async () => {
  const send = (m) => new Promise(res => { const n = posted.length; self.onmessage({ data: m }); const iv = setInterval(() => { const x = posted.slice(n).find(p => p.id === m.id); if (x) { clearInterval(iv); res(x); } }, 20); });
  await new Promise(r => { self.onmessage({ data: { type: 'init' } }); const iv = setInterval(() => { if (posted.some(p => p.type === 'ready')) { clearInterval(iv); r(); } }, 50); });
  await send({ type: 'live-ref', id: 'r', ...gray(0) });
  for (const k of JSON.parse(process.argv[3] || '[0,1,2,3,5,7]')) { const r = await send({ type: 'live', id: 'l' + k, ...gray(k) }); console.log(`foto1 → foto${k + 1}: zona común ${(r.overlap * 100).toFixed(0)}%, inliers ${r.inliers}, ángulo ${(r.parallax||0).toFixed(1)}°`); }
  process.exit(0);
})();
