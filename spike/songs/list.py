"""Throwaway: picks 100 real songs, from famous to obscure artists, with album and length, into songs.tsv.   python3 list.py
Artists come from the map's list of the 100,000 best known (25 from each of four ranges), one song each from ListenBrainz' song search, whatever it is."""
import json, os, random, re, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
HERE = os.path.dirname(os.path.abspath(__file__))
def get(u):
    for _ in range(3):
        try: return json.load(urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'song-match-test/0'}), timeout=25))
        except Exception as e: err = e
    raise err
names = [l.split('\t')[0] for l in json.loads(re.fullmatch(r'skyFind\((.*)\)', open(f'{HERE}/../../mockup/map/2/find.js', encoding='utf8').read().strip(), re.S)[1]).split('\n')]
def song(a, seed):
    try:
        hits = [x for x in get('https://labs.api.listenbrainz.org/recording-search/json?query=' + urllib.parse.quote(a)) if x['artist_credit_name'].lower() == a.lower() and x['release_name']]
        if not hits: return
        x = get('https://labs.api.listenbrainz.org/recording-mbid-lookup/json?recording_mbid=' + random.Random(seed).choice(hits)['recording_mbid'])[0]
        if x.get('length') and x.get('release_name'): return [a, x['recording_name'], x['release_name'], str(round(x['length'] / 1000)), x['artist_credit_mbids'][0]]
    except Exception as e: print('  left out', a, e)
r = random.Random(26); out = []
for band, (lo, hi) in enumerate([(0, 300), (300, 3000), (3000, 20000), (20000, 100000)]):
    pick = r.sample(range(lo, hi), 40)
    with ThreadPoolExecutor(4) as p: got = [[str(band)] + s for s in p.map(lambda i: song(names[i], i), pick) if s]
    print(band, len(got), 'of', len(pick), 'usable'); out += got[:25]
open(f'{HERE}/songs.tsv', 'w', encoding='utf8').write('\n'.join('\t'.join(re.sub(r'\s+', ' ', c) for c in s) for s in out) + '\n')
