// NubeMóvil – interfaz: proyectos, captura con solape en vivo, procesado y visor 3D.
import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';
const APP_VERSION = 'v24'; // subir junto con sw.js y los VERSION del motor

const $ = (s) => document.querySelector(s);
const DB = self.DB, Pipeline = self.Pipeline;
const state = { project: null, photos: [], stream: null, ghostOn: true, liveBusy: false, liveTimer: null, live: null, lastPhotoGray: null };

// ---------- utilidades ----------
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => { t.hidden = true; }, ms); }
function go(view) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  $('#v-' + view).classList.add('active');
  if (view !== 'capture') stopCamera();
  if (view !== 'viewer') stopViewer();
  if (view === 'home') renderHome();
  if (view === 'project') renderProject();
}
document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
const fmtDate = (t) => new Date(t).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' });
function download(buf, name, type = 'application/octet-stream') {
  if (self.Nativo?.activo) {  // app Android: la WebView no descarga blobs → se guarda en Descargas/NubeMovil
    self.Nativo.guardar(buf, name, type).then(r => toast(`Guardado en ${r.ruta}`, 4000)).catch(e => toast('No se pudo guardar: ' + (e.message || e), 6000));
    return;
  }
  const url = URL.createObjectURL(buf instanceof Blob ? buf : new Blob([buf], { type })); const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
const safeName = (s) => (s || 'nube').replace(/[^\p{L}\p{N}_-]+/gu, '_');

// ---------- worker ----------
const worker = new Worker('js/worker.js');
let workerReady = false; const waiters = [];
worker.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'ready') { workerReady = true;
    const mixed = (m.parts || []).some(v => v !== m.version) || m.version !== APP_VERSION;
    $('#engine-status').textContent = mixed ? `⚠️ Versión mezclada (app ${APP_VERSION}, motor ${m.version}): cierra la app del todo y ábrela con conexión.` : 'Motor de cálculo listo (funciona sin conexión).';
    $('#app-version').textContent = `NubeMóvil ${APP_VERSION} · motor ${m.version || '?'}` + (self.Nativo?.apk ? ` · APK ${self.Nativo.apk}` : ''); return; }
  if (m.type === 'loading') return;
  for (let i = 0; i < waiters.length; i++) if (waiters[i](m)) { waiters.splice(i, 1); break; }
  if (m.type === 'progress') onProgress(m);
};
worker.onerror = (e) => { $('#engine-status').textContent = 'Error cargando el motor: ' + e.message; };
worker.postMessage({ type: 'init' });
const ask = (msg, transfer = []) => new Promise((res) => {
  const id = Math.random().toString(36).slice(2); msg.id = id;
  waiters.push((m) => { if (m.id === id || (msg.type === 'process' && (m.type === 'done' || m.type === 'error'))) { res(m); return true; } return false; });
  worker.postMessage(msg, transfer);
});

// ---------- inicio ----------
async function renderHome() {
  const list = $('#project-list'); list.innerHTML = '';
  const ps = (await DB.all('projects')).sort((a, b) => b.created - a.created);
  if (!ps.length) list.innerHTML = '<li><span>Aún no hay levantamientos.</span></li>';
  for (const p of ps) {
    const li = document.createElement('li');
    li.innerHTML = `<span><b></b><br><small>${fmtDate(p.created)} · ${p.nPhotos || 0} fotos${p.hasCloud ? ' · nube ✓' : ''}</small></span><span>›</span>`;
    li.querySelector('b').textContent = (p.plot ? '🎯 ' : '') + p.name;
    li.onclick = () => openProject(p.id);
    list.appendChild(li);
  }
}
$('#btn-new').onclick = async () => {
  const name = `Levantamiento ${new Date().toLocaleDateString('es-ES')} ${new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`;
  const id = await DB.put('projects', { name, created: Date.now(), nPhotos: 0 });
  await openProject(id);
};
// Parcela de campo: levantamiento nuevo con el modo parcela circular; al activarlo se abre la cámara
$('#btn-new-plot').onclick = async () => {
  const name = `Parcela ${new Date().toLocaleDateString('es-ES')} ${new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`;
  const id = await DB.put('projects', { name, created: Date.now(), nPhotos: 0 });
  await openProject(id); state.plotNew = true; $('#btn-plot').onclick();
};
$('#btn-help').onclick = () => $('#help').showModal();
// Importar un levantamiento exportado («Exportar fotos»): pensado para calcular en el PC, con más memoria y más rápido.
// Recupera el orden, los datos de sensores (giro, GPS, ARCore) y los ajustes de la parcela de metadatos.json.
$('#zip-import').onchange = async (e) => {
  const fl = [...e.target.files].sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true })); e.target.value = ''; if (!fl.length) return;
  const file = fl[0];
  try {
    // .zip (una o varias partes) o fotos sueltas (con metadatos.json opcional)
    const ents = [];
    for (const f of fl) {
      if (/\.zip$/i.test(f.name) || f.type === 'application/zip' || f.type === 'application/x-zip-compressed') ents.push(...await self.readZip(f));
      else ents.push({ name: f.name, blob: async () => f });
    }
    const mj = ents.find(x => /(^|\/)metadatos\.json$/.test(x.name));
    const md = mj ? JSON.parse(await (await mj.blob()).text()) : null;
    const imgs = ents.filter(x => /\.jpe?g$/i.test(x.name));
    if (!imgs.length) throw new Error('El .zip no tiene fotos .jpg');
    const byName = new Map(imgs.map(x => [x.name.split('/').pop(), x]));
    if (md && md.partes > 1 && fl.length < md.partes) toast(`Ojo: la exportación tiene ${md.partes} partes y has elegido ${fl.length}. Se importan solo esas fotos.`, 6000);
    const order = md && md.fotos ? md.fotos.map(m => ({ ent: byName.get(m.foto), meta: m })).filter(x => x.ent)
      : imgs.sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true })).map(ent => ({ ent, meta: null }));
    const aj = (md && md.ajustes) || {};
    const proj = { name: (md && md.levantamiento) || file.name.replace(/(_fotos)?(_parte\d+de\d+)?\.zip$/i, ''), created: Date.now(), nPhotos: 0, imported: true };
    for (const k of ['plot', 'f35', 'markerCm', 'loop', 'interval']) if (aj[k] != null) proj[k] = aj[k];
    const id = await DB.put('projects', proj); proj.id = id;
    state.project = proj; state.photos = [];
    for (let i = 0; i < order.length; i++) {
      const { ent, meta } = order[i], blob = new Blob([await ent.blob()], { type: 'image/jpeg' });
      let m = meta ? { ...meta } : null;
      if (m) { delete m.foto; delete m.w; delete m.h; }
      else { const ex = await self.readExifFocal(blob); m = { source: 'import', name: ent.name, f35: ex.f35 || null, gps: ex.gps || null }; }
      await addPhoto(blob, m);
      if (i % 10 === 0) toast(`Importando ${i + 1}/${order.length} fotos…`, 4000);
    }
    toast(`Importadas ${order.length} fotos${md ? ' con sus datos de la app' : ''}.`, 4000);
    await openProject(id);
  } catch (err) { toast('No se pudo importar: ' + (err.message || err), 6000); renderHome(); }
};

// ---------- proyecto ----------
async function openProject(id) { state.project = await DB.get('projects', id); go('project'); }
async function renderProject() {
  const p = state.project; if (!p) return go('home');
  $('#p-name').textContent = p.name;
  state.photos = await DB.photos(p.id);
  const res = await DB.get('results', p.id);
  $('#btn-view').disabled = !res;
  plotStatus();
  const ov = state.photos.slice(1).map(ph => ph.meta.overlap).filter(v => v != null);
  const low = ov.filter(v => v < 0.5).length;
  $('#p-stats').textContent = `${state.photos.length} fotos` + (ov.length ? ` · solape medio ${(100 * ov.reduce((a, b) => a + b, 0) / ov.length).toFixed(0)} %` : '') +
    (low ? ` · ⚠️ ${low} con poco solape` : '') + (res ? ` · nube: ${(res.n).toLocaleString('es-ES')} puntos${res.scaled ? ' (en metros)' : ' (sin escala)'}` : '');
  const grid = $('#photo-grid'); grid.innerHTML = '';
  state.photos.forEach((ph, k) => {
    const f = document.createElement('figure');
    const o = ph.meta.overlap;
    const cls = k === 0 || o == null ? '' : o >= 0.6 && o <= 0.9 ? 'b-ok' : o >= 0.4 ? 'b-warn' : 'b-bad';
    f.innerHTML = `<img class="${cls}" loading="lazy"><figcaption>${k + 1}${k > 0 && o != null ? ` · ${(o * 100).toFixed(0)}%` : ''}</figcaption><button class="del" title="Borrar">✕</button>`;
    f.querySelector('img').src = URL.createObjectURL(ph.thumb || ph.blob);
    f.querySelector('img').onclick = () => shareOrDownload(new File([ph.blob], `${safeName(state.project.name)}_foto_${String(k + 1).padStart(2, '0')}.jpg`, { type: 'image/jpeg' }));
    f.querySelector('.del').onclick = async () => { if (!confirm(`¿Borrar la foto ${k + 1}?`)) return; await DB.del('photos', ph.id); await reindex(); renderProject(); };
    grid.appendChild(f);
  });
  checkCrashedRun();
}
async function reindex() {
  const ph = await DB.photos(state.project.id);
  for (let i = 0; i < ph.length; i++) if (ph[i].idx !== i) { ph[i].idx = i; await DB.put('photos', ph[i]); }
  state.project.nPhotos = ph.length; await DB.put('projects', state.project);
}
async function shareOrDownload(file) {
  if (self.Nativo?.activo) { try { await self.Nativo.guardar(file, file.name, file.type, true); } catch (e) { toast('No se pudo compartir: ' + (e.message || e), 6000); } return; }
  try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: file.name }); return; } }
  catch (e) { if (e && e.name === 'AbortError') return; }
  download(file, file.name, file.type);
}
// Exportar fotos: en partes de como mucho ~200 MB (un .zip enorme fallaba al guardarlo o compartirlo en el móvil).
// En la app Android cada parte se guarda en Descargas/NubeMovil; en el navegador se descarga. Con una sola parte
// pequeña se ofrece compartir, como antes. Cada parte lleva metadatos.json completo, así que el PC las une al importar.
$('#btn-export-photos').onclick = async () => {
  const ph = await DB.photos(state.project.id); if (!ph.length) { toast('No hay fotos.'); return; }
  const PARTE_MAX = (parseFloat(localStorage.getItem('nubemovil.parteMB')) || 200) * 1024 * 1024; // tamaño de parte (MB), ajustable para pruebas
  const P = state.project, pad = Math.max(2, String(ph.length).length), names = ph.map((x, k) => `foto_${String(k + 1).padStart(pad, '0')}.jpg`);
  const res = await DB.get('results', P.id);
  const ajustes = { plot: P.plot || null, f35: P.f35 || null, markerCm: P.markerCm || null, loop: !!P.loop, interval: P.interval || null, created: P.created };
  const meta = ph.map((x, k) => ({ foto: names[k], ...x.meta }));
  // repartir en partes por tamaño
  const partes = []; let cur = [], tam = 0;
  ph.forEach((x, k) => { if (cur.length && tam + x.blob.size > PARTE_MAX) { partes.push(cur); cur = []; tam = 0; } cur.push(k); tam += x.blob.size; });
  if (cur.length) partes.push(cur);
  const total = ph.reduce((a, x) => a + x.blob.size, 0), base = safeName(P.name);
  toast(`Preparando ${ph.length} fotos (${Math.round(total / 1e6)} MB${partes.length > 1 ? `, en ${partes.length} partes` : ''})…`, 4000);
  try {
    for (let pi = 0; pi < partes.length; pi++) {
      const files = [];
      for (const k of partes[pi]) files.push({ name: names[k], data: ph[k].blob, crc: self.zipCrc(new Uint8Array(await ph[k].blob.arrayBuffer())) });
      files.push({ name: 'metadatos.json', data: new TextEncoder().encode(JSON.stringify({ app: 'NubeMóvil', version: APP_VERSION, levantamiento: P.name, parte: pi + 1, partes: partes.length, ajustes, fotos: meta }, null, 1)) });
      const logTxt = P.lastLog || (res && res.log); if (logTxt && pi === 0) files.push({ name: 'registro_procesado.txt', data: new TextEncoder().encode(logTxt) });
      const nombre = partes.length > 1 ? `${base}_fotos_parte${pi + 1}de${partes.length}.zip` : `${base}_fotos.zip`;
      const zip = new File([self.makeZip(files)], nombre, { type: 'application/zip' });
      if (partes.length === 1 && zip.size < 150e6) { await shareOrDownload(zip); return; }
      toast(`Guardando parte ${pi + 1} de ${partes.length}…`, 60000);
      if (self.Nativo?.activo) await self.Nativo.guardar(zip, nombre, 'application/zip');
      else { download(zip, nombre, 'application/zip'); await new Promise(r => setTimeout(r, 1500)); }
    }
    toast(self.Nativo?.activo ? `✅ ${partes.length} archivo(s) .zip en Descargas/NubeMovil. En el PC, «Importar levantamiento» y elige todas las partes a la vez.` : `✅ ${partes.length} archivo(s) .zip descargados.`, 8000);
  } catch (e) { toast('No se pudo exportar: ' + (e.message || e), 8000); }
};
$('#p-rename').onclick = async () => { const n = prompt('Nombre del levantamiento', state.project.name); if (n) { state.project.name = n; await DB.put('projects', state.project); renderProject(); } };
$('#btn-del-project').onclick = async () => { if (!confirm('¿Borrar el levantamiento con todas sus fotos y su nube?')) return; await DB.deleteProject(state.project.id); state.project = null; go('home'); };

