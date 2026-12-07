const puppeteer = require('/tmp/dl/node_modules/puppeteer-core');
(async () => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const p = await b.newPage(); await p.setViewport({ width: 412, height: 860, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://localhost:8765/index.html');
  await p.waitForFunction(() => document.querySelector('#engine-status').textContent.includes('listo'), { timeout: 120000 });
  await p.click('#btn-new'); await p.waitForSelector('#v-project.active');
  await p.click('#btn-capture'); await new Promise(r => setTimeout(r, 2500));
  await p.click('#auto-toggle'); await p.click('#shutter'); await new Promise(r => setTimeout(r, 1500));
  await p.click('#auto-box [data-step="long"]'); await new Promise(r => setTimeout(r, 3000));
  console.log('auto visible', await p.$eval('#auto-box', e => !e.hidden), 'estado', await p.$eval('#auto-state', e => e.textContent), 'contador', await p.$eval('#cap-count', e => e.textContent));
  await p.screenshot({ path: '/tmp/s_auto.png' });
  console.log('errores', errs); await b.close();
})();
