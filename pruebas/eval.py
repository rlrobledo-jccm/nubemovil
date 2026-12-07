import numpy as np, json, sys
gt = json.load(open(sys.argv[1] + '/gt.json')); ref = int(sys.argv[2])
raw = open('/home/user/test/out.ply', 'rb').read(); hl = raw.index(b'end_header\n') + 11
n = int([l for l in raw[:hl].decode().split('\n') if l.startswith('element vertex')][0].split()[-1])
a = np.frombuffer(raw[hl:], dtype=np.dtype([('x','<f4'),('y','<f4'),('z','<f4'),('r','u1'),('g','u1'),('b','u1')]), count=n)
P = np.stack([a['x'], -a['y'], -a['z']], 1).astype(np.float64)
R = np.array(gt['cams'][ref]['R']).reshape(3,3); t = np.array(gt['cams'][ref]['t'])
X = (P - t) @ R   # R^T (P - t)
def box_d(p, lo, hi):
    q = np.maximum(lo - p, p - hi); out = np.linalg.norm(np.maximum(q, 0), axis=1); ins = np.minimum(q.max(1), 0); return out + ins
d = np.stack([np.abs(X[:,1]-1.5), np.abs(X[:,2]-8), np.abs(X[:,0]+1.6),
  np.abs(box_d(X, np.array([-1,0,4.]), np.array([0,1.5,5.]))),
  np.abs(np.linalg.norm(X-[1.2,0.9,5],axis=1)-0.6)], 1).min(1)
dist = np.linalg.norm(X - np.array(gt['cams'][ref]['C']), axis=1)
print('puntos', n, 'error a superficie: mediana %.3f m, p90 %.3f m, p99 %.3f; distancia media cámara %.2f m' % (np.median(d), np.percentile(d,90), np.percentile(d,99), dist.mean()))
print('fracción < 2cm: %.2f, < 5cm: %.2f' % ((d<0.02).mean(), (d<0.05).mean()))
