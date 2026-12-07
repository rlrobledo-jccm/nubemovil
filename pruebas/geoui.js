const puppeteer = require('/tmp/dl/node_modules/puppeteer-core'); const fs = require('fs');
(async () => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const p = await b.newPage(); await p.setViewport({ width: 412, height: 860, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://localhost:8765/index.html');
  await p.waitForFunction(() => document.querySelector('#engine-status').textContent.includes('listo'), { timeout: 120000 });
  await p.click('#btn-new'); await p.waitForSelector('#v-project.active');
  const dir = '/home/user/test/seq'; const files = fs.readdirSync(dir).filter(f => f.endsWith('.jpg')).sort().map(f => dir + '/' + f);
  await (await p.$('#file-import')).uploadFile(...files);
  await p.waitForFunction(() => document.querySelectorAll('#photo-grid figure').length === 8, { timeout: 60000 });
  // inyectar GPS sintético en las fotos (línea de 2,8 m con rumbo 30°, ruido 0)
  await p.evaluate(async () => { const pid = (await DB.all('projects'))[0].id; const ph = await DB.photos(pid);
    for (const [k, x] of ph.entries()) { x.meta.gps = { lat: 39.86 + k * 0.0000126 * Math.cos(0.5), lon: -4.02 + k * 0.0000164 * Math.sin(0.5), alt: 600, acc: 4 }; await DB.put('photos', x); } });
  await p.click('#btn-process'); await p.waitForSelector('#v-process.active'); await p.type('#opt-marker', '30'); await p.click('#btn-run');
  await p.waitForSelector('#v-viewer.active', { timeout: 900000 }); await new Promise(r => setTimeout(r, 1000));
  console.log('info:', await p.$eval('#vw-info', e => e.textContent), '| botón', await p.$eval('#vw-geo', e => !e.hidden && e.textContent));
  const n = await p.evaluate(() => { const e = exportCloud ? 1 : 0; return e; }).catch(() => 'n/a');
  await p.screenshot({ path: '/tmp/s_geo.png' });
  console.log('errores', errs); await b.close();
})();
