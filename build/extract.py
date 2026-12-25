"""Keeps the few fields the sky needs from a MusicBrainz JSON dump.  tar -xO | python3 -I extract.py artist|rg out.jsonl"""
import sys, orjson
from multiprocessing import Pool
year = lambda s: int(s[:4]) if s and s[:4].isdigit() else None
gen = lambda o: {g['name']: g['count'] for g in o.get('genres') or [] if g['count'] > 0}
def artist(l):
    o = orjson.loads(l); near = {}; n = 0
    for r in o.get('relations') or []:
        n += 1
        if r['target-type'] == 'artist': near[r['artist']['id']] = r['type']
    rt = o.get('rating') or {}
    return [o['id'], o['name'], o.get('type'), (o.get('area') or {}).get('name'), o.get('country'), year((o.get('life-span') or {}).get('begin')), rt.get('votes-count') or 0, n, sum(max(0, t['count']) for t in o.get('tags') or []), gen(o), near, o.get('disambiguation') or '']
def rg(l):
    o = orjson.loads(l); rt = o.get('rating') or {}
    return [[c['artist']['id'] for c in o.get('artist-credit') or [] if c.get('artist')], year(o.get('first-release-date')), rt.get('votes-count') or 0, len(o.get('relations') or []), gen(o), o.get('title'), o.get('primary-type')]
F = {'artist': artist, 'rg': rg}
def work(a):
    k, b = a; return b''.join(orjson.dumps(F[k](l)) + b'\n' for l in b)
def chunks(k):
    b, s = [], 0
    for l in sys.stdin.buffer:
        b.append(l); s += len(l)
        if s > 4e6: yield k, b; b, s = [], 0
    if b: yield k, b
if __name__ == '__main__':
    n = 0
    with open(sys.argv[2], 'wb') as f, Pool(2) as p:
        for r in p.imap(work, chunks(sys.argv[1]), 1): f.write(r); n += r.count(b'\n')
    print(sys.argv[1], n)
