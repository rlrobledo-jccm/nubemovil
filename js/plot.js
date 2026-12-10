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
  Plot.plan = ({ R, D = 0.2, quality = 'normal', f35 = 26, maxStep = 0.6, maxDeg = 8, tiers = 1, markerCm = null }) => {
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
    return { R, D, quality, f35, tiers, markerCm, Zu: +Zu.toFixed(1), rings,
      total: rings.reduce((s, g) => s + (g.n + 2) * tiers, 0) + Math.round(radii.slice(1).reduce((s, r, i) => s + (radii[i] - r), 0) / 0.6) };
  };

  // ----- rumbo del eje de la cámara a partir de la orientación del móvil -----
  // R = Rz(α)·Rx(β)·Ry(γ) (W3C). La cámara trasera mira a -Z del móvil.
  Plot.camYaw = (a, b, g) => {
    const ca = Math.cos(a * rad), sa = Math.sin(a * rad), cb = Math.cos(b * rad), sb = Math.sin(b * rad), cg = Math.cos(g * rad), sg = Math.sin(g * rad);
    const vx = -(ca * sg + sa * sb * cg), vy = -(sa * sg - ca * sb * cg);
    if (Math.hypot(vx, vy) < 0.25) return null; // apuntando casi vertical: rumbo indefinido
    return Math.atan2(vx, vy) / rad;
  };

  // Elevación del eje de la cámara (°): 0 = horizontal, + hacia arriba
  Plot.camElev = (b, g) => Math.asin(Math.max(-1, Math.min(1, -Math.cos(b * rad) * Math.cos(g * rad)))) / rad;
  // Dos fotos por estación: horizontal (algo hacia abajo, con suelo) y otra inclinada hacia arriba (fuste alto y copa).
  // La inclinada se hace medio paso más allá, no en el mismo sitio: dos fotos desde el mismo punto
  // (solo giro) no tienen paralaje y desestabilizan la reconstrucción (visto en la parcela simulada).
  const LEVEL = [-25, 8], UP = [22, 42];
  const inR = (v, r) => v != null && v >= r[0] && v <= r[1];

  // ----- estado en vivo -----
  const S = Plot.state = { on: false, plan: null, ring: 0, phase: 'ring', yaw: null, lastRaw: null, shotYaw: null, startYaw: null,
    sign: 0, shots: 0, transShots: 0, haveSensor: false, sub: 'level', elev: null, arMode: false, ar: null, lastAz: null, arMsg: '' };
  function onOrient(e) {
    if (e.alpha == null) return;
    const y = Plot.camYaw(e.alpha, e.beta, e.gamma); if (y == null) return;
    if (arFresh()) { S.lastRaw = y; return; } // con ARCore el avance lo da la posición; el giróscopo solo sigue la cuenta
    if (S.lastRaw == null) S.yaw = y; else { let d = y - S.lastRaw; if (d > 180) d -= 360; if (d < -180) d += 360; S.yaw += d; }
    S.lastRaw = y; S.haveSensor = true;
    S.elev = Plot.camElev(e.beta, e.gamma);
  }
  // ----- ARCore (app Android): posición real respecto al centro -----
  // a = { d: distancia horizontal al centro (m), az: ángulo alrededor del centro (°, mismo sentido que el rumbo),
  //       elev: elevación de la vista (°), facing: giro que falta para mirar al centro (°, + = a la derecha) }
  const arFresh = () => !!(S.ar && Date.now() - S.ar.t < 600);
  Plot.setARMode = (on, msg = '') => { S.arMode = !!on; S.arMsg = msg; if (!on) S.ar = null; };
  Plot.setAR = (a) => {
    if (!a) { S.ar = null; S.lastAz = null; return; }
    const fresh = arFresh();
    if (S.yaw == null) S.yaw = a.az;
    else if (fresh && S.lastAz != null) { let d = a.az - S.lastAz; if (d > 180) d -= 360; if (d < -180) d += 360; S.yaw += d; }
    S.lastAz = a.az; S.ar = { ...a, t: Date.now() }; S.haveSensor = true;
    if (a.elev != null) S.elev = a.elev;
    S.dist = { z: a.d, t: Date.now(), ar: true };
  };
  Plot.arFresh = arFresh;
  let listening = false;
  Plot.listen = () => { if (!listening) { window.addEventListener('deviceorientation', onOrient); listening = true; } };

  Plot.start = (plan, saved) => {
    S.on = !!plan; S.plan = plan; if (!plan) return;
    Object.assign(S, { ring: 0, phase: 'ring', shotYaw: null, startYaw: null, sign: 0, shots: 0, transShots: 0, sub: 'level' }, saved || {});
    S.shotYaw = null; // el rumbo de sesiones anteriores no vale: se toma en la próxima foto
    Plot.listen();
  };
  Plot.saveable = () => ({ ring: S.ring, phase: S.phase, shots: S.shots, transShots: S.transShots, sign: S.sign, sub: S.sub });
  const ringNow = () => S.plan.rings[Math.min(S.ring, S.plan.rings.length - 1)];
  const turned = () => (S.yaw != null && S.shotYaw != null) ? S.yaw - S.shotYaw : null;
  const total = () => (S.yaw != null && S.startYaw != null) ? Math.abs(S.yaw - S.startYaw) : null;
  const shotDeg = () => ringNow().deg / (S.plan.tiers === 2 ? 2 : 1); // giro entre dos fotos seguidas
  const shotsPerRing = () => ringNow().n * (S.plan.tiers === 2 ? 2 : 1);
  const closed = () => { const g = ringNow(), t = total(); return (t != null ? t / 360 : S.shots / shotsPerRing()) >= 1 + 1.5 * g.deg / 360; };

  // ¿Se ha avanzado lo suficiente para la siguiente foto? (para el disparo automático)
  Plot.stepReady = () => {
    if (!S.on || S.phase !== 'ring' || !S.shots) return null;
    const t = turned(); if (t == null) return null;
    if (closed()) return false;
    const d = (S.plan.markerCm || S.arMode) ? distNow() : null;
    if (d && Math.abs(d.z - ringNow().r) > tolR(ringNow().r)) return false; // fuera del radio de la vuelta
    if (arFresh() && Math.abs(S.ar.facing) > 15) return false; // no está mirando al centro
    if (S.plan.tiers === 2 && S.elev != null && !inR(S.elev, S.sub === 'up' ? UP : LEVEL)) return false;
    const dd = shotDeg();
    return Math.abs(t) >= 0.85 * dd && Math.abs(t) <= 1.4 * dd && (!S.sign || Math.sign(t) === S.sign);
  };

  // Fracción del paso planeado avanzada desde la última foto (para el disparo por intervalos); null si no se puede medir
  Plot.stepFrac = () => {
    if (!S.on || S.phase !== 'ring' || !S.shots) return null;
    const t = turned(); return t == null ? null : Math.abs(t) / shotDeg();
  };

  Plot.onShot = () => {
    if (!S.on) return null;
    const meta = { ring: S.ring, phase: S.phase, yaw: S.yaw, elev: S.elev, tier: S.phase === 'ring' ? S.sub : null };
    if (S.phase === 'ring') {
      const t = turned();
      if (S.shots === 1 && t != null && Math.abs(t) > 0.5) S.sign = Math.sign(t);
      if (S.shots === 0) S.startYaw = S.yaw;
      S.shots++;
      if (S.plan.tiers === 2) S.sub = S.sub === 'up' ? 'level' : 'up';
    } else S.transShots++;
    S.shotYaw = S.yaw;
    return meta;
  };
  Plot.nextRing = () => {
    if (S.phase === 'ring' && S.ring < S.plan.rings.length - 1) { S.phase = 'trans'; S.transShots = 0; }
    else if (S.phase === 'trans') { S.ring++; S.phase = 'ring'; S.shots = 0; S.startYaw = null; S.sign = 0; S.sub = 'level'; }
  };

  // Texto y estado de la guía
  Plot.guide = () => {
    if (!S.on) return null;
    const P = S.plan, g = ringNow(), nr = P.rings.length;
    const head = `Vuelta ${S.ring + 1}/${nr} · radio ${fmt(g.r)} m`;
    const N = S.plan.tiers === 2 ? 2 * g.n : g.n, D = g.deg / (S.plan.tiers === 2 ? 2 : 1), st = g.step * D / g.deg;
    const kind = S.plan.tiers === 2 ? (S.sub === 'up' ? ' (inclinada ↑30°)' : ' (horizontal)') : '';
    const num = S.shots >= N ? `Foto ${S.shots + 1}${kind} (cerrando la vuelta, solapa con la primera)` : `Foto ${S.shots + 1}/${N}${kind}`;
    if (S.phase === 'trans') {
      const next = P.rings[S.ring + 1], need = Math.max(1, Math.round((g.r - next.r) / 0.6));
      return { head: `Paso a la vuelta ${S.ring + 2} (radio ${fmt(next.r)} m)`, cls: 'warn', btn: S.transShots >= need ? `Empezar vuelta ${S.ring + 2}` : null,
        txt: `Camina hacia el centro, mirándolo, con una foto cada paso corto (${S.transShots}/${need}). Al llegar a ${fmt(next.r)} m del centro pulsa «Empezar vuelta ${S.ring + 2}».`, progress: S.transShots / need };
    }
    if (!S.shots) return { head, cls: 'ok', txt: `Colócate a ${fmt(g.r)} m del centro, mirándolo, con el jalón central en la línea vertical. Marca este punto de inicio y dispara${P.tiers === 2 ? ' con el móvil horizontal' : ''}.`, progress: 0 };
    const tot = total(), done = tot != null ? tot / 360 : S.shots / N;
    if (closed()) return { head, cls: 'ok', done: true, btn: S.ring < nr - 1 ? 'Pasar a la vuelta siguiente' : null,
      txt: S.ring < nr - 1 ? 'Vuelta cerrada (ya ves lo mismo que en la primera foto). Pulsa «Pasar a la vuelta siguiente».' : 'Parcela completa. Al procesar marca «recorrido cerrado».', progress: 1 };
    if (!S.haveSensor || S.shotYaw == null) return { head, cls: 'ok', txt: `${num}: avanza ${fmt(st)} m hacia tu derecha (sin sensor de giro: mide el paso a ojo) y vuelve a centrar el jalón.`, progress: S.shots / N };
    const t = turned(), a = Math.abs(t), dist = g.r * a * rad;
    if (S.sign && Math.sign(t) !== S.sign && a > 1.5) return { head, cls: 'bad', txt: `Vas en sentido contrario. Avanza hacia el otro lado (${fmt(st)} m por foto).`, progress: done };
    if (a < 0.85 * D) return { head, cls: 'warn', txt: `${num}: avanza ${fmt(Math.max(0, st - dist))} m más (llevas ${fmt(a)}° de ${fmt(D)}°) y centra el jalón.`, progress: done };
    if (a > 1.4 * D) return { head, cls: 'bad', txt: `Te has pasado (${fmt(a)}°, ${fmt(dist)} m). Retrocede hasta ${fmt(st)} m de la foto anterior.`, progress: done };
    if (P.tiers === 2 && S.elev != null && !inR(S.elev, S.sub === 'up' ? UP : LEVEL)) return { head, cls: 'warn',
      txt: S.sub === 'up' ? `${num}: en posición. Inclina el móvil hacia arriba unos 30° (ahora ${Math.round(S.elev)}°) y dispara.` : `${num}: en posición. Pon el móvil horizontal (ahora ${Math.round(S.elev)}°) y dispara.`, progress: done };
    return { head, cls: 'ok', txt: `${num}: en posición (${fmt(dist)} m, ${fmt(a)}°). Centra el jalón y dispara.`, progress: done };
  };
  const fmt = (x) => x.toFixed(1).replace('.', ',');

  // ----- distancia al centro con un marcador ArUco en el jalón -----
  // Z = f·lado / lado_en_px. Se usa el mayor de los lados verticales y horizontales medidos:
  // al rodear el jalón el marcador se ve de lado y los horizontales se acortan, los verticales no.
  Plot.markerDistance = (markers, fpx, sideM, ox = 0, oy = 0, W = 1) => {
    let best = null;
    for (const m of markers || []) {
      const c = m.c, L = (i, j) => Math.hypot(c[2*i] - c[2*j], c[2*i+1] - c[2*j+1]);
      const px = Math.max((L(0, 3) + L(1, 2)) / 2, (L(0, 1) + L(2, 3)) / 2);
      if (!(px > 8)) continue;
      const z = fpx * sideM / px, x = (c[0] + c[2] + c[4] + c[6]) / 4 + ox;
      if (!best || px > best.px) best = { z, px, off: x / W - 0.5 };
    }
    return best;
  };
  Plot.setDistance = (d) => { if (d) S.dist = { ...d, t: Date.now() }; };
  const distNow = () => (S.dist && Date.now() - S.dist.t < 1500) ? S.dist : null;
  const tolR = (r) => Math.max(0.4, 0.04 * r);
  Plot.distLine = () => {
    if (!S.on || !(S.plan.markerCm || S.arMode)) return null;
    const d = distNow();
    if (!d) return { cls: 'warn', txt: S.arMode ? (S.arMsg || 'Seguimiento perdido') + (S.plan.markerCm ? '. Apunta al marcador del jalón.' : '. Muévete despacio apuntando a zonas con textura.') : 'Marcador del centro no visto: apunta al jalón.' };
    const target = S.phase === 'trans' ? S.plan.rings[S.ring + 1].r : ringNow().r, e = d.z - target;
    const txt = `Centro a ${fmt(d.z)} m (vuelta a ${fmt(target)} m)`;
    if (S.phase === 'trans') return { cls: Math.abs(e) <= tolR(target) ? 'ok' : 'warn', txt: Math.abs(e) <= tolR(target) ? `${txt}: has llegado.` : `${txt}: acércate ${fmt(e)} m.` };
    const look = d.ar && S.ar && Math.abs(S.ar.facing) > 12 ? ` · gira ${Math.round(Math.abs(S.ar.facing))}° a la ${S.ar.facing > 0 ? 'derecha' : 'izquierda'} para mirar al centro` : '';
    if (Math.abs(e) <= tolR(target)) return { cls: look ? 'warn' : 'ok', txt: `${txt} ✓${look}` };
    if (look) return { cls: 'bad', txt: (e > 0 ? `${txt}: acércate ${fmt(e)} m` : `${txt}: aléjate ${fmt(-e)} m`) + look };
    return { cls: 'bad', txt: e > 0 ? `${txt}: acércate ${fmt(e)} m.` : `${txt}: aléjate ${fmt(-e)} m.` };
  };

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
      const done = i < S.ring ? g.n : (i === S.ring && S.phase === 'ring' ? Math.min(g.n, Math.ceil(S.shots / (P.tiers === 2 ? 2 : 1))) : (i === S.ring ? g.n : 0));
      for (let s = 0; s < g.n; s++) {
        const th = Math.PI / 2 + dir * s * g.deg * rad, x = m + g.r * k * Math.cos(th), y = m + g.r * k * Math.sin(th);
        c.fillStyle = s < done ? '#2fbf71' : '#ffffff55'; c.beginPath(); c.arc(x, y, (s < done ? 2.2 : 1.4) * dpr, 0, 7); c.fill();
      }
    });
    // posición actual estimada por el giro acumulado
    const g = ringNow(); let th = null;
    if (S.phase === 'ring' && S.startYaw != null && S.yaw != null) th = Math.PI / 2 + dir * Math.abs(S.yaw - S.startYaw) * rad;
    else if (S.phase === 'ring' && !S.shots) th = Math.PI / 2;
    const rr = arFresh() ? S.ar.d : g.r; // con ARCore, a la distancia real al centro
    if (th != null) { c.fillStyle = '#f0b429'; c.beginPath(); c.arc(m + rr * k * Math.cos(th), m + rr * k * Math.sin(th), 4.5 * dpr, 0, 7); c.fill(); }
  };

  G.Plot = Plot;
})(typeof self !== 'undefined' ? self : globalThis);
