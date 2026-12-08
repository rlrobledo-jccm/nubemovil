import numpy as np, json, sys
d = sys.argv[1]; gt = json.load(open(d + '/gt.json')); res = json.load(open(d + '/res.json'))
idx = [i for i, c in enumerate(res['cams']) if c]
E = np.array([res['cams'][i]['C'] for i in idx]); T = np.array([gt['cams'][i]['C'] for i in idx])
me, mt = E.mean(0), T.mean(0); A, B = E - me, T - mt
U, S, Vt = np.linalg.svd(B.T @ A); Dg = np.eye(3); Dg[2, 2] = np.sign(np.linalg.det(U @ Vt)); R = U @ Dg @ Vt
s = (S * np.diag(Dg)).sum() / (A ** 2).sum()
camerr = np.linalg.norm(s * A @ R.T + mt - T, axis=1)
P = s * (np.array(res['pos']).reshape(-1, 3) - me) @ R.T + mt
print(f'cámaras {len(idx)}/{len(gt["cams"])}, error cámaras mediana {np.median(camerr)*100:.1f} cm, puntos {len(P)}')
Cs = np.array([c['C'] for c in gt['cams']])
trees = gt['trees']; G = gt['ground']
txz = np.array([[t[0], t[1]] for t in trees]); tr = np.array([t[2] for t in trees])
dax = np.linalg.norm(P[:, None, [0, 2]] - txz[None], axis=2)  # N x T
k = dax.argmin(1); dk = dax[np.arange(len(P)), k]
err = np.abs(dk - tr[k])
trunk = (dk < tr[k] + 0.5) & (P[:, 1] < G - 0.3)
dist_tree = np.linalg.norm(txz[:, None] - Cs[None, :, [0, 2]], axis=2).min(1)  # distancia del árbol a la cámara más cercana
dist_far = np.linalg.norm(txz[:, None] - Cs[None, :, [0, 2]], axis=2)
print('Troncos: distancia a la cámara más cercana | puntos | error radial mediana / p90 (cm) | diámetro')
bins = [(0, 3), (3, 5), (5, 7), (7, 9), (9, 12), (12, 30)]
for lo, hi in bins:
    sel = [j for j in range(len(trees)) if lo <= dist_tree[j] < hi]
    if not sel: continue
    m = trunk & np.isin(k, sel)
    npts = [int((trunk & (k == j)).sum()) for j in sel]
    e = err[m]
    print(f'{lo:>2}-{hi:<2} m: {len(sel):2d} troncos, puntos/tronco mediana {int(np.median(npts)):5d} (min {min(npts)}), error {np.median(e)*100 if len(e) else -1:.1f} / {np.percentile(e,90)*100 if len(e) else -1:.1f} cm, con >=50 pts: {sum(n>=50 for n in npts)}/{len(sel)}')
# suelo por distancia horizontal al centro
g = (P[:, 1] > G - 0.3) & (dk > tr[k] + 0.3)
rr = np.hypot(P[:, 0], P[:, 2])
print('Suelo: radio | puntos | error vertical mediana/p90 cm')
for lo, hi in [(0, 4), (4, 8), (8, 10), (10, 14), (14, 20)]:
    m = g & (rr >= lo) & (rr < hi); e = np.abs(P[m, 1] - G)
    if m.sum(): print(f'{lo}-{hi} m: {m.sum()} pts, {np.median(e)*100:.1f} / {np.percentile(e,90)*100:.1f}')
# por tronco con detalle
for j in np.argsort(dist_tree):
    m = trunk & (k == j)
    print(f'  árbol {j:2d} r_centro {np.hypot(*txz[j]):4.1f} dmin {dist_tree[j]:4.1f} D {tr[j]*200:3.0f} cm: {m.sum():5d} pts err {np.median(err[m])*100 if m.sum() else -1:5.1f} cm')
