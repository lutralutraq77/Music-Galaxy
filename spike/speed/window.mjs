// Throwaway: how smoothly does the mock-up's galaxy run in the kind of window a Tauri app has on this computer?
// On Windows that is WebView2, the same program as Edge. Needs Node 22 or newer: node window.mjs [path of the browser]
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..', '..', 'mockup');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!f.startsWith(root + path.sep) || !existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
  createReadStream(f).pipe(r);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));

const browser = process.argv[2] || ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const profile = mkdtempSync(path.join(tmpdir(), 'galaxy-speed-')), debug = 9333;
const pause = ms => new Promise(done => setTimeout(done, ms));
const window = spawn(browser, [`--app=http://127.0.0.1:${server.address().port}/`, `--user-data-dir=${profile}`, `--remote-debugging-port=${debug}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=1600,950'], { stdio: 'ignore' });
try {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await pause(500);
    page = await fetch(`http://127.0.0.1:${debug}/json`).then(r => r.json()).then(l => l.find(p => p.type === 'page' && p.url.startsWith('http://127'))).catch(() => null);
  }
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(done => { socket.onopen = done; });
  let last = 0; const waiting = new Map();
  socket.onmessage = m => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result?.result?.value); };
  const run = code => new Promise(done => { waiting.set(++last, done); socket.send(JSON.stringify({ id: last, method: 'Runtime.evaluate', params: { expression: code, returnByValue: true, awaitPromise: true } })); });
  await pause(8000);
  console.log('window', await run('`${innerWidth} x ${innerHeight}, ${devicePixelRatio} pixels per dot, visible: ${document.visibilityState}`'));
  for (let i = 0; i < 3; i++) {
    await run('document.querySelector("#speed").click()');
    let text;
    do { await pause(500); text = await run('document.querySelector("#result").textContent'); } while (/Testing/.test(text));
    console.log(text);
  }
} finally {
  spawn('taskkill', ['/pid', String(window.pid), '/t', '/f'], { stdio: 'ignore' }).on('error', () => window.kill());
  await pause(2000);
  try { rmSync(profile, { recursive: true, force: true }); } catch { console.log('left behind:', profile); }
  server.close(); process.exit();
}