async function makeThumb(blob, max = 240) {
  const bmp = await createImageBitmap(blob); const s = max / Math.max(bmp.width, bmp.height);
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); const dims = [bmp.width, bmp.height]; bmp.close();
  return { thumb: await new Promise(r => c.toBlob(r, 'image/jpeg', 0.7)), w: dims[0], h: dims[1] };
}
async function addPhoto(blob, meta) {
  const idx = state.photos.length;
  const { thumb, w, h } = await makeThumb(blob);
  const rec = { projectId: state.project.id, idx, blob, thumb, meta: { ...meta, w, h, time: meta.time || Date.now() } };
  rec.id = await DB.put('photos', rec); state.photos.push(rec);
  state.project.nPhotos = state.photos.length; await DB.put('projects', state.project);
  return rec;
}
$('#file-import').onchange = async (e) => {
  // nombres con número (foto_1, foto_2… foto_100 o IMG_…): orden numérico; si no, por fecha
  const files = [...e.target.files].sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true }) || a.lastModified - b.lastModified);
  toast(`Importando ${files.length} fotos…`);
  for (const f of files) { const ex = await self.readExifFocal(f); await addPhoto(f, { source: 'import', name: f.name, f35: ex.f35 || null, gps: ex.gps || null }); }
  e.target.value = ''; renderProject();
};

// ---------- captura con solape en vivo ----------
const motion = { g: null, q: null, qShot: null };
function onMotion(e) {
  const a = e.accelerationIncludingGravity; if (a && a.x != null) motion.g = [a.x, a.y, a.z];
  const r = e.rotationRate; if (r && r.alpha != null) motion.rate = Math.hypot(r.alpha, r.beta, r.gamma); // °/s
  const l = e.acceleration; if (l && l.x != null) motion.lin = Math.hypot(l.x, l.y, l.z); // m/s² sin gravedad
  const now = Date.now(); motion.rateT = now;
  const still = (motion.rate == null || motion.rate < 12) && (motion.lin == null || motion.lin < 0.5);
  if (!still) motion.lastMove = now;
  if (motion.firstT == null) motion.firstT = now;
}
// orientación del móvil (cuaternión a partir de alpha/beta/gamma, convención ZXY del W3C)
function onOrient(e) {
  if (e.alpha == null) return;
  const d = Math.PI / 360, x = e.beta * d, y = e.gamma * d, z = e.alpha * d;
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z);
  motion.q = [cx*cy*cz - sx*sy*sz, sx*cy*cz - cx*sy*sz, cx*sy*cz + sx*cy*sz, cx*cy*sz + sx*sy*cz];
}
const rotSinceShot = () => { const a = motion.q, b = motion.qShot; if (!a || !b) return null;
  const d = Math.abs(a[0]*b[0] + a[1]*b[1] + a[2]*b[2] + a[3]*b[3]); return 2 * Math.acos(Math.min(1, d)) * 180 / Math.PI; };
async function enableMotion() {
  try { if (typeof DeviceMotionEvent !== 'undefined' && DeviceMotionEvent.requestPermission) await DeviceMotionEvent.requestPermission(); } catch (e) { /* denegado */ }
  try { if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) await DeviceOrientationEvent.requestPermission(); } catch (e) { /* denegado */ }
  window.addEventListener('devicemotion', onMotion);
  window.addEventListener('deviceorientation', onOrient);
}
// gravedad ("arriba") en coordenadas de cámara (x der., y abajo, z hacia delante)
function gravityCam() {
  if (!motion.g) return null;
  const [dx, dy, dz] = motion.g, th = ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * Math.PI / 180;
  let sx = dx * Math.cos(th) - dy * Math.sin(th), sy = dx * Math.sin(th) + dy * Math.cos(th), sz = dz;
  if (sy < 0) { sx = -sx; sy = -sy; sz = -sz; } // convenios de signo distintos según navegador: el móvil se sostiene derecho
  const n = Math.hypot(sx, sy, sz); if (n < 5) return null;
  return [sx / n, -sy / n, -sz / n];
}

$('#btn-capture').onclick = async () => {
  if (await arCaptureStart()) return; // app Android en modo parcela: cámara de ARCore con posición respecto al centro
  go('capture'); await enableMotion();
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } } });
  } catch (e) { toast('No se pudo abrir la cámara: ' + e.message + '. Necesita HTTPS y permiso de cámara.', 5000); go('project'); return; }
  const v = $('#video'); v.srcObject = state.stream; await v.play();
  try { const tr = state.stream.getVideoTracks()[0], cap = tr.getCapabilities ? tr.getCapabilities() : {}; if (cap.zoom) await tr.applyConstraints({ advanced: [{ zoom: cap.zoom.min }] }); } catch (e) { /* opcional */ }
  setupExposure(); setupFullCapture(); startGPS();
  $('#cap-count').textContent = state.photos.length;
  const last = state.photos[state.photos.length - 1];
  if (last) { await setLiveRef(last.blob); $('#ghost').src = URL.createObjectURL(last.thumb); $('#last-thumb').src = $('#ghost').src; }
  else { await ask({ type: 'live-ref', gray: null }); $('#ghost').removeAttribute('src'); $('#last-thumb').removeAttribute('src'); state.live = null; showOverlap(null); }
  motion.qShot = motion.q ? motion.q.slice() : null;
  renderAuto(); renderIv();
  layoutOverlay(); state.liveTimer = setInterval(liveTick, 300); state.statsTimer = setInterval(frameStats, 150);
  plotCaptureStart();
};
// Compensación de exposición (Chrome Android; en iOS no está disponible desde la web)
// Exposición automática: si hay zonas quemadas baja la compensación; si la imagen queda oscura y sin quemados, la sube.
// El control ☀ manual queda oculto salvo que se toque "☀ manual".
const expo = { tr: null, ec: null, val: 0, auto: true, lastAdj: 0 };
async function setExpo(v) {
  if (!expo.tr || !expo.ec) return;
  v = Math.min(expo.ec.max, Math.max(Math.max(expo.ec.min, -2), Math.round(v / (expo.ec.step || 0.1)) * (expo.ec.step || 0.1)));
  if (Math.abs(v - expo.val) < 1e-3) return;
  expo.val = v; $('#expo').value = v; $('#expo-val').textContent = (v > 0 ? '+' : '') + v.toFixed(1) + ' EV';
  try { await expo.tr.applyConstraints({ advanced: [{ exposureCompensation: v }] }); } catch (e) { /* */ }
  state.project.expo = v; DB.put('projects', state.project);
}
function setupExposure() {
  const box = $('#expo-box'), inp = $('#expo'); box.hidden = true; expo.tr = null; expo.ec = null;
  try {
    const tr = state.stream.getVideoTracks()[0], cap = tr.getCapabilities ? tr.getCapabilities() : {};
    const adv = {}; if (cap.exposureMode && cap.exposureMode.includes('continuous')) adv.exposureMode = 'continuous';
    if (cap.whiteBalanceMode && cap.whiteBalanceMode.includes('continuous')) adv.whiteBalanceMode = 'continuous';
    if (Object.keys(adv).length) tr.applyConstraints({ advanced: [adv] }).catch(() => {});
    if (!cap.exposureCompensation) return;
    expo.tr = tr; expo.ec = cap.exposureCompensation; expo.auto = state.project.expoManual ? false : true;
    inp.min = expo.ec.min; inp.max = expo.ec.max; inp.step = expo.ec.step || 0.1;
    expo.val = NaN; setExpo(state.project.expo != null ? state.project.expo : 0);
    inp.oninput = () => setExpo(parseFloat(inp.value));
    $('#expo-mode').hidden = false; renderExpoMode();
  } catch (e) { /* sin control de exposición */ }
}
function renderExpoMode() { $('#expo-mode').textContent = expo.auto ? '☀ auto' : '☀ manual'; $('#expo-box').hidden = expo.auto || !expo.ec; $('#expo-mode').hidden = !expo.ec; }
$('#expo-mode').onclick = () => { expo.auto = !expo.auto; state.project.expoManual = !expo.auto; DB.put('projects', state.project); renderExpoMode(); };
function autoExposure(st) {
  // cambios lentos y con histéresis; congelada mientras el disparo automático está a punto de disparar
  if (!expo.auto || !expo.ec || fe.locked || Date.now() - expo.lastAdj < 2500) return;
  if (auto.on && state.live && state.live.inliers >= 20 && st.clip < 0.15) return;
  // Contraluz: si gran parte de la imagen está en sombra, se prioriza ver las sombras y se deja quemar la
  // ventana o el cielo (antes se bajaba la exposición por los quemados y la escena quedaba casi negra).
  let d = 0;
  if (st.dark > 0.35 && st.clip < 0.3) { if (expo.val < 1.5) d = +0.33; }
  else if (st.clip > 0.05 && st.dark < 0.2) d = st.clip > 0.15 ? -0.67 : -0.33;
  else if (st.clip < 0.003 && st.mean < 85 && expo.val < 0) d = +0.33;
  if (d) { expo.lastAdj = Date.now(); setExpo(expo.val + d); }
}

