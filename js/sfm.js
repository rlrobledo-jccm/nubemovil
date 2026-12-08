// Structure-from-Motion incremental: rasgos ORB -> emparejamiento -> poses -> triangulación -> ajuste de haces.
(function (G) {
  'use strict';
  const LA = G.LA, Geo = G.Geo;
  const SfM = {};

  // ---------- Rasgos (OpenCV.js) ----------
  // ORB repartido en una rejilla de teselas: evita que los puntos se concentren en unas pocas zonas muy contrastadas
  SfM.extractFeatures = (cv, gray, w, h, nfeat = 4000) => {
    const img = new cv.Mat(h, w, cv.CV_8UC1); img.data.set(gray);
    const gx = w >= h ? (w > 700 ? 5 : 4) : (h > 700 ? 4 : 3), gy = w >= h ? (w > 700 ? 4 : 3) : (h > 700 ? 5 : 4);
    const per = Math.ceil(nfeat / (gx * gy) * 1.15), M = 32;
    const kpsArr = [], descs = [];
    for (let ty = 0; ty < gy; ty++) for (let tx = 0; tx < gx; tx++) {
      const x0 = Math.floor(tx * w / gx), x1 = Math.floor((tx + 1) * w / gx), y0 = Math.floor(ty * h / gy), y1 = Math.floor((ty + 1) * h / gy);
      const rx0 = Math.max(0, x0 - M), ry0 = Math.max(0, y0 - M), rx1 = Math.min(w, x1 + M), ry1 = Math.min(h, y1 + M);
      const roi = img.roi(new cv.Rect(rx0, ry0, rx1 - rx0, ry1 - ry0));
      const orb = new cv.ORB(per, 1.2, 6, 31, 0, 2, cv.ORB_HARRIS_SCORE, 31, 7);
      const kp = new cv.KeyPointVector(), desc = new cv.Mat(), mask = new cv.Mat();
      orb.detectAndCompute(roi, mask, kp, desc);
      for (let i = 0; i < kp.size(); i++) {
        const k = kp.get(i), x = k.pt.x + rx0, y = k.pt.y + ry0;
        if (x < x0 || x >= x1 || y < y0 || y >= y1) continue;
        kpsArr.push(x, y); descs.push(desc.data.subarray(i * 32, i * 32 + 32).slice());
      }
      roi.delete(); orb.delete(); kp.delete(); desc.delete(); mask.delete();
    }
    img.delete();
    const n = descs.length, d = new Uint8Array(n * 32);
    descs.forEach((x, i) => d.set(x, i * 32));
    return { kps: Float32Array.from(kpsArr), desc: d, n };
  };

  function descMat(cv, f) { const m = new cv.Mat(f.n, 32, cv.CV_8UC1); m.data.set(f.desc); return m; }

  // Emparejamiento con test de ratio + comprobación mutua
  SfM.matchFeatures = (cv, f1, f2, ratio = 0.8) => {
    if (f1.n < 10 || f2.n < 10) return [];
    const m1 = descMat(cv, f1), m2 = descMat(cv, f2);
    const bf = new cv.BFMatcher(cv.NORM_HAMMING, false);
    const run = (a, b) => { const v = new cv.DMatchVectorVector(); bf.knnMatch(a, b, v, 2); const out = new Int32Array(a.rows).fill(-1);
      for (let i = 0; i < v.size(); i++) { const mm = v.get(i); if (mm.size() < 2) continue; const x = mm.get(0), y = mm.get(1);
        if (x.distance < ratio * y.distance && x.distance < 64) out[x.queryIdx] = x.trainIdx; }
      v.delete(); return out; };
    const ab = run(m1, m2);
    // comprobación mutua solo para los descriptores de f2 que han salido emparejados (ahorra ~la mitad del tiempo)
    const js = [...new Set(Array.from(ab).filter(j => j >= 0))];
    const res = [];
    if (js.length) {
      const sub = new cv.Mat(js.length, 32, cv.CV_8UC1);
      js.forEach((j, r) => sub.data.set(f2.desc.subarray(j * 32, j * 32 + 32), r * 32));
      const bs = run(sub, m1); sub.delete();
      const back = new Map(); js.forEach((j, r) => back.set(j, bs[r]));
      for (let i = 0; i < ab.length; i++) { const j = ab[i]; if (j >= 0 && back.get(j) === i) res.push([i, j]); }
    }
    m1.delete(); m2.delete(); bf.delete();
    return res;
  };

  const norm = (K, u, v) => [(u - K.cx) / K.f, (v - K.cy) / K.f];

  // Verificación geométrica de un par
  SfM.verifyPair = (f1, f2, matches, K, thrPx = 2.5, cv = null) => {
    if (matches.length < (SfM.minMatch || 20)) return null;
    const p1 = matches.map(([i]) => norm(K, f1.kps[2*i], f1.kps[2*i+1]));
    const p2 = matches.map(([, j]) => norm(K, f2.kps[2*j], f2.kps[2*j+1]));
    const res = Geo.findEssential(p1, p2, thrPx / K.f, SfM.ransacIt || 2500, 7, null, Math.round(0.6 * (SfM.minInl || 18)));
    if (!res || res.count < (SfM.minInl || 18)) return null;
    const pose = Geo.recoverPose(res.E, p1, p2, res.inliers);
    const inl = matches.filter((_, k) => res.inliers[k]);
    // paralaje real: ángulo entre rayos tras compensar la rotación (no depende de t; ≈0 si solo se ha girado)
    const angles = [];
    for (let k = 0; k < matches.length; k++) if (res.inliers[k]) {
      const r1 = LA.normalize(LA.mv3(pose.R, [p1[k][0], p1[k][1], 1])), r2 = LA.normalize([p2[k][0], p2[k][1], 1]);
      angles.push(Math.acos(Math.min(1, LA.dot(r1, r2))));
    }
    angles.sort((a, b) => a - b);
    // ¿lo explica igual de bien una homografía? (giro puro o escena plana)
    let hRatio = 0;
    if (cv) {
      const a = [], b = [];
      for (const [i, j] of inl) { a.push(f1.kps[2*i], f1.kps[2*i+1]); b.push(f2.kps[2*j], f2.kps[2*j+1]); }
      const ma = cv.matFromArray(inl.length, 1, cv.CV_32FC2, a), mb = cv.matFromArray(inl.length, 1, cv.CV_32FC2, b), mask = new cv.Mat();
      const H = cv.findHomography(ma, mb, cv.RANSAC, thrPx, mask);
      if (!H.empty()) { let c = 0; for (let k = 0; k < inl.length; k++) if (mask.data[k]) c++; hRatio = c / inl.length; }
      ma.delete(); mb.delete(); mask.delete(); H.delete();
    }
    return { matches: inl, R: pose.R, t: pose.t, good: pose.good, medAngle: angles.length ? angles[angles.length >> 1] : 0, hRatio };
  };

  // Paralaje robusto: residuo angular mediano tras ajustar la mejor rotación pura (Kabsch) a los rayos.
  // Se usa el percentil 90 (zonas cercanas). Un giro sin desplazamiento da ≈0°.
  SfM.rotationParallax = (p1, p2) => {
    const b1 = p1.map(p => LA.normalize([p[0], p[1], 1])), b2 = p2.map(p => LA.normalize([p[0], p[1], 1]));
    let use = b1.map((_, i) => i), R = LA.eye3(), med = 0;
    for (let it = 0; it < 3; it++) {
      const M = new Float64Array(9);
      for (const i of use) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[a*3+b] += b2[i][a] * b1[i][b];
      const { U, V } = LA.svd3(M); let Rt = LA.mul3(U, LA.t3(V));
      if (LA.det3(Rt) < 0) { const U2 = Float64Array.from(U); U2[2] *= -1; U2[5] *= -1; U2[8] *= -1; Rt = LA.mul3(U2, LA.t3(V)); }
      R = Rt;
      const res = b1.map((v, i) => Math.acos(Math.min(1, LA.dot(LA.mv3(R, v), b2[i]))));
      const srt = res.slice().sort((a, b) => a - b); med = srt[Math.floor(srt.length * (SfM.parQ || 0.9))];
      const cut = srt[Math.floor(srt.length * 0.7)];
      use = res.map((r, i) => [r, i]).filter(([r]) => r <= cut).map(([, i]) => i);
      if (use.length < 5) break;
    }
    return med;
  };

  // ---------- Pistas (union-find) ----------
  SfM.buildTracks = (feats, pairs) => {
    const offs = []; let tot = 0; for (const f of feats) { offs.push(tot); tot += f.n; }
    const parent = new Int32Array(tot); for (let i = 0; i < tot; i++) parent[i] = i;
    const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
    for (const p of pairs) for (const [a, b] of p.matches) {
      const ra = find(offs[p.i] + a), rb = find(offs[p.j] + b); if (ra !== rb) parent[ra] = rb;
    }
    const groups = new Map();
    for (let im = 0; im < feats.length; im++) for (let k = 0; k < feats[im].n; k++) {
      const g = offs[im] + k, r = find(g); if (r === g && parent[g] === g) { /* puede ser singleton */ }
      let arr = groups.get(r); if (!arr) { arr = []; groups.set(r, arr); } arr.push([im, k]);
    }
    const tracks = [], kpTrack = feats.map(f => new Int32Array(f.n).fill(-1));
    for (const arr of groups.values()) {
      if (arr.length < 2) continue;
      const imgs = new Set(arr.map(a => a[0])); if (imgs.size !== arr.length) continue; // conflicto: dos puntos de la misma imagen
      const id = tracks.length; tracks.push(arr);
      for (const [im, k] of arr) kpTrack[im][k] = id;
    }
    return { tracks, kpTrack };
  };

  // ---------- Ajuste de haces (Levenberg–Marquardt con complemento de Schur) ----------
  // cams: [{R,t}|null], fixed: índice de cámara fija, points: Map id->{X}, obs: [{c, p(id), u, v}]
  SfM.bundleAdjust = (cams, points, obs, K, opts = {}) => {
    const iters = opts.iters || 10, optF = opts.optF !== false, huber = opts.huber || 2.0;
    const fixedSet = opts.fixedSet || new Set([opts.fixed ?? 0]);
    const camIdx = new Map(); let nc = 0;
    cams.forEach((c, i) => { if (c && !fixedSet.has(i)) camIdx.set(i, nc++); });
    const D = nc * 6 + (optF ? 1 : 0), fI = nc * 6;
    const ptIds = [...points.keys()], ptIdx = new Map(ptIds.map((id, k) => [id, k]));
    const byPt = ptIds.map(() => []);
    obs.forEach((o, k) => { const pk = ptIdx.get(o.p); if (pk !== undefined && cams[o.c]) byPt[pk].push(k); });

    const project = (c, X, f) => { const P = Geo.toCam(c.R, c.t, X); return { P, u: f * P[0] / P[2] + K.cx, v: f * P[1] / P[2] + K.cy }; };
    const cost = (f, camsX, ptsX) => {
      let s = 0;
      for (let pk = 0; pk < ptIds.length; pk++) for (const k of byPt[pk]) {
        const o = obs[k], pr = project(camsX[o.c], ptsX[pk], f);
        if (pr.P[2] <= 1e-9) { s += huber * huber * 50; continue; }
        const e = Math.hypot(pr.u - o.u, pr.v - o.v);
        s += e <= huber ? e * e : 2 * huber * e - huber * huber;
      }
      return s;
    };
    let f = K.f, lambda = 1e-3;
    let ptsX = ptIds.map(id => points.get(id).X.slice());
    let curCost = cost(f, cams, ptsX);
    const startCost = curCost;
    for (let it = 0; it < iters; it++) {
      const H = new Float64Array(D * D), g = new Float64Array(D);
      const Hpp = [], gp = [], Hcp = []; // por punto
      for (let pk = 0; pk < ptIds.length; pk++) {
        const hpp = new Float64Array(9), gpp = new Float64Array(3), list = [];
        const X = ptsX[pk];
        for (const k of byPt[pk]) {
          const o = obs[k], c = cams[o.c];
          const RX = LA.mv3(c.R, X), P = LA.add(RX, c.t);
          if (P[2] <= 1e-9) continue;
          const iz = 1 / P[2], x = P[0] * iz, y = P[1] * iz;
          const r = [f * x + K.cx - o.u, f * y + K.cy - o.v];
          const e = Math.hypot(r[0], r[1]), w = e <= huber ? 1 : huber / e;
          const dP = [f * iz, 0, -f * x * iz, 0, f * iz, -f * y * iz]; // 2×3
          // dP/dω = -[RX]_x
          const S = [0, RX[2], -RX[1], -RX[2], 0, RX[0], RX[1], -RX[0], 0];
          const Jw = LA.matmul(dP, S, 2, 3, 3), Jp = LA.matmul(dP, c.R, 2, 3, 3);
          const idx = [], J = [[], []];
          const ci = camIdx.get(o.c);
          if (ci !== undefined) {
            for (let a = 0; a < 3; a++) { idx.push(ci * 6 + a); J[0].push(Jw[a]); J[1].push(Jw[3 + a]); }
            for (let a = 0; a < 3; a++) { idx.push(ci * 6 + 3 + a); J[0].push(dP[a]); J[1].push(dP[3 + a]); }
          }
          if (optF) { idx.push(fI); J[0].push(x); J[1].push(y); }
          const m = idx.length;
          for (let a = 0; a < m; a++) {
            g[idx[a]] += w * (J[0][a] * r[0] + J[1][a] * r[1]);
            for (let b = 0; b < m; b++) H[idx[a] * D + idx[b]] += w * (J[0][a] * J[0][b] + J[1][a] * J[1][b]);
          }
          for (let a = 0; a < 3; a++) {
            gpp[a] += w * (Jp[a] * r[0] + Jp[3 + a] * r[1]);
            for (let b = 0; b < 3; b++) hpp[a * 3 + b] += w * (Jp[a] * Jp[b] + Jp[3 + a] * Jp[3 + b]);
          }
          const hcp = new Float64Array(m * 3);
          for (let a = 0; a < m; a++) for (let b = 0; b < 3; b++) hcp[a * 3 + b] = w * (J[0][a] * Jp[b] + J[1][a] * Jp[3 + b]);
          list.push({ idx, hcp });
        }
        Hpp.push(hpp); gp.push(gpp); Hcp.push(list);
      }
      let accepted = false;
      for (let tries = 0; tries < 6 && !accepted; tries++) {
        const S = Float64Array.from(H), rhs = Float64Array.from(g);
        for (let i = 0; i < D; i++) S[i * D + i] += lambda * (H[i * D + i] + 1e-6);
        const HppInv = [];
        for (let pk = 0; pk < ptIds.length; pk++) {
          const h = Float64Array.from(Hpp[pk]); for (let a = 0; a < 3; a++) h[a * 4] += lambda * h[a * 4] + 1e-9;
          const inv = LA.inv3(h); HppInv.push(inv); if (!inv) continue;
          const list = Hcp[pk];
          // T_a = Hcp_a · Hpp⁻¹  (m×3)
          const T = list.map(({ idx, hcp }) => LA.matmul(hcp, inv, idx.length, 3, 3));
          for (let a = 0; a < list.length; a++) {
            const ia = list[a].idx, Ta = T[a];
            for (let r = 0; r < ia.length; r++) rhs[ia[r]] -= Ta[r*3]*gp[pk][0] + Ta[r*3+1]*gp[pk][1] + Ta[r*3+2]*gp[pk][2];
            for (let b = 0; b < list.length; b++) {
              const ib = list[b].idx, hb = list[b].hcp;
              for (let r = 0; r < ia.length; r++) for (let s = 0; s < ib.length; s++)
                S[ia[r] * D + ib[s]] -= Ta[r*3]*hb[s*3] + Ta[r*3+1]*hb[s*3+1] + Ta[r*3+2]*hb[s*3+2];
            }
          }
        }
        let dc = D ? LA.cholSolve(S, rhs.map(v => -v), D) : new Float64Array(0);
        if (!dc) { lambda *= 10; continue; }
        // actualizar
        const newCams = cams.map((c, i) => {
          if (!c) return c; const ci = camIdx.get(i); if (ci === undefined) return c;
          const w = [dc[ci*6], dc[ci*6+1], dc[ci*6+2]], dt = [dc[ci*6+3], dc[ci*6+4], dc[ci*6+5]];
          return { ...c, R: LA.mul3(LA.expSO3(w), c.R), t: LA.add(c.t, dt) };
        });
        const newF = optF ? f + dc[fI] : f;
        const newPts = ptsX.map((X, pk) => {
          const inv = HppInv[pk]; if (!inv) return X;
          const b = Array.from(gp[pk]);
          for (const { idx, hcp } of Hcp[pk]) for (let r = 0; r < idx.length; r++) for (let s = 0; s < 3; s++) b[s] += hcp[r*3+s] * dc[idx[r]];
          const d = LA.mv3(inv, b);
          return [X[0] - d[0], X[1] - d[1], X[2] - d[2]];
        });
        const nc2 = newF > 0 ? cost(newF, newCams, newPts) : Infinity;
        if (nc2 < curCost) {
          newCams.forEach((c, i) => { cams[i] = c; }); f = newF; ptsX = newPts; curCost = nc2; lambda = Math.max(1e-7, lambda / 5); accepted = true;
        } else lambda *= 10;
      }
      if (!accepted) break;
    }
    ptIds.forEach((id, k) => { points.get(id).X = ptsX[k]; });
    K.f = f;
    return { startRMS: Math.sqrt(startCost / Math.max(1, obs.length)), endRMS: Math.sqrt(curCost / Math.max(1, obs.length)) };
  };

  // ---------- Reconstrucción incremental ----------
  SfM.reconstruct = async (cv, feats, pairs, K, colorsAt, log = () => {}, opts = {}) => {
    const N = feats.length;
    const { tracks, kpTrack } = SfM.buildTracks(feats, pairs);
    log(`Pistas multivista: ${tracks.length}`);
    // par inicial: muchos inliers y paralaje suficiente
    let init = null, bestScore = -1;
    for (const p of pairs) {
      const ang = p.medAngle * 180 / Math.PI;
      if (ang < 1.5 || p.hRatio > 0.95) continue; // sin paralaje suficiente (giro)
      const score = p.matches.length * Math.min(1, ang / 4) * (p.hRatio > 0.8 ? 0.5 : 1);
      if (score > bestScore) { bestScore = score; init = p; }
    }
    if (!init) throw new Error('No hay ningún par de fotos con desplazamiento suficiente: parece que las fotos se hicieron girando el móvil desde el mismo sitio. Hay que caminar 1–2 pasos entre foto y foto (de lado o alrededor del objeto), sin girar sobre uno mismo.');
    log(`Par inicial: fotos ${init.i + 1} y ${init.j + 1} (${init.matches.length} correspondencias, paralaje ${(init.medAngle*180/Math.PI).toFixed(1)}°)`);
    const cams = new Array(N).fill(null), order = [];
    cams[init.i] = { R: LA.eye3(), t: [0, 0, 0] };
    cams[init.j] = { R: init.R, t: Array.from(init.t) };
    order.push(init.i, init.j);
    const points = new Map();
    const obsOf = (tid) => tracks[tid].filter(([im]) => cams[im]);
    const kpXY = (im, k) => [feats[im].kps[2*k], feats[im].kps[2*k+1]];
    const reprojErr = (c, X, uv) => { const P = Geo.toCam(c.R, c.t, X); if (P[2] <= 0) return Infinity; return Math.hypot(K.f*P[0]/P[2]+K.cx-uv[0], K.f*P[1]/P[2]+K.cy-uv[1]); };

    const triangulateNew = (minAngleDeg = 1.5, maxErr = 4) => {
      let added = 0;
      for (let tid = 0; tid < tracks.length; tid++) {
        if (points.has(tid)) continue;
        const o = obsOf(tid); if (o.length < 2) continue;
        const ob = o.map(([im, k]) => ({ R: cams[im].R, t: cams[im].t, x: norm(K, ...kpXY(im, k)), im, k }));
        const X = Geo.triangulate(ob); if (!X) continue;
        let ok = true, maxAng = 0;
        for (const q of ob) if (reprojErr(cams[q.im], X, kpXY(q.im, q.k)) > maxErr) { ok = false; break; }
        if (!ok) continue;
        const centers = ob.map(q => Geo.center(q.R, q.t));
        for (let a = 0; a < centers.length; a++) for (let b = a + 1; b < centers.length; b++) maxAng = Math.max(maxAng, Geo.triAngle(centers[a], centers[b], X));
        if (maxAng * 180 / Math.PI < minAngleDeg) continue;
        points.set(tid, { X }); added++;
      }
      return added;
    };
    const collectObs = () => {
      const obs = [];
      for (const tid of points.keys()) for (const [im, k] of obsOf(tid)) { const [u, v] = kpXY(im, k); obs.push({ c: im, p: tid, u, v }); }
      return obs;
    };
    const filterOutliers = (maxErr = 4) => {
      let removed = 0;
      for (const [tid, pt] of points) {
        const o = obsOf(tid); let bad = 0;
        for (const [im, k] of o) if (reprojErr(cams[im], pt.X, kpXY(im, k)) > maxErr) bad++;
        if (o.length - bad < 2 || bad > 0 && o.length <= 2) { points.delete(tid); removed++; }
      }
      return removed;
    };
        const runBA = (iters, optF) => {
      const r = SfM.bundleAdjust(cams, points, collectObs(), K, { iters, optF, fixed: init.i });
      filterOutliers();
      return r;
    };
    // BA local: optimiza las últimas cámaras registradas y los puntos que ven; el resto queda fijo
    const localBA = (iters, nLocal = 6) => {
      const varCams = new Set(order.slice(-nLocal)); varCams.delete(init.i);
      const fixedSet = new Set(); cams.forEach((c, i) => { if (c && !varCams.has(i)) fixedSet.add(i); });
      const sub = new Map(), obs = [];
      for (const [tid, pt] of points) {
        const o = obsOf(tid); if (!o.some(([im]) => varCams.has(im))) continue;
        sub.set(tid, pt); for (const [im, k] of o) { const [u, v] = kpXY(im, k); obs.push({ c: im, p: tid, u, v }); }
      }
      const r = SfM.bundleAdjust(cams, sub, obs, K, { iters, optF: false, fixedSet });
      filterOutliers();
      return r;
    };

    triangulateNew(1.0);
    log(`Puntos iniciales: ${points.size}`);
    runBA(15, false);

    // registrar el resto de imágenes
    let nextGlobal = 8; const failedAt = new Map(), chainFailed = new Set();
    const stepFallback = opts.stepFallback !== false;
    const chainPose = (p, u, j, allowStep = false) => {
      // X_u = R·X_j + t (dirección unitaria)
      let R, t, mm;
      if (p.i === j) { R = p.R; t = Array.from(p.t); mm = p.matches; }
      else { R = LA.t3(p.R); t = LA.scale(LA.mv3(R, p.t), -1); mm = p.matches.map(([a, b]) => [b, a]); }
      const cj = cams[j], ratios = [];
      for (const [a, b] of mm) {
        const tid = kpTrack[j][a]; if (tid < 0 || !points.has(tid)) continue;
        const Pj = Geo.toCam(cj.R, cj.t, points.get(tid).X); if (Pj[2] <= 0) continue;
        const Xu = Geo.triangulate([{ R: LA.eye3(), t: [0, 0, 0], x: norm(K, ...kpXY(j, a)) }, { R, t, x: norm(K, ...kpXY(u, b)) }]);
        if (!Xu || Xu[2] <= 0 || Geo.toCam(R, t, Xu)[2] <= 0) continue;
        ratios.push(Pj[2] / Xu[2]);
      }
      let sc = 0, good = 0;
      if (ratios.length >= 4) {
        ratios.sort((x, y) => x - y); sc = ratios[ratios.length >> 1];
        good = ratios.filter(r => Math.abs(r / sc - 1) < 0.25).length;
        if (good < Math.max(3, 0.4 * ratios.length)) sc = 0;
      }
      if (!sc) {
        // Sin puntos comunes suficientes para fijar la escala: se supone un paso como el de las fotos vecinas
        // (solo entre fotos consecutivas y con un par bien verificado). El ajuste de haces lo corrige después
        // si aparecen puntos compartidos.
        if (!allowStep || !stepFallback || Math.abs(u - j) !== 1 || p.matches.length < 18 || p.medAngle < 0.5 * Math.PI / 180) return null;
        const steps = [];
        for (let k = 1; k < order.length; k++) { const a = order[k], b = order[k - 1];
          if (Math.abs(a - b) === 1) steps.push(LA.norm(LA.sub(Geo.center(cams[a].R, cams[a].t), Geo.center(cams[b].R, cams[b].t)))); }
        if (!steps.length) return null;
        steps.sort((x, y) => x - y); sc = steps[steps.length >> 1]; good = 0;
      }
      return { R: LA.mul3(R, cj.R), t: LA.add(LA.mv3(R, cj.t), LA.scale(t, sc)), n: good };
    };
    for (;;) {
      if (opts && opts.onStep) await opts.onStep();
      let best = -1, bestCnt = 0;
      for (let im = 0; im < N; im++) {
        if (cams[im]) continue;
        let c = 0; for (let k = 0; k < feats[im].n; k++) { const t = kpTrack[im][k]; if (t >= 0 && points.has(t)) c++; }
        if (failedAt.has(im) && c < failedAt.get(im) * 1.3 + 10) continue;
        if (c > bestCnt) { bestCnt = c; best = im; }
      }
      if (opts.progress) opts.progress(order.length / N);
      let pose = null, how = '';
      if (best >= 0 && bestCnt >= 12) {
        const obj = [], img = [];
        for (let k = 0; k < feats[best].n; k++) { const t = kpTrack[best][k]; if (t >= 0 && points.has(t)) { obj.push(...points.get(t).X); img.push(...kpXY(best, k)); } }
        const pp = SfM.solvePnP(cv, obj, img, K), nCorr = obj.length / 3;
        if (pp && pp.inliers >= Math.max(20, 0.3 * nCorr)) { pose = pp; how = `${pp.inliers} inliers PnP`; }
        else failedAt.set(best, bestCnt);
      }
      if (!pose) {
        // Encadenado: pose relativa (matriz esencial) con una foto vecina ya situada + escala con los pocos puntos comunes
        const cands = [];
        for (const p of pairs) { if (cams[p.i] && !cams[p.j] && !chainFailed.has(p.j + ',' + order.length)) cands.push([p, p.j, p.i]); if (cams[p.j] && !cams[p.i] && !chainFailed.has(p.i + ',' + order.length)) cands.push([p, p.i, p.j]); }
        cands.sort((a, b) => b[0].matches.length - a[0].matches.length);
        for (const [p, u, j, step] of [...cands.map(c => [...c, false]), ...cands.map(c => [...c, true])]) {
          const ch = chainPose(p, u, j, step);
          if (ch) { best = u; pose = ch; how = ch.n ? `encadenada con la foto ${j + 1} (${ch.n} puntos de escala)` : `encadenada con la foto ${j + 1}, escala por paso medio`; break; }
          if (step) chainFailed.add(u + ',' + order.length);
        }
      }
      if (!pose) break;
      cams[best] = { R: pose.R, t: pose.t, weak: !!(pose.n === 0 && how.includes('paso medio')) }; order.push(best);
      const nNew = triangulateNew();
      const nr = order.length;
      // BA global en hitos (3,5,8,12,18,27,...) y local en el resto -> escala a cientos de fotos
      const ba = (nr <= 5 || nr >= nextGlobal) ? runBA(8, true) : localBA(6);
      if (nr >= nextGlobal) nextGlobal = Math.ceil(nextGlobal * 1.5);
      log(`Foto ${best + 1} registrada (${how}, +${nNew} puntos, error ${ba.endRMS.toFixed(2)} px)`);
    }
    triangulateNew();
    const fin = runBA(30, true);
    triangulateNew(); runBA(10, true);
    log(`Ajuste de haces final: error medio ${fin.endRMS.toFixed(2)} px, focal ${K.f.toFixed(1)} px`);
    // color de puntos dispersos
    for (const [tid, pt] of points) { const [im, k] = obsOf(tid)[0]; pt.color = colorsAt(im, ...kpXY(im, k)); pt.track = tid; }
    return { cams, points, tracks, kpTrack, K };
  };

  SfM.solvePnP = (cv, obj, img, K) => {
    const n = obj.length / 3;
    const o = cv.matFromArray(n, 1, cv.CV_64FC3, obj), i = cv.matFromArray(n, 1, cv.CV_64FC2, img);
    const Km = cv.matFromArray(3, 3, cv.CV_64F, [K.f, 0, K.cx, 0, K.f, K.cy, 0, 0, 1]);
    const dist = cv.Mat.zeros(4, 1, cv.CV_64F), rvec = new cv.Mat(), tvec = new cv.Mat(), inl = new cv.Mat();
    let ok = false;
    try { ok = cv.solvePnPRansac(o, i, Km, dist, rvec, tvec, false, 300, 4.0, 0.999, inl, cv.SOLVEPNP_EPNP); } catch (e) { ok = false; }
    let res = null;
    if (ok) res = { R: LA.expSO3([rvec.data64F[0], rvec.data64F[1], rvec.data64F[2]]), t: [tvec.data64F[0], tvec.data64F[1], tvec.data64F[2]], inliers: inl.rows };
    [o, i, Km, dist, rvec, tvec, inl].forEach(m => m.delete());
    return res;
  };

  SfM.VERSION = 'v18';
  G.SfM = SfM;
})(typeof self !== 'undefined' ? self : globalThis);
