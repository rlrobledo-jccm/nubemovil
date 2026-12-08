# Parcela forestal sintética: troncos repartidos, cámaras en anillo mirando al centro
import numpy as np, cv2, json, os, sys
OUT = sys.argv[1]; NV = int(sys.argv[2]); RING = float(sys.argv[3]); SS = 1
os.makedirs(OUT, exist_ok=True)
W, H, F = 720, 960, 768.0 * 0.9
rng = np.random.default_rng(3)
def noise_tex(n=1024, seed=0):
    r = np.random.default_rng(seed); t = np.zeros((n, n, 3), np.float32)
    for s in [4, 8, 16, 32, 64, 128, 256, 512]:
        z = r.random((s, s, 3)).astype(np.float32)
        t += cv2.resize(z, (n, n), interpolation=cv2.INTER_CUBIC) * (1.0 / np.sqrt(s) + 0.1)
    t = (t - t.min()) / (t.max() - t.min()); return (t * 255).astype(np.uint8)
TEX = [noise_tex(seed=s) for s in range(8)]
def tex(t, a, b): return TEX[t][(np.mod(b, 1) * 1023).astype(int), (np.mod(a, 1) * 1023).astype(int)]
# árboles: posiciones en disco de 14 m, separados >1,2 m y lejos del anillo de cámaras
trees = []
while len(trees) < 45:
    p = rng.uniform(-14, 14, 2); rr = np.hypot(*p)
    if rr > 14 or abs(rr - RING) < 1.0: continue
    if any(np.hypot(p[0]-q[0], p[1]-q[1]) < 1.5 for q in trees): continue
    trees.append((p[0], p[1], rng.uniform(0.08, 0.2), int(rng.integers(1, 7))))
GROUND = 1.6
def render(Rcw, C):
    w, h, f = W * SS, H * SS, F * SS
    us, vs = np.meshgrid(np.arange(w) + 0.5, np.arange(h) + 0.5)
    D = np.stack([(us - w / 2) / f, (vs - h / 2) / f, np.ones_like(us)], -1).reshape(-1, 3) @ Rcw
    D /= np.linalg.norm(D, axis=1, keepdims=True)
    N = len(D); best = np.full(N, np.inf); col = np.zeros((N, 3), np.float32) + 200
    def hit(t, ok, c):
        ok = ok & (t > 1e-6) & (t < best); best[ok] = t[ok]; col[ok] = c[ok]
    with np.errstate(divide='ignore', invalid='ignore'):
        t = (GROUND - C[1]) / D[:, 1]; P = C + D * t[:, None]
        ok = (t > 0) & (np.hypot(P[:, 0], P[:, 2]) < 45)
        c = np.zeros((N, 3), np.float32); c[ok] = tex(0, P[ok, 0] * 0.04, P[ok, 2] * 0.04) * np.array([0.8, 0.75, 0.5]); hit(t, ok, c)
        # fondo: cilindro r=45 (monte lejano)
        a = D[:, 0]**2 + D[:, 2]**2; b = 2 * (C[0] * D[:, 0] + C[2] * D[:, 2]); cc = C[0]**2 + C[2]**2 - 45**2
        t = (-b + np.sqrt(b*b - 4*a*cc)) / (2*a); P = C + D * t[:, None]; ok = P[:, 1] > -15
        c = np.zeros((N, 3), np.float32); ang = np.arctan2(P[:, 2], P[:, 0]); c[ok] = tex(7, ang[ok] / (2*np.pi) * 6, P[ok, 1] * 0.03) * 0.7; hit(t, ok, c)
        for (cx, cz, r, ti) in trees:
            ox, oz = C[0] - cx, C[2] - cz; b = 2 * (ox * D[:, 0] + oz * D[:, 2]); cc = ox**2 + oz**2 - r * r
            disc = b * b - 4 * a * cc; t = (-b - np.sqrt(np.maximum(disc, 0))) / (2 * a)
            ok = (disc > 0) & (t > 0) & (t < best); idx = np.nonzero(ok)[0]
            if not len(idx): continue
            P = C + D[idx] * t[idx, None]; okk = (P[:, 1] > -10) & (P[:, 1] < GROUND); idx = idx[okk]; P = P[okk]
            ang = np.arctan2(P[:, 2] - cz, P[:, 0] - cx)
            cc2 = tex(ti, ang / (2 * np.pi) * r * 6, P[:, 1] * 0.3 + cx) * np.array([0.7, 0.6, 0.5])
            best[idx] = t[idx]; col[idx] = cc2
    img = np.clip(col, 0, 255).reshape(h, w, 3).astype(np.uint8)
    if SS > 1: img = cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA)
    else: img = cv2.GaussianBlur(img, (3, 3), 0.6)
    return np.clip(img.astype(np.float32) + rng.normal(0, 2.0, img.shape), 0, 255).astype(np.uint8)
cams = []
TIERS = int(sys.argv[4]) if len(sys.argv) > 4 else 1
for j in range(NV * TIERS):
    i, tier = j // TIERS, j % TIERS
    a = 2 * np.pi * (i + 0.5 * tier) / NV
    C = np.array([RING * np.sin(a), 0.0 + rng.normal(0, 0.05), -RING * np.cos(a)])
    z = -C / np.linalg.norm(C); z[1] = 0.12 if tier == 0 else -0.58; z /= np.linalg.norm(z)
    yaw = np.radians(rng.normal(0, 3)); cy, sy = np.cos(yaw), np.sin(yaw); z = np.array([cy*z[0]+sy*z[2], z[1], -sy*z[0]+cy*z[2]])
    x = np.cross([0, 1, 0], z); x /= np.linalg.norm(x); y = np.cross(z, x)
    Rcw = np.stack([x, y, z]); img = render(Rcw, C)
    cv2.imwrite(f'{OUT}/foto_{j:03d}.jpg', cv2.cvtColor(img, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])
    open(f'{OUT}/foto_{j:03d}.rgba', 'wb').write(cv2.cvtColor(img, cv2.COLOR_RGB2RGBA).tobytes())
    cams.append({'R': Rcw.flatten().tolist(), 't': (-Rcw @ C).tolist(), 'C': C.tolist(), 'gravity': (Rcw @ np.array([0, -1, 0.])).tolist()})
    print(j, flush=True)
json.dump({'W': W, 'H': H, 'f': F, 'cams': cams, 'trees': trees, 'ground': GROUND}, open(f'{OUT}/gt.json', 'w'))
print('ok')
