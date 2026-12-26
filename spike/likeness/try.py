"""Throwaway: does ListenBrainz know who is similar?   python3 try.py
Asks for the neighbours of the mock-up's sample artists, and of the artists in ../songs/songs.tsv, from famous (0) to obscure (3)."""
import collections, json, os, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
LABS = 'https://labs.api.listenbrainz.org/'; HOW = 'session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30'
MINE = {'Ad Infinitum': 'Regicide', 'Future Palace': 'Malphas', 'Bad Omens': 'Specter', 'Bring Me The Horizon': 'Can You Feel My Heart', 'Poppy': 'new way out', 'Mumford & Sons': 'Badlands', 'Spiritbox': 'Holy Roller', 'Cannons': 'Fire for You',
    'Melissa Bonny': 'Snake Bite', 'Maphra': 'Doomed', 'Gracie Abrams': 'I Love You, I’m Sorry', 'Blurred': ''}
def get(path): return json.load(urllib.request.urlopen(urllib.request.Request(LABS + path, headers={'User-Agent': 'likeness-test/0'}), timeout=25))
def near(mbid): return get(f'similar-artists/json?artist_mbids={mbid}&algorithm={HOW}')
for a, s in MINE.items():
    hit = next((x for x in get('recording-search/json?query=' + urllib.parse.quote(f'{a} {s}')) if x['artist_credit_name'].lower() == a.lower()), None)
    if not hit: print(f'{a}: not found'); continue
    q = near(get('recording-mbid-lookup/json?recording_mbid=' + hit['recording_mbid'])[0]['artist_credit_mbids'][0]); print(f'{a}: {len(q)}:', ', '.join(x['name'] for x in q[:6]))
rows = [l.rstrip('\n').split('\t') for l in open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'songs', 'songs.tsv'), encoding='utf8')]
def count(r):
    try: return r[0], len(near(r[5]))
    except Exception: return r[0], None
seen = collections.defaultdict(list)
with ThreadPoolExecutor(4) as p:
    for b, n in p.map(count, rows): seen[b].append(n)
for b, v in seen.items(): print(f'range {b}: {sum((n or 0) >= 5 for n in v)} of {len(v)} artists have at least 5 neighbours, {v.count(None)} not answered')
