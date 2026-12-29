'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), open = require('./open.js');

/* Turns the galaxy with the mouse, zooms in, and turns it again, one frame of 16 ms at a time, noting where every
   genre name is written. Names on the sky are the only words written with a number of artists under them */
async function journey(page) {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.install({ time: 0 });
  await page.addInitScript(() => {
    const P = CanvasRenderingContext2D.prototype, fill = P.fillText, clear = P.clearRect, frames = window.frames16 = [];
    let last = null;
    P.clearRect = function (...a) { if (this.canvas.id === 'skyNames') frames.push({}); return clear.apply(this, a); };
    P.fillText = function (text, x, y) {
      if (this.canvas.id === 'skyNames' && frames.length) {
        if (/^[\d,]+$/.test(text)) { if (last) frames[frames.length - 1][last.text] = last.at; } else { const m = this.getTransform(), r = this.canvas.width / this.canvas.clientWidth; last = { text, at: { W: this.canvas.clientWidth, H: this.canvas.clientHeight, x: (m.a * x + m.c * y + m.e) / r, y: (m.b * x + m.d * y + m.f) / r, a: this.globalAlpha, size: parseFloat(this.font.match(/([\d.]+)px/)[1]) * Math.hypot(m.a, m.b) / r } }; }
      }
      return fill.apply(this, arguments);
    };
  });
  await page.reload();
  const run = async n => { for (let i = 0; i < n; i++) await page.clock.runFor(16); };
  const drag = async () => { await page.mouse.move(420, 380); await page.mouse.down(); for (let i = 1; i <= 90; i++) { await page.mouse.move(420 + i * 4, 380 + i); await run(1); } await page.mouse.up(); await run(60); };
  await page.locator('#wave').waitFor();
  /* from here on time only passes when run() says so */
  await page.clock.pauseAt(60000);
  for (let i = 0; i < 40; i++) { await run(10); await page.waitForTimeout(20); }
  await page.evaluate(() => { window.frames16.length = 0; });
  await drag();
  await page.mouse.move(640, 380);
  for (let i = 0; i < 72; i++) { await page.mouse.wheel(0, -20); await run(1); }
  await run(60); await drag();
  return page.evaluate(() => window.frames16);
}

test('genre names glide: none hops, blinks or changes size in steps while the galaxy moves', { timeout: 240000 }, async () => {
  const { page, errors, close } = await open();
  try {
    const frames = await journey(page), hops = [], blinks = [], sizes = [];
    let seen = 0;
    for (let i = 2; i < frames.length; i++) {
      for (const name of new Set([...Object.keys(frames[i]), ...Object.keys(frames[i - 1])])) {
        const [a, b, c] = [frames[i - 2][name], frames[i - 1][name], frames[i][name]];
        const o = b || c, seenAt = o.x > 0 && o.x < o.W && o.y > 0 && o.y < o.H;
        if (seenAt && Math.abs((c ? c.a : 0) - (b ? b.a : 0)) > 0.3) blinks.push(`${name} at frame ${i}`);
        if (b && c && Math.abs(c.size - b.size) >= 0.9) sizes.push(`${name} at frame ${i}`);
        /* how much its step differs from the step before: a name that glides hardly changes its pace, though one that
           flies past the eye does go faster and faster, and may do as it likes once it has left the screen */
        const onScreen = p => p.x > 0 && p.x < p.W && p.y > 0 && p.y < p.H;
        if (a && b && c && (onScreen(b) || onScreen(c))) { seen++; const off = Math.hypot(c.x - 2 * b.x + a.x, c.y - 2 * b.y + a.y); if (off > 12 + Math.hypot(c.x - b.x, c.y - b.y) / 2) hops.push(`${name} at frame ${i}: ${off.toFixed(1)} px`); }
      }
    }
    if (process.env.SHOW) console.log({ frames: frames.length, seen, hops: hops.length, blinks: blinks.length, sizes: sizes.length }, hops.slice(0, 12));
    assert.ok(frames.length > 200 && seen > 2000, `only ${frames.length} frames with ${seen} names`);
    assert.deepEqual({ hops, blinks, sizes }, { hops: [], blinks: [], sizes: [] });
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('with reduced motion, genre names are there without fading in, and stand still', async () => {
  const { page, errors, close } = await open();
  try {
    await page.locator('#wave').waitFor();
    await page.waitForTimeout(1500);
    const still = () => page.evaluate(() => document.querySelector('#skyNames').toDataURL()), first = await still();
    await page.waitForTimeout(500);
    assert.equal(await still(), first);
    const ink = await page.evaluate(() => { const c = document.querySelector('#skyNames'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 200) n++; return n; });
    assert.ok(ink > 1000, `only ${ink} dots of the names' layer are filled in`);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
