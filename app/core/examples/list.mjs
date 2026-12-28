/* Picks 100 artists from the map for examples/artists.rs, always the same ones: 50 of the 2,000 best known, then 50 from place 10,000 to 100,000.
   node examples/list.mjs > /tmp/artists.tsv */
import { readFileSync } from 'node:fs';
const map = new URL('../../../mockup/map/', import.meta.url), read = name => { let got; new Function('skyFind', 'skyAlbums', readFileSync(new URL(name, map), 'utf8'))(text => { got = text.split('\n'); }, (_, text) => { got = text.split('\n'); }); return got; };
const book = read('2/find.js').map(line => line.split('\t')[0]);
let seed = +process.argv[2] || 7; const dice = n => { seed = Math.imul(seed, 1103515245) + 12345 >>> 0; return Math.floor(seed / 4294967296 * n); };
const picked = new Set(); while (picked.size < 50) picked.add(dice(2000)); while (picked.size < 100) picked.add(10000 + dice(book.length - 10000));
for (const rank of picked) console.log([book[rank], ...(read(`a${Math.floor(rank / 1000)}.js`)[rank % 1000] || '').split('\t').filter(Boolean).map(t => t.slice(5))].join('\t'));
