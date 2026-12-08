// Copia la app web (raíz del repo) a nativo/www para empaquetarla en el APK.
import { cpSync, rmSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const aqui = dirname(fileURLToPath(import.meta.url)), raiz = join(aqui, '..'), www = join(aqui, 'www');
rmSync(www, { recursive: true, force: true }); mkdirSync(www);
for (const f of ['index.html', 'markers.html', 'manifest.webmanifest', 'css', 'js', 'vendor', 'icons']) cpSync(join(raiz, f), join(www, f), { recursive: true });
console.log('Web copiada a', www);
