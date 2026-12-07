const fs = require('fs'), path = require('path');
const APP = '/home/user/app/js/';
for (const f of ['linalg.js', 'geometry.js', 'sfm.js', 'dense.js', 'pipeline.js']) require(APP + f);
let cv = require('/home/user/app/vendor/opencv.js');
(async () => {
  if (cv instanceof Promise) cv = await cv; else if (!cv.Mat) await new Promise(r => cv.onRuntimeInitialized = r);
  const dir = process.argv[2], gt = JSON.parse(fs.readFileSync(dir + '/gt.json'));
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.rgba')).sort();
  const src = { count: files.length, load: async (i) => ({ rgba: new Uint8ClampedArray(fs.readFileSync(path.join(dir, files[i]))), w: gt.W, h: gt.H }),
    meta: (i) => (gt.cams[i].gravity ? { gravity: gt.cams[i].gravity } : {}) };
  const opts = JSON.parse(process.env.OPTS || '{}');
  const t = Date.now();
  const res = await Pipeline.run(cv, src, { f35: +(process.argv[3] || 26), markerSize: gt.marker_side, dense: process.argv[4] !== 'nodense', ...opts }, p => p.msg && console.log(`[${p.t.toFixed(1)}s] ${p.msg}`));
  fs.writeFileSync('/home/user/test/out_res.json', JSON.stringify({up: res.up, scaled: res.scaled}));
  // comparar centros de cámara con la verdad (similitud)
  const est = [], tru = [];
  res.cams.forEach((c, i) => { if (c) { est.push(c.C); tru.push(gt.cams[i].C); } });
  const d = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);
  // distancias relativas entre cámaras (tras escala por marcador)
  let errs = [];
  for (let a = 0; a < est.length; a++) for (let b = a + 1; b < est.length; b++) errs.push(d(est[a], est[b]) / d(tru[a], tru[b]));
  console.log('ratio distancias cámaras est/real (debería ser ~1 si la escala es correcta):', errs.map(x => x.toFixed(3)).join(' '));
  console.log('focal estimada (px a res. de trabajo):', res.K.f.toFixed(1), 'real:', (gt.f * res.K.w / gt.W).toFixed(1));
  fs.writeFileSync('/home/user/test/out.ply', Buffer.from(Pipeline.toPLY(res.cloud)));
  fs.writeFileSync('/home/user/test/out_cams.json', JSON.stringify(res.cams));
  console.log('total', (Date.now() - t) / 1000, 's');
})().catch(e => { console.error(e); process.exit(1); });
