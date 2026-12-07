// Geometría de dos vistas y triangulación. Coordenadas "normalizadas": x = K⁻¹·[u,v,1].
(function (G) {
  'use strict';
  const LA = G.LA;
  const Geo = {};

  // Generador pseudoaleatorio reproducible
  Geo.rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  function essentialFrom8(pts1, pts2, idx) {
    const rows = [];
    for (const i of idx) {
      const [x1, y1] = pts1[i], [x2, y2] = pts2[i];
      rows.push([x2*x1, x2*y1, x2, y2*x1, y2*y1, y2, x1, y1, 1]);
    }
    const e = LA.nullVec(rows, 9);
    const { U, V } = LA.svd3(e);
    // forzar valores singulares (1,1,0)
    const S = Float64Array.from([1,0,0,0,1,0,0,0,0]);
    return LA.mul3(LA.mul3(U, S), LA.t3(V));
  }

  // Distancia de Sampson (al cuadrado) en coordenadas normalizadas
  Geo.sampson = (E, p1, p2) => {
    const x1 = [p1[0], p1[1], 1], x2 = [p2[0], p2[1], 1];
    const Ex1 = LA.mv3(E, x1), Etx2 = LA.mtv3(E, x2);
    const num = LA.dot(x2, Ex1);
    const den = Ex1[0]*Ex1[0] + Ex1[1]*Ex1[1] + Etx2[0]*Etx2[0] + Etx2[1]*Etx2[1];
    return den > 0 ? num * num / den : Infinity;
  };

  // RANSAC para matriz esencial. thr: umbral en unidades normalizadas (px / f).
  Geo.findEssential = (pts1, pts2, thr, iters = 600, seed = 7) => {
    const n = pts1.length; if (n < 8) return null;
    const rnd = Geo.rng(seed), thr2 = thr * thr;
    let best = null, bestCount = 0, bestInl = null;
    let maxIt = iters;
    for (let it = 0; it < maxIt; it++) {
      const s = new Set(); while (s.size < 8) s.add(Math.floor(rnd() * n));
      const E = essentialFrom8(pts1, pts2, [...s]);
      let cnt = 0; const inl = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (Geo.sampson(E, pts1[i], pts2[i]) < thr2) { inl[i] = 1; cnt++; }
      if (cnt > bestCount) {
        bestCount = cnt; best = E; bestInl = inl;
        const w = cnt / n, need = Math.log(0.001) / Math.log(1 - Math.pow(w, 8) + 1e-12);
        maxIt = Math.min(iters, Math.max(50, Math.ceil(need)));
      }
    }
    if (!best) return null;
    // reajuste con todos los inliers (2 rondas)
    for (let r = 0; r < 2; r++) {
      const idx = []; for (let i = 0; i < n; i++) if (bestInl[i]) idx.push(i);
      if (idx.length < 8) break;
      const E = essentialFrom8(pts1, pts2, idx);
      const inl = new Uint8Array(n); let cnt = 0;
      for (let i = 0; i < n; i++) if (Geo.sampson(E, pts1[i], pts2[i]) < thr2) { inl[i] = 1; cnt++; }
      if (cnt >= bestCount * 0.95) { best = E; bestInl = inl; bestCount = cnt; }
    }
    return { E: best, inliers: bestInl, count: bestCount };
  };

  // Triangulación lineal (DLT) multivista. obs: [{R,t,x:[xn,yn]}]
  Geo.triangulate = (obs) => {
    const rows = [];
    for (const { R, t, x } of obs) {
      const P = [R[0],R[1],R[2],t[0], R[3],R[4],R[5],t[1], R[6],R[7],R[8],t[2]];
      rows.push([x[0]*P[8]-P[0], x[0]*P[9]-P[1], x[0]*P[10]-P[2], x[0]*P[11]-P[3]]);
      rows.push([x[1]*P[8]-P[4], x[1]*P[9]-P[5], x[1]*P[10]-P[6], x[1]*P[11]-P[7]]);
    }
    const X = LA.nullVec(rows, 4);
    if (Math.abs(X[3]) < 1e-12) return null;
    return [X[0]/X[3], X[1]/X[3], X[2]/X[3]];
  };

  Geo.toCam = (R, t, X) => LA.add(LA.mv3(R, X), t);
  Geo.center = (R, t) => LA.scale(LA.mtv3(R, t), -1);

  // Descomponer E y elegir (R,t) por quiralidad. Devuelve {R,t,good}
  Geo.recoverPose = (E, pts1, pts2, inliers) => {
    const { U: U0, V: V0 } = LA.svd3(E);
    let U = U0, V = V0;
    if (LA.det3(U) < 0) U = U.map((v, i) => (i % 3 === 2 ? -v : v));
    if (LA.det3(V) < 0) V = V.map((v, i) => (i % 3 === 2 ? -v : v));
    const W = Float64Array.from([0,-1,0, 1,0,0, 0,0,1]);
    const R1 = LA.mul3(LA.mul3(U, W), LA.t3(V)), R2 = LA.mul3(LA.mul3(U, LA.t3(W)), LA.t3(V));
    const u3 = [U[2], U[5], U[8]];
    const cands = [[R1, u3], [R1, LA.scale(u3, -1)], [R2, u3], [R2, LA.scale(u3, -1)]];
    const I = LA.eye3(), z = [0,0,0];
    let best = null;
    for (const [R, t] of cands) {
      let good = 0;
      for (let i = 0; i < pts1.length; i++) {
        if (inliers && !inliers[i]) continue;
        const X = Geo.triangulate([{ R: I, t: z, x: pts1[i] }, { R, t, x: pts2[i] }]);
        if (!X) continue;
        if (X[2] > 0 && Geo.toCam(R, t, X)[2] > 0) good++;
      }
      if (!best || good > best.good) best = { R, t, good };
    }
    return best;
  };

  // Ángulo de triangulación (rad) entre rayos desde los centros
  Geo.triAngle = (C1, C2, X) => {
    const a = LA.normalize(LA.sub(X, C1)), b = LA.normalize(LA.sub(X, C2));
    return Math.acos(Math.min(1, Math.max(-1, LA.dot(a, b))));
  };

  G.Geo = Geo;
})(typeof self !== 'undefined' ? self : globalThis);
