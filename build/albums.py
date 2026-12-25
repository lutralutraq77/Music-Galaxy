"""Album lists from the MusicBrainz release-group dump.  tar -xO | python3 -I albums.py out.jsonl"""
import sys, orjson
from multiprocessing import Pool
def one(l):
    o = orjson.loads(l); y = o.get('first-release-date') or ''
    return [[c['artist']['id'] for c in o.get('artist-credit') or [] if c.get('artist')], int(y[:4]) if y[:4].isdigit() else None, o.get('title'), (o.get('rating') or {}).get('votes-count') or 0, len(o.get('relations') or []), sum(max(0, t['count']) for t in o.get('tags') or []), o.get('primary-type'), o.get('secondary-types') or [], len(o.get('releases') or [])]
def work(b): return b''.join(orjson.dumps(one(l)) + b'\n' for l in b)
def chunks():
    b, s = [], 0
    for l in sys.stdin.buffer:
        if not l.startswith(b'{'): continue
        b.append(l); s += len(l)
        if s > 4e6: yield b; b, s = [], 0
    if b: yield b
if __name__ == '__main__':
    n = 0
    with open(sys.argv[1], 'wb') as f, Pool(2) as p:
        for r in p.imap(work, chunks(), 1): f.write(r); n += r.count(b'\n')
    print('done', n)
