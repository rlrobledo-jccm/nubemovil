// Worker de cálculo: OpenCV.js + pipeline. Todo se ejecuta en el dispositivo.
/* global importScripts, cv, Pipeline, SfM */
importScripts('linalg.js', 'geometry.js', 'sfm.js', 'dense.js', 'pipeline.js', '../vendor/opencv.js');
let CV = null;
const ready = (async () => {
  let c = self.cv;
  if (c instanceof Promise) c = await c;
  else if (c && !c.Mat) await new Promise(r => { c.onRuntimeInitialized = r; });
  CV = c; return c;
})();

let liveRef = null; // rasgos de la última foto para el solape en vivo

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

function liveOverlap(cv, f, w, h) {
  const res = { overlap: 0, inliers: 0, matches: 0, shift: 0, corners: null };
  if (!liveRef) return res;
  const m = SfM.matchFeatures(cv, liveRef.f, f, 0.85);
  res.matches = m.length;
  if (m.length < 12) return res;
  const src = [], dst = [];
  for (const [i, j] of m) { src.push(liveRef.f.kps[2*i], liveRef.f.kps[2*i+1]); dst.push(f.kps[2*j], f.kps[2*j+1]); }
  const a = cv.matFromArray(m.length, 1, cv.CV_32FC2, src), b = cv.matFromArray(m.length, 1, cv.CV_32FC2, dst), mask = new cv.Mat();
  const H = cv.findHomography(a, b, cv.RANSAC, 6, mask);
  if (!H.empty()) {
    const Hd = H.data64F, sx = w / liveRef.w, sy = h / liveRef.h;
    const pts = [[0, 0], [liveRef.w, 0], [liveRef.w, liveRef.h], [0, liveRef.h]].map(([x, y]) => { const Z = Hd[6]*x + Hd[7]*y + Hd[8]; return [(Hd[0]*x + Hd[1]*y + Hd[2]) / Z, (Hd[3]*x + Hd[4]*y + Hd[5]) / Z]; });
    let inl = 0; const sh = [];
    for (let k = 0; k < m.length; k++) if (mask.data[k]) { inl++; sh.push(Math.hypot(dst[2*k] - src[2*k], dst[2*k+1] - src[2*k+1])); }
    res.inliers = inl;
    if (inl >= 10 && pts.every(p => isFinite(p[0]) && isFinite(p[1]))) {
      const conv = pts.every((p, i) => { const q = pts[(i+1)%4], r = pts[(i+2)%4]; return (q[0]-p[0])*(r[1]-q[1]) - (q[1]-p[1])*(r[0]-q[0]) > 0; });
      if (conv) { res.overlap = Math.min(1, polyArea(clipRect(pts, w, h)) / (w * h)); res.corners = pts.map(([x, y]) => [x / w, y / h]); }
      sh.sort((x, y) => x - y); res.shift = sh[sh.length >> 1] / w;
    }
    void sx; void sy;
  }
  a.delete(); b.delete(); mask.delete(); H.delete();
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
    if (msg.type === 'init') { self.postMessage({ type: 'ready' }); return; }
    if (msg.type === 'live-ref') {
      liveRef = msg.gray ? { f: SfM.extractFeatures(cv, msg.gray, msg.w, msg.h, 1500), w: msg.w, h: msg.h } : null;
      self.postMessage({ type: 'live-ref-ok', id: msg.id }); return;
    }
    if (msg.type === 'live') {
      const f = SfM.extractFeatures(cv, msg.gray, msg.w, msg.h, 1500);
      const r = liveOverlap(cv, f, msg.w, msg.h);
      self.postMessage({ type: 'live-result', id: msg.id, ...r }); return;
    }
    if (msg.type === 'process') {
      const { blobs, metas, opts } = msg;
      const src = { count: blobs.length, load: (i, maxDim) => decode(blobs[i], maxDim), meta: (i) => metas[i] || {} };
      const res = await Pipeline.run(cv, src, opts, (p) => self.postMessage({ type: 'progress', ...p }));
      const oc = Pipeline.orient(res);
      const pos32 = new Float32Array(oc.pos);
      self.postMessage({ type: 'done', pos: pos32, col: oc.col, posD: oc.pos, cams: res.cams, basis: oc.basis, nReg: res.nReg, scaled: res.scaled,
        scaleInfo: res.scaleInfo ? { scale: res.scaleInfo.scale, n: res.scaleInfo.markers.length, spread: res.scaleInfo.spread } : null,
        upFromSensor: res.upFromSensor, K: res.K }, [pos32.buffer]);
      return;
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: msg.id, message: e && e.message ? e.message : String(e) });
  }
};
self.postMessage({ type: 'loading' });
