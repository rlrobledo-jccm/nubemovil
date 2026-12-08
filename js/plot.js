// Modo parcela circular: plan de estaciones alrededor de un centro fijo y guía en vivo durante la captura.
// El avance entre fotos se mide con el giro del móvil (giroscopio): si mantienes el jalón del centro
// en la línea vertical de la pantalla, el giro entre dos fotos es el ángulo que has avanzado sobre el
// círculo, y el paso es radio × ángulo. No depende del GPS ni de la brújula magnética.
(function (G) {
  'use strict';
  const Plot = {};
  const rad = Math.PI / 180;

  // Profundidad útil (m) para troncos de diámetro D (m): el tronco debe ocupar >= 8 px en la imagen
  // de la nube densa (SGM census 5×5 + comprobación izq.-der.). Calibrado con una parcela simulada
  // (pruebas/render_plot.py): troncos de 18–38 cm vistos a 7–9 m salen con 3–4 cm de error;
  // vistos solo desde 19 m o más (unos 7 px) apenas dan puntos y con 10–20 cm de error.
  Plot.usefulDepth = ({ D = 0.2, denseDim = 640, f35 = 26 }) => {
    const fd = f35 * denseDim * 1.25 / 43.27; // foto 4:3: diagonal = 1,25 × lado largo
    return { fd, Z: fd * D / 8 };
  };

  // Plan de vueltas concéntricas mirando al centro.
  // Vuelta 1 fuera del borde (R + 2 m): los troncos a menos de 2 m de la cámara salen mal (pocos puntos). Si el centro queda más lejos que la profundidad útil,
  // se añaden vueltas interiores hasta que la más interior vea el centro a menos de esa distancia.
  Plot.plan = ({ R, D = 0.2, quality = 'normal', f35 = 26, maxStep = 0.6, maxDeg = 8 }) => {
    const denseDim = quality === 'high' ? 960 : 640;
    const u = Plot.usefulDepth({ D, denseDim, f35 });
    const Zu = Math.max(3, u.Z * 0.9);
    const radii = [R + 2];
    while (radii[radii.length - 1] > Zu && radii.length < 5) radii.push(Math.max(2.5, radii[radii.length - 1] - 0.8 * Zu));
    const rings = radii.map((r) => {
      const deg = Math.min(maxDeg, maxStep / r / rad);
      const n = Math.max(24, Math.ceil(360 / deg));
      return { r: +r.toFixed(1), n, deg: 360 / n, step: r * 2 * Math.PI / n };
    });
    return { R, D, quality, f35, Zu: +Zu.toFixed(1), rings,
      total: rings.reduce((s, g) => s + g.n + 2, 0) + Math.round(radii.slice(1).reduce((s, r, i) => s + (radii[i] - r), 0) / 0.6) };
  };

  // ----- rumbo del eje de la cámara a partir de la orientación del móvil -----
  // R = Rz(α)·Rx(β)·Ry(γ) (W3C). La cámara trasera mira a -Z del móvil.
  Plot.camYaw = (a, b, g) => {
    const ca = Math.cos(a * rad), sa = Math.sin(a * rad), cb = Math.cos(b * rad), sb = Math.sin(b * rad), cg = Math.cos(g * rad), sg = Math.sin(g * rad);
    const vx = -(ca * sg + sa * sb * cg), vy = -(sa * sg - ca * sb * cg);
    if (Math.hypot(vx, vy) < 0.25) return null; // apuntando casi vertical: rumbo indefinido
    return Math.atan2(vx, vy) / rad;
  };

  // ----- estado en vivo -----
  const S = Plot.state = { on: false, plan: null, ring: 0, phase: 'ring', yaw: null, lastRaw: null, shotYaw: null, startYaw: null,
    sign: 0, shots: 0, transShots: 0, haveSensor: false };
  function onOrient(e) {
    if (e.alpha == null) return;
    const y = Plot.camYaw(e.alpha, e.beta, e.gamma); if (y == null) return;
    if (S.lastRaw == null) S.yaw = y; else { let d = y - S.lastRaw; if (d > 180) d -= 360; if (d < -180) d += 360; S.yaw += d; }
    S.lastRaw = y; S.haveSensor = true;
  }
  let listening = false;
  Plot.listen = () => { if (!listening) { window.addEventListener('deviceorientation', onOrient); listening = true; } };

  Plot.start = (plan, saved) => {
    S.on = !!plan; S.plan = plan; if (!plan) return;
    Object.assign(S, { ring: 0, phase: 'ring', shotYaw: null, startYaw: null, sign: 0, shots: 0, transShots: 0 }, saved || {});
    S.shotYaw = null; // el rumbo de sesiones anteriores no vale: se toma en la próxima foto
    Plot.listen();
  };
  Plot.saveable = () => ({ ring: S.ring, phase: S.phase, shots: S.shots, transShots: S.transShots, sign: S.sign });
  const ringNow = () => S.plan.rings[Math.min(S.ring, S.plan.rings.length - 1)];
  const turned = () => (S.yaw != null && S.shotYaw != null) ? S.yaw - S.shotYaw : null;
  const total = () => (S.yaw != null && S.startYaw != null) ? Math.abs(S.yaw - S.startYaw) : null;
  const closed = () => { const g = ringNow(), t = total(); return (t != null ? t / 360 : S.shots / g.n) >= 1 + 1.5 * g.deg / 360; };

  // ¿Se ha avanzado lo suficiente para la siguiente foto? (para el disparo automático)
  Plot.stepReady = () => {
    if (!S.on || S.phase !== 'ring' || !S.shots) return null;
    const t = turned(); if (t == null) return null;
    if (closed()) return false;
    return Math.abs(t) >= 0.85 * ringNow().deg && Math.abs(t) <= 1.4 * ringNow().deg && (!S.sign || Math.sign(t) === S.sign);
  };

  Plot.onShot = () => {
    if (!S.on) return null;
    const meta = { ring: S.ring, phase: S.phase, yaw: S.yaw };
    if (S.phase === 'ring') {
      const t = turned();
      if (S.shots === 1 && t != null && Math.abs(t) > 1) S.sign = Math.sign(t);
      if (S.shots === 0) S.startYaw = S.yaw;
      S.shots++;
    } else S.transShots++;
    S.shotYaw = S.yaw;
    return meta;
  };
  Plot.nextRing = () => {
    if (S.phase === 'ring' && S.ring < S.plan.rings.length - 1) { S.phase = 'trans'; S.transShots = 0; }
    else if (S.phase === 'trans') { S.ring++; S.phase = 'ring'; S.shots = 0; S.startYaw = null; S.sign = 0; }
  };

  // Texto y estado de la guía
  Plot.guide = () => {
    if (!S.on) return null;
    const P = S.plan, g = ringNow(), nr = P.rings.length;
    const head = `Vuelta ${S.ring + 1}/${nr} · radio ${fmt(g.r)} m`;
    const num = S.shots >= g.n ? `Foto ${S.shots + 1} (cerrando la vuelta, solapa con la primera)` : `Foto ${S.shots + 1}/${g.n}`;
    if (S.phase === 'trans') {
      const next = P.rings[S.ring + 1], need = Math.max(1, Math.round((g.r - next.r) / 0.6));
      return { head: `Paso a la vuelta ${S.ring + 2} (radio ${fmt(next.r)} m)`, cls: 'warn', btn: S.transShots >= need ? `Empezar vuelta ${S.ring + 2}` : null,
        txt: `Camina hacia el centro, mirándolo, con una foto cada paso corto (${S.transShots}/${need}). Al llegar a ${fmt(next.r)} m del centro pulsa «Empezar vuelta ${S.ring + 2}».`, progress: S.transShots / need };
    }
    if (!S.shots) return { head, cls: 'ok', txt: `Colócate a ${fmt(g.r)} m del centro, mirándolo, con el jalón central en la línea vertical. Marca este punto de inicio y dispara.`, progress: 0 };
    const tot = total(), done = tot != null ? tot / 360 : S.shots / g.n;
    if (closed()) return { head, cls: 'ok', done: true, btn: S.ring < nr - 1 ? 'Pasar a la vuelta siguiente' : null,
      txt: S.ring < nr - 1 ? 'Vuelta cerrada (ya ves lo mismo que en la primera foto). Pulsa «Pasar a la vuelta siguiente».' : 'Parcela completa. Al procesar marca «recorrido cerrado».', progress: 1 };
    if (!S.haveSensor || S.shotYaw == null) return { head, cls: 'ok', txt: `${num}: avanza ${fmt(g.step)} m hacia tu derecha (sin sensor de giro: mide el paso a ojo) y vuelve a centrar el jalón.`, progress: S.shots / g.n };
    const t = turned(), a = Math.abs(t), dist = g.r * a * rad;
    if (S.sign && Math.sign(t) !== S.sign && a > 1.5) return { head, cls: 'bad', txt: `Vas en sentido contrario. Avanza hacia el otro lado (${fmt(g.step)} m por foto).`, progress: done };
    if (a < 0.85 * g.deg) return { head, cls: 'warn', txt: `${num}: avanza ${fmt(Math.max(0, g.step - dist))} m más (llevas ${fmt(a)}° de ${fmt(g.deg)}°) y centra el jalón.`, progress: done };
    if (a > 1.4 * g.deg) return { head, cls: 'bad', txt: `Te has pasado (${fmt(a)}°, ${fmt(dist)} m). Retrocede hasta ${fmt(g.step)} m de la foto anterior.`, progress: done };
    return { head, cls: 'ok', txt: `${num}: en posición (${fmt(dist)} m, ${fmt(a)}°). Centra el jalón y dispara.`, progress: done };
  };
  const fmt = (x) => x.toFixed(1).replace('.', ',');

  // Mapa: círculo de la parcela, vueltas, estaciones hechas y posición actual
  Plot.draw = (cv) => {
    if (!S.on || !cv) return;
    const dpr = G.devicePixelRatio || 1, sz = cv.clientWidth * dpr; if (cv.width !== sz) { cv.width = sz; cv.height = sz; }
    const c = cv.getContext('2d'), P = S.plan, Rmax = P.rings[0].r, k = sz / 2 / (Rmax * 1.12), m = sz / 2;
    c.clearRect(0, 0, sz, sz);
    c.lineWidth = 1.5 * dpr; c.strokeStyle = '#2fbf71'; c.setLineDash([]);
    c.beginPath(); c.arc(m, m, P.R * k, 0, 7); c.stroke();
    c.fillStyle = '#fff'; c.beginPath(); c.arc(m, m, 3 * dpr, 0, 7); c.fill();
    const dir = S.sign || -1;
    P.rings.forEach((g, i) => {
      c.setLineDash([3 * dpr, 4 * dpr]); c.strokeStyle = i === S.ring ? '#fff' : '#fff6';
      c.beginPath(); c.arc(m, m, g.r * k, 0, 7); c.stroke(); c.setLineDash([]);
      const done = i < S.ring ? g.n : (i === S.ring && S.phase === 'ring' ? Math.min(g.n, S.shots) : (i === S.ring ? g.n : 0));
      for (let s = 0; s < g.n; s++) {
        const th = Math.PI / 2 + dir * s * g.deg * rad, x = m + g.r * k * Math.cos(th), y = m + g.r * k * Math.sin(th);
        c.fillStyle = s < done ? '#2fbf71' : '#ffffff55'; c.beginPath(); c.arc(x, y, (s < done ? 2.2 : 1.4) * dpr, 0, 7); c.fill();
      }
    });
    // posición actual estimada por el giro acumulado
    const g = ringNow(); let th = null;
    if (S.phase === 'ring' && S.startYaw != null && S.yaw != null) th = Math.PI / 2 + dir * Math.abs(S.yaw - S.startYaw) * rad;
    else if (S.phase === 'ring' && !S.shots) th = Math.PI / 2;
    if (th != null) { c.fillStyle = '#f0b429'; c.beginPath(); c.arc(m + g.r * k * Math.cos(th), m + g.r * k * Math.sin(th), 4.5 * dpr, 0, 7); c.fill(); }
  };

  G.Plot = Plot;
})(typeof self !== 'undefined' ? self : globalThis);
