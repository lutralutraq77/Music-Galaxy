"""Records credited to 2-4 artists, with how the credit joins them and what sort of record it is.  tar -xO | python3 -I duos.py out.jsonl"""
import sys, orjson
from multiprocessing import Pool
def work(b):
    out = []
    for l in b:
        if l.count(b'"joinphrase"') < 2: continue
        o = orjson.loads(l); c = [x for x in o.get('artist-credit') or [] if x.get('artist')]
        if 1 < len(c) < 5: d = o.get('first-release-date') or ''; out.append(orjson.dumps([[x['artist']['id'] for x in c], int(d[:4]) if d[:4].isdigit() else None, o.get('title'), (o.get('rating') or {}).get('votes-count') or 0, o.get('primary-type'), [x.get('joinphrase') or '' for x in c][:-1], o.get('secondary-types') or []]))
    return b''.join(x + b'\n' for x in out)
def chunks():
    b, s = [], 0
    for l in sys.stdin.buffer:
        b.append(l); s += len(l)
        if s > 4e6: yield b; b, s = [], 0
    if b: yield b
if __name__ == '__main__':
    with open(sys.argv[1], 'wb') as f, Pool(3) as p:
        for r in p.imap(work, chunks(), 1): f.write(r)
    print('done')
