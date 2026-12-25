"""Cuts the albums of the 100,000 best known artists into files of a thousand.  python3 -I shelves.py albums.jsonl ids.json find.js out"""
import sys, orjson, json, re, os
src, ids, find, out = sys.argv[1:]
rank = {k: i for i, k in enumerate(json.load(open(ids)))}; mine = [[] for _ in rank]
names = [l.split('\t')[0] for l in json.loads(open(find).read()[len('skyFind('):-1]).split('\n')]
clean = lambda x: re.sub(r'[\s\u2028\u2029]+', ' ', x).strip()
for l in open(src, 'rb'):
    who, y, title, votes, rel, tags, kind, sec, n = orjson.loads(l)
    if not title or len(set(who)) > 3: continue
    sec = set(sec)
    if sec & {'Interview', 'Audiobook', 'Spokenword', 'Audio drama', 'Demo', 'Field recording'} : continue
    k = 'L' if 'Live' in sec else 'C' if sec & {'Compilation', 'DJ-mix', 'Mixtape/Street', 'Remix'} else {'Album': 'A', 'EP': 'E', 'Single': 'S'}.get(kind, 'O')
    tier = {'A': 0, 'E': 1, 'L': 2, 'C': 2, 'S': 3, 'O': 4}[k]
    for w in set(who):
        if w in rank: mine[rank[w]].append((tier, -(votes * 4 + rel + tags + n * 0.5 - (3 if y is None else 0) - (6 if len(set(who)) > 1 else 0)), y or 0, clean(title)[:90], k))
size = have = 0
for f in range(0, len(mine), 1000):
    lines = []
    for r in mine[f:f + 1000]:
        r.sort(); got = []; seen = set()
        for tier, s, y, t, k in r:
            if len(got) >= 10 or (tier == 1 and len(got) >= 6) or (tier > 1 and len(got) >= 2): continue
            if t.lower() in seen: continue
            seen.add(t.lower()); got.append((y or 9999, t, k))
        got.sort(); have += bool(got)
        lines.append('\t'.join(f'{k}{0 if y == 9999 else y:04d}{t}' for y, t, k in got))
    s = f'skyAlbums({f // 1000},' + json.dumps('\n'.join(lines), ensure_ascii=False) + ')'
    open(f'{out}/a{f // 1000}.js', 'w').write(s); size += len(s.encode())
print('MB', size / 1e6, 'with albums', have)