// Estadísticas rápidas de la imagen (cada 150 ms): quemados, brillo, nitidez y movimiento entre fotogramas
const still = { prev: null, diffs: [], since: 0, sharp: [], last: null };
function frameStats() {
  const v = $('#video'); if (!state.stream || !v.videoWidth) return;
  const g = grabGray(v, v.videoWidth, v.videoHeight, 160), n = g.gray.length, w = g.w, h = g.h;
  let clip = 0, sum = 0, dark = 0; for (let i = 0; i < n; i++) { const x = g.gray[i]; sum += x; if (x >= 250) clip++; else if (x < 30) dark++; }
  let lap = 0, cnt = 0;
  for (let y = 1; y < h - 1; y += 2) for (let x = 1; x < w - 1; x += 2) { const i = y * w + x; const l = 4 * g.gray[i] - g.gray[i-1] - g.gray[i+1] - g.gray[i-w] - g.gray[i+w]; lap += l * l; cnt++; }
  const sharp = lap / cnt;
  let diff = null; if (still.prev && still.prev.length === n) { let d = 0; for (let i = 0; i < n; i += 2) d += Math.abs(g.gray[i] - still.prev[i]); diff = d / (n / 2); }
  still.prev = g.gray;
  const now = Date.now();
  if (diff != null) { still.diffs.push([now, diff]); while (still.diffs.length && now - still.diffs[0][0] > 15000) still.diffs.shift(); }
  still.sharp.push([now, sharp]); while (still.sharp.length && now - still.sharp[0][0] > 4000) still.sharp.shift();
  // quieto (adaptativo): diferencia entre fotogramas baja respecto al mínimo reciente (tolera el temblor de la mano)
  const minD = Math.min(...still.diffs.map(d => d[1]));
  const expoJump = now - expo.lastAdj < 800; // un cambio de exposición altera la imagen: no cuenta como movimiento
  const imgStill = diff != null && (expoJump || diff < Math.min(12, Math.max(3.5, 1.8 * minD)));
  const gyroOk = motion.rate == null || now - (motion.rateT || 0) > 1000 || motion.rate < 40;
  if (!(imgStill && gyroOk)) still.since = now;
  const maxSharp = Math.max(...still.sharp.map(x => x[1]));
  const st = { clip: clip / n, dark: dark / n, mean: sum / n, sharp, sharpOk: sharp >= 0.6 * maxSharp, stillMs: now - still.since, diff };
  still.last = st;
  $('#clip-warn').hidden = st.clip < 0.06 || expo.auto && !!expo.ec;
  autoExposure(st);
  if (state.live) autoCheck(state.live);
}
function startGPS() {
  state.gps = null; $('#gps-badge').textContent = '';
  if (!navigator.geolocation) return;
  try { state.gpsWatch = navigator.geolocation.watchPosition((p) => {
      state.gps = { lat: p.coords.latitude, lon: p.coords.longitude, alt: p.coords.altitude, acc: p.coords.accuracy, t: Date.now() };
      $('#gps-badge').textContent = `GPS ±${Math.round(p.coords.accuracy)} m`;
    }, () => { $('#gps-badge').textContent = 'sin GPS'; }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }); } catch (e) { /* */ }
}
function stopCamera() {
  arStop(); ivStop(); fe.locked = false; fullCap.ic = null;
  if (state.gpsWatch != null) { navigator.geolocation.clearWatch(state.gpsWatch); state.gpsWatch = null; }
  clearInterval(state.liveTimer); state.liveTimer = null; clearInterval(state.statsTimer); state.statsTimer = null; clearInterval(state.plotTimer); state.plotTimer = null; clearInterval(state.markerTimer); state.markerTimer = null; still.prev = null; still.diffs = []; still.sharp = [];
  if (state.stream) { state.stream.getTracks().forEach(t => t.stop()); state.stream = null; }
}
$('#cap-close').onclick = () => go('project');
$('#ghost-toggle').onclick = () => { state.ghostOn = !state.ghostOn; $('#ghost').classList.toggle('off', !state.ghostOn); };
window.addEventListener('resize', layoutOverlay);
function layoutOverlay() {
  const v = $('#video'), o = $('#overlay'), g = $('#ghost'); if (!v.videoWidth) return;
  const W = innerWidth, H = innerHeight, s = Math.min(W / v.videoWidth, H / v.videoHeight);
  const w = v.videoWidth * s, h = v.videoHeight * s;
  for (const el of [v, g, o]) { el.style.width = w + 'px'; el.style.height = h + 'px'; }
  o.width = Math.round(w * devicePixelRatio); o.height = Math.round(h * devicePixelRatio);
  drawOverlay();
}
const LIVE = 480;
function grabGray(src, sw, sh, max = LIVE) {
  const s = Math.min(1, max / Math.max(sw, sh)), w = Math.round(sw * s), h = Math.round(sh * s);
  const key = 'c' + max; const c = grabGray[key] || (grabGray[key] = document.createElement('canvas')); if (c.width !== w) c.width = w; if (c.height !== h) c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(src, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data, g = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = (d[4*i] * 77 + d[4*i+1] * 150 + d[4*i+2] * 29) >> 8;
  return { gray: g, w, h };
}
async function setLiveRef(src) {
  if (src instanceof HTMLCanvasElement) { const g = grabGray(src, src.width, src.height); await ask({ type: 'live-ref', ...g }, [g.gray.buffer]); return; }
  const bmp = await createImageBitmap(src); const g = grabGray(bmp, bmp.width, bmp.height); bmp.close();
  await ask({ type: 'live-ref', ...g }, [g.gray.buffer]);
}
async function liveTick() {
  const v = $('#video'); if (state.liveBusy || !v.videoWidth || !workerReady) return;
  if (!state.photos.length) return;
  state.liveBusy = true;
  try { const g = grabGray(v, v.videoWidth, v.videoHeight);
    const r = await ask({ type: 'live', ...g }, [g.gray.buffer]); if (state.stream) { state.live = smoothLive(r); showOverlap(state.live); } }
  finally { state.liveBusy = false; }
}
// ---------- disparo automático ----------
// Caminas y te detienes: al quedarte quieto ~0,6 s dispara, si la zona común y el ángulo son válidos.
// Si te pasas del paso elegido sin detenerte, la app vibra y te pide que pares.
const AUTO_T = { short: 2.0, normal: 3.0, long: 4.5 };
const auto = { on: false, shooting: false, last: 0, warned: 0 };
function autoStep() { return (state.project && state.project.autoStep) || 'normal'; }
function renderAuto() {
  $('#auto-toggle').classList.toggle('on', auto.on); $('#auto-box').hidden = !auto.on; $('#shutter').classList.toggle('auto', auto.on);
  document.querySelectorAll('#auto-box [data-step]').forEach(b => b.classList.toggle('sel', b.dataset.step === autoStep()));
}
$('#auto-toggle').onclick = () => { auto.on = !auto.on; if (auto.on && iv.on) { ivStop(); iv.on = false; renderIv(); } renderAuto();
  toast(auto.on ? (state.photos.length ? 'Automático: camina y detente; disparará al quedarte quieto' : 'Automático: haz tú la primera foto; luego camina y detente') : 'Disparo manual', 3500); };
document.querySelectorAll('#auto-box [data-step]').forEach(b => b.onclick = () => { state.project.autoStep = b.dataset.step; DB.put('projects', state.project); renderAuto(); });
// Disparo automático tolerante: no exige quietud total (en mano siempre hay temblor).
// Dispara cuando hay zona común y desplazamiento suficiente y la imagen está nítida (sin desenfoque por movimiento).
async function autoCheck(r) {
  if (!auto.on || auto.shooting || !state.photos.length || !r) { $('#auto-state').textContent = ''; return; }
  const T = AUTO_T[autoStep()], par = r.parallax || 0, st = still.last || { sharpOk: true };
  const linked = r.inliers >= 15 && r.overlap >= 0.15 && par <= 20;
  const plotReady = self.Plot.stepReady(); // modo parcela: el paso lo marca el giro alrededor del centro
  const enough = plotReady != null ? plotReady : (par >= 0.6 * T || r.overlap <= 0.6);
  const gyroOk = motion.rate == null || Date.now() - (motion.rateT || 0) > 1000 || motion.rate < 60;
  const now = Date.now();
  if (linked && enough) { if (!auto.readySince) auto.readySince = now; } else auto.readySince = 0;
  const waited = auto.readySince ? now - auto.readySince : 0;
  const sharpEnough = (st.sharpOk && gyroOk) || waited > 2500; // si en 2,5 s no hay un instante nítido, dispara igualmente
  const mark = (ok) => ok ? '✓' : '✗';
  $('#auto-state').textContent = `solape ${mark(linked)} · paso ${mark(enough)} · nítida ${mark(sharpEnough)}`;
  if (!linked || !enough || !sharpEnough || now - auto.last < 1200) return;
  auto.shooting = true;
  try { await $('#shutter').onclick(); auto.last = Date.now(); auto.readySince = 0; } finally { auto.shooting = false; }
}
// Suavizado del indicador: mediana de las últimas 4 mediciones (el emparejamiento en vivo es ruidoso)
const hist = [];
function smoothLive(r) {
  hist.push(r); if (hist.length > 6) hist.shift();
  const med = (k) => { const a = hist.map(x => x[k] || 0).sort((x, y) => x - y); return a[a.length >> 1]; };
  return { ...r, overlap: med('overlap'), parallax: med('parallax'), inliers: med('inliers') };
}
// Histéresis del estado mostrado: solo cambia si el nuevo estado se repite 2 veces seguidas
const shown = { cls: null, cand: null, n: 0 };
function stableJudge(r) {
  const j = judge(r);
  if (shown.cls === null || j.cls === shown.cls) { shown.cls = j.cls; shown.j = j; shown.cand = null; return j; }
  if (j.cls === shown.cand) { if (++shown.n >= 2) { shown.cls = j.cls; shown.j = j; shown.cand = null; return j; } }
  else { shown.cand = j.cls; shown.n = 1; }
  return { ...shown.j, txt: j.cls === shown.cls ? j.txt : shown.j.txt };
}
function judge(r) {
  if (!r) return { cls: 'ok', txt: 'Primera foto: encuadra la zona y dispara', color: 'var(--ok)' };
  const o = Math.round(r.overlap * 100), par = r.parallax || 0;
  if (r.inliers < 15 || o < 15) return { cls: 'bad', txt: 'Sin zona común con la foto anterior: vuelve hacia donde la hiciste', color: 'var(--bad)' };
  if (par < 0.5) {
    if (r.overlap < 0.5) return { cls: 'bad', txt: `Paso demasiado grande (zona común ${o} %): retrocede un poco`, color: 'var(--bad)' };
    const rot = rotSinceShot();
    if (rot != null && rot > 6) return { cls: 'warn', txt: `Has girado ${rot.toFixed(0)}° sin desplazarte: camina en vez de girar`, color: 'var(--warn)' };
    return { cls: 'warn', txt: `Zona común ${o} %: desplázate un poco más`, color: 'var(--warn)' };
  }
  if (par > 20) return { cls: 'warn', txt: `Demasiado ángulo (${par.toFixed(0)}°): retrocede un poco`, color: 'var(--warn)' };
  return { cls: 'ok', txt: `Zona común ${o} %, ángulo ${par.toFixed(0)}°: bien`, color: 'var(--ok)' };
}
let diag = false;
$('#ov-box').onclick = () => { diag = !diag; toast(diag ? 'Diagnóstico activado (toca la barra para quitarlo)' : 'Diagnóstico desactivado'); };
function showOverlap(r) {
  const j = { ...(r ? stableJudge(r) : judge(r)) };
  if (diag) { const st = still.last || {}, raw = hist[hist.length - 1] || {};
    j.txt = `inl ${raw.inliers ?? '-'}→${r ? r.inliers : '-'} · solape ${raw.overlap != null ? Math.round(raw.overlap * 100) : '-'}→${r ? Math.round(r.overlap * 100) : '-'}% · áng ${raw.parallax != null ? raw.parallax.toFixed(1) : '-'}→${r ? (r.parallax || 0).toFixed(1) : '-'}° · nitidez ${st.sharp ? Math.round(st.sharp) : '-'}${st.sharpOk ? '✓' : '✗'} · giro ${motion.rate != null ? Math.round(motion.rate) : '-'}°/s · expo ${expo.ec ? expo.val.toFixed(1) : '-'}`; }
  $('#ov-fill').style.width = (r ? Math.round(r.overlap * 100) : 0) + '%'; $('#ov-fill').style.background = j.color;
  $('#ov-text').textContent = j.txt; $('#shutter').classList.toggle('ok', j.cls === 'ok');
  drawOverlay();
}
function drawOverlay() {
  const o = $('#overlay'), ctx = o.getContext('2d'); ctx.clearRect(0, 0, o.width, o.height);
  return; // el contorno de la zona común saltaba con el temblor: se muestra solo la barra
  const r = state.live; if (!r || !r.corners) return;
  const j = judge(r);
  ctx.lineWidth = 3 * devicePixelRatio; ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue(j.color.slice(4, -1)) || '#fff';
  ctx.fillStyle = 'rgba(47,191,113,0.12)';
  ctx.beginPath(); r.corners.forEach(([x, y], i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, x * o.width, y * o.height)); ctx.closePath(); ctx.fill(); ctx.stroke();
}
let lostArmed = 0;
$('#shutter').onclick = () => (iv.on ? ivShutter() : shoot(false));
// o: { hr: foto a resolución completa, plotCount: false = no cuenta como estación de la parcela (fotos 2… de una ráfaga), extra: datos para meta }
async function shoot(force, o = {}) {
  if (state.ar) return arShoot(o);
  const v = $('#video'); if (!v.videoWidth) return;
  const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  if (state.photos.length) { const m0 = state.photos[0].meta; if ((m0.w > m0.h) !== (c.width > c.height)) { toast('Mantén la misma orientación que la primera foto.'); return; } }
  // Sin zona común con la foto anterior: la foto quedaría suelta y la nube se partiría en tramos.
  // Se pide un segundo toque para dispararla igualmente.
  if (!force && state.photos.length && state.live && (state.live.inliers < 15 || state.live.overlap < 0.15)) {
    if (!lostArmed || Date.now() - lostArmed > 4000) {
      lostArmed = Date.now(); if (navigator.vibrate) navigator.vibrate([60, 60, 60]);
      toast('⚠️ Esta foto no solapa con la anterior y la nube se cortaría aquí. Vuelve atrás hasta ver verde, o toca otra vez para dispararla igualmente.', 4500);
      return;
    }
  }
  lostArmed = 0;
  $('#cam-wrap').classList.remove('flash'); void $('#cam-wrap').offsetWidth; $('#cam-wrap').classList.add('flash');
  const r = state.live && state.photos.length ? state.live : null;
  const linked = !r || (r.inliers >= 15 && r.overlap >= 0.15);
  const gpsNow = state.gps && Date.now() - state.gps.t < 10000 ? { ...state.gps } : null;
  const gravity = gravityCam(), q = motion.q ? Array.from(motion.q) : null, rotPrev = rotSinceShot(), rate = motion.rate != null && Date.now() - (motion.rateT || 0) < 1000 ? Math.round(motion.rate) : null;
  // foto a resolución completa (ImageCapture) o fotograma del vídeo
  let blob = o.hr ? await takeFull() : null; const hr = !!blob;
  if (!blob) blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.93));
  // las fotos completas son las del sensor entero: su focal es la de la cámara nativa (Camera2 en el APK) o la aprendida para ellas
  const f35 = hr ? (self.Nativo?.camara?.f35 || learnedF35foto() || null) : null;
  const meta = { source: hr ? 'photo' : 'camera', hr, gravity, gps: gpsNow, overlap: r ? r.overlap : null, inliers: r ? r.inliers : null, parallax: r ? r.parallax : null, shift: r ? r.shift : null, f35, rate, lock: fe.locked || null, ...(o.extra || {}) };
  meta.plot = o.plotCount === false ? null : self.Plot.onShot(); if (meta.plot) { state.project.plot.state = self.Plot.saveable(); DB.put('projects', state.project); }
  meta.rotPrev = rotPrev; meta.q = q; meta.expo = expo.ec ? expo.val : null; motion.qShot = motion.q ? motion.q.slice() : null;
  const rec = await addPhoto(blob, meta);
  if (hr && state.photos.length > 1 && (rec.meta.w > rec.meta.h) !== (state.photos[0].meta.w > state.photos[0].meta.h))
    toast('⚠️ La foto completa salió con otra orientación que la primera: bloquea la rotación de la pantalla.', 4500);
  $('#cap-count').textContent = state.photos.length;
  const url = URL.createObjectURL(rec.thumb); $('#ghost').src = url; $('#last-thumb').src = url;
  state.live = null; hist.length = 0; shown.cls = null; drawOverlay();
  await setLiveRef(c); // referencia del solape en vivo: el fotograma de vídeo (mismo encuadre que la vista previa)
  if (navigator.vibrate) navigator.vibrate(30);
  return { linked, hr };
}

