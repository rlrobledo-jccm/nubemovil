// Orquestación del proceso completo (se ejecuta en un Web Worker en el móvil; también en Node para pruebas).
(function (G) {
  'use strict';
  const LA = G.LA, Geo = G.Geo, SfM = G.SfM, Dense = G.Dense;
  const P = {}; P.VERSION = 'v19';

  P.resizeRGBA = (src, w, h, maxDim) => {
    const s = Math.min(1, maxDim / Math.max(w, h));
    const ow = Math.round(w * s), oh = Math.round(h * s);
    if (s === 1) return { rgba: src, w, h, s: 1 };
    const out = new Uint8ClampedArray(ow * oh * 4), r = 1 / s;
    for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) { // media por cajas (antialias)
      const x0 = Math.floor(x * r), x1 = Math.max(x0 + 1, Math.floor((x + 1) * r)), y0 = Math.floor(y * r), y1 = Math.max(y0 + 1, Math.floor((y + 1) * r));
      let a = 0, b = 0, c = 0, n = 0;
      for (let yy = y0; yy < y1 && yy < h; yy++) for (let xx = x0; xx < x1 && xx < w; xx++) { const k = (yy * w + xx) * 4; a += src[k]; b += src[k+1]; c += src[k+2]; n++; }
      const o = (y * ow + x) * 4; out[o] = a / n; out[o+1] = b / n; out[o+2] = c / n; out[o+3] = 255;
    }
    return { rgba: out, w: ow, h: oh, s: ow / w };
  };
  // Realce de contraste local (CLAHE): recupera textura en zonas muy iluminadas o en sombra
  P.enhance = (cv, gray, w, h, clip = 2.5, tiles = 8) => {
    if (!cv || !cv.CLAHE || (typeof process !== 'undefined' && process.env && process.env.NOCLAHE)) return gray;
    const m = new cv.Mat(h, w, cv.CV_8UC1); m.data.set(gray);
    const c = new cv.CLAHE(clip, new cv.Size(tiles, tiles)), o = new cv.Mat(); c.apply(m, o);
    const out = new Uint8Array(o.data); m.delete(); o.delete(); c.delete(); return out;
  };
  P.gray = (rgba, n) => { const g = new Uint8Array(n); for (let i = 0; i < n; i++) g[i] = (rgba[4*i]*77 + rgba[4*i+1]*150 + rgba[4*i+2]*29) >> 8; return g; };

  // Focal en píxeles a partir de la focal equivalente 35 mm (referida a la diagonal)
  P.focalFrom35 = (f35, w, h) => f35 * Math.hypot(w, h) / 43.27;

  // ---- ArUco (marcador de referencia) ----
  P.detectMarkers = (cv, gray, w, h) => {
    const g = new cv.Mat(h, w, cv.CV_8UC1); g.data.set(gray);
    const dict = cv.getPredefinedDictionary(cv.DICT_4X4_50), params = new cv.aruco_DetectorParameters();
    try { params.cornerRefinementMethod = 1; } catch (e) {}
    const ref = new cv.aruco_RefineParameters(10, 3, true), det = new cv.aruco_ArucoDetector(dict, params, ref);
    const corners = new cv.MatVector(), ids = new cv.Mat(), rej = new cv.MatVector();
    det.detectMarkers(g, corners, ids, rej);
    const out = [];
    const nm = Math.min(ids.data32S ? ids.data32S.length : 0, corners.size());
    for (let i = 0; i < nm; i++) { const c = corners.get(i); if (c && c.data32F && c.data32F.length === 8) out.push({ id: ids.data32S[i], c: Array.from(c.data32F) }); }
    [g, dict, params, ref, det, corners, ids, rej].forEach(m => { try { m.delete(); } catch (e) {} });
    return out;
  };

  // Escala a partir de marcadores detectados en ≥2 vistas registradas
  P.markerScale = (markers, cams, K, sideMeters) => {
    const byId = new Map();
    markers.forEach((list, im) => { if (!cams[im]) return; for (const m of list) { if (!byId.has(m.id)) byId.set(m.id, []); byId.get(m.id).push({ im, c: m.c }); } });
    const sides = [], found = [];
    for (const [id, views] of byId) {
      if (views.length < 2) continue;
      const X = [0, 1, 2, 3].map(k => Geo.triangulate(views.map(v => ({ R: cams[v.im].R, t: cams[v.im].t, x: [(v.c[2*k] - K.cx) / K.f, (v.c[2*k+1] - K.cy) / K.f] }))));
      if (X.some(x => !x)) continue;
      for (let k = 0; k < 4; k++) sides.push(LA.norm(LA.sub(X[k], X[(k + 1) % 4])));
      found.push({ id, views: views.length, corners: X });
    }
    if (!sides.length) return null;
    sides.sort((a, b) => a - b);
    const med = sides[sides.length >> 1];
    return { scale: sideMeters / med, markers: found, spread: (sides[sides.length - 1] - sides[0]) / med };
  };

  P.applyScale = (rec, cloud, s) => {
    for (const c of rec.cams) if (c) c.t = LA.scale(c.t, s);
    for (const p of rec.points.values()) p.X = LA.scale(p.X, s);
    if (cloud) for (let i = 0; i < cloud.pos.length; i++) cloud.pos[i] *= s;
  };

  // ---- Proceso completo ----
  // src: { count, load(i, maxDim) -> Promise<{rgba,w,h}>, meta(i) -> {f35?, gravity?[3] (cámara)} }
  // opts: {featDim, denseDim, f35, markerSize(m), dense, window, loop, maxPairs, voxelRel, minVotes}
  P.run = async (cv, src, opts = {}, progress = () => {}) => {
    const t0 = Date.now();
    const featDim = opts.featDim || 1280, denseDim = opts.denseDim || 640;
    const N = src.count;
    if (N < 2) throw new Error('Se necesitan al menos 2 fotos.');
    const log = (msg, frac) => progress({ msg, frac, t: (Date.now() - t0) / 1000 });
    const tick = () => new Promise(r => setTimeout(r, 0));
    // 1) rasgos (las imágenes no se guardan en memoria: solo rasgos + miniatura para color)
    const feats = [], markers = [], thumbs = [];
    let W = 0, H = 0;
    for (let i = 0; i < N; i++) {
      const im = await src.load(i, featDim);
      const r = P.resizeRGBA(im.rgba, im.w, im.h, featDim); r.gray = P.enhance(cv, P.gray(r.rgba, r.w * r.h), r.w, r.h);
      if (i === 0) { W = r.w; H = r.h; }
      else if (r.w !== W || r.h !== H) throw new Error(`La foto ${i + 1} tiene otra resolución u orientación. Usa todas en la misma orientación.`);
      feats.push(SfM.extractFeatures(cv, r.gray, r.w, r.h, opts.nfeat || 4000));
      markers.push(opts.markerSize ? P.detectMarkers(cv, r.gray, r.w, r.h) : []);
      const th = P.resizeRGBA(r.rgba, r.w, r.h, 320); thumbs.push(th);
      log(`Foto ${i + 1}/${N}: ${feats[i].n} puntos característicos${markers[i].length ? `, ${markers[i].length} marcador(es)` : ''}`, 0.02 + 0.2 * (i + 1) / N);
      await tick();
    }
    if (G.Geo.VERSION !== P.VERSION || G.SfM.VERSION !== P.VERSION || G.Geo.V5 !== P.VERSION)
      throw new Error('La app se actualizó solo a medias (hay ficheros de versiones distintas). Cierra la app del todo, ábrela con conexión y vuelve a procesar.');
    const meta0 = src.meta ? src.meta(0) : {};
    const f35 = opts.f35 || meta0.f35 || 26;
    const K = { f: P.focalFrom35(f35, W, H), cx: W / 2, cy: H / 2 };
    log(`Motor ${P.VERSION} · focal inicial: ${f35.toFixed(1)} mm eq. → ${K.f.toFixed(0)} px`);
    // 2) emparejar vecinos en la secuencia (+ cierre de bucle opcional)
    // Ventana adaptativa: siempre se prueban la siguiente y la de después; la 3ª, 4ª… solo si la anterior conectó
    // (si con la foto i+2 ya no hay solape, con la i+3 tampoco: ahorra la mayor parte del tiempo de emparejado).
    const pairs = [], win = opts.window || 4, loopCand = [];
    if (opts.loop && N > 2 * win) for (let i = 0; i < win; i++) for (let j = N - win; j < N; j++) if (j - i > win) loopCand.push([i, j]);
    const tryPair = (i, j) => {
      const m = SfM.matchFeatures(cv, feats[i], feats[j], opts.ratio || 0.8);
      const v = SfM.verifyPair(feats[i], feats[j], m, K, 2.5, cv);
      if (v) { v.i = i; v.j = j; pairs.push(v); }
      if (v && j === i + 1 && v.medAngle * 180 / Math.PI < 0.7) log(`⚠️ Entre las fotos ${i + 1} y ${j + 1} casi no hay desplazamiento (paralaje ${(v.medAngle * 180 / Math.PI).toFixed(2)}°): ¿giraste sin moverte?`);
      return v;
    };
    let nTried = 0;
    for (let i = 0; i < N; i++) {
      const ok = [];
      for (let j = i + 1; j <= Math.min(N - 1, i + win); j++) {
        if (j - i >= 3 && !ok[j - i - 1]) break;
        const v = tryPair(i, j); nTried++; ok[j - i] = !!v;
        log(`Emparejando ${i + 1}↔${j + 1}: ${v ? v.matches.length : 0} correspondencias válidas${v ? `, paralaje ${(v.medAngle * 180 / Math.PI).toFixed(1)}°` : ''}`, 0.22 + 0.18 * (i + 1) / N);
        await tick();
      }
    }
    for (const [i, j] of loopCand) {
      const v = tryPair(i, j); nTried++;
      log(`Cierre de vuelta ${i + 1}↔${j + 1}: ${v ? v.matches.length : 0} correspondencias válidas`, 0.4 + 0.02 * nTried / (N * 3));
      await tick();
    }
    // tramos conectados (componentes del grafo de pares verificados) y cortes entre fotos consecutivas
    let mainPairs = pairs;
    {
      const par = [...Array(N).keys()], find = (x) => par[x] === x ? x : (par[x] = find(par[x]));
      for (const p of pairs) par[find(p.i)] = find(p.j);
      const groups = new Map(); for (let i = 0; i < N; i++) { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i + 1); }
      const blocks = [...groups.values()].filter(g => g.length >= 2).sort((a, b) => b.length - a.length);
      const fmt = (g) => { const out = []; let a = g[0], b = g[0]; for (const x of g.slice(1)) { if (x === b + 1) b = x; else { out.push(a === b ? `${a}` : `${a}–${b}`); a = b = x; } } out.push(a === b ? `${a}` : `${a}–${b}`); return out.join(', '); };
      if (blocks.length > 1 || (blocks[0] || []).length < N) {
        log(`⚠️ Las fotos forman ${blocks.length} tramo(s) que no conectan entre sí: ${blocks.slice(0, 6).map(g => `[${fmt(g)}]`).join(' ')}. Solo se usa el mayor para no mezclar zonas desplazadas.`);
        const cuts = []; for (let i = 0; i + 1 < N; i++) if (find(i) !== find(i + 1)) cuts.push(`${i + 1}→${i + 2}`);
        if (cuts.length) log(`Se pierde la conexión entre las fotos ${cuts.slice(0, 15).join(', ')}${cuts.length > 15 ? '…' : ''}. En esos puntos el paso o el giro fue demasiado grande.`);
        if (blocks.length) { const r = find(blocks[0][0] - 1); mainPairs = pairs.filter(p => find(p.i) === r); }
      }
    }
    // 3) SfM
    const colorsAt = (im, u, v) => { const r = thumbs[im], x = Math.min(r.w - 1, Math.round(u * r.w / W)), y = Math.min(r.h - 1, Math.round(v * r.h / H)), k = (y * r.w + x) * 4; return [r.rgba[k], r.rgba[k+1], r.rgba[k+2]]; };
    const rec = await SfM.reconstruct(cv, feats, mainPairs, K, colorsAt, (m) => log(m), { onStep: tick, progress: (f) => log(null, 0.42 + 0.18 * f) });
    const nReg = rec.cams.filter(Boolean).length;
    // comprobación de geometría degenerada (nube en línea / plano por falta de desplazamiento)
    {
      const C = rec.cams.filter(Boolean).map(c => Geo.center(c.R, c.t));
      let span = 0; for (const a of C) for (const b of C) span = Math.max(span, LA.norm(LA.sub(a, b)));
      const zs = []; for (const p of rec.points.values()) { const c = rec.cams[rec.tracks[p.track].find(([im]) => rec.cams[im])[0]]; zs.push(Geo.toCam(c.R, c.t, p.X)[2]); }
      zs.sort((a, b) => a - b); const md = zs[zs.length >> 1] || 1;
      log(`Recorrido de cámaras / profundidad mediana: ${(span / md).toFixed(2)}`);
      if (span / md < 0.03) throw new Error('Las fotos están tomadas casi desde el mismo punto (te has desplazado menos del 3 % de la distancia a la escena). Así no se puede medir profundidad: camina 1–2 pasos entre fotos.');
    }
    const unused = []; rec.cams.forEach((c, i) => { if (!c) unused.push(i + 1); });
    log(`Cámaras registradas: ${nReg}/${N}, puntos dispersos: ${rec.points.size}` + (unused.length ? `. Fotos sin usar (no conectan con el resto): ${unused.join(', ')}` : ''), 0.6);
    // 4) Denso
    let cloud = null;
    const depths = [];
    for (const p of rec.points.values()) for (const [im] of rec.tracks[p.track]) if (rec.cams[im]) { depths.push(Geo.toCam(rec.cams[im].R, rec.cams[im].t, p.X)[2]); break; }
    depths.sort((a, b) => a - b);
    const medDepth = depths[depths.length >> 1] || 1;
    if (opts.dense !== false) {
      const cache = new Map();
      const getDense = async (i) => {
        if (cache.has(i)) return cache.get(i);
        const im = await src.load(i, Math.max(featDim, denseDim));
        const r0 = P.resizeRGBA(im.rgba, im.w, im.h, featDim), d = P.resizeRGBA(r0.rgba, r0.w, r0.h, denseDim);
        d.gray = P.enhance(cv, P.gray(d.rgba, d.w * d.h), d.w, d.h);
        cache.set(i, d); if (cache.size > 3) cache.delete(cache.keys().next().value);
        return d;
      };
      const dW = Math.round(W * Math.min(1, denseDim / Math.max(W, H)));
      const Kd = { f: rec.K.f * dW / W, cx: rec.K.cx * dW / W, cy: rec.K.cy * dW / W };
      // pares densos: para cada cámara, vecino con relación base/profundidad cercana a la objetivo
      const dpairs = [];
      for (let i = 0; i < N; i++) {
        if (!rec.cams[i]) continue; let best = null, bs = Infinity;
        for (let j = i + 1; j < Math.min(N, i + 6); j++) {
          if (!rec.cams[j]) continue;
          const B = LA.norm(LA.sub(Geo.center(rec.cams[i].R, rec.cams[i].t), Geo.center(rec.cams[j].R, rec.cams[j].t)));
          const ratio = B / medDepth;
          const zi = LA.mtv3(rec.cams[i].R, [0, 0, 1]), zj = LA.mtv3(rec.cams[j].R, [0, 0, 1]);
          const ang = Math.acos(Math.min(1, LA.dot(zi, zj))) * 180 / Math.PI;
          if (ratio < 0.02 || ratio > 0.5 || ang > 40) continue;
          const sc = Math.abs(Math.log(ratio / (opts.targetRatio || 0.1)));
          if (sc < bs) { bs = sc; best = j; }
        }
        if (best !== null) dpairs.push([i, best]);
      }
      if (opts.maxPairs && dpairs.length > opts.maxPairs) { const st = dpairs.length / opts.maxPairs; const sel = []; for (let k = 0; k < opts.maxPairs; k++) sel.push(dpairs[Math.floor(k * st)]); dpairs.splice(0, dpairs.length, ...sel); }
      // profundidades por cámara desde los puntos dispersos
      const zsBy = rec.cams.map(() => []);
      for (const p of rec.points.values()) for (const [im] of rec.tracks[p.track]) if (rec.cams[im]) { const z = Geo.toCam(rec.cams[im].R, rec.cams[im].t, p.X)[2]; if (z > 0) zsBy[im].push(z); }
      const chunks = [], chunkPairs = [];
      for (let q = 0; q < dpairs.length; q++) {
        const [i, j] = dpairs[q];
        const zs = zsBy[i].sort((a, b) => a - b);
        if (zs.length < 20) continue;
        const zr = [zs[Math.floor(zs.length * 0.02)] * 0.8, zs[Math.floor(zs.length * 0.98)] * 1.25];
        const r = Dense.pair(await getDense(i), await getDense(j), rec.cams[i], rec.cams[j], Kd, zr, { maxDisp: opts.maxDisp || 128 });
        chunks.push(r.points); chunkPairs.push([i, j]); if (opts.onChunk) opts.onChunk(i, j, r.points);
        log(`Mapa de profundidad ${q + 1}/${dpairs.length} (fotos ${i + 1}–${j + 1}): ${(r.points.length / 6) | 0} puntos`, 0.6 + 0.35 * (q + 1) / dpairs.length);
        await tick();
      }
      // descartar mapas de profundidad que no coinciden con los demás (pose dudosa → bloque desplazado)
      if (chunks.length >= 4) {
        // solo la zona de interés (a menos de 1,5× la profundidad mediana de alguna cámara): el fondo lejano lo ve un solo par
        const Cs = rec.cams.filter(Boolean).map(c => Geo.center(c.R, c.t)), lim2 = (1.5 * medDepth) ** 2;
        const near = (x, y, z) => { for (const c of Cs) { const dx = x - c[0], dy = y - c[1], dz = z - c[2]; if (dx*dx + dy*dy + dz*dz < lim2) return true; } return false; };
        const ag = Dense.agreement(chunks, medDepth * 0.02, near), srt = ag.slice().sort((a, b) => a - b), med = srt[srt.length >> 1];
        if (opts.onAgree) opts.onAgree(ag, chunkPairs);
        // mapas con alguna foto situada con escala supuesta («paso medio»): se exige que coincidan casi tan bien como la mediana
        const weak = (k) => rec.cams[chunkPairs[k][0]].weak || rec.cams[chunkPairs[k][1]].weak;
        const bad = []; ag.forEach((a, k) => { if (a < Math.min(0.4, 0.5 * med) || (weak(k) && a < med - 0.05)) bad.push(k); });
        if (bad.length && bad.length <= chunks.length / 2) {
          log(`Descartados ${bad.length} mapa(s) de profundidad que no coinciden con el resto (fotos ${bad.map(k => `${chunkPairs[k][0] + 1}–${chunkPairs[k][1] + 1}`).join(', ')}): sus fotos quedaron mal situadas`);
          for (const k of bad.sort((a, b) => b - a)) chunks.splice(k, 1);
        }
      }
      const voxel = medDepth * (opts.voxelRel || 0.003);
      cloud = Dense.voxelFuse(chunks, voxel, dpairs.length >= 3 ? (opts.minVotes || 2) : 1);
      log(`Nube densa fusionada: ${cloud.pos.length / 3} puntos`, 0.97);
    }
    const sparse = { pos: [], col: [] };
    for (const p of rec.points.values()) { sparse.pos.push(...p.X); sparse.col.push(...p.color); }
    sparse.pos = Float32Array.from(sparse.pos); sparse.col = Uint8Array.from(sparse.col);
    // 5) escala por marcador
    let scaleInfo = null;
    if (opts.markerSize) {
      scaleInfo = P.markerScale(markers, rec.cams, rec.K, opts.markerSize);
      if (scaleInfo) { P.applyScale(rec, cloud, scaleInfo.scale); for (let i = 0; i < sparse.pos.length; i++) sparse.pos[i] *= scaleInfo.scale;
        for (const m of scaleInfo.markers) m.corners = m.corners.map(c => LA.scale(c, scaleInfo.scale));
        log(`Escala fijada con ${scaleInfo.markers.length} marcador(es): unidades en metros`); }
      else log('No se encontró el marcador en al menos 2 fotos registradas: la nube queda sin escala real.');
    }
    // 6) vertical: gravedad del acelerómetro si existe; si no, el "arriba" medio de las cámaras
    let up = [0, 0, 0], nUp = 0;
    rec.cams.forEach((c, i) => { if (!c) return; const g = src.meta ? (src.meta(i) || {}).gravity : null;
      const u = g ? LA.normalize(g) : [0, -1, 0]; const w = LA.mtv3(c.R, u); up = LA.add(up, w); nUp += g ? 1 : 0; });
    up = LA.normalize(up);
    const cams = rec.cams.map((c, i) => c ? { i, R: Array.from(c.R), t: Array.from(c.t), C: Geo.center(c.R, c.t) } : null);
    log(`Terminado en ${((Date.now() - t0) / 1000).toFixed(1)} s`, 1);
    return { cloud: cloud || sparse, sparse, cams, K: { ...rec.K, w: W, h: H }, scaled: !!scaleInfo, scaleInfo, nReg, up, upFromSensor: nUp > 0 };
  };

  // PLY binario (little endian) con color
  P.toPLY = (cloud) => {
    const n = cloud.pos.length / 3;
    const header = `ply\nformat binary_little_endian 1.0\ncomment generado con NubeMovil\nelement vertex ${n}\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n`;
    const hb = new TextEncoder().encode(header), buf = new ArrayBuffer(hb.length + n * 15), dv = new DataView(buf);
    new Uint8Array(buf).set(hb); let o = hb.length;
    for (let i = 0; i < n; i++) {
      // convertir a Y arriba / Z hacia el observador (convención habitual en visores): (x, -y, -z)
      dv.setFloat32(o, cloud.pos[3*i], true); dv.setFloat32(o + 4, -cloud.pos[3*i+1], true); dv.setFloat32(o + 8, -cloud.pos[3*i+2], true);
      dv.setUint8(o + 12, cloud.col[3*i]); dv.setUint8(o + 13, cloud.col[3*i+1]); dv.setUint8(o + 14, cloud.col[3*i+2]); o += 15;
    }
    return buf;
  };

  G.Pipeline = P;
})(typeof self !== 'undefined' ? self : globalThis);

