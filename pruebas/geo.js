const fs = require('fs'), path = require('path');
for (const f of ['linalg.js','geometry.js','sfm.js','dense.js','pipeline.js']) require('/home/user/repo/js/' + f);
let cv = require('/home/user/repo/vendor/opencv.js');
(async () => {
  if (cv instanceof Promise) cv = await cv; else if (!cv.Mat) await new Promise(r => cv.onRuntimeInitialized = r);
  const dir = process.argv[2], gt = JSON.parse(fs.readFileSync(dir + '/gt.json')), noise = +(process.argv[3] || 3), useMarker = process.argv[4] !== 'nomarker';
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.rgba')).sort();
  const src = { count: files.length, load: async (i) => ({ rgba: new Uint8ClampedArray(fs.readFileSync(path.join(dir, files[i]))), w: gt.W, h: gt.H }), meta: (i) => ({ gravity: gt.cams[i].gravity }) };
  const res = await Pipeline.run(cv, src, { markerSize: useMarker ? gt.marker_side : null, dense: false }, () => {});
  const oc = Pipeline.orient(res);
  // GPS sintético: mundo GT (x este, -z norte... usamos rumbo arbitrario de 30°) + ruido
  const lat0 = 39.86, lon0 = -4.02, rot = 30 * Math.PI / 180, u0 = Pipeline.toUTM(lat0, lon0);
  let seed = 1; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const truth = gt.cams.map(c => { const x = c.C[0], y = -c.C[2]; return [u0.E + Math.cos(rot) * x - Math.sin(rot) * y, u0.N + Math.sin(rot) * x + Math.cos(rot) * y, 600 - c.C[1]]; });
  // inversa aproximada UTM->geo por Newton numérico
  const inv = (E, N) => { let la = lat0, lo = lon0; for (let k = 0; k < 6; k++) { const u = Pipeline.toUTM(la, lo, u0.zone), d = 1e-5, ua = Pipeline.toUTM(la + d, lo, u0.zone), ub = Pipeline.toUTM(la, lo + d, u0.zone);
    const J = [(ua.E - u.E) / d, (ub.E - u.E) / d, (ua.N - u.N) / d, (ub.N - u.N) / d], dE = E - u.E, dN = N - u.N, det = J[0]*J[3] - J[1]*J[2];
    la += (J[3]*dE - J[1]*dN) / det; lo += (-J[2]*dE + J[0]*dN) / det; } return [la, lo]; };
  const gps = truth.map(t => { const [la, lo] = inv(t[0] + gauss() * noise, t[1] + gauss() * noise); return { lat: la, lon: lo, alt: t[2] + gauss() * noise * 2, acc: noise }; });
  const R = { cams: res.cams, basis: oc.basis, scaled: res.scaled };
  const g = Pipeline.georef(R, gps);
  const camLocal = res.cams.map(c => { const d = c.C.map((v, k) => v - oc.basis.o[k]); return [0, 1, 2].map(a => d[0]*oc.basis[['x','y','z'][a]][0] + d[1]*oc.basis[['x','y','z'][a]][1] + d[2]*oc.basis[['x','y','z'][a]][2]); });
  const geo = Pipeline.applyGeoref(Float64Array.from(camLocal.flat()), g);
  let e = 0, ez = 0; for (let i = 0; i < truth.length; i++) { e += Math.hypot(geo[3*i] - truth[i][0], geo[3*i+1] - truth[i][1]); ez += Math.abs(geo[3*i+2] - truth[i][2]); }
  console.log(`marcador=${useMarker} ruido GPS=${noise} m · EPSG ${g.epsg} · error horizontal medio cámaras ${(e / truth.length).toFixed(2)} m, vertical ${(ez / truth.length).toFixed(2)} m · rumbo ${(g.theta * 180 / Math.PI).toFixed(1)}° · escala ${g.s.toFixed(3)} (±${g.scaleErr ? (g.scaleErr * 100).toFixed(0) + '%' : '-'}) · estimado ±${g.posErr.toFixed(2)} m, rumbo ±${g.yawErrDeg.toFixed(1)}°`);
  const pts = Pipeline.applyGeoref(oc.pos, g);
  fs.writeFileSync('/tmp/geo.las', Buffer.from(Pipeline.toLAS({ pos: pts, col: oc.col }, { epsg: g.epsg })));
})();