// ---------- foto a resolución completa, foco y exposición fijos ----------
// ImageCapture.takePhoto() da la foto del sensor entero (Chrome Android y la WebView del APK). Si falla, se usa el vídeo.
const fullCap = { ic: null, settings: null, label: '', fails: 0 };
async function setupFullCapture() {
  fullCap.ic = null; fullCap.label = ''; fullCap.fails = 0;
  if (typeof ImageCapture === 'undefined' || !state.stream) return renderIv();
  try {
    const ic = new ImageCapture(state.stream.getVideoTracks()[0]), pc = await ic.getPhotoCapabilities(), st = {};
    if (pc.imageWidth && pc.imageWidth.max) { st.imageWidth = pc.imageWidth.max; st.imageHeight = pc.imageHeight.max; fullCap.label = `${pc.imageWidth.max}×${pc.imageHeight.max}`; }
    if (pc.fillLightMode && pc.fillLightMode.includes('off')) st.fillLightMode = 'off'; // nunca flash
    fullCap.ic = ic; fullCap.settings = st;
  } catch (e) { fullCap.ic = null; }
  renderIv();
}
async function takeFull() {
  if (!fullCap.ic) return null;
  try { const b = await fullCap.ic.takePhoto(fullCap.settings); fullCap.fails = 0; if (fe.locked) fe.reapply(); return b; }
  catch (e) {
    if (++fullCap.fails >= 2) { fullCap.ic = null; renderIv(); toast('Este móvil no deja hacer fotos a resolución completa desde la app: se sigue con la imagen de vídeo.', 5000); }
    return null;
  }
}
// Fijar foco, exposición y balance de blancos en los valores actuales (constraints de Image Capture; Chrome Android).
const fe = { locked: false, adv: null, reapply: () => { const tr = state.stream && state.stream.getVideoTracks()[0]; if (tr && fe.adv) tr.applyConstraints({ advanced: [fe.adv] }).catch(() => {}); } };
async function lockFE(on) {
  const tr = state.stream && state.stream.getVideoTracks()[0]; if (!tr || !tr.getCapabilities) { toast('Este navegador no deja fijar el foco ni la exposición.'); return; }
  const cap = tr.getCapabilities(), cur = tr.getSettings ? tr.getSettings() : {}, adv = {}, got = [];
  const has = (k, m) => Array.isArray(cap[k]) && cap[k].includes(m);
  if (on) {
    if (has('focusMode', 'manual')) { adv.focusMode = 'manual'; if (cap.focusDistance && cur.focusDistance != null) adv.focusDistance = cur.focusDistance; got.push('foco'); }
    else if (has('focusMode', 'single-shot')) { adv.focusMode = 'single-shot'; got.push('foco'); }
    if (has('exposureMode', 'manual')) { adv.exposureMode = 'manual'; if (cap.exposureTime && cur.exposureTime) adv.exposureTime = cur.exposureTime; got.push('exposición'); }
    if (has('whiteBalanceMode', 'manual')) { adv.whiteBalanceMode = 'manual'; if (cap.colorTemperature && cur.colorTemperature) adv.colorTemperature = cur.colorTemperature; got.push('color'); }
    if (!got.length) { toast('La cámara de este móvil no deja fijar foco ni exposición desde la app.', 4500); return; }
  } else for (const k of ['focusMode', 'exposureMode', 'whiteBalanceMode']) if (has(k, 'continuous')) adv[k] = 'continuous';
  try { await tr.applyConstraints({ advanced: [adv] }); }
  catch (e) { toast('No se pudo ' + (on ? 'fijar' : 'liberar') + ': ' + (e.message || e), 4000); return; }
  fe.locked = on; fe.adv = on ? adv : null;
  toast(on ? `🔒 Fijado: ${got.join(', ')}. Desbloquea si cambia mucho la luz.` : 'Foco y exposición automáticos', 3500);
  renderIv();
}

// ---------- disparo por intervalos y ráfaga por estación ----------
// Continuo: una foto cada X s mientras camina o con el móvil en una pértiga (se dispara en el instante más quieto
// dentro de una ventana de 0,6 s). En modo parcela no dispara hasta haber avanzado medio paso.
// Ráfaga: en cada estación, N fotos desplazando el móvil entre ellas (paso lateral, pértiga o cruz): girar desde
// el mismo sitio no da paralaje. Cada foto se dispara al detectar que el móvil se ha movido y vuelve a estar quieto.
const iv = { on: false, running: false, busy: false, timer: null, next: 0, b: null, station: 0, audio: null, wake: null, lastWarn: 0 };
const PATRONES = {
  lado: (k) => 'Desplázate unos 30 cm a la derecha sin girar el móvil',
  pertiga: (k) => 'Sube la pértiga un tramo (40–50 cm) sin girarla',
  cruz: (k) => ['', 'Desplaza el móvil 30 cm a la izquierda', 'Desplázalo 60 cm a la derecha (pasa del centro)', 'Vuelve al centro y súbelo 30 cm', 'Bájalo 60 cm'][k] || 'Desplázalo otros 30 cm a la derecha',
};
function ivCfg() { return Object.assign({ s: 1.5, mode: 'cont', n: 5, pat: 'lado', hr: false }, (state.project && state.project.interval) || {}); }
function ivSet(k, v) { state.project.interval = { ...ivCfg(), [k]: v }; DB.put('projects', state.project); renderIv(); }
function renderIv() {
  const c = ivCfg(), burst = c.mode === 'burst';
  $('#int-toggle').classList.toggle('on', iv.on); $('#int-box').hidden = !iv.on;
  $('#int-mode').value = c.mode; $('#int-s').value = String(c.s); $('#int-n').value = String(c.n); $('#int-pat').value = c.pat;
  $('#int-s').hidden = burst; $('#int-burst-opts').hidden = !burst;
  const ar = !!state.ar;
  $('#int-hr').checked = !!c.hr && !!fullCap.ic; $('#int-hr').disabled = !fullCap.ic;
  $('#int-hr').parentElement.hidden = ar; $('#int-lock').hidden = ar;
  $('#int-hr-txt').textContent = fullCap.ic ? `Resolución completa${fullCap.label ? ' (' + fullCap.label + ')' : ''}` : 'Resolución completa (no disponible)';
  $('#int-lock').textContent = fe.locked ? '🔓 Liberar foco y exposición' : '🔒 Fijar foco y exposición'; $('#int-lock').classList.toggle('on', fe.locked);
  $('#shutter').classList.toggle('run', iv.running);
  if (iv.on && !iv.running) ivState(burst ? `Toca el disparador en cada estación: ${c.n} fotos ${({ lado: 'con pasos laterales', pertiga: 'subiendo la pértiga', cruz: 'en cruz' })[c.pat]}.` : `Toca el disparador para empezar (una foto cada ${String(c.s).replace('.', ',')} s) y otra vez para parar.`);
  if (!iv.running) $('#int-big').hidden = true;
}
function ivState(t, cls = '') { const el = $('#int-state'); el.textContent = t; el.className = cls; }
function ivBig(t, cls = '') { const el = $('#int-big'); el.hidden = !t; el.textContent = t || ''; el.className = cls; }
$('#int-toggle').onclick = () => {
  iv.on = !iv.on;
  if (!iv.on) ivStop(); else if (auto.on) { auto.on = false; renderAuto(); }
  renderIv();
};
$('#int-mode').onchange = (e) => { ivStop(); ivSet('mode', e.target.value); };
$('#int-s').onchange = (e) => ivSet('s', parseFloat(e.target.value));
$('#int-n').onchange = (e) => ivSet('n', parseInt(e.target.value, 10));
$('#int-pat').onchange = (e) => ivSet('pat', e.target.value);
$('#int-hr').onchange = (e) => {
  const on = e.target.checked, other = state.photos.some(x => !!x.meta.hr !== on && x.meta.source !== 'import');
  if (other) toast(`⚠️ Este levantamiento ya tiene fotos ${on ? 'de vídeo' : 'a resolución completa'}: no conviene mezclarlas (otra focal). Mejor un levantamiento nuevo.`, 5500);
  ivSet('hr', on);
};
$('#int-lock').onclick = () => lockFE(!fe.locked);

