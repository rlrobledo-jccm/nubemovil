// Worker de cálculo: OpenCV.js + pipeline. Todo se ejecuta en el dispositivo.
/* global importScripts, cv, Pipeline, SfM */
importScripts('linalg.js', 'geometry.js', 'fivept.js', 'sfm.js', 'dense.js', 'pipeline.js', '../vendor/opencv.js');
let CV = null;
const ready = (async () => {
  let c = self.cv;
  if (c instanceof Promise) c = await c;
  else if (c && !c.Mat) await new Promise(r => { c.onRuntimeInitialized = r; });
  CV = c; return c;
})();

let liveRef = null; const LIVE_CLIP = +((typeof process !== "undefined" && process.env && process.env.LIVE_CLIP) || 1.5); // rasgos de la última foto para el solape en vivo

function polyArea(p) { let a = 0; for (let i = 0; i < p.length; i++) { const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length]; a += x1 * y2 - x2 * y1; } return Math.abs(a) / 2; }
function clipRect(poly, w, h) { // Sutherland–Hodgman contra [0,w]×[0,h]
  const edges = [[p => p[0] >= 0, (a, b) => { const t = (0 - a[0]) / (b[0] - a[0]); return [0, a[1] + t * (b[1] - a[1])]; }],
    [p => p[0] <= w, (a, b) => { const t = (w - a[0]) / (b[0] - a[0]); return [w, a[1] + t * (b[1] - a[1])]; }],
    [p => p[1] >= 0, (a, b) => { const t = (0 - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), 0]; }],
    [p => p[1] <= h, (a, b) => { const t = (h - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), h]; }]];
  let out = poly;
  for (const [inside, inter] of edges) {
    const inp = out; out = [];
    for (let i = 0; i < inp.length; i++) {
      const a = inp[i], b = inp[(i + 1) % inp.length];
      if (inside(b)) { if (!inside(a)) out.push(inter(a, b)); out.push(b); } else if (inside(a)) out.push(inter(a, b));
    }
    if (!out.length) break;
  }
  return out;
}

function hull(pts) { // envolvente convexa (cadena monótona)
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]); if (p.length < 3) return p;
  const cr = (o, a, b) => (a[0]-o[0])*(b[1]-o[1]) - (a[1]-o[1])*(b[0]-o[0]); const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length-2], lo[lo.length-1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length-2], up[up.length-1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
// Solape en vivo: emparejamientos verificados con geometría epipolar (válido para cualquier movimiento, también alrededor de un objeto)
function liveOverlap(cv, f, w, h) {
  const res = { overlap: 0, inliers: 0, matches: 0, parallax: 0, shift: 0, corners: null };
  if (!liveRef) return res;
  const m = SfM.matchFeatures(cv, liveRef.f, f, 0.85);
  res.matches = m.length;
  if (m.length < 15) return res;
  const fpx = 0.75 * Math.max(w, h), K = { f: fpx, cx: w / 2, cy: h / 2 };
  SfM.ransacIt = 500; const v = SfM.verifyPair(liveRef.f, f, m, K, 3.0); SfM.ransacIt = 0;
  if (!v) return res;
  res.inliers = v.matches.length;
  const nrm = (ff, k) => [(ff.kps[2*k] * (ff === f ? 1 : w / liveRef.w) - K.cx) / K.f, (ff.kps[2*k+1] * (ff === f ? 1 : h / liveRef.h) - K.cy) / K.f];
  res.parallax = SfM.rotationParallax(v.matches.map(([i]) => nrm(liveRef.f, i)), v.matches.map(([, j]) => nrm(f, j))) * 180 / Math.PI;
  // cobertura: celdas de una rejilla 6×8 con puntos comunes, respecto a las celdas con rasgos
  const GX = w > h ? 8 : 6, GY = w > h ? 6 : 8, has = new Uint8Array(GX * GY), com = new Uint8Array(GX * GY);
  const cell = (x, y) => Math.min(GY - 1, Math.floor(y / h * GY)) * GX + Math.min(GX - 1, Math.floor(x / w * GX));
  for (let k = 0; k < f.n; k++) has[cell(f.kps[2*k], f.kps[2*k+1])] = 1;
  const pts = [], sh = [];
  for (const [i, j] of v.matches) { const x = f.kps[2*j], y = f.kps[2*j+1]; com[cell(x, y)] = 1; pts.push([x / w, y / h]);
    sh.push(Math.hypot(x - liveRef.f.kps[2*i] * w / liveRef.w, y - liveRef.f.kps[2*i+1] * h / liveRef.h)); }
  let nh = 0, nc = 0; for (let c = 0; c < GX * GY; c++) { nh += has[c]; nc += com[c]; }
  res.overlap = nh ? nc / nh : 0;
  sh.sort((a, b) => a - b); res.shift = sh[sh.length >> 1] / w;
  res.corners = hull(pts);
  return res;
}

async function decode(blob, maxDim) {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const s = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const c = new OffscreenCanvas(w, h), ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h); bmp.close();
  return { rgba: ctx.getImageData(0, 0, w, h).data, w, h };
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  try {
    const cv = await ready;
    if (msg.type === 'init') { self.postMessage({ type: 'ready', version: Pipeline.VERSION, parts: [Geo.VERSION, SfM.VERSION, Geo.V5] }); return; }
    if (msg.type === 'live-ref') {
      liveRef = msg.gray ? { f: SfM.extractFeatures(cv, Pipeline.enhance(cv, msg.gray, msg.w, msg.h, LIVE_CLIP, 4), msg.w, msg.h, 1500), w: msg.w, h: msg.h } : null;
      self.postMessage({ type: 'live-ref-ok', id: msg.id }); return;
    }
    if (msg.type === 'live') {
      const f = SfM.extractFeatures(cv, Pipeline.enhance(cv, msg.gray, msg.w, msg.h, LIVE_CLIP, 4), msg.w, msg.h, 1500);
      const r = liveOverlap(cv, f, msg.w, msg.h);
      self.postMessage({ type: 'live-result', id: msg.id, ...r }); return;
    }
    if (msg.type === 'marker') { // modo parcela: marcador ArUco en el jalón central
      self.postMessage({ type: 'marker-result', id: msg.id, markers: Pipeline.detectMarkers(cv, msg.gray, msg.w, msg.h) }); return;
    }
    if (msg.type === 'process') {
      const { blobs, metas, opts } = msg;
      const src = { count: blobs.length, load: (i, maxDim) => decode(blobs[i], maxDim), meta: (i) => metas[i] || {} };
      const res = await Pipeline.run(cv, src, opts, (p) => self.postMessage({ type: 'progress', ...p }));
      const oc = Pipeline.orient(res);
      const pos32 = new Float32Array(oc.pos);
      self.postMessage({ type: 'done', pos: pos32, col: oc.col, posD: oc.pos, cams: res.cams, basis: oc.basis, nReg: res.nReg, scaled: res.scaled,
        scaleInfo: res.scaleInfo ? { scale: res.scaleInfo.scale, n: res.scaleInfo.n || res.scaleInfo.markers.length, spread: res.scaleInfo.spread, source: res.scaleInfo.source || 'marcador', rms: res.scaleInfo.rms } : null, arFrame: !!res.arFrame,
        upFromSensor: res.upFromSensor, K: res.K }, [pos32.buffer]);
      return;
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: msg.id, message: e && e.message ? e.message : String(e) });
  }
};
self.postMessage({ type: 'loading' });
