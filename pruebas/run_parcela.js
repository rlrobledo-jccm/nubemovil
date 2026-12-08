const fs = require('fs'), path = require('path');
const APP = '/home/user/nubemovil/js/';
for (const f of ['linalg.js', 'geometry.js', 'fivept.js', 'sfm.js', 'dense.js', 'pipeline.js']) { try { require(APP + f); } catch (e) { console.error(f, e.message); } }
let cv = require('/home/user/nubemovil/vendor/opencv.js');
(async () => {
  if (cv instanceof Promise) cv = await cv; else if (!cv.Mat) await new Promise(r => cv.onRuntimeInitialized = r);
  const dir = process.argv[2], gt = JSON.parse(fs.readFileSync(dir + '/gt.json'));
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.rgba')).sort();
  const src = { count: files.length, load: async (i) => ({ rgba: new Uint8ClampedArray(fs.readFileSync(path.join(dir, files[i]))), w: gt.W, h: gt.H }), meta: (i) => ({ gravity: gt.cams[i].gravity }) };
  const opts = JSON.parse(process.env.OPTS || '{}'); const t = Date.now();
  const res = await Pipeline.run(cv, src, { f35: 26, dense: true, loop: true, ...opts }, p => p.msg && !/Mapa de prof/.test(p.msg) && console.log(`[${p.t.toFixed(1)}s] ${p.msg}`));
  fs.writeFileSync(dir + '/res.json', JSON.stringify({ cams: res.cams, pos: Array.from(res.cloud.pos), up: res.up }));
  console.log('total', (Date.now() - t) / 1000, 's', 'f', res.K.f);
})().catch(e => { console.error(e); process.exit(1); });
