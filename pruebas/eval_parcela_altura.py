import numpy as np, json, sys
d = sys.argv[1]; gt = json.load(open(d + '/gt.json')); res = json.load(open(d + '/res.json'))
idx = [i for i, c in enumerate(res['cams']) if c]
E = np.array([res['cams'][i]['C'] for i in idx]); T = np.array([gt['cams'][i]['C'] for i in idx])
me, mt = E.mean(0), T.mean(0); A, B = E - me, T - mt
U, S, Vt = np.linalg.svd(B.T @ A); Dg = np.eye(3); Dg[2, 2] = np.sign(np.linalg.det(U @ Vt)); R = U @ Dg @ Vt
s = (S * np.diag(Dg)).sum() / (A ** 2).sum()
print(f'cámaras {len(idx)}/{len(gt["cams"])}, error {np.median(np.linalg.norm(s*A@R.T+mt-T,axis=1))*100:.1f} cm')
P = s * (np.array(res['pos']).reshape(-1, 3) - me) @ R.T + mt
txz = np.array([[t[0], t[1]] for t in gt['trees']]); tr = np.array([t[2] for t in gt['trees']]); G = gt['ground']
ins = np.hypot(txz[:,0], txz[:,1]) < 5.0
dax = np.linalg.norm(P[:, None, [0, 2]] - txz[None], axis=2); k = dax.argmin(1); dk = dax[np.arange(len(P)), k]
err = np.abs(dk - tr[k]); trunk = (dk < tr[k] + 0.5) & ins[k]
h = G - P[:, 1]
print('troncos interiores:', ins.sum(), '— altura sobre el suelo | puntos | error radial mediana/p90 cm | troncos con >=30 pts')
for lo, hi in [(0,2),(2,4),(4,6),(6,8),(8,10),(10,12)]:
    m = trunk & (h >= lo) & (h < hi); e = err[m]
    n = sum(((m & (k == j)).sum() >= 30) for j in np.nonzero(ins)[0])
    print(f'{lo:2d}-{hi:<2d} m: {m.sum():7d} pts, {np.median(e)*100 if m.sum() else -1:5.1f} / {np.percentile(e,90)*100 if m.sum() else -1:5.1f}, {n}/{ins.sum()}')
