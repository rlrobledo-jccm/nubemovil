// Service worker: guarda la app (incluido OpenCV) para usarla sin conexión.
const CACHE = 'nubemovil-v24';
const FILES = ['./', 'index.html', 'markers.html', 'manifest.webmanifest', 'css/style.css',
  'js/app.js', 'js/worker.js', 'js/linalg.js', 'js/geometry.js', 'js/fivept.js', 'js/sfm.js', 'js/dense.js', 'js/pipeline.js', 'js/exif.js', 'js/plot.js', 'js/db.js', 'js/aruco4x4.js', 'js/zip.js', 'js/nativo.js',
  'vendor/opencv.js', 'vendor/three.module.min.js', 'vendor/OrbitControls.js', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))  // 'reload': no mezclar ficheros viejos de la caché HTTP).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
