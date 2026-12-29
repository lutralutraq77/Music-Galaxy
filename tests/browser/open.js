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
const ALBUMS = { 'Abyss': ['Ad Infinitum', 'Outer Space', 'Surrender', 'My Halo'], 'Negative Spaces': ['Poppy', 'new way out', ...[2, 3, 4, 5, 6, 7, 8, 9].map(n => `Negative Spaces, song ${n}`)] };
const albums = Object.fromEntries(Object.entries(ALBUMS).map(([title, [artist, ...all]]) => [title, { mbid: null, songs: all.map(t => ({ title: t, artist, seconds: 210 })) }]));

module.exports = async function open({ phone = false, saved = {} } = {}) {
  const o = await openApp({ phone, inside: true, start: { kept: saved }, rust: { songs, album: albums, seconds: 210 } }), { page } = o, reload = page.reload.bind(page);
  const play = async () => { await page.waitForFunction(() => window.MUSIC); await page.evaluate(() => window.MUSIC.ask('play Ad Infinitum')); await page.locator('#wave').waitFor(); await page.waitForFunction(() => document.querySelector('#songName').textContent === 'Regicide'); };
  /* what the app last had kept, such as its clusters */
  o.kept = name => page.evaluate(n => window.CORE.kept[n], name);
  page.reload = async () => { await page.addInitScript(kept => { window.START.kept = kept; }, await page.evaluate(() => window.CORE.kept)); await reload(); await play(); };
  await play(); return o;
};
