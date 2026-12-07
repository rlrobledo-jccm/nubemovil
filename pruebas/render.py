# Render sintético de una escena con texturas para probar el pipeline (verdad conocida).
import numpy as np, cv2, json, os, sys
rng = np.random.default_rng(3)
OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True)
W, H, F = 960, 720, 768.0
def noise_tex(n=2048, seed=0):
    r = np.random.default_rng(seed); t = np.zeros((n, n, 3), np.float32)
    for s in [4, 8, 16, 32, 64, 128, 256, 512]:
        z = r.random((s, s, 3)).astype(np.float32)
        t += cv2.resize(z, (n, n), interpolation=cv2.INTER_CUBIC) * (1.0 / np.sqrt(s) + 0.1)
    t = (t - t.min()) / (t.max() - t.min())
    return (t * 255).astype(np.uint8)
TEX = [noise_tex(seed=s) for s in range(4)]
d = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
mk = cv2.aruco.generateImageMarker(d, 0, 600)
MK = np.full((800, 800), 255, np.uint8); MK[100:700, 100:700] = mk  # borde blanco
MK = cv2.cvtColor(MK, cv2.COLOR_GRAY2RGB)
MARK_SIDE = 0.30  # metros (parte negra)
def sample(tex, u, v, scale):
    n = tex.shape[0]
    x = np.mod(u * scale, 1.0) * (n - 1); y = np.mod(v * scale, 1.0) * (n - 1)
    return cv2.remap(tex, x.astype(np.float32), y.astype(np.float32), cv2.INTER_LINEAR).reshape(-1, 3) if False else tex[y.astype(int), x.astype(int)]
def render(Rcw, C, ss=2):
    w, h, f = W * ss, H * ss, F * ss
    us, vs = np.meshgrid(np.arange(w) + 0.5, np.arange(h) + 0.5)
    dirs = np.stack([(us - w / 2) / f, (vs - h / 2) / f, np.ones_like(us)], -1).reshape(-1, 3) @ Rcw  # R^T d
    dirs = dirs / np.linalg.norm(dirs, axis=1, keepdims=True)
    N = dirs.shape[0]; best = np.full(N, np.inf); col = np.zeros((N, 3), np.float32)
    def plane(axis, val, lim, texid, sc, shade):
        dd = dirs[:, axis]; t = (val - C[axis]) / np.where(np.abs(dd) < 1e-9, 1e-9, dd)
        P = C + dirs * t[:, None]
        ok = (t > 0) & (t < best)
        for ax, (lo, hi) in lim.items(): ok &= (P[:, ax] >= lo) & (P[:, ax] <= hi)
        o = [a for a in range(3) if a != axis]
        c = TEX[texid][((np.mod(P[ok, o[1]] * sc, 1)) * 2047).astype(int), ((np.mod(P[ok, o[0]] * sc, 1)) * 2047).astype(int)]
        best[ok] = t[ok]; col[ok] = c * shade
        return ok, P
    plane(1, 1.5, {0: (-20, 20), 2: (0, 20)}, 0, 0.12, 0.9)          # suelo
    plane(2, 8.0, {0: (-20, 20), 1: (-10, 1.5)}, 1, 0.1, 1.0)         # pared fondo
    plane(0, -6.0, {2: (0, 8), 1: (-10, 1.5)}, 3, 0.1, 0.8)           # pared izquierda
    # caja: cara frontal z=4, x∈[-1,0], y∈[0,1.5]; laterales
    ok, P = plane(2, 4.0, {0: (-1.0, 0.0), 1: (0.0, 1.5)}, 2, 0.25, 1.0)
    # marcador en la cara frontal: centro (-0.5, 0.6), lado total con borde = 0.4
    side = MARK_SIDE * 800 / 600
    mx = (P[:, 0] - (-0.5 - side / 2)) / side; my = (P[:, 1] - (0.6 - side / 2)) / side
    m = ok & (mx >= 0) & (mx < 1) & (my >= 0) & (my < 1)
    col[m] = MK[(my[m] * 799).astype(int), (mx[m] * 799).astype(int)]
    plane(0, 0.0, {2: (4.0, 5.0), 1: (0.0, 1.5)}, 2, 0.25, 0.75)
    plane(0, -1.0, {2: (4.0, 5.0), 1: (0.0, 1.5)}, 2, 0.25, 0.75)
    plane(1, 0.0, {0: (-1.0, 0.0), 2: (4.0, 5.0)}, 2, 0.25, 1.1)
    # esfera
    S, r = np.array([1.2, 0.9, 5.0]), 0.6
    oc = C - S; b = dirs @ oc; c = oc @ oc - r * r; disc = b * b - c
    t = -b - np.sqrt(np.maximum(disc, 0)); ok = (disc > 0) & (t > 0) & (t < best)
    P = C + dirs[ok] * t[ok, None]; n = (P - S) / r
    th = np.arctan2(n[:, 0], n[:, 2]); ph = np.arccos(np.clip(-n[:, 1], -1, 1))
    c2 = TEX[1][((ph / np.pi) * 2047).astype(int), (((th + np.pi) / (2 * np.pi)) * 2047).astype(int)]
    best[ok] = t[ok]; col[ok] = c2 * (0.5 + 0.5 * np.clip(-n[:, 2] * 0.7 - n[:, 1] * 0.3, 0, 1))[:, None]
    img = np.clip(col, 0, 255).reshape(h, w, 3).astype(np.uint8)
    img = cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA)
    img = np.clip(img.astype(np.float32) + rng.normal(0, 2.0, img.shape), 0, 255).astype(np.uint8)
    return img
def rotY(a): c, s = np.cos(a), np.sin(a); return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
def rotX(a): c, s = np.cos(a), np.sin(a); return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
cams = []
n = int(sys.argv[2]) if len(sys.argv) > 2 else 8
for i in range(n):
    s = i / (n - 1)
    L = float(sys.argv[3]) if len(sys.argv) > 3 else 1.4
    C = np.array([-L + 2 * L * s, rng.normal(0, 0.03), rng.normal(0, 0.05)])
    yaw = np.arctan2(0.2 - C[0], 5.0) * (0.3 if L > 2 else 1) + rng.normal(0, 0.01)
    Rwc = rotY(yaw) @ rotX(rng.normal(0.05, 0.01))   # cámara->mundo
    Rcw = Rwc.T
    img = render(Rcw, C)
    cv2.imwrite(f'{OUT}/foto_{i:02d}.jpg', cv2.cvtColor(img, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])
    with open(f'{OUT}/foto_{i:02d}.rgba', 'wb') as fh: fh.write(cv2.cvtColor(img, cv2.COLOR_RGB2RGBA).tobytes())
    cams.append({'R': Rcw.flatten().tolist(), 't': (-Rcw @ C).tolist(), 'C': C.tolist()})
    print('render', i, flush=True)
json.dump({'W': W, 'H': H, 'f': F, 'cams': cams, 'marker_side': MARK_SIDE}, open(f'{OUT}/gt.json', 'w'))