// ---- Exportación con orientación Z arriba (gravedad) ----
(function (G) {
  'use strict';
  const LA = G.LA, P = G.Pipeline;
  // Devuelve posiciones Float64 en un sistema: Z = arriba, X = dirección de avance de la primera cámara, origen = primera cámara
  P.orient = (res) => {
    const z = LA.normalize(res.up);
    const c0 = res.cams.find(Boolean);
    const xcam = [c0.R[0], c0.R[1], c0.R[2]]; // eje x de la cámara en el mundo
    const x = LA.normalize(LA.sub(xcam, LA.scale(z, LA.dot(xcam, z)))), y = LA.cross(z, x);
    const o = c0.C, pos = res.cloud.pos, n = pos.length / 3, out = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const d = [pos[3*i] - o[0], pos[3*i+1] - o[1], pos[3*i+2] - o[2]];
      out[3*i] = LA.dot(d, x); out[3*i+1] = LA.dot(d, y); out[3*i+2] = LA.dot(d, z);
    }
    return { pos: out, col: res.cloud.col, basis: { x, y, z, o } };
  };

  P.toPLYoriented = (oc, comment = '') => {
    const n = oc.pos.length / 3;
    const header = `ply\nformat binary_little_endian 1.0\ncomment NubeMovil ${comment}\nelement vertex ${n}\nproperty double x\nproperty double y\nproperty double z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n`;
    const hb = new TextEncoder().encode(header), buf = new ArrayBuffer(hb.length + n * 27), dv = new DataView(buf);
    new Uint8Array(buf).set(hb); let o = hb.length;
    for (let i = 0; i < n; i++) {
      dv.setFloat64(o, oc.pos[3*i], true); dv.setFloat64(o + 8, oc.pos[3*i+1], true); dv.setFloat64(o + 16, oc.pos[3*i+2], true);
      dv.setUint8(o + 24, oc.col[3*i]); dv.setUint8(o + 25, oc.col[3*i+1]); dv.setUint8(o + 26, oc.col[3*i+2]); o += 27;
    }
    return buf;
  };

  // LAS 1.2, formato de punto 2 (XYZ + RGB)
  P.toLAS = (oc) => {
    const n = oc.pos.length / 3, HS = 227, PR = 26;
    const buf = new ArrayBuffer(HS + n * PR), dv = new DataView(buf), u8 = new Uint8Array(buf);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { const v = oc.pos[3*i+a]; if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v; }
    if (!n) { min.fill(0); max.fill(0); }
    const sc = 0.0001, off = min.map(v => Math.floor(v));
    u8.set(new TextEncoder().encode('LASF'), 0);
    dv.setUint8(24, 1); dv.setUint8(25, 2);
    u8.set(new TextEncoder().encode('NubeMovil'), 26);
    u8.set(new TextEncoder().encode('NubeMovil PWA'), 58);
    const d = new Date(), doy = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5);
    dv.setUint16(90, doy, true); dv.setUint16(92, d.getFullYear(), true);
    dv.setUint16(94, HS, true); dv.setUint32(96, HS, true); dv.setUint32(100, 0, true);
    dv.setUint8(104, 2); dv.setUint16(105, PR, true); dv.setUint32(107, n, true); dv.setUint32(111, n, true);
    for (let a = 0; a < 3; a++) { dv.setFloat64(131 + 8*a, sc, true); dv.setFloat64(155 + 8*a, off[a], true); }
    dv.setFloat64(179, max[0], true); dv.setFloat64(187, min[0], true); dv.setFloat64(195, max[1], true); dv.setFloat64(203, min[1], true);
    dv.setFloat64(211, max[2], true); dv.setFloat64(219, min[2], true);
    let o = HS;
    for (let i = 0; i < n; i++) {
      for (let a = 0; a < 3; a++) dv.setInt32(o + 4*a, Math.round((oc.pos[3*i+a] - off[a]) / sc), true);
      dv.setUint16(o + 12, 0, true); dv.setUint8(o + 14, 0x09); dv.setUint8(o + 15, 1); dv.setInt8(o + 16, 0); dv.setUint8(o + 17, 0); dv.setUint16(o + 18, 0, true);
      dv.setUint16(o + 20, oc.col[3*i] * 257, true); dv.setUint16(o + 22, oc.col[3*i+1] * 257, true); dv.setUint16(o + 24, oc.col[3*i+2] * 257, true);
      o += PR;
    }
    return buf;
  };
})(typeof self !== 'undefined' ? self : globalThis);

