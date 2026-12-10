// Solver mínimo de 5 puntos para la matriz esencial (variable oculta, tipo Li-Hartley).
// E = x·X + y·Y + z·Z + W (espacio nulo de 5 restricciones epipolares). Las 10 ecuaciones cúbicas
// (det E = 0 y 2·E·Eᵀ·E − tr(E·Eᵀ)·E = 0) se escriben como C(z)·[x³,y³,x²y,xy²,x²,y²,xy,x,y,1] = 0;
// det C(z) es un polinomio de grado 10 en z que se interpola en las raíces de la unidad (bien condicionado).
(function (G) {
  const LA = G.LA;
  // monomios en x,y,z de grado ≤3: índice por exponentes
  const MON = []; const IDX = {};
  for (let d = 0; d <= 3; d++) for (let a = d; a >= 0; a--) for (let b = d - a; b >= 0; b--) { const c = d - a - b; IDX[a + ',' + b + ',' + c] = MON.length; MON.push([a, b, c]); }
  const NM = MON.length; // 20
  const MUL = []; // tabla de productos
  for (let i = 0; i < NM; i++) { MUL.push([]); for (let j = 0; j < NM; j++) { const k = IDX[(MON[i][0] + MON[j][0]) + ',' + (MON[i][1] + MON[j][1]) + ',' + (MON[i][2] + MON[j][2])]; MUL[i].push(k === undefined ? -1 : k); } }
  const pmul = (p, q) => { const r = new Float64Array(NM);
    for (let i = 0; i < NM; i++) { const a = p[i]; if (!a) continue; for (let j = 0; j < NM; j++) { const b = q[j]; if (b) r[MUL[i][j]] += a * b; } } return r; };
  const padd = (p, q, s = 1) => { const r = new Float64Array(NM); for (let i = 0; i < NM; i++) r[i] = p[i] + s * q[i]; return r; };
  const ix = IDX['1,0,0'], iy = IDX['0,1,0'], iz = IDX['0,0,1'], i1 = IDX['0,0,0'];
  // columnas x,y: [x³,y³,x²y,xy²,x²,y²,xy,x,y,1]
  const XY = [[3,0],[0,3],[2,1],[1,2],[2,0],[0,2],[1,1],[1,0],[0,1],[0,0]];
  const CIDX = XY.map(([a, b]) => [0, 1, 2, 3].map(c => (c + a + b <= 3 ? IDX[a+','+b+','+c] : -1)));
  // acumula s·p·q en r (sin reservar memoria)
  const macc = (r, p, q, sgn = 1) => { for (let i = 0; i < NM; i++) { const a = p[i]; if (!a) continue; const row = MUL[i]; for (let j = 0; j < NM; j++) { const b = q[j]; if (b) r[row[j]] += sgn * a * b; } } };

  // complejos mínimos
  const cdet = (re, im, n) => { // determinante complejo por eliminación con pivoteo
    let dr = 1, di = 0;
    for (let c = 0; c < n; c++) {
      let p = c, best = 0; for (let r = c; r < n; r++) { const m = re[r*n+c]**2 + im[r*n+c]**2; if (m > best) { best = m; p = r; } }
      if (best === 0) return [0, 0];
      if (p !== c) { for (let k = 0; k < n; k++) { let t = re[c*n+k]; re[c*n+k] = re[p*n+k]; re[p*n+k] = t; t = im[c*n+k]; im[c*n+k] = im[p*n+k]; im[p*n+k] = t; } dr = -dr; di = -di; }
      const pr = re[c*n+c], pi = im[c*n+c];
      const ndr = dr*pr - di*pi, ndi = dr*pi + di*pr; dr = ndr; di = ndi;
      const den = pr*pr + pi*pi;
      for (let r = c + 1; r < n; r++) {
        const ar = re[r*n+c], ai = im[r*n+c]; if (!ar && !ai) continue;
        const fr = (ar*pr + ai*pi) / den, fi = (ai*pr - ar*pi) / den;
        for (let k = c; k < n; k++) { const br = re[c*n+k], bi = im[c*n+k]; re[r*n+k] -= fr*br - fi*bi; im[r*n+k] -= fr*bi + fi*br; }
      }
    }
    return [dr, di];
  };
  // raíces de polinomio (coef. ascendentes) por Durand-Kerner
  const roots = (c) => {
    let n = c.length - 1; const mx = Math.max(...c.map(Math.abs));
    while (n > 0 && Math.abs(c[n]) < 1e-10 * mx) n--;
    if (n < 1) return [];
    const a = c.slice(0, n + 1).map(v => v / c[n]);
    const R = Math.max(1, ...a.slice(0, n).map(Math.abs)) ;
    let zr = [], zi = [];
    for (let k = 0; k < n; k++) { const t = 2 * Math.PI * k / n + 0.4; zr.push(R * Math.cos(t)); zi.push(R * Math.sin(t)); }
    for (let it = 0; it < 500; it++) {
      let delta = 0;
      for (let k = 0; k < n; k++) {
        let pr = 1, pi = 0; // Horner
        for (let j = n - 1; j >= 0; j--) { const tr = pr*zr[k] - pi*zi[k] + a[j], ti = pr*zi[k] + pi*zr[k]; pr = tr; pi = ti; }
        let qr = 1, qi = 0;
        for (let j = 0; j < n; j++) if (j !== k) { const dr = zr[k]-zr[j], di = zi[k]-zi[j]; const tr = qr*dr - qi*di, ti = qr*di + qi*dr; qr = tr; qi = ti; }
        const den = qr*qr + qi*qi || 1e-300, wr = (pr*qr + pi*qi) / den, wi = (pi*qr - pr*qi) / den;
        zr[k] -= wr; zi[k] -= wi; delta = Math.max(delta, Math.abs(wr) + Math.abs(wi));
      }
      if (delta < 1e-12 * R) break;
    }
    const out = [];
    for (let k = 0; k < n; k++) if (Math.abs(zi[k]) < 1e-4 * Math.max(1, Math.abs(zr[k]))) out.push(zr[k]);
    return out;
  };

  // p1,p2: arrays de 5 puntos normalizados [x,y]. Devuelve lista de E (Float64Array 9, x2ᵀ E x1 = 0)
  // espacio nulo de una matriz r×n (r<n) por eliminación gaussiana con pivoteo completo por filas
  const nullSpace = (M, r, n, pc = n) => {
    const A = Float64Array.from(M), piv = [];
    let row = 0;
    for (let c = 0; c < pc && row < r; c++) {
      let p = -1, best = 1e-12; for (let i = row; i < r; i++) if (Math.abs(A[i*n+c]) > best) { best = Math.abs(A[i*n+c]); p = i; }
      if (p < 0) continue;
      if (p !== row) for (let k = 0; k < n; k++) { const t = A[row*n+k]; A[row*n+k] = A[p*n+k]; A[p*n+k] = t; }
      const d = A[row*n+c]; for (let k = 0; k < n; k++) A[row*n+k] /= d;
      for (let i = 0; i < r; i++) if (i !== row) { const f = A[i*n+c]; if (f) for (let k = 0; k < n; k++) A[i*n+k] -= f * A[row*n+k]; }
      piv.push(c); row++;
    }
    const free = []; for (let c = 0; c < n; c++) if (!piv.includes(c)) free.push(c);
    return free.map(fc => { const v = new Float64Array(n); v[fc] = 1; piv.forEach((pc, i) => { v[pc] = -A[i*n+fc]; }); return v; });
  };
  const solve5 = (p1, p2) => {
    const Q = new Float64Array(45);
    for (let k = 0; k < 5; k++) {
      const [x1, y1] = p1[k], [x2, y2] = p2[k], q = [x2*x1, x2*y1, x2, y2*x1, y2*y1, y2, x1, y1, 1];
      for (let i = 0; i < 9; i++) Q[k*9+i] = q[i];
    }
    const B = nullSpace(Q, 5, 9); if (B.length !== 4) return [];
    for (let a = 0; a < 4; a++) { // ortonormalizar (Gram-Schmidt): mejor condicionado
      for (let b = 0; b < a; b++) { let d = 0; for (let i = 0; i < 9; i++) d += B[a][i] * B[b][i]; for (let i = 0; i < 9; i++) B[a][i] -= d * B[b][i]; }
      let nn = 0; for (let i = 0; i < 9; i++) nn += B[a][i] ** 2; nn = Math.sqrt(nn); for (let i = 0; i < 9; i++) B[a][i] /= nn;
    }
    // E como matriz de polinomios lineales
    const Ep = []; for (let e = 0; e < 9; e++) { const p = new Float64Array(NM); p[ix] = B[0][e]; p[iy] = B[1][e]; p[iz] = B[2][e]; p[i1] = B[3][e]; Ep.push(p); }
    const eqs = [];
    // det(E)
    const m = (r, c) => Ep[r*3+c];
    // det(E) = Σ e0j · cofactor
    const det = new Float64Array(NM);
    const C0 = new Float64Array(NM); macc(C0, m(1,1), m(2,2)); macc(C0, m(1,2), m(2,1), -1); macc(det, m(0,0), C0);
    const C1 = new Float64Array(NM); macc(C1, m(1,0), m(2,2)); macc(C1, m(1,2), m(2,0), -1); macc(det, m(0,1), C1, -1);
    const C2 = new Float64Array(NM); macc(C2, m(1,0), m(2,1)); macc(C2, m(1,1), m(2,0), -1); macc(det, m(0,2), C2);
    eqs.push(det);
    const EEt = []; for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { const s2 = new Float64Array(NM); for (let k = 0; k < 3; k++) macc(s2, m(r,k), m(c,k)); EEt.push(s2); }
    const tr = new Float64Array(NM); for (let i = 0; i < NM; i++) tr[i] = EEt[0][i] + EEt[4][i] + EEt[8][i];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const s2 = new Float64Array(NM); for (let k = 0; k < 3; k++) macc(s2, EEt[r*3+k], m(k,c), 2);
      macc(s2, tr, m(r,c), -1); eqs.push(s2);
    }
    // C(z): para cada ecuación y monomio xy, polinomio en z (coef. ascendentes, hasta grado 3)
    const C = eqs.map(eq => CIDX.map(ix4 => [ix4[0] >= 0 ? eq[ix4[0]] : 0, ix4[1] >= 0 ? eq[ix4[1]] : 0, ix4[2] >= 0 ? eq[ix4[2]] : 0, ix4[3] >= 0 ? eq[ix4[3]] : 0]));
    // det C(z) en 11 raíces de la unidad → coeficientes por DFT inversa
    const N = 11, dr = [], di = [];
    for (let k = 0; k < N; k++) {
      const t = 2 * Math.PI * k / N, wr = Math.cos(t), wi = Math.sin(t);
      const pw = [[1,0],[wr,wi]]; pw.push([pw[1][0]*wr - pw[1][1]*wi, pw[1][0]*wi + pw[1][1]*wr]); pw.push([pw[2][0]*wr - pw[2][1]*wi, pw[2][0]*wi + pw[2][1]*wr]);
      const re = new Float64Array(100), im = new Float64Array(100);
      for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) { const pz = C[r][c]; let sr = 0, si = 0; for (let d = 0; d < 4; d++) { sr += pz[d]*pw[d][0]; si += pz[d]*pw[d][1]; } re[r*10+c] = sr; im[r*10+c] = si; }
      const [a, b] = cdet(re, im, 10); dr.push(a); di.push(b);
    }
    const coef = [];
    for (let j = 0; j < N; j++) { let s = 0; for (let k = 0; k < N; k++) { const t = -2 * Math.PI * j * k / N; s += dr[k]*Math.cos(t) - di[k]*Math.sin(t); } coef.push(s / N); }
    const out = [];
    for (const z of roots(coef)) {
      const rows = C.map(row => row.map(pz => pz[0] + z*(pz[1] + z*(pz[2] + z*pz[3]))));
      const ns = nullSpace(rows.flat(), 10, 10, 9); const v = ns[ns.length - 1]; if (!v) continue;
      if (Math.abs(v[9]) < 1e-12) continue;
      const x = v[7] / v[9], y = v[8] / v[9];
      const E = new Float64Array(9); for (let e = 0; e < 9; e++) E[e] = x*B[0][e] + y*B[1][e] + z*B[2][e] + B[3][e];
      const n = Math.hypot(...E); if (!(n > 0)) continue; for (let e = 0; e < 9; e++) E[e] /= n;
      out.push(E);
    }
    return out;
  };
  G.Geo.solve5 = solve5; G.Geo.V5 = 'v22';
})(typeof self !== 'undefined' ? self : globalThis);
