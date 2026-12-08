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

  // Refinamiento no lineal de E = [t]x R minimizando Sampson (Gauss-Newton robusto, 5 gdl).
  // El 8 puntos lineal es muy sensible al ruido con poca base o puntos lejanos; esto recupera los inliers.
  Geo.refineE = (E0, pts1, pts2, idx, thr, iters = 8) => {
    const { U: U0, V: V0 } = LA.svd3(E0);
    let U = U0, V = V0;
    if (LA.det3(U) < 0) U = U.map((v, i) => (i % 3 === 2 ? -v : v));
    if (LA.det3(V) < 0) V = V.map((v, i) => (i % 3 === 2 ? -v : v));
    const W = Float64Array.from([0,-1,0, 1,0,0, 0,0,1]);
    let R = LA.mul3(LA.mul3(U, W), LA.t3(V)), t = [U[2], U[5], U[8]];
    const mk = (R, t) => LA.mul3(LA.skew(t), R);
    const c2 = (thr * 3) ** 2;
    const cost = (E) => { let c = 0; for (const i of idx) { const d = Geo.sampson(E, pts1[i], pts2[i]); c += Math.log1p(d / c2); } return c; };
    const resid = (E) => idx.map(i => { const p1 = pts1[i], p2 = pts2[i], x1 = [p1[0], p1[1], 1], x2 = [p2[0], p2[1], 1];
      const a = LA.mv3(E, x1), b = LA.mtv3(E, x2), den = Math.sqrt(a[0]*a[0] + a[1]*a[1] + b[0]*b[0] + b[1]*b[1]) || 1e-12;
      return LA.dot(x2, a) / den; });
    let E = mk(R, t), cur = cost(E), lam = 1e-3;
    for (let it = 0; it < iters; it++) {
      const b1 = LA.normalize(LA.cross(t, Math.abs(t[0]) < 0.9 ? [1,0,0] : [0,1,0])), b2 = LA.cross(t, b1);
      const apply = (x) => { const R2 = LA.mul3(LA.expSO3([x[0], x[1], x[2]]), R);
        const t2 = LA.normalize(LA.add(t, LA.add(LA.scale(b1, x[3]), LA.scale(b2, x[4])))); return [R2, t2]; };
      const r0 = resid(E), m = r0.length;
      const w = r0.map(r => 1 / (1 + r * r / c2)); // pesos de Cauchy
      const J = []; const h = 1e-6;
      for (let k = 0; k < 5; k++) { const x = [0,0,0,0,0]; x[k] = h; const [R2, t2] = apply(x); const rk = resid(mk(R2, t2)); J.push(rk.map((v, i) => (v - r0[i]) / h)); }
      const A = new Float64Array(25), g = new Float64Array(5);
      for (let i = 0; i < m; i++) for (let a = 0; a < 5; a++) { g[a] += w[i] * J[a][i] * r0[i]; for (let b = 0; b < 5; b++) A[a*5+b] += w[i] * J[a][i] * J[b][i]; }
      let ok = false;
      for (let tries = 0; tries < 5 && !ok; tries++) {
        const A2 = Float64Array.from(A); for (let a = 0; a < 5; a++) A2[a*6] *= (1 + lam);
        const dx = LA.cholSolve(A2, Array.from(g, v => -v), 5); if (!dx) { lam *= 10; continue; }
        const [R2, t2] = apply(dx), E2 = mk(R2, t2), c = cost(E2);
        if (c < cur) { R = R2; t = t2; E = E2; cur = c; lam = Math.max(1e-6, lam / 10); ok = true; } else lam *= 10;
      }
      if (!ok) break;
    }
    return E;
  };

  // RANSAC para matriz esencial. thr: umbral en unidades normalizadas (px / f).
  // RANSAC para matriz esencial. thr: umbral en unidades normalizadas (px / f).
  // order (opcional): índices ordenados por calidad del emparejamiento (muestreo progresivo tipo PROSAC).
  // Optimización local (LO-RANSAC) cada vez que mejora: reajuste con inliers a umbral amplio y luego estricto.
  Geo.findEssential = (pts1, pts2, thr, iters = 600, seed = 7, order = null, minHope = 0) => {
    const n = pts1.length; if (n < 8) return null;
    const rnd = Geo.rng(seed), thr2 = thr * thr;
    const score = (E, t2) => { let cnt = 0; const inl = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (Geo.sampson(E, pts1[i], pts2[i]) < t2) { inl[i] = 1; cnt++; }
      return { cnt, inl }; };
    // puntuación con salida temprana si ya no puede superar al mejor
    const quick = (E) => { let cnt = 0; const inl = new Uint8Array(n);
      for (let i = 0; i < n; i++) { if (Geo.sampson(E, pts1[i], pts2[i]) < thr2) { inl[i] = 1; cnt++; } else if (cnt + (n - i - 1) <= bestCount) return null; }
      return { cnt, inl }; };
    const idxOf = (inl) => { const r = []; for (let i = 0; i < n; i++) if (inl[i]) r.push(i); return r; };
    const local = (E0, inl0, cnt0) => {
      let E = E0, inl = inl0, cnt = cnt0;
      for (const t2 of [thr2 * 4, thr2 * 2, thr2, thr2]) {
        const s = score(E, t2), idx = idxOf(s.inl); if (idx.length < 8) break;
        const E2 = essentialFrom8(pts1, pts2, idx), s2 = score(E2, thr2);
        if (s2.cnt >= cnt) { E = E2; inl = s2.inl; cnt = s2.cnt; }
      }
      let Ec = E;
      for (const k of [8, 4, 2]) { // refinamiento no lineal con umbral decreciente
        const s3 = score(Ec, thr2 * k * k), idx3 = idxOf(s3.inl); if (idx3.length < 8) break;
        Ec = Geo.refineE(Ec, pts1, pts2, idx3, thr * k / 3);
        const s4 = score(Ec, thr2); if (s4.cnt >= cnt) { E = Ec; inl = s4.inl; cnt = s4.cnt; }
      }
      return { E, inl, cnt };
    };
    let best = null, bestCount = 0, bestInl = null;
    const five = !!Geo.solve5 && !Geo.no5, ms = five ? 5 : 8;
    if (five) iters = Math.min(iters, 2500);
    let maxIt = iters, pool = order ? Math.min(n, 12) : n;
    for (let it = 0; it < maxIt; it++) {
      if (order && pool < n && it % 20 === 19) pool++;
      const s = new Set(); while (s.size < ms) { const k = Math.floor(rnd() * pool); s.add(order ? order[k] : k); }
      const sIdx = [...s];
      const cands = five ? Geo.solve5(sIdx.map(i => pts1[i]), sIdx.map(i => pts2[i])) : [essentialFrom8(pts1, pts2, sIdx)];
      if (minHope && it === 800 && bestCount < minHope) break; // par sin esperanza: no gastar más
      for (const E of cands) {
        const sc = quick(E); if (!sc) continue;
        if (sc.cnt > bestCount) {
          const lo = sc.cnt >= 8 ? local(E, sc.inl, sc.cnt) : { E, inl: sc.inl, cnt: sc.cnt };
          bestCount = lo.cnt; best = lo.E; bestInl = lo.inl;
          const w = bestCount / n, need = Math.log(0.001) / Math.log(1 - Math.pow(w, ms) + 1e-12);
          maxIt = Math.min(iters, Math.max(50, Math.ceil(need)));
        }
      }
    }
    if (!best) return null;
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

  Geo.VERSION = 'v17';
  G.Geo = Geo;
})(typeof self !== 'undefined' ? self : globalThis);