// ---- Georreferenciación con el GPS de las fotos ----
(function (G) {
  'use strict';
  const P = G.Pipeline;
  // WGS84/ETRS89 geográficas -> UTM (fórmulas de Krüger, precisión mm)
  P.toUTM = (lat, lon, zone) => {
    const a = 6378137, f = 1 / 298.257222101, k0 = 0.9996;
    zone = zone || Math.floor((lon + 180) / 6) + 1;
    const lon0 = ((zone - 1) * 6 - 180 + 3) * Math.PI / 180, phi = lat * Math.PI / 180, lam = lon * Math.PI / 180 - lon0;
    const n = f / (2 - f), A = a / (1 + n) * (1 + n * n / 4 + n ** 4 / 64);
    const al = [n / 2 - 2 * n * n / 3 + 5 * n ** 3 / 16, 13 * n * n / 48 - 3 * n ** 3 / 5, 61 * n ** 3 / 240];
    const e2 = f * (2 - f), e = Math.sqrt(e2);
    const t = Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi)));
    const xi = Math.atan2(t, Math.cos(lam)), eta = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
    let E = eta, N = xi;
    for (let j = 1; j <= 3; j++) { E += al[j-1] * Math.cos(2*j*xi) * Math.sinh(2*j*eta); N += al[j-1] * Math.sin(2*j*xi) * Math.cosh(2*j*eta); }
    return { E: 500000 + k0 * A * E, N: (lat < 0 ? 10000000 : 0) + k0 * A * N, zone };
  };

  // Ajusta la nube local (Z arriba) a las posiciones GPS de las cámaras: giro en planta + traslación (+ escala si no hay otra)
  // gps[i] = {lat, lon, alt, acc} por índice de foto. Devuelve null si no hay datos suficientes.
  P.georef = (res, gps) => {
    if (!gps || !res.cams) return null;
    const b = res.basis, pts = [];
    res.cams.forEach((c, i) => {
      const g = gps[i]; if (!c || !g || !(g.acc < 50)) return;
      const d = [c.C[0] - b.o[0], c.C[1] - b.o[1], c.C[2] - b.o[2]];
      const L = [d[0]*b.x[0] + d[1]*b.x[1] + d[2]*b.x[2], d[0]*b.y[0] + d[1]*b.y[1] + d[2]*b.y[2], d[0]*b.z[0] + d[1]*b.z[1] + d[2]*b.z[2]];
      pts.push({ L, g, w: 1 / Math.max(1, g.acc) ** 2 });
    });
    if (pts.length < 3) return null;
    const lonM = pts.reduce((s, p) => s + p.g.lon, 0) / pts.length, latM = pts.reduce((s, p) => s + p.g.lat, 0) / pts.length;
    const zone = Math.floor((lonM + 180) / 6) + 1;
    pts.forEach(p => { const u = P.toUTM(p.g.lat, p.g.lon, zone); p.U = [u.E, u.N, p.g.alt]; });
    const W = pts.reduce((s, p) => s + p.w, 0);
    const mL = [0, 1].map(k => pts.reduce((s, p) => s + p.w * p.L[k], 0) / W), mU = [0, 1].map(k => pts.reduce((s, p) => s + p.w * p.U[k], 0) / W);
    // número complejo a = Σ w·conj(zL)·zU / Σ w·|zL|²
    let re = 0, im = 0, den = 0;
    for (const p of pts) { const x = p.L[0] - mL[0], y = p.L[1] - mL[1], X = p.U[0] - mU[0], Y = p.U[1] - mU[1];
      re += p.w * (x * X + y * Y); im += p.w * (x * Y - y * X); den += p.w * (x * x + y * y); }
    const theta = Math.atan2(im, re);
    let s = res.scaled ? 1 : (den > 0 ? Math.hypot(re, im) / den : 1);
    // error relativo previsto de escala/rumbo con este recorrido; si es grande, no se usa la escala del GPS
    let ext0 = 0; for (const p of pts) for (const q of pts) ext0 = Math.max(ext0, Math.hypot(p.L[0] - q.L[0], p.L[1] - q.L[1]));
    const accM0 = pts.reduce((a, p) => a + p.g.acc, 0) / pts.length;
    const rel0 = ext0 > 0 ? 3.5 * accM0 / (Math.sqrt(pts.length) * ext0 * s) : Infinity;
    const gpsScaleRejected = !res.scaled && rel0 > 0.2;
    if (gpsScaleRejected) s = 1;
    const c = Math.cos(theta), sn = Math.sin(theta);
    const tE = mU[0] - s * (c * mL[0] - sn * mL[1]), tN = mU[1] - s * (sn * mL[0] + c * mL[1]);
    const alts = pts.filter(p => p.g.alt != null && isFinite(p.g.alt));
    const tZ = alts.length ? alts.map(p => p.g.alt - s * p.L[2]).sort((a, b) => a - b)[alts.length >> 1] : 0;
    let ss = 0, ext = 0;
    for (const p of pts) { const E = s * (c * p.L[0] - sn * p.L[1]) + tE, N = s * (sn * p.L[0] + c * p.L[1]) + tN; ss += (E - p.U[0]) ** 2 + (N - p.U[1]) ** 2; }
    for (const p of pts) for (const q of pts) ext = Math.max(ext, s * Math.hypot(p.L[0] - q.L[0], p.L[1] - q.L[1]));
    const rms = Math.sqrt(ss / pts.length), accM = pts.reduce((a, p) => a + p.g.acc, 0) / pts.length;
    const sig = Math.max(rms, accM), errH = sig / Math.sqrt(pts.length), rel = ext > 0 ? 3.5 * sig / (Math.sqrt(pts.length) * ext) : Infinity;
    return { zone, epsg: (zone >= 28 && zone <= 38 && latM > 0) ? 25800 + zone : (latM >= 0 ? 32600 : 32700) + zone,
      datum: (zone >= 28 && zone <= 38 && latM > 0) ? 'ETRS89' : 'WGS84', s, theta, tE, tN, tZ, hasAlt: alts.length > 0,
      n: pts.length, rms, extent: ext, posErr: errH, yawErrDeg: Math.min(180, rel * 180 / Math.PI),
      scaleErr: !res.scaled && !gpsScaleRejected ? rel : null, scaleFromGPS: !res.scaled && !gpsScaleRejected, gpsScaleRejected,
      reliable: rel < 0.35 };
  };
  P.applyGeoref = (pos, g) => {
    const out = new Float64Array(pos.length), c = Math.cos(g.theta), sn = Math.sin(g.theta), s = g.s;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i+1], z = pos[i+2];
      out[i] = s * (c * x - sn * y) + g.tE; out[i+1] = s * (sn * x + c * y) + g.tN; out[i+2] = s * z + g.tZ;
    }
    return out;
  };

  // LAS con VLR GeoKeyDirectory (EPSG) para que QGIS/CloudCompare reconozcan el sistema de referencia
  const toLASplain = P.toLAS;
  P.toLAS = (oc, opts = {}) => {
    if (!opts.epsg) return toLASplain(oc);
    const base = new Uint8Array(toLASplain(oc)), HS = 227, VH = 54, keys = [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, opts.epsg];
    const vlrLen = keys.length * 2, off = HS + VH + vlrLen;
    const out = new Uint8Array(base.length + VH + vlrLen), dv = new DataView(out.buffer);
    out.set(base.subarray(0, HS), 0); out.set(base.subarray(HS), off);
    dv.setUint32(96, off, true); dv.setUint32(100, 1, true);
    out.set(new TextEncoder().encode('LASF_Projection'), HS + 2); dv.setUint16(HS + 18, 34735, true); dv.setUint16(HS + 20, vlrLen, true);
    out.set(new TextEncoder().encode('GeoKeyDirectoryTag'), HS + 22);
    keys.forEach((k, i) => dv.setUint16(HS + VH + 2 * i, k, true));
    return out.buffer;
  };
})(typeof self !== 'undefined' ? self : globalThis);
