'use strict';
/* The app with a song on, as most tests of the galaxy, the clusters and the player want it. `saved`: what was kept before.
   The twelve sample artists have songs with real names, and a reload brings back what was kept, as the real app does */
const openApp = require('./open-app.js');
const SONGS = {
  'Ad Infinitum': [['Regicide', 'Single'], ['Outer Space', 'Abyss'], ['Surrender', 'Abyss'], ['My Halo', 'Abyss']], 'Future Palace': [['Flames', 'Run'], ['Malphas', 'Distortion']],
  'Bad Omens': [['Specter', 'Single']], 'Bring Me The Horizon': [['Can You Feel My Heart', 'Sempiternal']], 'Poppy': [['new way out', 'Negative Spaces']], 'Mumford & Sons': [['Badlands', 'Prizefighter']],
  'Spiritbox': [['Holy Roller', 'Eternal Blue']], 'Cannons': [['Fire for You', 'Shadows']], 'Melissa Bonny': [['Snake Bite', 'Cherry Red Apocalypse']], 'Maphra': [['Doomed', 'Single'], ['Circle With Me', 'Single']], 'Gracie Abrams': [['I Love You, I’m Sorry', 'The Secret of Us']]
};
const songs = Object.fromEntries(Object.entries(SONGS).map(([artist, all]) => [artist, { sure: true, songs: all.map(([title, album], i) => ({ videoId: `${artist}-${i + 1}`, title, artist, album, seconds: 210 })) }]));

module.exports = async function open({ phone = false, saved = {} } = {}) {
  const o = await openApp({ phone, inside: true, start: { kept: saved }, rust: { songs, seconds: 210 } }), { page } = o, reload = page.reload.bind(page);
  const play = async () => { await page.waitForFunction(() => window.MUSIC); await page.evaluate(() => window.MUSIC.ask('play Ad Infinitum')); await page.locator('#wave').waitFor(); };
  /* what the app last had kept, such as its clusters */
  o.kept = name => page.evaluate(n => window.CORE.kept[n], name);
  page.reload = async () => { if (o.state.kept) await page.addInitScript(kept => { window.START.kept = kept; }, o.state.kept); await reload(); await play(); };
  await play(); return o;
};
