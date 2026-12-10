// Densificación: rectificación calibrada de pares vecinos + SGM (census) + reproyección a 3D.
(function (G) {
  'use strict';
  const LA = G.LA, Geo = G.Geo;
  const Dense = {};

  // Remuestreo bilineal por homografía inversa: para cada píxel destino, Hinv lo lleva al origen.
  function warp(src, w, h, ch, Hinv, ow, oh) {
    const out = new Uint8ClampedArray(ow * oh * ch), valid = new Uint8Array(ow * oh);
    for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
      const X = Hinv[0]*x + Hinv[1]*y + Hinv[2], Y = Hinv[3]*x + Hinv[4]*y + Hinv[5], Z = Hinv[6]*x + Hinv[7]*y + Hinv[8];
      if (Z <= 0) continue;
      const u = X / Z, v = Y / Z;
      if (u < 0 || v < 0 || u >= w - 1 || v >= h - 1) continue;
      const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0, i = y * ow + x;
      valid[i] = 1;
      for (let c = 0; c < ch; c++) {
        const a = src[(y0*w+x0)*ch+c], b = src[(y0*w+x0+1)*ch+c], d = src[((y0+1)*w+x0)*ch+c], e = src[((y0+1)*w+x0+1)*ch+c];
        out[i*ch+c] = (a*(1-fx)+b*fx)*(1-fy) + (d*(1-fx)+e*fx)*fy;
      }
    }
    return { img: out, valid };
  }

  function census(img, valid, w, h) { // 5×5 -> 24 bits
    const c = new Int32Array(w * h);
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
      const i = y * w + x, v = img[i]; let bits = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        if (!dx && !dy) continue; bits = (bits << 1) | (img[i + dy * w + dx] < v ? 1 : 0);
      }
      c[i] = valid[i] ? bits : -1;
    }
    for (let i = 0; i < w * h; i++) { const y = (i / w) | 0, x = i % w; if (y < 2 || y >= h - 2 || x < 2 || x >= w - 2) c[i] = -1; }
    return c;
  }
  const POP = new Uint8Array(256); for (let i = 0; i < 256; i++) POP[i] = (i & 1) + POP[i >> 1];
  const pop24 = (v) => POP[v & 255] + POP[(v >> 8) & 255] + POP[(v >> 16) & 255];

  // SGM con 4 caminos. Devuelve disparidad (Float32, NaN = inválido)
  Dense.sgm = (gL, vL, gR, vR, w, h, dmin, nd, P1 = 3, P2 = 24) => {
    const cL = census(gL, vL, w, h), cR = census(gR, vR, w, h);
    const C = new Uint8Array(w * h * nd);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, a = cL[i], base = i * nd;
      for (let k = 0; k < nd; k++) {
        const xr = x - dmin - k;
        if (a < 0 || xr < 0 || xr >= w) { C[base + k] = 24; continue; }
        const b = cR[y * w + xr]; C[base + k] = b < 0 ? 24 : pop24(a ^ b);
      }
    }
    const S = new Uint16Array(w * h * nd);
    const prev = new Uint16Array(nd), cur = new Uint16Array(nd);
    const pathLine = (start, step, len) => { // agrega un camino 1D
      let pi = start, minPrev = 0;
      for (let k = 0; k < nd; k++) { prev[k] = C[pi * nd + k]; S[pi * nd + k] += prev[k]; }
      minPrev = Math.min(...prev);
      for (let s = 1; s < len; s++) {
        const i = start + s * step, gI = Math.abs(gL[i] - gL[i - step]);
        const p2 = gI > 12 ? Math.max(P1 + 1, P2 >> 1) : P2;
        let mn = 65535;
        for (let k = 0; k < nd; k++) {
          let v = prev[k];
          if (k > 0 && prev[k-1] + P1 < v) v = prev[k-1] + P1;
          if (k < nd - 1 && prev[k+1] + P1 < v) v = prev[k+1] + P1;
          if (minPrev + p2 < v) v = minPrev + p2;
          v = C[i * nd + k] + v - minPrev;
          cur[k] = v; if (v < mn) mn = v;
        }
        for (let k = 0; k < nd; k++) { prev[k] = cur[k]; S[i * nd + k] += cur[k]; }
        minPrev = mn;
      }
    };
    for (let y = 0; y < h; y++) { pathLine(y * w, 1, w); pathLine(y * w + w - 1, -1, w); }
    for (let x = 0; x < w; x++) { pathLine(x, w, h); pathLine((h - 1) * w + x, -w, h); }

    const disp = new Float32Array(w * h).fill(NaN), dR = new Int32Array(w * h).fill(-1);
    // disparidad de la imagen derecha (aprox.) para la comprobación izquierda-derecha
    for (let y = 0; y < h; y++) for (let xr = 0; xr < w; xr++) {
      let best = 65535, bk = -1;
      for (let k = 0; k < nd; k++) { const xl = xr + dmin + k; if (xl >= w) break; const v = S[(y*w+xl)*nd+k]; if (v < best) { best = v; bk = k; } }
      dR[y * w + xr] = bk;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (!vL[i]) continue;
      const b = i * nd; let best = 65535, bk = -1;
      for (let k = 0; k < nd; k++) if (S[b + k] < best) { best = S[b + k]; bk = k; }
      if (bk <= 0 || bk >= nd - 1) continue;
      // unicidad
      let second = 65535; for (let k = 0; k < nd; k++) if (Math.abs(k - bk) > 1 && S[b + k] < second) second = S[b + k];
      if (second * 0.95 < best) continue;
      if (C[b + bk] >= 24) continue;
      const xr = x - dmin - bk; if (xr < 0 || Math.abs(dR[y * w + xr] - bk) > 1) continue;
      const c0 = S[b + bk - 1], c1 = S[b + bk], c2 = S[b + bk + 1], den = c0 - 2 * c1 + c2;
      disp[i] = dmin + bk + (den > 0 ? (c0 - c2) / (2 * den) : 0);
    }
    return speckle(disp, w, h, 1.0, Math.max(40, (w * h / 2500) | 0));
  };

  // Elimina regiones conexas pequeñas de disparidad similar
  function speckle(d, w, h, maxDiff, minSize) {
    const lab = new Int32Array(w * h).fill(-1), stack = new Int32Array(w * h);
    let L = 0;
    for (let s = 0; s < w * h; s++) {
      if (lab[s] >= 0 || isNaN(d[s])) continue;
      let top = 0; stack[top++] = s; lab[s] = L; const members = [];
      while (top) {
        const i = stack[--top]; members.push(i);
        const x = i % w, y = (i / w) | 0;
        const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
        for (const j of nb) if (j >= 0 && lab[j] < 0 && !isNaN(d[j]) && Math.abs(d[j] - d[i]) <= maxDiff) { lab[j] = L; stack[top++] = j; }
      }
      if (members.length < minSize) for (const i of members) d[i] = NaN;
      L++;
    }
    return d;
  }

  // Densifica un par (i,j). img: {rgba, gray, w, h} a resolución densa; K escalada a esa resolución.
  Dense.pair = (imgI, imgJ, camI, camJ, K, depthRange, opts = {}) => {
    const w = imgI.w, h = imgI.h;
    // pose relativa: X_j = Rrel X_i + trel
    const Rrel = LA.mul3(camJ.R, LA.t3(camI.R)), trel = LA.sub(camJ.t, LA.mv3(Rrel, camI.t));
    const c2 = LA.scale(LA.mtv3(Rrel, trel), -1), B = LA.norm(c2);
    const e1 = LA.normalize(c2);
    const zAvg = LA.normalize(LA.add([0, 0, 1], LA.mtv3(Rrel, [0, 0, 1])));
    const e2 = LA.normalize(LA.cross(zAvg, e1)), e3 = LA.cross(e1, e2);
    const Rr = Float64Array.from([...e1, ...e2, ...e3]);            // cam_i -> rect
    const R1 = Rr, R2 = LA.mul3(Rr, LA.t3(Rrel));                    // cam -> rect
    const Kin = Float64Array.from([K.f, 0, K.cx, 0, K.f, K.cy, 0, 0, 1]), Kinv = LA.inv3(Kin);
    // principal point rectificado: centrar los centros ópticos de ambas imágenes
    const ctr = (R) => { const p = LA.mv3(R, LA.mv3(Kinv, [K.cx, K.cy, 1])); return [K.f * p[0] / p[2], K.f * p[1] / p[2]]; };
    const a = ctr(R1), b = ctr(R2);
    const cxn = w / 2 - (a[0] + b[0]) / 2, cyn = h / 2 - (a[1] + b[1]) / 2;
    const Kn = Float64Array.from([K.f, 0, cxn, 0, K.f, cyn, 0, 0, 1]), Kninv = LA.inv3(Kn);
    const Hinv1 = LA.mul3(LA.mul3(Kin, LA.t3(R1)), Kninv), Hinv2 = LA.mul3(LA.mul3(Kin, LA.t3(R2)), Kninv);
    const gL = warp(imgI.gray, w, h, 1, Hinv1, w, h), gR = warp(imgJ.gray, w, h, 1, Hinv2, w, h);
    const colL = warp(imgI.rgba, w, h, 4, Hinv1, w, h).img;
    // rango de disparidad a partir del rango de profundidad
    const [zmin, zmax] = depthRange;
    let dmin = Math.max(0, Math.floor(K.f * B / zmax) - 2), dmax = Math.ceil(K.f * B / zmin) + 2;
    let nd = Math.min(opts.maxDisp || 160, dmax - dmin + 1);
    if (nd < 8) nd = 8;
    const disp = Dense.sgm(gL.img, gL.valid, gR.img, gR.valid, w, h, dmin, nd);
    // reproyección
    const RrT = LA.t3(Rr), out = [];
    const step = opts.step || 1;
    for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
      const d = disp[y * w + x]; if (!(d >= (opts.minDispPx || 3))) continue; // disparidad pequeña = profundidad muy imprecisa (estelas)
      const Z = K.f * B / d; if (Z < zmin * 0.7 || Z > zmax * 1.4) continue;
      const pr = [(x - cxn) * Z / K.f, (y - cyn) * Z / K.f, Z];
      const pc = LA.mv3(RrT, pr);                                        // cam_i
      const Xw = LA.mtv3(camI.R, LA.sub(pc, camI.t));                    // mundo
      const k = (y * w + x) * 4;
      out.push(Xw[0], Xw[1], Xw[2], colL[k], colL[k + 1], colL[k + 2]);
    }
    return { points: Float32Array.from(out), disp, w, h, B, dmin, nd }; // Float32: un tercio de memoria que un array de JS
  };

  // Fusión por rejilla de vóxeles
  // Clave numérica de una celda (enteros de ±2^16 por eje: 51 bits, exacta en un double). Las claves de texto
  // ocupaban ~10 veces más memoria y con cientos de mapas de profundidad el móvil se quedaba sin ella.
  const OFF = 65536, SP = 131072;
  const cellKey = (ix, iy, iz) => (ix < -OFF || ix >= OFF || iy < -OFF || iy >= OFF || iz < -OFF || iz >= OFF) ? null : ((ix + OFF) * SP + (iy + OFF)) * SP + (iz + OFF);
  Dense.cellKey = cellKey;

  // Tabla hash de claves numéricas (direccionamiento abierto en arrays tipados): ~24 bytes por entrada frente a
  // ~100 de un Map con claves double (cada clave es un número en el montón de JS).
  class NumHash {
    constructor(cap = 1 << 16) { this.cap = cap; this.mask = cap - 1; this.k = new Float64Array(cap).fill(-1); this.v = new Int32Array(cap); this.n = 0; }
    slot(key) { const lo = key % 4294967296, hi = (key - lo) / 4294967296; let h = (Math.imul(lo | 0, 0x9E3779B1) ^ Math.imul(hi | 0, 0x85EBCA77)) & this.mask;
      while (this.k[h] !== -1 && this.k[h] !== key) h = (h + 1) & this.mask; return h; }
    get(key) { const h = this.slot(key); return this.k[h] === key ? this.v[h] : -1; }
    set(key, val) {
      if ((this.n + 1) * 2 > this.cap) { const ok = this.k, ov = this.v; this.cap *= 2; this.mask = this.cap - 1; this.k = new Float64Array(this.cap).fill(-1); this.v = new Int32Array(this.cap); this.n = 0;
        for (let i = 0; i < ok.length; i++) if (ok[i] !== -1) this.set(ok[i], ov[i]); }
      const h = this.slot(key); if (this.k[h] !== key) { this.k[h] = key; this.n++; } this.v[h] = val;
    }
  }
  Dense.NumHash = NumHash;

  // Compacta un mapa de profundidad a un punto medio por vóxel fino (x,y,z,r,g,b,peso). La fusión da el mismo
  // resultado (la media cae en el mismo vóxel y el peso conserva el recuento) con mucha menos memoria.
  Dense.compact = (pts, voxel) => {
    const inv = 1 / voxel, map = new Map(); let n = 0, acc = new Float64Array(Math.max(7, (pts.length / 6) * 7));
    for (let i = 0; i < pts.length; i += 6) {
      const key = cellKey(Math.floor(pts[i]*inv), Math.floor(pts[i+1]*inv), Math.floor(pts[i+2]*inv)); if (key === null) continue;
      let a = map.get(key); if (a === undefined) { a = n++; map.set(key, a); }
      const o = a * 7; for (let c = 0; c < 6; c++) acc[o + c] += pts[i + c]; acc[o + 6]++;
    }
    const out = new Float32Array(n * 7);
    for (let a = 0; a < n; a++) { const o = a * 7, w = acc[o + 6]; for (let c = 0; c < 6; c++) out[o + c] = acc[o + c] / w; out[o + 6] = w; }
    return out;
  };

  // chunks: mapas compactados (7 valores por punto, el último es el peso)
  Dense.voxelFuse = (chunks, voxel, minVotes = 1, coarse = 6) => {
    // minVotes = nº de mapas de profundidad DISTINTOS que deben coincidir (consistencia multivista), medido en
    // celdas gruesas (coarse × vóxel) para tolerar el ruido. Un par con la profundidad mal estimada no tiene
    // apoyo de los demás y se descarta (bloques desplazados, estelas). La nube se guarda a resolución fina.
    // Memoria: acumuladores en arrays tipados (xyz en Float64, color y peso en Float32) que crecen ×1,5; índices
    // en tablas hash compactas (un Map de JS gasta mucho más y no admite más de 16,7 millones de entradas); cada mapa de profundidad
    // se suelta (chunks[ci] = null) en cuanto se ha sumado.
    // Dos pasadas: 1) votos por celda gruesa; 2) solo se acumulan los vóxeles finos de celdas con votos suficientes
    // (la mayoría de los vóxeles que luego se descartarían ni se crean).
    const inv = 1 / voxel, invC = inv / coarse, votes = new NumHash(1 << 14);
    let vcap = 1 << 14, nv = 0, vLast = new Int32Array(vcap), vCnt = new Int32Array(vcap);
    const grow = (a, len) => { const b = new a.constructor(len); b.set(a); return b; };
    for (let ci = 0; ci < chunks.length; ci++) {
      const pts = chunks[ci]; if (!pts) continue;
      for (let i = 0; i < pts.length; i += 7) {
        const kc = cellKey(Math.floor(pts[i]*invC), Math.floor(pts[i+1]*invC), Math.floor(pts[i+2]*invC)); if (kc === null) continue;
        let v = votes.get(kc);
        if (v < 0) { if (nv === vcap) { vcap = Math.ceil(vcap * 1.5); vLast = grow(vLast, vcap); vCnt = grow(vCnt, vcap); } v = nv++; vLast[v] = -1; vCnt[v] = 0; votes.set(kc, v); }
        if (vLast[v] !== ci) { vLast[v] = ci; vCnt[v]++; }
      }
    }
    vLast = null;
    const map = new NumHash();
    let cap = 1 << 16, n = 0, xyz = new Float64Array(cap * 3), cw = new Float32Array(cap * 4), cIdx = new Int32Array(cap);
    for (let ci = 0; ci < chunks.length; ci++) {
      const pts = chunks[ci]; if (!pts) continue;
      for (let i = 0; i < pts.length; i += 7) {
        const key = cellKey(Math.floor(pts[i]*inv), Math.floor(pts[i+1]*inv), Math.floor(pts[i+2]*inv)); if (key === null) continue;
        let a = map.get(key);
        if (a < 0) {
          const kc = cellKey(Math.floor(pts[i]*invC), Math.floor(pts[i+1]*invC), Math.floor(pts[i+2]*invC)), v = kc === null ? -1 : votes.get(kc);
          if (v < 0 || vCnt[v] < minVotes) continue;
          if (n === cap) { cap = Math.ceil(cap * 1.5); xyz = grow(xyz, cap * 3); cw = grow(cw, cap * 4); cIdx = grow(cIdx, cap); }
          a = n++; cIdx[a] = v; map.set(key, a);
        }
        const wt = pts[i + 6], o3 = a * 3, o4 = a * 4;
        xyz[o3] += pts[i] * wt; xyz[o3 + 1] += pts[i + 1] * wt; xyz[o3 + 2] += pts[i + 2] * wt;
        cw[o4] += pts[i + 3] * wt; cw[o4 + 1] += pts[i + 4] * wt; cw[o4 + 2] += pts[i + 5] * wt; cw[o4 + 3] += wt;
      }
      chunks[ci] = null;
    }
    const keep = (a) => !(vCnt[cIdx[a]] < minVotes || (minVotes > 1 && cw[a * 4 + 3] < 2));
    let m = 0; for (let a = 0; a < n; a++) if (keep(a)) m++;
    const pos = new Float32Array(m * 3), col = new Uint8Array(m * 3); let k = 0;
    for (let a = 0; a < n; a++) { if (!keep(a)) continue; const c = cw[a * 4 + 3];
      for (let d = 0; d < 3; d++) { pos[k * 3 + d] = xyz[a * 3 + d] / c; col[k * 3 + d] = Math.round(cw[a * 4 + d] / c); } k++; }
    return { pos, col };
  };

  // Consistencia entre mapas de profundidad: fracción de los puntos de cada mapa que caen en celdas
  // (de tamaño cell) ocupadas también por algún otro mapa. Un mapa con la pose mal estimada queda desplazado
  // respecto al resto y su acuerdo es bajo. Es una fracción: basta con una muestra de hasta 20.000 puntos por mapa.
  Dense.agreement = (chunks, cell, keep = null, maxPts = 20000) => {
    const inv = 1 / cell, owner = new NumHash(), keys = [];
    chunks.forEach((pts, ci) => {
      const seen = new NumHash(1 << 12), ks = [], np = pts.length / 7, st = Math.max(1, Math.floor(np / maxPts)) * 7;
      for (let i = 0; i < pts.length; i += st) if (!keep || keep(pts[i], pts[i+1], pts[i+2])) {
        const k = cellKey(Math.floor(pts[i]*inv), Math.floor(pts[i+1]*inv), Math.floor(pts[i+2]*inv)); if (k === null || seen.get(k) >= 0) continue;
        seen.set(k, 1); ks.push(k);
      }
      for (const k of ks) { const o = owner.get(k); if (o === -1) owner.set(k, ci); else if (o !== ci && o !== -2) owner.set(k, -2); }
      keys.push(Float64Array.from(ks)); });
    return keys.map(ks => { if (ks.length < 50) return 1; let a = 0; for (const k of ks) if (owner.get(k) === -2) a++; return a / ks.length; });
  };

  G.Dense = Dense;
})(typeof self !== 'undefined' ? self : globalThis);