// pitidos: agudo = foto, doble = muévete a la siguiente posición, grave = problema, triple = estación terminada
function beep(kind) {
  try {
    const A = iv.audio || (iv.audio = new (window.AudioContext || window.webkitAudioContext)()); if (A.state === 'suspended') A.resume();
    const seq = { shot: [[1760, 0.06]], move: [[1175, 0.08], [1175, 0.08]], bad: [[330, 0.3]], done: [[1568, 0.1], [1976, 0.1], [2349, 0.18]] }[kind] || [];
    let t = A.currentTime + 0.01;
    for (const [f, d] of seq) { const o = A.createOscillator(), g = A.createGain(); o.frequency.value = f; g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + d); o.connect(g).connect(A.destination); o.start(t); o.stop(t + d); t += d + 0.07; }
  } catch (e) { /* sin audio */ }
}
const gyroCalm = (lim) => motion.rate == null || Date.now() - (motion.rateT || 0) > 1000 || motion.rate < lim;
async function ivShot(o) {
  iv.busy = true;
  try {
    const r = await shoot(true, { hr: !!ivCfg().hr && !state.ar, ...o });
    if (!r) return null;
    if (r.linked) beep('shot');
    else { beep('bad'); if (navigator.vibrate) navigator.vibrate([80, 60, 80]); }
    return r;
  } finally { iv.busy = false; }
}
async function ivStart() {
  const c = ivCfg(); iv.running = true;
  try { iv.wake = await navigator.wakeLock?.request('screen'); } catch (e) { iv.wake = null; }
  beep(''); // desbloquea el audio con el toque
  if (c.mode === 'burst') { iv.station++; iv.b = { k: 0, n: c.n, pat: c.pat, lastT: 0, start: Date.now(), plotFirst: true }; }
  else iv.next = Date.now() + 300;
  clearInterval(iv.timer); iv.timer = setInterval(ivTick, 80);
  renderIv();
}
function ivStop() {
  clearInterval(iv.timer); iv.timer = null; iv.running = false; iv.b = null;
  try { iv.wake && iv.wake.release(); } catch (e) { /* */ } iv.wake = null;
  if ($('#int-big')) { $('#int-big').hidden = true; $('#shutter').classList.remove('run'); }
}
async function ivShutter() {
  if (iv.busy) return;
  if (iv.running) {
    if (iv.b) { // ráfaga: un toque durante la espera dispara ya la foto que toca
      const b = iv.b, first = b.k === 0; b.k++; b.lastT = Date.now(); const r = await ivShot({ plotCount: first, extra: { burst: { station: iv.station, k: b.k, n: b.n, pat: b.pat } } });
      return ivBurstAfter(r);
    }
    ivStop(); ivState(`Parado. ${state.photos.length} fotos en total.`); renderIv(); return;
  }
  await ivStart();
}
function ivBurstAfter(r) {
  const b = iv.b; if (!b) return;
  if (b.k >= b.n) {
    beep('done'); if (navigator.vibrate) navigator.vibrate([40, 60, 40, 60, 40]);
    ivStop(); renderIv();
    ivState(`Estación ${iv.station} terminada (${b.n} fotos). Ve a la siguiente estación y toca el disparador.`, '');
    return;
  }
  beep('move'); b.lastT = Date.now(); b.moved = false;
  ivBig(`${b.k + 1}/${b.n} · ${PATRONES[b.pat](b.k)}`);
}
async function ivTick() {
  if (!iv.running || iv.busy) return;
  const now = Date.now(), c = ivCfg();
  if (iv.b) { // ---- ráfaga por estación ----
    const b = iv.b;
    if (b.k === 0) { // primera foto en cuanto el móvil esté quieto (máx. 1 s)
      if (!gyroCalm(15) && now - b.start < 1000) { ivBig('Quieto…'); return; }
      b.k = 1; b.lastT = now; const r = await ivShot({ plotCount: true, extra: { burst: { station: iv.station, k: 1, n: b.n, pat: b.pat } } });
      return ivBurstAfter(r);
    }
    // ¿se ha desplazado? sensores de movimiento o paralaje medido en vivo respecto a la foto anterior
    const sensor = motion.rateT && now - motion.rateT < 1000;
    if ((motion.lastMove || 0) > b.lastT + 250 || (state.live && state.live.parallax >= 1.2)) b.moved = true;
    const el = now - b.lastT, quiet = now - Math.max(motion.lastMove || 0, b.lastT);
    let ready;
    if (!sensor && !state.live) ready = el >= Math.max(2, c.s) * 1000; // sin sensores ni solape en vivo: por tiempo
    else ready = b.moved && el >= 700 && (quiet >= 400 || (el >= 2500 && gyroCalm(30))); // en pértiga nunca está del todo quieto
    if (!ready) {
      if (!b.moved && el > 5000 && now - iv.lastWarn > 5000) { iv.lastWarn = now; beep('move'); }
      ivBig(`${b.k + 1}/${b.n} · ${PATRONES[b.pat](b.k)}${b.moved ? ' · quieto…' : ''}`, b.moved ? 'go' : '');
      return;
    }
    b.k++; const r = await ivShot({ plotCount: false, extra: { burst: { station: iv.station, k: b.k, n: b.n, pat: b.pat } } });
    return ivBurstAfter(r);
  }
  // ---- continuo ----
  const left = iv.next - now;
  const fr = self.Plot.stepFrac();
  if (left > 0) { ivState(`● Grabando: ${state.photos.length} fotos · siguiente en ${(left / 1000).toFixed(1).replace('.', ',')} s${fr != null && fr > 1.5 ? ' · ⚠️ vas rápido para la parcela: camina más despacio' : ''}`, fr != null && fr > 1.5 ? 'warn' : ''); return; }
  if (fr != null && fr < 0.5) { ivState(`● En espera: avanza en la vuelta (${Math.round(fr * 100)} % del paso)`, 'warn'); return; }
  if (!gyroCalm(25) && -left < 600) return; // espera un instante más quieto (menos trepidación)
  const t0 = Date.now(); const r = await ivShot({ extra: { interval: c.s } });
  iv.next = Math.max(t0 + c.s * 1000, Date.now() + 150);
  if (r && !r.linked && now - iv.lastWarn > 3000) { iv.lastWarn = now; ivState('⚠️ Sin solape con la foto anterior: camina más despacio o baja el intervalo', 'bad'); }
}

