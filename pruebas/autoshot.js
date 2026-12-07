const puppeteer = require('/tmp/dl/node_modules/puppeteer-core');
(async () => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=/tmp/seqcam.y4m'] });
  const p = await b.newPage(); await p.setViewport({ width: 412, height: 860, isMobile: true, hasTouch: true });
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://localhost:8765/index.html');
  await p.waitForFunction(() => document.querySelector('#engine-status').textContent.includes('listo'), { timeout: 120000 });
  await p.click('#btn-new'); await p.waitForSelector('#v-project.active');
  await p.click('#btn-capture');
  await p.waitForFunction(() => document.querySelector('#video').videoWidth > 0);
  await p.click('#shutter'); await p.click('#auto-toggle'); await p.evaluate(() => document.querySelector('#auto-box [data-step=short]').click());
  for (let t = 0; t < 8; t++) { await new Promise(r => setTimeout(r, 1000)); console.log(t + 1, 's:', await p.$eval('#auto-state', e => e.textContent), '| fotos', await p.$eval('#cap-count', e => e.textContent)); }
  console.log(errs); await b.close();
})();
