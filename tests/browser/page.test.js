'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), open = require('./open.js');

for (const phone of [true, false]) {
  test(`the page starts without errors on a ${phone ? 'phone' : 'computer'}`, async () => {
    const { page, errors, close } = await open({ phone });
    try {
      await page.locator('.card .song b').first().waitFor();
      await page.waitForTimeout(1500);
      assert.notEqual((await page.locator('.card .song b').first().textContent()).trim(), '');
      assert.deepEqual(errors, []);
    } finally { await close(); }
  });
}
