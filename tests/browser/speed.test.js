'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), open = require('./open.js');

/* The page's see-through layers over the dots, and how names get their light edge: stroked afresh (slow, exact) or
   from a picture of it made before (quick) */
const look = page => page.evaluate(() => {
  const seen = ['skyWorms', 'skyNames', 'wisps'].filter(id => { const c = document.getElementById(id); return getComputedStyle(c).display !== 'none'; });
  const c = window.pens; window.pens = { edges: 0, letters: 0, lines: 0 };
  return { seen, ...c };
});

test('while the galaxy moves, everything over the dots shares one layer and edges are reused; still, it is drawn with care', async () => {
  const { page, errors, close } = await open();
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.clock.install({ time: 0 });
    await page.addInitScript(() => {
      const P = CanvasRenderingContext2D.prototype; window.pens = { edges: 0, letters: 0, lines: 0 };
      for (const [name, what] of [['strokeText', 'edges'], ['fillText', 'letters'], ['stroke', 'lines']]) {
        const was = P[name]; P[name] = function (...a) { if (this.canvas.id === 'skyNames') window.pens[what]++; return was.apply(this, a); };
      }
    });
    await page.reload();
    const run = async n => { for (let i = 0; i < n; i++) await page.clock.runFor(16); };
    await page.locator('#wave').waitFor();
    await page.clock.pauseAt(60000);
    for (let i = 0; i < 40; i++) { await run(10); await page.waitForTimeout(20); }

    await page.mouse.move(420, 380); await page.mouse.down();
    const turn = async n => { for (let i = 1; i <= n; i++) { await page.mouse.move(420 + i * 4, 380 + i); await run(1); } };
    await turn(10); await look(page); await turn(30);
    const moving = await look(page);
    assert.deepEqual(moving.seen, ['skyNames'], 'one layer while moving');
    assert.ok(moving.letters > 300, `only ${moving.letters} words written`);
    assert.equal(moving.edges, 0, 'no edge is stroked onto the page while moving');
    assert.ok(moving.lines > 100, `the threads and links are on the shared layer: ${moving.lines} lines`);

    await page.mouse.up(); await run(200);
    const still = () => page.evaluate(() => document.querySelector('#skyNames').toDataURL()), first = await still();
    /* asked to draw the same picture once more, on its own, it does so the exact way */
    await look(page); await page.evaluate(() => window.SKY.redraw()); await run(1);
    const after = await look(page);
    assert.ok(after.seen.includes('skyWorms'), 'the threads have their own layer again');
    assert.equal(after.lines, 0, 'and are not on the layer of the names');
    assert.ok(after.letters > 10 && after.edges === after.letters, `${after.edges} edges for ${after.letters} words`);
    assert.ok(await still() === first, 'the picture it came to rest with is that exact picture');
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
