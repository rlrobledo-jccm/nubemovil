const puppeteer = require('/tmp/dl/node_modules/puppeteer-core');
(async () => {
  for (const f of ['still', 'moving']) {
    const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=/tmp/${f}.y4m`] });
    const p = await b.newPage(); await p.setViewport({ width: 412, height: 860, isMobile: true, hasTouch: true });
    const errs = []; p.on('pageerror', e => errs.push(e.message));
    await p.goto('http://localhost:8765/index.html');
    await p.waitForFunction(() => document.querySelector('#engine-status').textContent.includes('listo'), { timeout: 120000 });
    await p.click('#btn-new'); await p.waitForSelector('#v-project.active');
    await p.click('#btn-capture'); await new Promise(r => setTimeout(r, 2000));
    await p.click('#shutter'); await p.click('#auto-toggle'); await new Promise(r => setTimeout(r, 4000));
    console.log(f, '→', await p.$eval('#auto-state', e => e.textContent), '| fotos', await p.$eval('#cap-count', e => e.textContent), errs);
    await b.close();
  }
})();