// ---------- procesado ----------
let procStart = 0;
$('#btn-process').onclick = () => {
  if (state.photos.length < 3) { toast('Necesitas al menos 3 fotos.'); return; }
  const p = state.project;
  // modo parcela sin ARCore: el marcador del jalón sirve también para la escala de la nube
  const plotMarker = p.plot && p.plot.plan.markerCm && !state.photos.some(x => x.meta.ar && x.meta.ar.pos) ? p.plot.plan.markerCm : '';
  $('#opt-maxerr').value = p.maxCamErr ?? '';
  $('#opt-marker').value = p.markerCm || plotMarker; $('#opt-f35').value = p.f35 || ''; $('#opt-loop').checked = !!p.loop;
  // levantamientos largos (disparo por intervalos): se puede usar 1 de cada 2 o 3 fotos (mitad o tercio de tiempo y memoria)
  const nP = state.photos.length; $('#opt-every-box').hidden = nP < 120;
  $('#opt-every').value = String(p.every || (nP > 250 ? 2 : 1));
  $('#opt-every-hint').textContent = nP >= 120 ? `${nP} fotos. Con fotos muy seguidas (por intervalos) basta 1 de cada 2: tarda la mitad y necesita menos memoria.` : '';
  $('#proc-settings').hidden = false; $('#proc-run').hidden = true; go('process');
};
function onProgress(m) {
  if (m.frac != null) $('#proc-fill').style.width = (m.frac * 100).toFixed(1) + '%';
  self.Nativo?.progreso?.(m);
  if (m.msg) { $('#proc-msg').textContent = m.msg; const l = $('#proc-log'); l.textContent += `[${m.t.toFixed(0)} s] ${m.msg}\n`; l.scrollTop = l.scrollHeight; saveRunLog(); }
}
// Registro del cálculo en curso guardado cada pocos segundos: si el sistema cierra la app (falta de memoria),
// al volver a abrir el levantamiento se ve en qué paso se cortó. Las fotos están en la base de datos y no se pierden.
let runLogT = 0;
function saveRunLog(force) {
  if (!state.running || (!force && Date.now() - runLogT < 3000)) return; runLogT = Date.now();
  const lines = $('#proc-log').textContent.split('\n'), tail = lines.slice(-80).join('\n');
  try { localStorage.setItem('nubemovil.run', JSON.stringify({ id: state.running, t: Date.now(), n: state.photos.length, mem: memInfo(), log: tail })); } catch (e) { /* */ }
}
function memInfo() { const m = performance.memory; return m ? `${Math.round(m.usedJSHeapSize / 1e6)} MB de ${Math.round(m.jsHeapSizeLimit / 1e6)} MB` : null; }
async function checkCrashedRun() {
  let r = null; try { r = JSON.parse(localStorage.getItem('nubemovil.run') || 'null'); } catch (e) { /* */ }
  if (!r || state.running || !state.project || r.id !== state.project.id) return;
  localStorage.removeItem('nubemovil.run');
  const last = (r.log || '').trim().split('\n').pop() || '';
  state.project.lastLog = (r.log || '') + `\n❌ El cálculo se cortó aquí (la app se cerró, probablemente por falta de memoria del móvil) · ${new Date(r.t).toLocaleString('es-ES')}`;
  await DB.put('projects', state.project);
  alert(`El último cálculo de este levantamiento se cortó (el sistema cerró la app, casi seguro por falta de memoria).\n\nÚltimo paso: ${last.replace(/^\[\d+ s\] /, '')}\n\nLas ${state.photos.length} fotos están intactas. Vuelve a tocar «Generar nube»; si se vuelve a cortar, prueba con calidad «Rápida» o desmarca «Nube densa».`);
}
$('#btn-run').onclick = async () => {
  if (!workerReady) { toast('El motor aún se está cargando…'); return; }
  const p = state.project;
  p.markerCm = parseFloat($('#opt-marker').value) || null; p.f35 = parseFloat($('#opt-f35').value) || null; p.loop = $('#opt-loop').checked;
  p.every = state.photos.length >= 120 ? (parseInt($('#opt-every').value, 10) || 1) : 1;
  await DB.put('projects', p);
  const q = { fast: { featDim: 960, denseDim: 480, nfeat: 2500 }, normal: { featDim: 1280, denseDim: 640, nfeat: 4000 }, high: { featDim: 1600, denseDim: 960, nfeat: 6000, maxDisp: 192 },
    max: { featDim: 2048, denseDim: 1280, nfeat: 8000, maxDisp: 192, voxelRel: 0.0015 } }[$('#opt-quality').value]; // máxima: pensada para el PC (≈0,7 GB por mapa de profundidad)
  const allCam = state.photos.every(x => x.meta.source === 'camera'), allFull = state.photos.every(x => x.meta.source === 'photo');
  const f35 = p.f35 || state.photos.find(x => x.meta.f35)?.meta.f35 || (allCam ? learnedF35() : allFull ? learnedF35foto() : null) || null;
  // nº máximo de mapas de profundidad: en el móvil, 100 (memoria); en el PC, 400
  const movil = !!self.Nativo?.activo || /Android|iPhone|iPad/i.test(navigator.userAgent);
  const me = $('#opt-maxerr').value.trim(); p.maxCamErr = me === '' ? null : Math.max(0, parseFloat(me.replace(',', '.')) || 0); await DB.put('projects', p);
  const opts = { ...q, maxCamErr: p.maxCamErr ?? undefined, f35, markerSize: p.markerCm ? p.markerCm / 100 : null, loop: p.loop, dense: $('#opt-dense').checked, maxPairs: movil ? 100 : 400 };
  $('#proc-settings').hidden = true; $('#proc-run').hidden = false; $('#proc-log').textContent = ''; procStart = Date.now();
  let wake = null; try { wake = await navigator.wakeLock?.request('screen'); } catch (e) { /* opcional */ }
  state.running = p.id; saveRunLog(true);
  await self.Nativo?.inicio?.();  // app Android: servicio en primer plano, el cálculo sigue con la pantalla apagada
  const every = p.every || 1, photos = (await DB.photos(p.id)).filter((x, k) => k % every === 0);
  if (every > 1) onProgress({ msg: `Se usan ${photos.length} de ${state.photos.length} fotos (1 de cada ${every})`, t: 0 });
  const res = await ask({ type: 'process', blobs: photos.map(x => x.blob), metas: photos.map(x => ({ gravity: x.meta.gravity, f35: x.meta.f35, ar: x.meta.ar || null })), opts });
  try { wake && wake.release(); } catch (e) { /* */ }
  state.running = null; localStorage.removeItem('nubemovil.run');
  p.lastLog = $('#proc-log').textContent; await DB.put('projects', p);
  self.Nativo?.fin?.(res.type === 'error' ? res.message : `${(res.pos.length / 3).toLocaleString('es-ES')} puntos · ${res.nReg}/${photos.length} fotos usadas`, res.type !== 'error');
  if (res.type === 'error') { p.lastLog += '\n❌ ' + res.message; await DB.put('projects', p); onProgress({ msg: '❌ ' + res.message, t: (Date.now() - procStart) / 1000 }); toast(res.message, 6000); return; }
  const n = res.pos.length / 3;
  await DB.put('results', { projectId: p.id, n, pos: res.posD, col: res.col, cams: res.cams, basis: res.basis, scaled: res.scaled, scaleInfo: res.scaleInfo, arFrame: res.arFrame, nReg: res.nReg, nPhotos: photos.length, every, photoIdx: photos.map(x => x.idx), upFromSensor: res.upFromSensor, gps: photos.map(x => x.meta.gps || null), log: $('#proc-log').textContent, created: Date.now() });
  p.hasCloud = true; await DB.put('projects', p);
  // aprender la focal del vídeo de la cámara de la app con el ajuste de haces (si el levantamiento salió bien)
  if (state.photos.every(x => x.meta.source === 'camera') && !p.f35 && res.K && res.nReg >= Math.max(8, 0.7 * photos.length)) {
    const f35 = res.K.f * 43.27 / Math.hypot(res.K.w, res.K.h), prev = learnedF35();
    const v = prev ? 0.5 * prev + 0.5 * f35 : f35;
    if (v > 10 && v < 80) { localStorage.setItem('nubemovil.f35cam', v.toFixed(1)); showCalib(); }
  }
  // igual para las fotos a resolución completa sin focal conocida (navegador, sin datos de Camera2)
  if (state.photos.every(x => x.meta.source === 'photo' && !x.meta.f35) && !p.f35 && res.K && res.nReg >= Math.max(8, 0.7 * photos.length)) {
    const f35 = res.K.f * 43.27 / Math.hypot(res.K.w, res.K.h), prev = learnedF35foto();
    const v = prev ? 0.5 * prev + 0.5 * f35 : f35;
    if (v > 10 && v < 80) localStorage.setItem('nubemovil.f35foto', v.toFixed(1));
  }
  onProgress({ msg: `✅ ${n.toLocaleString('es-ES')} puntos · ${res.nReg}/${photos.length} fotos usadas` + (res.scaled ? (res.scaleInfo && res.scaleInfo.source === 'arcore' ? ' · escala por ARCore' : ' · escala por marcador') : ' · sin escala (usa 📏 en el visor)'), t: (Date.now() - procStart) / 1000, frac: 1 });
  openViewer();
};

// ---------- visor ----------
const V = { renderer: null, scene: null, camera: null, controls: null, points: null, camsObj: null, raf: 0, res: null, picking: false, picks: [], pickObjs: [] };
$('#btn-view').onclick = openViewer;
async function openViewer() {
  const res = await DB.get('results', state.project.id); if (!res) return;
  V.res = res; V.useGeo = null; go("viewer");
  const canvas = $('#gl');
  V.renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  V.renderer.setPixelRatio(Math.min(2, devicePixelRatio)); V.renderer.setSize(innerWidth, innerHeight, false);
  V.scene = new THREE.Scene(); V.scene.background = new THREE.Color(0x111418);
  V.camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.01, 1e5); V.camera.up.set(0, 0, 1);
  buildCloud();
  V.controls = new OrbitControls(V.camera, canvas); V.controls.enableDamping = true;
  frameCloud();
  const loop = () => { V.raf = requestAnimationFrame(loop); V.controls.update(); V.renderer.render(V.scene, V.camera); };
  loop();
  updateInfo();
}
function buildCloud() {
  const res = V.res, n = res.n;
  if (V.points) { V.scene.remove(V.points); V.points.geometry.dispose(); }
  const pos = new Float32Array(n * 3); for (let i = 0; i < n * 3; i++) pos[i] = res.pos[i];
  const col = new Float32Array(n * 3); const lut = new Float32Array(256); for (let i = 0; i < 256; i++) lut[i] = Math.pow(i / 255, 2.2); // sRGB -> lineal
  for (let i = 0; i < n * 3; i++) col[i] = lut[res.col[i]];
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeBoundingSphere();
  V.points = new THREE.Points(g, new THREE.PointsMaterial({ size: parseFloat($('#vw-size').value), sizeAttenuation: false, vertexColors: true }));
  V.scene.add(V.points);
  if (V.camsObj) V.scene.remove(V.camsObj);
  const b = res.basis, cp = [];
  for (const c of res.cams) if (c) { const d = [c.C[0] - b.o[0], c.C[1] - b.o[1], c.C[2] - b.o[2]]; const dot = (u) => d[0]*u[0] + d[1]*u[1] + d[2]*u[2]; cp.push(dot(b.x) * (res.camScale || 1), dot(b.y) * (res.camScale || 1), dot(b.z) * (res.camScale || 1)); }
  V.camPos = cp;
  const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3));
  V.camsObj = new THREE.Group();
  V.camsObj.add(new THREE.Points(cg, new THREE.PointsMaterial({ size: 8, sizeAttenuation: false, color: 0xffb000 })));
  V.camsObj.add(new THREE.Line(cg, new THREE.LineBasicMaterial({ color: 0xffb000 })));
  V.camsObj.visible = !!V.showCams; V.scene.add(V.camsObj);
}
function robustCenter() {
  const p = V.points.geometry.attributes.position.array, n = p.length / 3, step = Math.max(1, Math.floor(n / 20000)), xs = [[], [], []];
  for (let i = 0; i < n; i += step) for (let a = 0; a < 3; a++) xs[a].push(p[3*i+a]);
  xs.forEach(a => a.sort((u, v) => u - v));
  const q = (a, f) => a[Math.floor(f * (a.length - 1))];
  return { c: new THREE.Vector3(q(xs[0], .5), q(xs[1], .5), q(xs[2], .5)), r: Math.max(q(xs[0], .95) - q(xs[0], .05), q(xs[1], .95) - q(xs[1], .05), q(xs[2], .95) - q(xs[2], .05)) / 2 || 1 };
}
function frameCloud() {
  const { c, r } = robustCenter();
  V.controls.target.copy(c);
  // ver la escena desde donde se hicieron las fotos (un poco más atrás y más alto)
  const cp = V.camPos || [], m = new THREE.Vector3(); let k = 0;
  for (let i = 0; i < cp.length; i += 3) { m.x += cp[i]; m.y += cp[i+1]; m.z += cp[i+2]; k++; }
  if (k) { m.divideScalar(k); const d = m.clone().sub(c); if (d.length() < 1e-6) d.set(0, -1, 0); d.normalize();
    V.camera.position.copy(m).addScaledVector(d, r * 0.6).add(new THREE.Vector3(0, 0, r * 0.35)); }
  else V.camera.position.set(c.x, c.y - r * 2.2, c.z + r);
  V.camera.near = r / 1000; V.camera.far = r * 1000; V.camera.updateProjectionMatrix();
  V.points.material.userData.r = r;
}
function updateInfo() {
  const r = V.res;
  V.geo = Pipeline.georef(r, r.gps);
  if (V.useGeo == null) V.useGeo = !!V.geo && V.geo.reliable;
  $('#vw-geo').hidden = !V.geo; $('#vw-geo').textContent = V.useGeo ? '🌍 UTM' : '📐 local';
  let t = `${r.n.toLocaleString('es-ES')} puntos · ${r.nReg}/${r.nPhotos} fotos · ` + (r.scaled ? 'metros, Z arriba' + (r.scaleInfo && r.scaleInfo.source === 'arcore' ? ' (escala ARCore)' : '') + (r.arFrame ? ', origen en el centro de la parcela' : '') : (V.geo && V.geo.scaleFromGPS && V.geo.reliable ? 'escala por GPS' : 'sin escala real (usa 📏)'));
  if (V.geo) { const g = V.geo;
    if (!g.reliable) t += ` · GPS: recorrido demasiado corto (${g.extent.toFixed(1)} m) para orientar${g.gpsScaleRejected ? ' o escalar' : ''} la nube con el GPS; exporta en local y usa marcadores o 📏`;
    else t += ` · ${g.datum} UTM ${g.zone}N (EPSG:${g.epsg}): posición ±${g.posErr.toFixed(1)} m, rumbo ±${g.yawErrDeg.toFixed(0)}°` + (g.scaleFromGPS ? `, escala ±${(100 * g.scaleErr).toFixed(0)} %` : '') + (g.hasAlt ? '' : ', sin altitud'); }
  $('#vw-info').textContent = t;
}
$('#vw-geo').onclick = () => { V.useGeo = !V.useGeo; updateInfo(); toast(V.useGeo ? 'Exportar en coordenadas UTM' : 'Exportar en coordenadas locales (origen en la primera foto)'); };
function exportCloud() {
  const r = V.res;
  if (V.useGeo && V.geo) return { oc: { pos: Pipeline.applyGeoref(r.pos, V.geo), col: r.col }, epsg: V.geo.epsg, tag: `_UTM${V.geo.zone}` };
  return { oc: { pos: r.pos, col: r.col }, epsg: null, tag: '' };
}
function stopViewer() {
  cancelAnimationFrame(V.raf);
  if (V.renderer) { V.renderer.dispose(); V.renderer = null; }
  if (V.controls) { V.controls.dispose(); V.controls = null; }
  V.points = null; V.camsObj = null; endPick();
}
window.addEventListener('resize', () => { if (!V.renderer) return; V.renderer.setSize(innerWidth, innerHeight, false); V.camera.aspect = innerWidth / innerHeight; V.camera.updateProjectionMatrix(); });
$('#vw-size').oninput = (e) => { if (V.points) V.points.material.size = parseFloat(e.target.value); };
$('#vw-cams').onclick = () => { V.showCams = !V.showCams; if (V.camsObj) V.camsObj.visible = V.showCams; };
const exportName = (ext, tag) => `${safeName(state.project.name)}${V.res.scaled || (V.useGeo && V.geo) ? '_m' : ''}${tag}.${ext}`;
$('#vw-ply').onclick = () => { const e = exportCloud(); download(Pipeline.toPLYoriented(e.oc, e.epsg ? `EPSG:${e.epsg} metros` : (V.res.scaled ? 'unidades metros, Z arriba' : 'sin escala, Z arriba')), exportName('ply', e.tag)); };
$('#vw-las').onclick = () => { const e = exportCloud(); download(Pipeline.toLAS(e.oc, { epsg: e.epsg }), exportName('las', e.tag)); };
// LAS para inventario (LTM y similares): metros, Z arriba y suelo limpio (sin el ruido que queda por debajo del suelo,
// que hundiría un MDT hecho con el punto más bajo de cada celda)
$('#vw-ltm').onclick = async () => {
  if (!V.res.scaled && !(V.useGeo && V.geo)) { toast('La nube no está en metros: fija la escala (marcador, ARCore o 📏) antes de exportar para inventario.', 6000); return; }
  if (V.ltmBusy) return; V.ltmBusy = true; const btn = $('#vw-ltm'), label = btn.textContent;
  btn.disabled = true; btn.textContent = '⏳ Limpiando suelo…'; toast('Generando el LAS de inventario (limpieza del suelo): unos segundos…', 4000);
  await new Promise(r => setTimeout(r, 60)); // deja pintar el aviso antes del cálculo
  try {
  const e = exportCloud(), g = Pipeline.groundClean(e.oc);
  download(Pipeline.toLAS({ pos: g.pos, col: g.col }, { epsg: e.epsg }), exportName('las', e.tag + '_LTM'));
  toast(`Suelo limpio: ${g.snapped.toLocaleString('es-ES')} puntos ajustados al suelo y ${g.removed.toLocaleString('es-ES')} quitados por debajo (ruido del suelo ±${(g.sigma * 100).toFixed(1)} cm).`, 6000);
  } finally { V.ltmBusy = false; btn.disabled = false; btn.textContent = label; }
};

