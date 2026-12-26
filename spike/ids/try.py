"""Throwaway: does a saved artist survive a rebuilt map?   python3 try.py
Makes up two versions of the MusicBrainz data, builds the map from both with build/real.py, which here also writes every artist's
permanent ID beside the map, and looks up artists saved from the first map in the second. Needs numpy, scipy and orjson."""
import json, os, random, re, subprocess, sys, tempfile, uuid
BUILD = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'build')
WAS = "assert seen == N\n"      # the point in real.py where every artist has their number
ALSO = WAS + "inv_ = {v: k for k, v in mbid.items()}; all_ = [None] * N\nfor i in range(N): all_[place[i]] = inv_[fame_o[i]]\nimport uuid; open(f'{OUT}/ids.bin', 'wb').write(b''.join(uuid.UUID(x).bytes for x in all_))\n"
r = random.Random(5); GENRES = sorted({g for l in open(f'{BUILD}/real.py', encoding='utf8') if l.startswith(" ('") for s in l.split('"')[1].split('|') for g in (s.partition('=')[2] or s.lower()).split('+')})
LANDS = ['US', 'GB', 'JP', 'DE', 'FR', 'BR', None]
def person(i): return [str(uuid.UUID(int=r.getrandbits(128), version=4)), f'Artist {i}', r.choice(['Person', 'Group', None]), None, r.choice(LANDS), r.choice([None, 1970, 1990, 2010]), int(r.paretovariate(1)) % 500, r.randrange(20), 0,
    {r.choice(GENRES): 3} if r.random() < .6 else {}, {}, '']
def write(folder, artists):
    os.makedirs(folder)
    q = random.Random(9)
    for a in artists[:3000]: a[10] = {q.choice(artists)[0]: 'member of band'}
    with open(f'{folder}/artist.jsonl', 'w') as f, open(f'{folder}/rg.jsonl', 'w') as g:
        for a in artists:
            f.write(json.dumps(a) + '\n'); g.write(json.dumps([[a[0]] + ([q.choice(artists)[0]] if q.random() < .2 else []), 2000, 1, 1, a[9], 'Album of ' + a[1], 'Album']) + '\n')
    open(f'{folder}/duos.jsonl', 'w').close()
with tempfile.TemporaryDirectory() as t:
    for n in ('lang.py', 'mine.json'): open(f'{t}/{n}', 'w', encoding='utf8').write(open(f'{BUILD}/{n}', encoding='utf8').read())
    s = open(f'{BUILD}/real.py', encoding='utf8').read(); assert s.count(WAS) == 1; open(f'{t}/real.py', 'w', encoding='utf8').write(s.replace(WAS, ALSO))
    old = [person(i) for i in range(30000)]
    gone = set(r.sample(range(len(old)), 300)); new = [list(a) for i, a in enumerate(old) if i not in gone]
    for a in r.sample(new, 3000): a[1] += ' (renamed)'
    for a in r.sample(new, 3000): a[6] += 200; a[9] = {r.choice(GENRES): 9}
    new += [person(100000 + i) for i in range(3000)]; r.shuffle(new)
    tables = []
    for n, data in (('one', old), ('two', new)):
        write(f'{t}/{n}', data); out = f'{t}/map-{n}'
        p = subprocess.run([sys.executable, '-I', f'{t}/real.py', f'{t}/{n}', out, f'{t}/{n}.json'], capture_output=True, text=True)
        if p.returncode: sys.exit(p.stdout[-600:] + p.stderr[-1500:])
        b = open(f'{out}/ids.bin', 'rb').read(); tables.append([str(uuid.UUID(bytes=b[i:i + 16])) for i in range(0, len(b), 16)])
        # the names the finished map shows, by map number, each after one character that isn't part of it
        shown = [x[1:] for i in range(sum(re.fullmatch(r'n\d+\.js', f) is not None for f in os.listdir(out))) for x in json.loads(re.fullmatch(r'skyNames\(\d+,(.*)\)', open(f'{out}/n{i}.js', encoding='utf8').read(), re.S)[1]).split('\n')]
    first, second = tables; assert len(first) == len(old) and len(second) == len(new)
    names = {a[0]: a[1] for a in new}; was = {a[0]: a[1] for a in old}; at = {m: i for i, m in enumerate(second)}
    saved = r.sample(range(len(first)), 2000); alive = [i for i in saved if first[i] in names]
    by_id = sum(shown[at[first[i]]] == names[first[i]] for i in alive if first[i] in at); by_number = sum(second[i] == first[i] for i in alive if i < len(second)); by_name = sum(names[first[i]] == was[first[i]] for i in alive)
    print(f'{len(saved)} saved artists, of whom {len(saved) - len(alive)} left MusicBrainz in between')
    print(f'found again by permanent ID: {by_id} of {len(alive)}\n            by name:         {by_name} of {len(alive)}\n            by map number:   {by_number} of {len(alive)}')
    print(f'the IDs take 16 bytes an artist: {3078367 * 16 / 1e6:.0f} MB for all 3,078,367')
