'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), open = require('./open.js');

/* Turns the whole galaxy with the mouse, one frame of 16 ms at a time, noting where the picture of every artist on your
   own map is, and once more when it has come to rest */
async function turning(page, still) {
  if (!still) await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.install({ time: 0 });
  await page.reload();
  await page.locator('#wave').waitFor();
  /* from here on time only passes when run() says so */
  await page.clock.pauseAt(60000);
  const run = async n => { for (let i = 0; i < n; i++) await page.clock.runFor(16); };
  const look = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#cloud > button > img')].map(im => {
    const s = im.parentNode.style, at = s.transform.match(/translate\(([-\d.e]+)px, ?([-\d.e]+)px/), r = parseFloat(s.width) / 2;
    return [im.src, { x: +at[1] + r, y: +at[2] + r, r, hidden: s.visibility === 'hidden' }];
  })));
  for (let i = 0; i < 30; i++) { await run(10); await page.waitForTimeout(20); }
  const frames = [await look()], { width, height } = page.viewportSize(), x = width / 2 - 120, y = height / 2 - 40;
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 120; i++) { await page.mouse.move(x + i * 2, y + i * 0.4); await run(1); frames.push(await look()); }
  await page.mouse.up(); await run(700);
  return { frames, rest: await look() };
}

for (const still of [false, true]) test(`pictures keep their order while the galaxy turns: none hops${still ? ', with reduced motion' : ''}`, { timeout: 240000 }, async () => {
  const { page, errors, close } = await open({ phone: true });
  try {
    const { frames, rest } = await turning(page, still), hops = [], names = Object.keys(rest);
    let far = 0;
    for (let i = 2; i < frames.length; i++) for (const name of names) {
      const [a, b, c] = [frames[i - 2][name], frames[i - 1][name], frames[i][name]];
      if (a.hidden || b.hidden || c.hidden) continue;
      /* how much its step differs from the step before */
      const off = Math.hypot(c.x - 2 * b.x + a.x, c.y - 2 * b.y + a.y);
      if (off > 4) hops.push(`${name.split('/').pop().slice(0, 40)} at frame ${i}: ${off.toFixed(1)} px`);
    }
    for (const name of names) far = Math.max(far, Math.hypot(frames[120][name].x - frames[0][name].x, frames[120][name].y - frames[0][name].y));
    if (process.env.SHOW) console.log({ pictures: names.length, far, hops: hops.length }, hops.slice(0, 12));
    assert.ok(names.length >= 12 && far > 50, `only ${names.length} pictures, moved ${far} px at most`);
    assert.deepEqual(hops, []);
    /* and they still make room for each other, so each can be tapped */
    names.forEach((n, i) => names.slice(0, i).forEach(m => { const a = rest[n], b = rest[m], d = Math.hypot(a.x - b.x, a.y - b.y); assert.ok(d > (a.r + b.r) * 0.9, `${n} lies on ${m}`); }));
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
