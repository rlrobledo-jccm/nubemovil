// Parcela sintética con posiciones de ARCore simuladas (±2 cm, algún salto de seguimiento): comprueba la escala y el
// marco de ARCore y exporta el LAS para inventario (suelo limpio). Uso: node run_parcela_ar.js p5  → p5/ltm.las
const fs = require('fs'), path = require('path');
const APP = path.join(__dirname, '../js/');
for (const f of ['linalg.js', 'geometry.js', 'fivept.js', 'sfm.js', 'dense.js', 'pipeline.js']) require(APP + f);
let cv = require(path.join(__dirname, '../vendor/opencv.js'));
let seed = 1; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
(async () => {
  if (cv instanceof Promise) cv = await cv; else if (!cv.Mat) await new Promise(r => cv.onRuntimeInitialized = r);
  const dir = process.argv[2], gt = JSON.parse(fs.readFileSync(dir + '/gt.json'));
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.rgba')).sort();
  // escena: Y abajo, centro de la parcela en el origen a la altura de las cámaras. ARCore: Y arriba → (x, -y, -z)
  const ar = gt.cams.map((c, i) => { const p = [c.C[0] + 0.02 * gauss(), -c.C[1] + 0.02 * gauss(), -c.C[2] + 0.02 * gauss()];
    if (i % 17 === 5) p[0] += 0.6; return { pos: p, centro: true, track: 'TRACKING' }; });
  const src = { count: files.length, load: async (i) => ({ rgba: new Uint8ClampedArray(fs.readFileSync(path.join(dir, files[i]))), w: gt.W, h: gt.H }),
    meta: (i) => ({ gravity: gt.cams[i].gravity, ar: ar[i] }) };
  const opts = JSON.parse(process.env.OPTS || '{}');
  const res = await Pipeline.run(cv, src, { f35: 26, dense: true, loop: true, ...opts }, p => p.msg && !/Mapa de prof/.test(p.msg) && console.log(`[${p.t.toFixed(1)}s] ${p.msg}`));
  const oc = Pipeline.orient(res), g = Pipeline.groundClean(oc);
  console.log('escala', res.scaleInfo, 'suelo: ajustados', g.snapped, 'quitados', g.removed, 'sigma', g.sigma.toFixed(3));
  fs.writeFileSync(dir + '/ltm.las', Buffer.from(Pipeline.toLAS({ pos: g.pos, col: g.col })));
  fs.writeFileSync(dir + '/bruta.las', Buffer.from(Pipeline.toLAS(oc)));
  // verdad en el marco de salida: troncos (x, z) de la escena; suelo a -gt.ground
  fs.writeFileSync(dir + '/gt_salida.json', JSON.stringify({ trees: gt.trees.map(t => [t[0], t[1], t[2]]), ground_z: -gt.ground }));
})().catch(e => { console.error(e); process.exit(1); });
