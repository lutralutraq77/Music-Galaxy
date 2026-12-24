'use strict';
/* Serves the mockup from this folder and opens it in a browser, with the errors the page throws in `errors` */
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), { chromium } = require('playwright');
const root = path.join(__dirname, '..', '..', 'mockup'), TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

module.exports = async function open({ phone = false, saved = {} } = {}) {
  const server = http.createServer((q, r) => {
    const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
    if (!f.startsWith(root + path.sep) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const browser = await chromium.launch(), context = await browser.newContext({ viewport: phone ? { width: 390, height: 660 } : { width: 1280, height: 760 }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
  await context.addInitScript(o => { for (const k of Object.keys(o)) if (localStorage.getItem(k) === null) localStorage.setItem(k, JSON.stringify(o[k])); }, saved);
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(15000); page.on('pageerror', e => errors.push(e.stack || String(e)));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  return { page, errors, close: async () => { await browser.close(); server.closeAllConnections(); await new Promise(done => server.close(done)); } };
};
