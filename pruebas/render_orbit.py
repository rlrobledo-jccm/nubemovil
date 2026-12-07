# Vuelta alrededor de un objeto fijo (tronco + caja + suelo + paredes lejanas)
import numpy as np, cv2, json, os, sys
OUT = sys.argv[1]; NV = int(sys.argv[2]); R0 = float(sys.argv[3]) if len(sys.argv) > 3 else 2.5
os.makedirs(OUT, exist_ok=True)
W, H, F = 720, 960, 768.0 * 0.9   # vertical, como en el móvil
rng = np.random.default_rng(1)
def noise_tex(n=2048, seed=0, aniso=1):
    r = np.random.default_rng(seed); t = np.zeros((n, n, 3), np.float32)
    for s in [4, 8, 16, 32, 64, 128, 256, 512]:
        z = r.random((s, max(2, s // aniso), 3)).astype(np.float32)
        t += cv2.resize(z, (n, n), interpolation=cv2.INTER_CUBIC) * (1.0 / np.sqrt(s) + 0.1)
    t = (t - t.min()) / (t.max() - t.min()); return (t * 255).astype(np.uint8)
TEX = [noise_tex(seed=s) for s in range(9)]
d = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
MK = np.full((800, 800), 255, np.uint8); MK[100:700, 100:700] = cv2.aruco.generateImageMarker(d, 0, 600); MK = cv2.cvtColor(MK, cv2.COLOR_GRAY2RGB)
def tex(t, a, b): return TEX[t][(np.mod(b, 1) * 2047).astype(int), (np.mod(a, 1) * 2047).astype(int)]
def render(Rcw, C, ss=2):
    w, h, f = W * ss, H * ss, F * ss
    us, vs = np.meshgrid(np.arange(w) + 0.5, np.arange(h) + 0.5)
    D = np.stack([(us - w / 2) / f, (vs - h / 2) / f, np.ones_like(us)], -1).reshape(-1, 3) @ Rcw
    D /= np.linalg.norm(D, axis=1, keepdims=True)
    N = len(D); best = np.full(N, np.inf); col = np.zeros((N, 3), np.float32)
    def hit(t, ok, c):
        ok = ok & (t > 1e-6) & (t < best); best[ok] = t[ok]; col[ok] = c[ok] if c.shape[0] == N else c; return ok
    # suelo y=1.4 (y abajo)
    t = (1.4 - C[1]) / np.where(np.abs(D[:, 1]) < 1e-9, 1e-9, D[:, 1]); P = C + D * t[:, None]
    ok = (t > 0) & (np.abs(P[:, 0]) < 10) & (np.abs(P[:, 2]) < 10)
    c = np.zeros((N, 3), np.float32); c[ok] = tex(0, P[ok, 0] * 0.05 + 0.5, P[ok, 2] * 0.05 + 0.5) * 0.9; hit(t, ok, c)
    # paredes del recinto (cuadrado de 20 m)
    for ax, val, ti in [(0, 10, 1), (0, -10, 2), (2, 10, 3), (2, -10, 4)]:
        t = (val - C[ax]) / np.where(np.abs(D[:, ax]) < 1e-9, 1e-9, D[:, ax]); P = C + D * t[:, None]
        o = 2 - ax if ax == 0 else 0
        ok = (t > 0) & (P[:, 1] > -6) & (P[:, 1] < 1.4)
        c = np.zeros((N, 3), np.float32); c[ok] = tex(ti, P[ok, o] * 0.05 + 0.5, P[ok, 1] * 0.08 + 0.5); hit(t, ok, c)
    # tronco: cilindro vertical en (0,0) r=0.25, y en [-3, 1.4]
    for (cx, cz, r, ti) in [(0.0, 0.0, 0.25, 5), (1.0, 0.6, 0.12, 6)]:
        ox, oz = C[0] - cx, C[2] - cz; a = D[:, 0]**2 + D[:, 2]**2; b = 2 * (ox * D[:, 0] + oz * D[:, 2]); cc = ox**2 + oz**2 - r * r
        disc = b * b - 4 * a * cc; t = (-b - np.sqrt(np.maximum(disc, 0))) / (2 * a); P = C + D * t[:, None]
        ok = (disc > 0) & (P[:, 1] > -3) & (P[:, 1] < 1.4)
        ang = np.arctan2(P[:, 2] - cz, P[:, 0] - cx)
        c = np.zeros((N, 3), np.float32); c[ok] = tex(ti, ang[ok] / (2 * np.pi) * 0.999 + 0.5, P[ok, 1] * 0.2 + 0.4) * 0.85; hit(t, ok, c)
    # caja con marcador al pie del tronco: centro (-0.6, 1.1, -0.2), lado 0.6 (y de 0.8 a 1.4)
    lo, hi = np.array([-0.9, 0.8, -0.5]), np.array([-0.3, 1.4, 0.1])
    with np.errstate(divide='ignore', invalid='ignore'):
        t1 = (lo - C) / D; t2 = (hi - C) / D
    tn = np.nanmax(np.minimum(t1, t2), 1); tf = np.nanmin(np.maximum(t1, t2), 1); ok = (tn < tf) & (tn > 0)
    P = C + D * tn[:, None]
    c = np.zeros((N, 3), np.float32); c[ok] = tex(7, (P[ok, 0] + P[ok, 2]) * 0.6 + 0.6, (P[ok, 1] + P[ok, 2]) * 0.6 + 0.4)
    top = ok & (np.abs(P[:, 1] - 0.8) < 1e-6)   # cara superior: marcador 0.3 m
    side = 0.4; mx = (P[:, 0] - (-0.6 - side / 2)) / side; mz = (P[:, 2] - (-0.2 - side / 2)) / side
    m = top & (mx >= 0) & (mx < 1) & (mz >= 0) & (mz < 1); c[m] = MK[(mz[m] * 799).astype(int), (mx[m] * 799).astype(int)]
    hit(tn, ok, c)
    img = np.clip(col, 0, 255).reshape(h, w, 3).astype(np.uint8)
    img = cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA)
    return np.clip(img.astype(np.float32) + rng.normal(0, 2.0, img.shape), 0, 255).astype(np.uint8)
cams = []
for i in range(NV):
    a = 2 * np.pi * i / NV
    C = np.array([R0 * np.sin(a), -0.2 + rng.normal(0, 0.05), -R0 * np.cos(a)])
    z = -C / np.linalg.norm(C); z[1] = 0.25; z /= np.linalg.norm(z)   # mira al tronco, algo hacia abajo
    x = np.cross([0, 1, 0], z); x /= np.linalg.norm(x); y = np.cross(z, x)
    Rcw = np.stack([x, y, z]); img = render(Rcw, C)
    cv2.imwrite(f'{OUT}/foto_{i:02d}.jpg', cv2.cvtColor(img, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])
    open(f'{OUT}/foto_{i:02d}.rgba', 'wb').write(cv2.cvtColor(img, cv2.COLOR_RGB2RGBA).tobytes())
    cams.append({'R': Rcw.flatten().tolist(), 't': (-Rcw @ C).tolist(), 'C': C.tolist(), 'gravity': (Rcw @ np.array([0, -1, 0.])).tolist()})
json.dump({'W': W, 'H': H, 'f': F, 'cams': cams, 'marker_side': 0.30}, open(f'{OUT}/gt.json', 'w'))
print('ok')
