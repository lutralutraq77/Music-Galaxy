'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), open = require('./open.js');

/* Picks Poppy first, so that they are in the middle of the sky and near enough to hit */
async function on(phone, run) {
  const o = await open({ phone }), { page } = o;
  o.until = async (what, want, note) => { let got; for (let i = 0; i < 60; i++) { got = await what(); if (got === want) return; await page.waitForTimeout(100); } assert.equal(got, want, note); };
  o.shown = () => page.isVisible('#albums'); o.title = () => page.textContent('#albumTitle');
  o.ring = () => page.evaluate(() => !!window.MOONS.ring);
  /* where an artist is on the screen */
  o.spot = () => page.evaluate(() => { const r = document.querySelector('#cloud').getBoundingClientRect(), c = window.SKY.chosen, f = window.SKY.spotted(c.id); return [r.left + r.width / 2 + f.x, r.top + r.height / 2 + f.y]; });
  o.fly = async name => { await page.evaluate(n => window.MUSIC.do('show_artist', { artist: n }), name); await o.until(() => page.evaluate(() => { const c = window.SKY.chosen; return !!(c && window.SKY.spotted(c.id)) && !!window.MOONS.ring; }), true, `${name} never came into view`); await page.waitForTimeout(700); };
  try { await page.locator('.card .song b').first().waitFor(); await run(o); assert.deepEqual(o.errors, []); } finally { await o.close(); }
}

test('a right-click on an artist shows their albums, and another one ends it', () => on(false, async o => {
  await o.fly('Radiohead');
  const at = await o.spot();
  await o.page.mouse.click(...at, { button: 'right' });
  await o.until(o.shown, true); assert.match(await o.title(), /Radiohead/); assert.equal(await o.ring(), true);
  await o.page.mouse.click(...at, { button: 'right' });
  await o.until(o.shown, false); await o.until(o.ring, false);
}));

test('one of your own artists: on their portrait, on your own map and in the sky', () => on(false, async o => {
  const face = o.page.locator('#cloud button[aria-label*="Spiritbox"]').first();
  await o.page.evaluate(() => window.MUSIC.do('show_map', { view: 'mine' })); await o.page.waitForTimeout(1500);
  await face.click({ button: 'right', force: true });
  await o.until(o.shown, true); assert.match(await o.title(), /Spiritbox/); await o.until(o.ring, true);
  await o.page.waitForTimeout(1500); await face.click({ button: 'right', force: true }); await o.until(o.shown, false);
}));

test('dragging with the right button still moves the sky, without opening anything', () => on(false, async o => {
  await o.fly('Radiohead'); const [x, y] = await o.spot();
  await o.page.mouse.move(x, y); await o.page.mouse.down({ button: 'right' }); await o.page.mouse.move(x + 80, y + 30, { steps: 5 }); await o.page.mouse.up({ button: 'right' });
  await o.page.waitForTimeout(400); assert.equal(await o.shown(), false);
}));

test('on a phone, press and hold does the same', () => on(true, async o => {
  await o.fly('Radiohead'); const [x, y] = await o.spot(), cdp = await o.page.context().newCDPSession(o.page);
  const hold = async (ms, to = 0) => { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); if (to) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + to, y }] }); await o.page.waitForTimeout(ms); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); };
  await hold(800); await o.until(o.shown, true); assert.match(await o.title(), /Radiohead/);
  await hold(800); await o.until(o.shown, false); await o.until(o.ring, false);
  await o.fly('Radiohead'); await hold(800, 60); assert.equal(await o.shown(), false, 'a finger that moves turns the sky');
}));

test('the keyboard’s menu key does it too', () => on(false, async o => {
  await o.fly('Radiohead'); await o.page.focus('#cloud');
  await o.page.keyboard.press('Shift+F10'); await o.until(o.shown, true);
  await o.page.focus('#cloud'); await o.page.keyboard.press('Shift+F10'); await o.until(o.shown, false);
}));

test('the Albums button and the line under Up next are gone', () => on(false, async o => {
  assert.equal(await o.page.locator('#menu button:has-text("Albums")').count(), 0);
  assert.equal((await o.page.textContent('.next h2')).trim(), 'Up next');
}));
