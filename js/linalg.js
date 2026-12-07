// Álgebra lineal mínima para geometría multivista (matrices como arrays planos, fila mayor).
(function (G) {
  'use strict';
  const LA = {};

  LA.matmul = (A, B, n, m, p) => { // A n×m, B m×p
    const C = new Float64Array(n * p);
    for (let i = 0; i < n; i++) for (let k = 0; k < m; k++) {
      const a = A[i * m + k]; if (a === 0) continue;
      for (let j = 0; j < p; j++) C[i * p + j] += a * B[k * p + j];
    }
    return C;
  };
  LA.transpose = (A, n, m) => { const T = new Float64Array(n * m); for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) T[j * n + i] = A[i * m + j]; return T; };
  LA.mul3 = (A, B) => LA.matmul(A, B, 3, 3, 3);
  LA.t3 = (A) => LA.transpose(A, 3, 3);
  LA.mv3 = (A, v) => [A[0]*v[0]+A[1]*v[1]+A[2]*v[2], A[3]*v[0]+A[4]*v[1]+A[5]*v[2], A[6]*v[0]+A[7]*v[1]+A[8]*v[2]];
  LA.mtv3 = (A, v) => [A[0]*v[0]+A[3]*v[1]+A[6]*v[2], A[1]*v[0]+A[4]*v[1]+A[7]*v[2], A[2]*v[0]+A[5]*v[1]+A[8]*v[2]];
  LA.cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  LA.dot = (a, b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  LA.norm = (a) => Math.hypot(a[0], a[1], a[2]);
  LA.normalize = (a) => { const n = LA.norm(a) || 1; return [a[0]/n, a[1]/n, a[2]/n]; };
  LA.sub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
  LA.add = (a, b) => [a[0]+b[0], a[1]+b[1], a[2]+b[2]];
  LA.scale = (a, s) => [a[0]*s, a[1]*s, a[2]*s];
  LA.det3 = (A) => A[0]*(A[4]*A[8]-A[5]*A[7]) - A[1]*(A[3]*A[8]-A[5]*A[6]) + A[2]*(A[3]*A[7]-A[4]*A[6]);
  LA.eye3 = () => Float64Array.from([1,0,0,0,1,0,0,0,1]);
  LA.skew = (v) => Float64Array.from([0,-v[2],v[1], v[2],0,-v[0], -v[1],v[0],0]);

  // Rodrigues: vector de rotación -> matriz
  LA.expSO3 = (w) => {
    const th = Math.hypot(w[0], w[1], w[2]);
    if (th < 1e-12) { const K = LA.skew(w); const R = LA.eye3(); for (let i = 0; i < 9; i++) R[i] += K[i]; return R; }
    const k = [w[0]/th, w[1]/th, w[2]/th], K = LA.skew(k), K2 = LA.mul3(K, K);
    const s = Math.sin(th), c = 1 - Math.cos(th), R = LA.eye3();
    for (let i = 0; i < 9; i++) R[i] += s * K[i] + c * K2[i];
    return R;
  };
  LA.logSO3 = (R) => {
    const c = Math.min(1, Math.max(-1, (R[0] + R[4] + R[8] - 1) / 2)), th = Math.acos(c);
    if (th < 1e-9) return [0, 0, 0];
    const s = 2 * Math.sin(th);
    return [(R[7]-R[5])*th/s, (R[2]-R[6])*th/s, (R[3]-R[1])*th/s];
  };

  // Autovalores/autovectores de matriz simétrica n×n (Jacobi). Devuelve {values, vectors(columnas)} ordenados ascendentemente.
  LA.eigSym = (Ain, n) => {
    const A = Float64Array.from(Ain), V = new Float64Array(n * n);
    for (let i = 0; i < n; i++) V[i * n + i] = 1;
    for (let sweep = 0; sweep < 60; sweep++) {
      let off = 0;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += A[i*n+j] * A[i*n+j];
      if (off < 1e-24) break;
      for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
        const apq = A[p*n+q]; if (Math.abs(apq) < 1e-300) continue;
        const app = A[p*n+p], aqq = A[q*n+q];
        const theta = (aqq - app) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = A[k*n+p], akq = A[k*n+q];
          A[k*n+p] = c * akp - s * akq; A[k*n+q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = A[p*n+k], aqk = A[q*n+k];
          A[p*n+k] = c * apk - s * aqk; A[q*n+k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = V[k*n+p], vkq = V[k*n+q];
          V[k*n+p] = c * vkp - s * vkq; V[k*n+q] = s * vkp + c * vkq;
        }
      }
    }
    const idx = [...Array(n).keys()].sort((a, b) => A[a*n+a] - A[b*n+b]);
    const values = idx.map(i => A[i*n+i]);
    const vectors = idx.map(i => { const v = new Float64Array(n); for (let k = 0; k < n; k++) v[k] = V[k*n+i]; return v; });
    return { values, vectors };
  };

  // Vector propio del menor autovalor de AᵀA (solución de mínimos cuadrados homogénea). A: filas de longitud n.
  LA.nullVec = (rows, n) => {
    const AtA = new Float64Array(n * n);
    for (const r of rows) for (let i = 0; i < n; i++) { const ri = r[i]; if (!ri) continue; for (let j = i; j < n; j++) AtA[i*n+j] += ri * r[j]; }
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) AtA[i*n+j] = AtA[j*n+i];
    return LA.eigSym(AtA, n).vectors[0];
  };

  // SVD 3×3: A = U diag(s) Vᵀ (s descendente)
  LA.svd3 = (A) => {
    const AtA = LA.mul3(LA.t3(A), A);
    const { values, vectors } = LA.eigSym(AtA, 3);
    const order = [2, 1, 0];
    const V = new Float64Array(9), U = new Float64Array(9), s = [];
    const us = [];
    order.forEach((o, c) => {
      const v = vectors[o]; V[c] = v[0]; V[3+c] = v[1]; V[6+c] = v[2];
      s.push(Math.sqrt(Math.max(0, values[o])));
    });
    for (let c = 0; c < 3; c++) {
      const v = [V[c], V[3+c], V[6+c]], u = LA.mv3(A, v);
      us.push(s[c] > 1e-7 * (s[0] || 1) ? LA.normalize(u) : null);
    }
    if (!us[1]) { // rango 1: completar base
      const a = us[0]; const t = Math.abs(a[0]) < 0.9 ? [1,0,0] : [0,1,0];
      us[1] = LA.normalize(LA.cross(a, t));
    }
    if (!us[2]) us[2] = LA.normalize(LA.cross(us[0], us[1]));
    for (let c = 0; c < 3; c++) { U[c] = us[c][0]; U[3+c] = us[c][1]; U[6+c] = us[c][2]; }
    return { U, s, V };
  };

  // Resolver sistema simétrico definido positivo (Cholesky) in situ. Devuelve null si falla.
  LA.cholSolve = (A, b, n) => {
    const L = Float64Array.from(A);
    for (let j = 0; j < n; j++) {
      let d = L[j*n+j];
      for (let k = 0; k < j; k++) d -= L[j*n+k] * L[j*n+k];
      if (d <= 0) return null;
      d = Math.sqrt(d); L[j*n+j] = d;
      for (let i = j + 1; i < n; i++) {
        let s = L[i*n+j];
        for (let k = 0; k < j; k++) s -= L[i*n+k] * L[j*n+k];
        L[i*n+j] = s / d;
      }
    }
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i*n+k] * y[k]; y[i] = s / L[i*n+i]; }
    const x = new Float64Array(n);
    for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[k*n+i] * x[k]; x[i] = s / L[i*n+i]; }
    return x;
  };

  LA.inv3 = (A) => {
    const d = LA.det3(A); if (Math.abs(d) < 1e-300) return null;
    const i = 1 / d;
    return Float64Array.from([
      (A[4]*A[8]-A[5]*A[7])*i, (A[2]*A[7]-A[1]*A[8])*i, (A[1]*A[5]-A[2]*A[4])*i,
      (A[5]*A[6]-A[3]*A[8])*i, (A[0]*A[8]-A[2]*A[6])*i, (A[2]*A[3]-A[0]*A[5])*i,
      (A[3]*A[7]-A[4]*A[6])*i, (A[1]*A[6]-A[0]*A[7])*i, (A[0]*A[4]-A[1]*A[3])*i]);
  };

  G.LA = LA;
})(typeof self !== 'undefined' ? self : globalThis);
