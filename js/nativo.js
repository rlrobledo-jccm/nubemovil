// Puente con la app nativa de Android (Capacitor). En el navegador no hace nada: self.Nativo.activo = false.
// Ofrece: servicio en primer plano durante el cálculo (sigue con la pantalla apagada), focal real de la cámara
// y guardado/compartido de ficheros (la WebView no descarga blobs ni tiene navigator.share).
(() => {
  const cap = self.Capacitor;
  const activo = !!(cap && cap.isNativePlatform && cap.isNativePlatform() && cap.nativePromise);
  const llamar = (m, o = {}) => cap.nativePromise('Nubemovil', m, o);
  const N = { activo, f35: null, camara: null };
  self.Nativo = N;
  if (!activo) return;

  // Sin service worker en la app nativa: los ficheros ya van dentro del APK y así nunca se sirven versiones viejas.
  try { navigator.serviceWorker?.getRegistrations().then(rs => rs.forEach(r => r.unregister())); } catch (e) { /* */ }

  // ---- cálculo en segundo plano ----
  let enMarcha = false, ultimo = 0;
  N.inicio = () => { enMarcha = true; ultimo = 0; return llamar('iniciarProceso', { texto: 'Preparando…' }).catch(e => console.warn(e)); };
  N.progreso = (m) => {
    if (!enMarcha || !m || !m.msg) return;
    const ahora = Date.now(); if (ahora - ultimo < 700 && !(m.frac >= 1)) return; ultimo = ahora;  // no saturar las notificaciones
    llamar('progresoProceso', { texto: m.msg, frac: typeof m.frac === 'number' ? m.frac : -1 }).catch(() => {});
  };
  N.fin = (texto, ok = true) => { enMarcha = false; return llamar('terminarProceso', { texto: texto || '', ok }).catch(() => {}); };

  // ---- datos de la cámara trasera (Camera2), solo informativos ----
  // Ojo: es la focal de las fotos fijas; el vídeo de la web va recortado, así que NO sirve para las fotos de la
  // cámara web (la focal de esas se aprende del ajuste). Las fotos de ARCore llevan su propia focal exacta.
  // versión del APK (número de compilación), para mostrarla junto a la de la app en el inicio
  N.apk = null;
  llamar('version').then((r) => {
    N.apk = r.version; const el = document.getElementById('app-version');
    if (el && el.textContent.includes('motor') && !el.textContent.includes('APK')) el.textContent += ` · APK ${N.apk}`;
  }).catch(() => {});
  N.listo = llamar('camara').then((r) => { N.camara = r; return r; }).catch((e) => { console.warn('Focal de la cámara no disponible', e); return null; });

  // ---- ARCore: posición del móvil respecto al centro de la parcela ----
  // La cámara la tiene ARCore y se pinta detrás de la página (que se vuelve transparente).
  N.ar = {
    disponible: () => llamar('arDisponible').catch(() => ({ soportado: false })),
    iniciar: () => llamar('arIniciar'),
    parar: () => llamar('arParar').catch(() => {}),
    estado: () => llamar('arEstado'),
    centro: () => llamar('arCentro'),
    foto: async () => {
      const r = await llamar('arFoto');
      const bin = atob(r.b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      r.blob = new Blob([u8], { type: 'image/jpeg' }); delete r.b64; return r;
    },
    gris: async () => {
      const r = await llamar('arGris');
      const bin = atob(r.b64), g = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) g[i] = bin.charCodeAt(i);
      r.gray = g; delete r.b64; return r;
    },
  };

  // ---- guardar (Descargas/NubeMovil) o compartir ficheros ----
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  // en cola: un guardado no empieza hasta que acaba el anterior
  let colaGuardar = Promise.resolve();
  N.guardar = (...a) => { const p = colaGuardar.then(() => guardar1(...a)); colaGuardar = p.catch(() => {}); return p; };
  const guardar1 = async (blob, nombre, tipo, compartir = false) => {
    if (!(blob instanceof Blob)) blob = new Blob([blob], { type: tipo });
    const { id } = await llamar('guardarInicio', { nombre, tipo: tipo || blob.type || 'application/octet-stream' });
    const TROZO = 3 * 1024 * 1024;  // múltiplo de 3: los trozos en base64 se pueden concatenar
    for (let o = 0; o < blob.size; o += TROZO) await llamar('guardarTrozo', { id, b64: b64(new Uint8Array(await blob.slice(o, o + TROZO).arrayBuffer())) });
    return llamar('guardarFin', { id, compartir });
  };
})();