// Escala manual: tocar dos puntos y escribir su distancia real
$('#vw-scale').onclick = () => { V.picking = true; V.picks = []; $('#vw-scale-box').hidden = false; $('#vw-scale-msg').textContent = 'Toca el primer punto en la nube (amplía antes para precisión).'; $('#vw-dist').hidden = true; $('#vw-scale-apply').hidden = true; };
$('#vw-scale-cancel').onclick = endPick;
function endPick() { V.picking = false; V.picks = []; if (V.scene) V.pickObjs.forEach(o => V.scene.remove(o)); V.pickObjs = []; $('#vw-scale-box').hidden = true; }
let downAt = null;
$('#gl').addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY, Date.now()]; });
$('#gl').addEventListener('pointerup', (e) => {
  if (!V.picking || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 8 || Date.now() - downAt[2] > 500) return;
  const p = pickPoint(e.clientX, e.clientY); if (!p) { toast('No hay puntos ahí; prueba de nuevo.'); return; }
  V.picks.push(p);
  const m = new THREE.Mesh(new THREE.SphereGeometry(V.points.material.userData.r * 0.01, 12, 8), new THREE.MeshBasicMaterial({ color: 0xff3366 }));
  m.position.copy(p); V.scene.add(m); V.pickObjs.push(m);
  if (V.picks.length === 1) $('#vw-scale-msg').textContent = 'Ahora toca el segundo punto.';
  if (V.picks.length === 2) {
    const d = V.picks[0].distanceTo(V.picks[1]);
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(V.picks), new THREE.LineBasicMaterial({ color: 0xff3366 })); V.scene.add(line); V.pickObjs.push(line);
    $('#vw-scale-msg').textContent = `Distancia actual: ${d.toFixed(4)} ${V.res.scaled ? 'm' : 'unidades'}. Escribe la distancia real en metros:`;
    $('#vw-dist').hidden = false; $('#vw-scale-apply').hidden = false; $('#vw-dist').focus(); V.picking = false;
  }
});
function pickPoint(cx, cy) { // punto más cercano al rayo en pantalla (radio 14 px), preferiendo el más próximo a la cámara
  const pos = V.points.geometry.attributes.position.array, n = pos.length / 3, v = new THREE.Vector3();
  const w = innerWidth, h = innerHeight, rad = 14; let best = null, bz = Infinity;
  for (let i = 0; i < n; i++) {
    v.set(pos[3*i], pos[3*i+1], pos[3*i+2]).project(V.camera);
    if (v.z < -1 || v.z > 1) continue;
    const sx = (v.x + 1) / 2 * w, sy = (1 - v.y) / 2 * h;
    if (Math.abs(sx - cx) > rad || Math.abs(sy - cy) > rad) continue;
    const dz = v.z + Math.hypot(sx - cx, sy - cy) * 1e-5;
    if (dz < bz) { bz = dz; best = i; }
  }
  return best == null ? null : new THREE.Vector3(pos[3*best], pos[3*best+1], pos[3*best+2]);
}
$('#vw-scale-apply').onclick = async () => {
  const real = parseFloat($('#vw-dist').value); if (!(real > 0)) { toast('Escribe una distancia válida en metros.'); return; }
  const s = real / V.picks[0].distanceTo(V.picks[1]), r = V.res;
  for (let i = 0; i < r.pos.length; i++) r.pos[i] *= s;
  r.basis.o = r.basis.o.map(x => x * s); r.cams = r.cams.map(c => c && { ...c, C: c.C.map(x => x * s) });
  r.scaled = true; r.scaleInfo = { manual: true, scale: s };
  await DB.put('results', r); endPick(); buildCloud(); frameCloud(); updateInfo();
  toast(`Escala aplicada (×${s.toFixed(4)}). Ya puedes exportar en metros.`);
};

// ---------- arranque ----------
if ('serviceWorker' in navigator && location.protocol !== 'file:' && !self.Nativo?.activo) navigator.serviceWorker.register('sw.js').catch(() => {});
renderHome();

// ---------- focal de la cámara de la app (se aprende sola) ----------
// El vídeo de la cámara no tiene la misma focal que las fotos de la cámara nativa (recorte/estabilización),
// así que no sirve calibrar con una foto normal: se guarda la focal que estima el ajuste de haces en cada
// levantamiento correcto y se usa como valor inicial en los siguientes.
function learnedF35() { const v = parseFloat(localStorage.getItem('nubemovil.f35cam')); return v > 0 ? v : null; }
function learnedF35foto() { const v = parseFloat(localStorage.getItem('nubemovil.f35foto')); return v > 0 ? v : null; }
function showCalib() {
  const v = learnedF35();
  $('#calib-status').textContent = v ? `Focal de la cámara aprendida: ${v} mm eq. (se afina en cada levantamiento)` : 'La focal de la cámara se aprenderá sola en el primer levantamiento que salga bien.';
}
localStorage.removeItem('nubemovil.f35'); // calibración antigua con foto nativa: no corresponde al vídeo
showCalib();


// ---------- modo parcela circular ----------
// Plan de vueltas alrededor de un centro fijo (js/plot.js) y guía en la cámara.
const Plot = self.Plot;
function plotStatus() {
  const pl = state.project && state.project.plot, el = $('#plot-status');
  el.hidden = !pl;
  if (pl) el.textContent = `🎯 Parcela de ${pl.plan.R} m activa: ${pl.plan.rings.map((g, i) => `vuelta ${i + 1} a ${g.r} m (${g.n} fotos)`).join(', ')}. Profundidad útil ≈ ${pl.plan.Zu} m.`;
}
function plotPlanFromForm() {
  return Plot.plan({ R: parseFloat($('#pl-r').value) || 10, D: (parseFloat($('#pl-d').value) || 15) / 100, quality: $('#pl-q').value, tiers: +$('#pl-t').value || 1, markerCm: parseFloat($('#pl-m').value) || null, f35: state.project.f35 || learnedF35() || 26 });
}
function renderPlotPlan() {
  const P = plotPlanFromForm(), c = (x) => String(x).replace('.', ',');
  $('#pl-plan').innerHTML = `<p>Con troncos de ${c(P.D * 100)} cm y calidad ${P.quality === 'high' ? 'alta' : 'normal'}, los troncos salen bien hasta unos <b>${c(P.Zu)} m</b> de la cámara más cercana que los ve.
    Más lejos ocupan menos de 8 píxeles en la nube densa y dan pocos puntos y ruidosos.</p>
    <table><tr><th>Vuelta</th><th>Radio</th><th>Estaciones</th><th>Giro</th><th>Paso</th></tr>
    ${P.rings.map((g, i) => `<tr><td>${i + 1}</td><td>${c(g.r)} m</td><td>${g.n}</td><td>${c(g.deg.toFixed(1))}°</td><td>${c(g.step.toFixed(2))} m</td></tr>`).join('')}</table>
    <p>Total ≈ ${P.total} fotos${P.tiers === 2 ? ' (2 por estación: horizontal y otra inclinada unos 30° hacia arriba, sin moverte)' : ''}.${P.rings.length > 1 ? ' Entre vueltas, camina hacia el centro con una foto por paso para enlazarlas.' : ''}
    Todas las fotos miran al centro. Para mantener el radio, lleva una cinta o cuerda atada al jalón central, o marca antes el círculo.</p>`;
  return P;
}
$('#btn-plot').onclick = () => {
  const pl = state.project.plot;
  if (pl) { $('#pl-r').value = pl.plan.R; $('#pl-d').value = Math.round(pl.plan.D * 100); $('#pl-q').value = pl.plan.quality; $('#pl-t').value = String(pl.plan.tiers || 1); $('#pl-m').value = pl.plan.markerCm || ''; }
  renderPlotPlan(); $('#pl-off').hidden = !pl; $('#plot-dlg').showModal();
};
['#pl-r', '#pl-d', '#pl-q', '#pl-t', '#pl-m'].forEach(id => $(id).addEventListener('input', renderPlotPlan));
$('#plot-dlg').addEventListener('close', async () => {
  const v = $('#plot-dlg').returnValue; if (v !== 'on') state.plotNew = false;
  if (v === 'on') { state.project.plot = { plan: renderPlotPlan(), state: null };
    if (state.photos.length) toast('El levantamiento ya tiene fotos: la guía de parcela empieza a contar desde la próxima.', 4500); }
  else if (v === 'off') delete state.project.plot; else return;
  await DB.put('projects', state.project); plotStatus();
  if (v === 'on' && state.plotNew) { state.plotNew = false; $('#btn-capture').onclick(); }
});
function plotCaptureStart() {
  const pl = state.project.plot;
  $('#plot-hud').hidden = !pl; $('#plot-cross').hidden = !pl;
  if (!pl) { Plot.start(null); return; }
  Plot.start(pl.plan, pl.state);
  const tick = () => {
    const g = Plot.guide(); if (!g) return;
    if (state.ar && !state.ar.centro) Object.assign(g, { head: '📍 Marca el centro de la parcela', cls: 'warn', btn: null, progress: 0,
      txt: 'Ponte junto al jalón central con el móvil pegado a él, a la altura a la que lo vas a llevar. Cuando arriba ponga «seguimiento OK», pulsa «📍 Marcar centro».' });
    $('#plot-hud').className = g.cls; $('#plot-head').textContent = g.head; $('#plot-msg').textContent = g.txt;
    $('#plot-next').hidden = !g.btn; if (g.btn) $('#plot-next').textContent = g.btn;
    const dl = Plot.distLine(); $('#plot-dist').hidden = !dl;
    if (dl) { $('#plot-dist').textContent = dl.txt; $('#plot-dist').className = 'd-' + dl.cls; }
    Plot.draw($('#plot-map'));
  };
  tick(); state.plotTimer = setInterval(tick, 200);
  $('#plot-cal').hidden = !pl.plan.markerCm;
  if (pl.plan.markerCm) state.markerTimer = setInterval(markerTick, 500);
}
// Distancia al centro: busca el marcador en un recorte central del vídeo a resolución completa
// (el jalón va centrado en la línea vertical). Focal: calibrada (f35) o 26 mm, con factor de corrección propio.
let markerBusy = false;
async function markerTick() {
  if (state.ar) return arMarkerTick();
  const v = $('#video'), pl = state.project && state.project.plot; if (markerBusy || !v.videoWidth || !workerReady || !pl) return;
  markerBusy = true;
  try {
    const W = v.videoWidth, H = v.videoHeight, cw = Math.min(W, 720), ch = Math.min(H, 960), ox = (W - cw) >> 1, oy = (H - ch) >> 1;
    const c = markerTick.c || (markerTick.c = document.createElement('canvas')); c.width = cw; c.height = ch;
    const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(v, ox, oy, cw, ch, 0, 0, cw, ch);
    const d = ctx.getImageData(0, 0, cw, ch).data, g = new Uint8Array(cw * ch);
    for (let i = 0; i < cw * ch; i++) g[i] = (d[4*i] * 77 + d[4*i+1] * 150 + d[4*i+2] * 29) >> 8;
    const r = await ask({ type: 'marker', gray: g, w: cw, h: ch }, [g.buffer]);
    const f35 = state.project.f35 || learnedF35() || 26, k = parseFloat(localStorage.getItem('nubemovil.distK')) || 1;
    const m = Plot.markerDistance(r.markers, Pipeline.focalFrom35(f35, W, H) * k, pl.plan.markerCm / 100, ox, oy, W);
    Plot.setDistance(m); state.lastMarker = m;
  } finally { markerBusy = false; }
}
$('#plot-cal').onclick = () => {
  const m = state.lastMarker; if (!m || Date.now() - (Plot.state.dist || {}).t > 1500) { toast('Apunta al marcador del jalón para calibrar.'); return; }
  const real = parseFloat((prompt(`La app mide ${m.z.toFixed(2)} m. Escribe la distancia real medida con cinta (m):`) || '').replace(',', '.'));
  if (!(real > 0)) return;
  const k = (parseFloat(localStorage.getItem('nubemovil.distK')) || 1) * real / m.z; localStorage.setItem('nubemovil.distK', String(k));
  toast(`Distancia calibrada (factor ${k.toFixed(3)}). Se guarda en este móvil.`, 4000);
};
$('#plot-next').onclick = async () => { Plot.nextRing(); state.project.plot.state = Plot.saveable(); await DB.put('projects', state.project); };

// ---------- ARCore (solo app Android, modo parcela) ----------
// ARCore tiene la cámara y la pinta detrás de la página; da la posición del móvil respecto a un ancla puesta en el centro
// (marcado con el móvil junto al jalón). Con eso la guía sabe la distancia real al centro y cuánto has avanzado en la vuelta.
// Si se pierde el seguimiento, sigue el giróscopo y, si hay marcador en el jalón, la distancia por el marcador.
const AR_MOTIVOS = { INSUFFICIENT_LIGHT: 'poca luz', EXCESSIVE_MOTION: 'te mueves demasiado rápido', INSUFFICIENT_FEATURES: 'poca textura a la vista', CAMERA_UNAVAILABLE: 'cámara ocupada', BAD_STATE: 'error interno' };
async function arCaptureStart() {
  const N = self.Nativo;
  if (!N?.activo || !N.ar || !state.project.plot || localStorage.getItem('nubemovil.sinAR') === '1') return false;
  const disp = await N.ar.disponible(); if (!disp.soportado && !disp.transitorio) return false;
  let r;
  try { r = await N.ar.iniciar(); }
  catch (e) { toast('ARCore no disponible (' + (e.message || e) + '). Se usa la cámara normal con giróscopo y marcador.', 6000); return false; }
  if (r.estado === 'instalando') { toast('Instala «Servicios de Google Play para RA» desde la tienda y vuelve a abrir la cámara.', 7000); return true; }
  go('capture'); await enableMotion();
  state.ar = { centro: false, res: r.res, shooting: false };
  document.body.classList.add('ar');
  startGPS(); $('#cap-count').textContent = state.photos.length;
  const last = state.photos[state.photos.length - 1]; if (last) $('#last-thumb').src = URL.createObjectURL(last.thumb); else $('#last-thumb').removeAttribute('src');
  state.live = null; $('#ov-fill').style.width = '0%'; $('#ov-text').textContent = 'ARCore: iniciando…';
  renderAuto(); renderIv(); plotCaptureStart(); Plot.setARMode(true, 'Iniciando seguimiento');
  $('#plot-center').hidden = false;
  state.arTimer = setInterval(arTick, 100);
  return true;
}
function arStop() {
  if (!state.ar) return;
  clearInterval(state.arTimer); state.arTimer = null; state.ar = null;
  self.Nativo.ar.parar(); document.body.classList.remove('ar');
  Plot.setARMode(false); $('#plot-center').hidden = true;
}
let arBusy = false;
async function arTick() {
  if (arBusy || !state.ar) return; arBusy = true;
  try {
    const e = await self.Nativo.ar.estado(); if (!state.ar) return;
    state.ar.centro = e.centro;
    const ok = e.track === 'TRACKING' && e.dx != null;
    $('#plot-center').textContent = e.centro ? '📍 Volver a marcar centro' : '📍 Marcar centro';
    $('#ov-text').textContent = `ARCore ${e.res} · ` + (ok ? 'seguimiento OK' : 'seguimiento perdido' + (AR_MOTIVOS[e.motivo] ? ` (${AR_MOTIVOS[e.motivo]})` : ''));
    $('#ov-fill').style.width = ok ? '100%' : '0%'; $('#ov-fill').style.background = ok ? '#2fbf71' : '#e5484d';
    if (ok && e.centro) {
      const d = Math.hypot(e.dx, e.dz), az = Math.atan2(e.dz, e.dx) * 180 / Math.PI;
      let facing = 0; // + = hay que girar a la derecha para mirar al centro
      if (Math.hypot(e.fx, e.fz) > 0.2 && d > 0.5) { facing = (Math.atan2(-e.dz, -e.dx) - Math.atan2(e.fz, e.fx)) * 180 / Math.PI; facing = ((facing % 360) + 540) % 360 - 180; }
      Plot.setARMode(true, '');
      Plot.setAR({ d, az, facing, elev: Math.asin(Math.max(-1, Math.min(1, e.fy))) * 180 / Math.PI });
    } else {
      Plot.setAR(null);
      Plot.setARMode(true, ok ? 'Falta marcar el centro' : 'Seguimiento perdido' + (AR_MOTIVOS[e.motivo] ? ` (${AR_MOTIVOS[e.motivo]})` : ''));
    }
    if (auto.on && state.ar.centro) autoCheck({ inliers: 99, overlap: 1, parallax: 0 }); // el paso lo decide la posición
  } catch (err) { /* sesión parándose */ } finally { arBusy = false; }
}
$('#plot-center').onclick = async () => {
  if (!state.ar) return;
  if (state.ar.centro && !confirm('¿Volver a marcar el centro aquí? Las distancias pasarán a medirse desde este punto.')) return;
  try { await self.Nativo.ar.centro(); if (navigator.vibrate) navigator.vibrate(40); toast('Centro marcado. Aléjate hasta la primera vuelta mirando al jalón.', 4000); }
  catch (e) { toast(e.message || String(e), 5000); }
};
async function arShoot(o = {}) {
  if (!state.ar || state.ar.shooting) return null; state.ar.shooting = true;
  try {
    $('#cam-wrap').classList.remove('flash'); void $('#cam-wrap').offsetWidth; $('#cam-wrap').classList.add('flash');
    const f = await self.Nativo.ar.foto();
    if (state.photos.length) { const m0 = state.photos[0].meta; if ((m0.w > m0.h) !== (f.w > f.h)) { toast('Mantén la misma orientación que la primera foto.'); return; } }
    const p = f.pose || {};
    const gpsNow = state.gps && Date.now() - state.gps.t < 10000 ? { ...state.gps } : null;
    const meta = { source: 'arcore', gravity: p.gravedad || gravityCam(), gps: gpsNow, overlap: null, inliers: null, parallax: null, shift: null, f35: f.f35 || null,
      ar: { track: f.track, centro: !!p.centro, pos: p.dx != null ? [p.dx, p.dy, p.dz] : null, q: p.q || null, K: [f.fx, f.fy, f.cx, f.cy] }, ...(o.extra || {}) };
    meta.plot = o.plotCount === false ? null : Plot.onShot(); if (meta.plot) { state.project.plot.state = Plot.saveable(); DB.put('projects', state.project); }
    meta.rotPrev = rotSinceShot(); meta.q = motion.q ? Array.from(motion.q) : null; meta.expo = null; motion.qShot = motion.q ? motion.q.slice() : null;
    const rec = await addPhoto(f.blob, meta);
    $('#cap-count').textContent = state.photos.length; $('#last-thumb').src = URL.createObjectURL(rec.thumb);
    if (navigator.vibrate) navigator.vibrate(30);
    return { linked: true, hr: false };
  } catch (e) { toast('No se pudo hacer la foto: ' + (e.message || e), 4000); return null; }
  finally { if (state.ar) state.ar.shooting = false; }
}
// Si se pierde el seguimiento y hay marcador en el jalón, se mide la distancia con el marcador sobre la imagen de ARCore
async function arMarkerTick() {
  const pl = state.project && state.project.plot; if (Plot.arFresh() || markerBusy || !workerReady || !pl || !pl.plan.markerCm) return;
  markerBusy = true;
  try {
    const r = await self.Nativo.ar.gris();
    const res = await ask({ type: 'marker', gray: r.gray, w: r.w, h: r.h }, [r.gray.buffer]);
    const k = parseFloat(localStorage.getItem('nubemovil.distK')) || 1;
    const m = Plot.markerDistance(res.markers, r.fpx * k, pl.plan.markerCm / 100, r.ox, r.oy, r.W);
    Plot.setDistance(m); state.lastMarker = m;
  } catch (e) { /* */ } finally { markerBusy = false; }
}
$('#opt-quality').addEventListener('change', (e) => { if (e.target.value === 'max' && (self.Nativo?.activo || /Android|iPhone|iPad/i.test(navigator.userAgent))) toast('«Máxima» está pensada para el PC: en el móvil es muy probable que se quede sin memoria.', 5000); });
