"""Places every MusicBrainz artist in a 3D sky, and cuts the sky into tiles.
  extract.py  ->  artist.jsonl, rg.jsonl  ->  python3 -I real.py <data folder> <output folder> [ids.json]
Where an artist goes: their own genres and those of their albums decide the style (genres that many artists share count
for less); artists with neither are placed by MusicBrainz's
short description ("Polish punk band"), or borrow from the people they've worked with; the rest go round the outside, sorted by
language (lang.py): every language has a place of its own there. Inside a style, artists of the same language sit together too,
then by country and decade. Better-known artists come first."""
import sys, os, json, base64, colorsys, re, zlib, unicodedata, time
from collections import Counter, defaultdict
import numpy as np, orjson
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import lang
from scipy.ndimage import gaussian_filter
from scipy import sparse
SRC, OUT = sys.argv[1:3]; IDS = sys.argv[3] if len(sys.argv) > 3 else None; PER_TILE = 1024; PER_FILE = 26000; FIND = 100_000
R = np.random.default_rng(7); T0 = time.time()
def log(*a): print(f'{time.time() - T0:5.0f}s', *a, flush=True)

# cloud, x, y, hue, sat, styles: the first is the catch-all. "Style=genre+genre" gathers several MusicBrainz genres.
G = [
 ('Metal', .25,.67,.60,.30,"Metal|Heavy metal|Thrash metal=thrash metal+speed metal|Death metal|Melodic death metal|Black metal|Doom metal|Stoner metal=stoner metal+sludge metal|Power metal|Symphonic metal=symphonic metal+gothic metal|Progressive metal|Metalcore=metalcore+deathcore|Alternative metal=alternative metal+nu metal|Industrial metal|Grindcore|Folk metal=folk metal+viking metal"),
 ('Rock', .39,.53,.02,.55,"Rock|Alternative rock|Classic rock|Hard rock|Progressive rock=progressive rock+symphonic rock+art rock|Psychedelic rock|Blues rock|Rock and roll=rock and roll+rockabilly|Soft rock|Garage rock|Grunge=grunge+post-grunge|Experimental rock=experimental rock+krautrock"),
 ('Punk', .17,.47,.95,.55,"Punk=punk+punk rock|Hardcore punk=hardcore punk+melodic hardcore|Pop punk|Post-punk=post-punk+coldwave|Emo=emo+screamo|Post-hardcore|Gothic rock=gothic rock+gothic+dark wave"),
 ('Indie', .45,.355,.08,.62,"Indie rock|Indie pop|Dream pop|Shoegaze|Lo-fi|Post-rock|Math rock|Noise rock"),
 ('Folk and country', .25,.275,.11,.60,"Folk|Country|Indie folk|Folk rock|Bluegrass|Americana|Celtic|Neofolk|Singer-songwriter"),
 ('Pop', .605,.445,.93,.45,"Pop|Synth-pop|Dance-pop|Pop rock|New wave|Europop|Schlager|J-pop|K-pop|Mandopop=mandopop+cantopop+c-pop|Disco|Art pop"),
 ('Electronic', .735,.625,.50,.50,"Electronic|House|Deep house|Tech house|Techno=techno+minimal techno+dub techno|Trance|Psytrance=psytrance+goa trance|Drum and bass=drum and bass+jungle|Dubstep|Breakbeat=breakbeat+breaks+big beat|Electro|IDM|Downtempo|Trip hop|Synthwave|Hardcore techno=hardcore techno+gabber+happy hardcore+speedcore|EBM=ebm+dark electro|Industrial|Vaporwave=vaporwave+future funk|Chiptune"),
 ('Hip hop', .785,.345,.76,.38,"Hip hop|Trap|Boom bap|Pop rap|Gangsta rap|Hardcore hip hop|Underground hip hop|Jazz rap|Grime"),
 ('Soul and R&B', .635,.265,.86,.40,"Soul|R&B=r&b+rhythm and blues|Contemporary R&B|Neo soul|Funk|Gospel|Doo-wop"),
 ('Jazz', .485,.155,.14,.70,"Jazz|Swing=swing+big band|Bebop=bebop+hard bop+post-bop|Cool jazz|Free jazz=free jazz+free improvisation+avant-garde jazz|Jazz fusion=jazz fusion+jazz-funk+jazz rock|Smooth jazz|Vocal jazz|Latin jazz|Dixieland"),
 ('Classical', .245,.115,.40,.25,"Classical|Baroque|Modern classical=modern classical+contemporary classical|Opera|Medieval=medieval+renaissance|Orchestral=orchestral+symphony"),
 ('Latin', .86,.165,.04,.70,"Latin|Salsa|Bossa nova|Samba|MPB|Cumbia|Tango|Reggaeton"),
 ('Reggae', .905,.50,.33,.45,"Reggae|Roots reggae|Dub|Dancehall|Ska"),
 ('Ambient', .53,.775,.55,.32,"Ambient|Dark ambient|Drone|New age|Noise=noise+harsh noise+power electronics|Experimental=experimental+avant-garde+musique concrète"),
 ('Global', .79,.835,.45,.45,"World=worldbeat+world fusion+javanese gamelan+balinese gamelan+taarab|Afrobeat=afrobeat+afrobeats+highlife|Flamenco|Indian classical=indian classical+hindustani classical+carnatic classical+filmi|Fado|Klezmer|Turkish=turkish pop+turkish folk+arabesk+turkish classical"),
 ('Soundtracks', .345,.86,.68,.28,"Soundtrack=cinematic classical+production music|Musical|Spoken word=spoken word+audio drama|Comedy|Children’s music=children's music|Christmas music"),
 ('Blues', .365,.20,.62,.55,"Blues|Country blues=country blues+delta blues+acoustic blues|Electric blues=electric blues+chicago blues"),
]
DEEP = [.06,-.10,.15,.12,-.07,.02,.03,-.13,.16,-.14,.09,.10,.15,-.15,-.04,.14,.13]
centre = np.array([(.5 + (g[1] - .53) * 1.02, .5 + (g[2] - .49) * .68, .5 + d) for g, d in zip(G, DEEP)])
styles, by_genre = [], {}
for gi, g in enumerate(G):
    for k, s in enumerate(g[5].split('|')):
        name, _, of = s.partition('='); 
        for x in (of or name.lower()).split('+'): by_genre[x] = len(styles)
        styles.append(dict(name=name, g=gi, main=k == 0))
S = len(styles); assert S < 255, S
gs = np.array([s['g'] for s in styles])

# ---- read
ids, names, kind, land, born, votes, rel, tags, own, near, about = {}, [], [], [], [], [], [], [], [], [], []
SKIP = {'89ad4ac3-39f7-470e-963a-56509c546377'}
for l in open(f'{SRC}/artist.jsonl', 'rb'):
    a = orjson.loads(l)
    if a[0] in SKIP or re.fullmatch(r'\[.*\]', a[1]) and a[2] in (None, 'Other'): continue
    ids[a[0]] = len(names); names.append(a[1]); kind.append(1 if a[2] == 'Person' else 2 if a[2] else 0); land.append(a[4] or a[3] or ''); born.append(a[5] or 0)
    votes.append(a[6]); rel.append(a[7]); tags.append(a[8]); own.append(a[9]); near.append(list(a[10].items())); about.append((a[11].lower(), a[2]))
N = len(names); log('artists', N)
gid = {}; gnum = lambda n: gid.setdefault(n, len(gid))
rows, cols, vals = [], [], []
for i, g in enumerate(own):
    if g:
        t = sum(g.values())
        for n, c in g.items(): rows.append(i); cols.append(gnum(n)); vals.append(3 * c / t)
rgs = np.zeros(N); rgv = np.zeros(N); first_year = np.zeros(N, int); best = {}; said_ = {}; pairs = []; recs = []; co_r, co_c = [], []; nr = 0
for l in open(f'{SRC}/rg.jsonl', 'rb'):
    who, yr, v, rl, g, title, typ = orjson.loads(l); who = [ids[w] for w in who if w in ids]
    if g:
        for n in g: co_r.append(nr); co_c.append(gnum(n))
        nr += 1
    for i in who:
        rgs[i] += 1; rgv[i] += v
        if title and len(said_.setdefault(i, [])) < 12: said_[i].append(title)
        if yr and (not first_year[i] or yr < first_year[i]): first_year[i] = yr
        for n in g: rows.append(i); cols.append(gnum(n)); vals.append(1 / len(g))
        if len(who) == 1:
            sc = v * 3 + rl * .2 + (typ == 'Album') * 2
            if i not in best or sc > best[i][0]: best[i] = (sc, title)
    if 1 < len(who) < 7:
        for a in who:
            for b in who:
                if a != b: pairs.append((a, b))
K = len(gid); gname = sorted(gid, key=gid.get); log('albums done, genres', K)
A = sparse.csr_matrix((vals, (rows, cols)), (N, K))
# ---- every genre finds its style: by name, or else by the company it keeps on albums
C = sparse.csr_matrix((np.ones(len(co_r)), (co_r, co_c)), (nr, K)); C.data[:] = 1
co = np.asarray((C.T @ C).todense()); freq = np.maximum(1, co.diagonal().copy()); sim = co / np.sqrt(freq[:, None] * freq[None])
to = np.full(K, -1); seeds = [k for k, n in enumerate(gname) if n in by_genre]
for k in seeds: to[k] = by_genre[gname[k]]
missing = [g for g in by_genre if g not in gid]; log('names MusicBrainz lacks', missing)
special = np.array([k for k in seeds])
last = lambda n: re.split(r'[ -]', n)[-1]
for k, n in enumerate(gname):
    if to[k] >= 0: continue
    v = sim[k, special].copy(); v[[last(gname[s]) == last(n) for s in special]] *= 2.5     # "x metal" is more likely a kind of metal
    if v.max() > .01: to[k] = to[special[v.argmax()]]
    else:
        m = [s for s in special if gname[s] == last(n)]
        if m: to[k] = to[m[0]]
# a few that keep odd company
for g, st in {'chillwave': 'Dream pop', 'visual kei': 'Alternative metal', 'dungeon synth': 'Dark ambient', 'hyperpop': 'Dance-pop', 'future bass': 'Dubstep', 'nightcore': 'Hardcore techno', 'french house': 'House', 'bhangra': 'World', 'sertanejo': 'Latin'}.items():
    if g in gid: to[gid[g]] = [x['name'] for x in styles].index(st)
log('genres placed', (to >= 0).sum(), 'of', K)
idf = 1 / np.log(20 + freq) ** 2.2; idf[[gid[g] for g in ('rock', 'electronic', 'pop') if g in gid]] *= .55
ok = to >= 0
W = A[:, ok] @ sparse.diags(idf[ok]) @ sparse.csr_matrix((np.ones(ok.sum()), (np.arange(ok.sum()), to[ok])), (ok.sum(), S))
W = sparse.csr_matrix(W); total = np.asarray(W.sum(1)).ravel(); known = total > 0; log('with genres', known.sum())
W = sparse.diags(1 / np.where(known, total, 1)) @ W
# ---- a short description, or the name itself, often says it: "Polish punk band", "MC ...", "... Philharmonic"
SAYS = [(r"rapper|\bmc\b|hip.?hop|\brap\b|beatmaker", 'hip hop'), (r"opera|soprano|tenor\b(?! sax)|baritone|mezzo|countertenor|bass-baritone", 'opera'), (r"early music|lutenist|lute", 'renaissance'),
  (r"classical|conductor|composer|violinist|violist|cellist|organist|harpsichord|orchestra|philharmoni|symphon|string quartet|\bchoir|chorus|\bchor\b|choral|flautist|oboist|bassoonist|clarinettist", 'classical'),
  (r"narrator|audiobook|author|poet|writer|voice act|actor|actress|journalist|politician|podcast", 'spoken word'), (r"comedian|comedy", 'comedy'), (r"musical theat|broadway", 'musical'), (r"children|kids", "children's music"),
  (r"\bdj\b|edm|electronic|remixer", 'electronic'), (r"idol|k-?pop", 'k-pop'), (r"j-?pop|anime|vocaloid|utaite|seiyuu", 'j-pop'), (r"worship|christian|gospel", 'gospel'), (r"big band", 'big band'), (r"singer.songwriter", 'singer-songwriter'),
  (r"metal", 'metal'), (r"punk", 'punk'), (r"jazz|saxophon|trumpet|trombon|vibraphon", 'jazz'), (r"rock", 'rock'), (r"folk|fiddle", 'folk'), (r"country (music|singer|band|artist)", 'country'), (r"\bpop\b", 'pop'), (r"blues", 'blues'), (r"house|techno|trance", 'house'), (r"noise", 'noise'), (r"ambient", 'ambient'), (r"reggae", 'reggae'), (r"soul|r&b", 'soul'), (r"funk", 'funk'), (r"flamenco", 'flamenco'), (r"latin|salsa|merengue|bachata", 'latin')]
SAYS = [(re.compile(p), gid[g]) for p, g in SAYS]
named = re.compile(r'(?<![\w-])(' + '|'.join(re.escape(g) for g in sorted((g for g in gname if to[gid[g]] >= 0 and len(g) > 4 and g not in ('dance', 'choro', 'comedy', 'gothic', 'lounge', 'musical', 'medieval')), key=len, reverse=True)) + r')(?![\w-])')
of_name = re.compile(r"^(dj|mc) |orchest|philharmoni|symphon|\bchoir|\bchor\b|chorus|string quartet|big band|jazz|blues band")
lone = np.nonzero(~known)[0]; tr, ts, tk = [], [], []
for i in lone:
    d, ty = about[i]; k = None
    if d:
        m = named.search(d)
        if m: k = gid[m[1]]
        else: k = next((g for p, g in SAYS if p.search(d)), None)
    if k is None and ty in ('Choir', 'Orchestra'): k = gid['classical']
    if k is None:
        m = of_name.search(names[i].lower())
        if m: k = gid[{'dj': 'electronic', 'mc': 'hip hop'}.get(m[1])] if m[1] else gid['jazz' if m[0] == 'jazz' else 'big band' if m[0] == 'big band' else 'blues' if 'blues' in m[0] else 'classical']
    if k is not None and to[k] >= 0: tr.append(i); ts.append(to[k]); tk.append(k)
W = sparse.csr_matrix(W + sparse.csr_matrix((np.ones(len(tr)), (tr, ts)), (N, S))); known[tr] = True; log('placed by description or name', len(tr))
own0 = np.zeros(N, bool); own0[np.setdiff1d(np.nonzero(known)[0], tr)] = True
# ---- friends
for i, l in enumerate(near):
    for k, t in l:
        if k in ids: pairs.append((i, ids[k])); pairs.append((ids[k], i))
pa = np.array(pairs); F = sparse.csr_matrix((np.ones(len(pa)), (pa[:, 0], pa[:, 1])), (N, N)); F.sum_duplicates(); F.data = np.minimum(F.data, 4)
have = known.copy(); borrowed = 0
for _ in range(3):
    B = F @ W; t = np.asarray(B.sum(1)).ravel(); new = ~have & (t > 0)
    W = sparse.csr_matrix(W + sparse.diags(np.where(new, 1 / np.where(t > 0, t, 1), 0)) @ B); have |= new; borrowed += new.sum()
log('borrowed from people they worked with', borrowed, 'left over', (~have).sum())
sub = np.where(have, np.asarray(W.argmax(1)).ravel(), S)
size = np.bincount(sub, minlength=S + 1)[:S]; gsize = np.bincount(gs, weights=size, minlength=len(G))
# ---- sub-genres: inside a style, the genre that says most about an artist. A handful of artists is too few to be a place of its own
MOST_SUB, LEAST_SUB = 24, 90
Q = sparse.csr_matrix(A + sparse.csr_matrix((np.ones(len(tr)), (tr, tk)), (N, K))); main = np.zeros(K, bool)
for i, s in enumerate(styles): main[[k for k, n in enumerate(gname) if n == s['name'].lower().replace('’', "'")]] = True
for g in ('punk rock', 'contemporary classical', 'gothic'): main[[gid[g]] if g in gid else []] = True
dull = {'instrumental', 'acoustic', 'dance', 'electronica', 'live', 'other', 'alternative', 'lounge', 'ballad', 'interview', 'non-music', 'field recording', 'nature sounds', 'sound effects', 'poetry reading'}
main[[k for k, n in enumerate(gname) if n in dull]] = True
same = np.arange(K)      # two names for one thing
for a, b in {'lolicore': 'speedcore', 'surf': 'surf rock', 'glam': 'glam rock', 'breaks': 'breakbeat', 'progressive': 'progressive rock', 'symphonic prog': 'symphonic rock', 'classical period': 'classical', 'western classical': 'classical', 'psychedelic': 'experimental', 'emocore': 'emo'}.items():
    if a in gid and b in gid: same[gid[a]] = gid[b]
qr = np.repeat(np.arange(N), np.diff(Q.indptr)); qc = same[Q.indices]; qv = Q.data * idf[qc]; mine_ = (sub[qr] < S) & (to[qc] == sub[qr]); base = np.zeros(N); np.maximum.at(base, qr[mine_ & main[qc]], Q.data[mine_ & main[qc]])
use = mine_ & ~main[qc] & (Q.data >= .2 * base[qr])
def best_sub(allowed):
    m = use & allowed[qc]; o = np.lexsort((qv[m], qr[m])); a, k = qr[m][o], qc[m][o]; got = np.full(N, -1); got[a] = k; return got
allow = np.ones(K, bool)
for least in (LEAST_SUB * .5, LEAST_SUB, LEAST_SUB, LEAST_SUB):
    sg = best_sub(allow); n_ = np.bincount(sg[sg >= 0], minlength=K); allow &= n_ >= least
    for s in range(S):
        m = np.nonzero(allow & (to == s))[0]; allow[m[np.argsort(-n_[m])][MOST_SUB:]] = False
sg = best_sub(allow); n_ = np.bincount(sg[sg >= 0], minlength=K); allow &= n_ > 0
CAPS = {w: w.upper() for w in 'uk us edm idm ebm mpb aor nwobhm dj r&b nyc'.split()} | {w: w.capitalize() for w in 'latin french italian japanese german british american chicago detroit goa berlin african celtic nordic irish scottish greek turkish indian brazilian balkan christian texas memphis atlanta miami canterbury new-orleans jewish arabic persian swedish finnish russian spanish portuguese cuban mexican colombian jamaican hawaiian cajun chinese korean thai christmas'.split()}
def title(n): t = ' '.join(CAPS.get(w, w) for w in n.split()); return t[0].upper() + t[1:]
subs = []; code = np.zeros(K, int)
for s in range(S):
    for j, k in enumerate(sorted(np.nonzero(allow & (to == s))[0], key=lambda k: -n_[k])): subs.append(dict(name=title(gname[k]), s=s, k=int(k), n=int(n_[k]))); code[k] = j + 1
log('sub-genres', len(subs), 'artists in them', int((sg >= 0).sum()))
for s in range(S): log('  ', styles[s]['name'], [(o['name'], o['n']) for o in subs if o['s'] == s])
# each has its own side of the style, as far from the others as they can be
side = np.zeros((K, 3))
for s in range(S):
    m = np.array([o['k'] for o in subs if o['s'] == s], int)
    if not len(m): continue
    q = np.random.default_rng(100 + s); v = q.normal(size=(len(m), 3)); v /= np.linalg.norm(v, axis=1)[:, None]
    for _ in range(300):
        e = v[:, None] - v[None]; d = np.linalg.norm(e, axis=2)[..., None] + 1e-9; v += .02 * (e / (d ** 3 + .02)).sum(1); v /= np.linalg.norm(v, axis=1)[:, None]
    side[m] = v * (.75 + .3 * (np.arange(len(m)) % 2))[:, None] * (1.15 if len(m) > 8 else .9)
# ---- styles inside clouds: lean toward the clouds they share artists with, but keep apart
spread = .058 * (gsize / gsize.mean()) ** .30; spread = np.clip(spread, .030, .072)
share = np.asarray((sparse.diags(1 / np.maximum(1, size)) @ sparse.csr_matrix((np.ones(have.sum()), (sub[have], np.arange(have.sum()))), (S, have.sum())) @ W[have]).todense())
cloud = np.stack([share[:, gs == g].sum(1) for g in range(len(G))], 1)
own_r = spread[gs] * np.where([s['main'] for s in styles], 0, 1.0); bulge = spread[gs] * .30 * np.clip((size / np.maximum(1, gsize[gs])) * 6, .5, 1.9) ** .33
d0 = np.zeros((S, 3))
for i in range(S):
    v = cloud[i].copy(); v[gs[i]] = 0; dr = centre - centre[gs[i]]; dr /= np.linalg.norm(dr, axis=1)[:, None] + 1e-9; d0[i] = (v[:, None] * dr).sum(0) * 4 + R.normal(size=3) * .25
at = d0 / np.linalg.norm(d0, axis=1)[:, None]; lean = at.copy()
for _ in range(400):
    f = .02 * lean
    for i in range(S):
        m = (gs == gs[i]) & (own_r > 0); m[i] = False
        if own_r[i] and m.any():
            e = at[i] - at[m]; q = np.linalg.norm(e, axis=1)[:, None]; f[i] += (.03 * e / (q ** 3 + .05)).sum(0)
    at += f; at /= np.linalg.norm(at, axis=1)[:, None]
at = centre[gs] + at * own_r[:, None]
# ---- languages
tongue = np.full(N, -1); how_ = Counter()
for i in range(N):
    l, how = lang.tongue(names[i], said_.get(i, []), land[i], about[i][0]); how_[how] += 1
    if l: tongue[i] = lang.NO[l]
del said_
m = tongue >= 0; B = np.asarray((F @ sparse.csr_matrix((np.ones(m.sum()), (np.nonzero(m)[0], tongue[m])), (N, len(lang.NAMES)))).todense())      # or the language most of the people they worked with share
new = ~m & (B.max(1) > .6 * B.sum(1)) & (B.sum(1) > 0); tongue[new] = B[new].argmax(1); how_['company'] = int(new.sum()); del B
log('languages known from', dict(how_), 'known', int((tongue >= 0).sum()), 'without a genre', int(((tongue >= 0) & ~have).sum()), 'of', int((~have).sum()))
# ---- artists
W2 = W.copy(); W2.data **= 1.5; t = np.asarray(W2.sum(1)).ravel(); mean = np.asarray(W2 @ at) / np.where(t > 0, t, 1)[:, None]
safe = np.where(have, sub, 0); P = at[safe] + .30 * (mean - at[safe])
def spot(key):
    q = np.random.default_rng(zlib.crc32(key.encode())); v = q.normal(size=3); return v / np.linalg.norm(v) * q.uniform(.4, 1) ** .6
cache = {}
when = np.where(first_year > 1850, first_year, np.array(born) + np.where(np.array(kind) == 1, 25, 0)); off = np.zeros((N, 3))
for i in range(N):
    s = sub[i]; c = land[i]; y = when[i] // 10 if when[i] > 1850 else 0
    if not c and not y: off[i] = R.normal(size=3) * .62; continue
    k = (s, c, y)
    if k not in cache: cache[k] = (spot(f'{s}{c}') * .85 if c else R.normal(size=3) * .5) + (spot(f'{s}{c}{y}') * .42 if y else 0)
    off[i] = cache[k]
# the same draws as before, so the best-known list and everything numbered by it stay as they were
R2 = np.random.default_rng(11); cache = {}
for i in range(N):
    s, l, c = sub[i], tongue[i], land[i]; y = when[i] // 10 if when[i] > 1850 else 0
    if l < 0 and not y: off[i] = R2.normal(size=3) * .62; continue
    k = (s, l, c, y)
    if k not in cache: cache[k] = (spot(f'{s}{lang.NAMES[l]}') * .95 if l >= 0 else R2.normal(size=3) * .5) + (spot(f'{s}{c}') * .2 if c else 0) + (spot(f'{s}{l}{y}') * .3 if y else 0)
    off[i] = cache[k]
grain = R.normal(size=(N, 3)) * R.choice([.07, .16, .40], N, p=[.35, .35, .30])[:, None]
has = sg >= 0; off[has] = side[sg[has]] + off[has] * .34; grain[has] *= .6
P = P + (off + grain) * (bulge[safe] * 1.25)[:, None]
votes, rgv = np.minimum(votes, 60), np.minimum(rgv, 250)      # a few fan clubs vote very hard
fame = 3 * np.log1p(votes) + 2 * np.log1p(rgv) + np.log1p(rel) + np.log1p(tags) + np.log1p(rgs)
# move toward the better-known friend, so bands sit by their members
pf = pa[fame[pa[:, 1]] > fame[pa[:, 0]]]; o = np.argsort(fame[pf[:, 1]]); friend = np.full(N, -1); friend[pf[o, 0]] = pf[o, 1]
m = (friend >= 0) & have & have[friend]; m &= (sub == sub[np.maximum(friend, 0)]) & (sg == sg[np.maximum(friend, 0)])
P[m] = P[m] + (P[friend[m]] - P[m]) * R.uniform(.35, .95, m.sum())[:, None]
# no genre and no company: the haze round the edge, by country
h = np.nonzero(~have)[0]; dirs = {}
v = np.array([dirs.setdefault(land[i], spot('haze' + land[i])) if land[i] else (0, 0, 0) for i in h]) * 1.1 + R.normal(size=(len(h), 3)) * .75
v /= np.linalg.norm(v, axis=1)[:, None]; P[h] = .5 + v * (.90 + .10 * 2.4 * np.tanh(R.normal(size=len(h)) / 2.4))[:, None] * [.43, .36, .30]   # thins out softly, inside the limits
# ... and then by language: each has its own patch of that edge, as big as it needs, next to the languages related to it
LN = len(lang.NAMES); hl = tongue[h]; many = np.bincount(hl[hl >= 0], minlength=LN); big = many >= 400
wide = np.clip(1.02 * np.sqrt(many / many.sum()) * .95, .075, .62); R3 = np.random.default_rng(5); fam = np.concatenate([[k] * len(f) for k, f in enumerate(lang.FAMILY)])
fd = np.array([[np.cos(a) * np.sqrt(1 - z * z), z, np.sin(a) * np.sqrt(1 - z * z)] for z, a in ((1 - 2 * (k + .5) / len(lang.FAMILY), k * 2.39996) for k in range(len(lang.FAMILY)))])
dirl = fd[fam] + R3.normal(size=(LN, 3)) * .25; dirl /= np.linalg.norm(dirl, axis=1)[:, None]
for step in range(3000):
    a = np.arccos(np.clip(dirl @ dirl.T, -1, 1)); gap = (wide[:, None] + wide[None]) * 1.12 + .06 - a; np.fill_diagonal(gap, -1)
    push = np.where(gap > 0, gap, 0) * .12 - np.where((fam[:, None] == fam[None]) & (gap < 0), np.minimum(-gap, .5), 0) * .004
    e = dirl[:, None] - dirl[None]; e /= np.linalg.norm(e, axis=2)[..., None] + 1e-9; dirl += (e * push[..., None]).sum(1); dirl /= np.linalg.norm(dirl, axis=1)[:, None]
log('language patches overlap at most', round(float(gap.max()), 3))
q = np.where(hl >= 0, hl, 0); year = np.where(when[h] > 1850, when[h] // 10, 0); cache = {}
lump = np.array([cache.setdefault((l, land[i], y, kind[i]), spot(f'edge{l}{land[i]}') * .35 + spot(f'edge{l}{kind[i]}') * .30 + (spot(f'edge{l}{kind[i]}{y}') * .55 if y else 0)) for l, i, y in zip(q, h, year)])
v2 = dirl[q] + (lump + R3.normal(size=(len(h), 3)) * R3.choice([.05, .13, .30, .55], len(h), p=[.30, .33, .25, .12])[:, None]) * wide[q][:, None]; v2 /= np.linalg.norm(v2, axis=1)[:, None]
# nobody knows the language: a thin veil that is thickest where no language is
v3 = v.copy(); near_ = (v3 @ dirl.T > np.cos(wide * 1.05)).any(1); again = near_ & (R3.random(len(h)) < .85); free = np.nonzero(~near_)[0]
if len(free): t_ = v3[R3.choice(free, again.sum())] + R3.normal(size=(again.sum(), 3)) * .05; v3[again] = t_ / np.linalg.norm(t_, axis=1)[:, None]
vv = np.where((hl >= 0)[:, None], v2, v3)
# people who worked together sit together here too: everyone moves toward the best-known one of their company
hi = np.full(N, -1); hi[h] = np.arange(len(h)); f_ = friend[h]; ok_ = (f_ >= 0) & (hi[np.maximum(f_, 0)] >= 0); ok_[ok_] &= hl[ok_] == hl[hi[f_[ok_]]]; w_ = np.nonzero(ok_)[0]; w_ = w_[np.argsort(-fame[h[w_]])]
top_of = np.arange(len(h))
for j in w_: top_of[j] = top_of[hi[f_[j]]]
pull = R3.uniform(.80, .985, len(h))[:, None] * (top_of != np.arange(len(h)))[:, None]; vv = vv + (vv[top_of] - vv) * pull; vv /= np.linalg.norm(vv, axis=1)[:, None]
log('moved next to their company', int((top_of != np.arange(len(h))).sum()))
P[h] = .5 + vv * (.92 + np.where(hl >= 0, .035, .07) * 2.4 * np.tanh(R3.normal(size=len(h)) / 2.4))[:, None] * [.43, .36, .30]
print('outside', ((P < .002) | (P > .998)).any(1).sum()); P = np.where((P < .002) | (P > .998), R.uniform(.03, .97, P.shape), P)
rank = np.lexsort((R.random(N), -(fame - np.where(have, 0, 4))))
ok_ = ~have & (tongue >= 0); sub = np.where(ok_ & np.append(big, False)[tongue], S + 1 + tongue, sub); assert sub.max() < 255
P, sub, sg = P[rank], sub[rank].astype(np.uint8), sg[rank]; fame_o = rank
log('best known', [names[i] for i in rank[:40]])
for g, name in enumerate(G): log(name[0], int(gsize[g]), [(styles[s]['name'], int(size[s])) for s in np.nonzero(gs == g)[0]])
for gi, g in enumerate(G):
    m = np.nonzero(gs == gi)[0]
    for k, i in enumerate(m):
        q = np.random.default_rng(i); hue = (g[3] + (k / max(1, len(m) - 1) - .5) * .09) % 1
        styles[i]['rgb'] = [round(v * 255) for v in colorsys.hsv_to_rgb(hue, min(1, g[4] * q.uniform(.9, 1.25)), q.uniform(.62, .86))]
rgb = np.array([s['rgb'] for s in styles] + [[150, 156, 166]] + [[round(v * 255) for v in colorsys.hsv_to_rgb((.08 + k * .618) % 1, .45, .74)] for k in range(LN)])
# ---- the far-away picture: soft puffs, as dense as a real count of the artists there
n = 31; ix = np.minimum((P * n).astype(int), n - 1); ix = ix[sub < S]; seen_sub = sub[sub < S]; cell = (ix[:, 2] * n + ix[:, 1]) * n + ix[:, 0]
count = np.bincount(cell, minlength=n ** 3).reshape(n, n, n).astype(float); assert count.sum() == (sub < S).sum()
soft = gaussian_filter(count, .6); dens = np.clip(soft / np.percentile(soft[soft > 20], 97), 0, 1) ** .95
col = np.stack([gaussian_filter(np.bincount(cell, weights=rgb[seen_sub, k], minlength=n ** 3).reshape(n, n, n), .6) for k in range(3)], 3) / (soft[..., None] + 1e-6)
pz, py, px_ = np.nonzero(dens > .07); q = np.random.default_rng(5)
puffs = []
for z, y, x in zip(pz, py, px_):
    j = q.uniform(.15, .85, 3); c = np.clip(col[z, y, x], 0, 255).astype(int)
    puffs += [int((x + j[0]) / n * 4096), int((y + j[1]) / n * 4096), int((z + j[2]) / n * 4096), int(c[0]), int(c[1]), int(c[2]), int(min(1, dens[z, y, x] * q.uniform(.35, 1.65)) * 100)]
haze = len(puffs) // 7
# the languages get theirs too, fainter: without them a crowded place looks as empty as any other, since dots are thinned out where it is crowded
m = sub > S; cl = np.minimum((P[m] * n).astype(int), n - 1); cl = (cl[:, 2] * n + cl[:, 1]) * n + cl[:, 0]
cnt_ = gaussian_filter(np.bincount(cl, minlength=n ** 3).reshape(n, n, n).astype(float), .6); thick = np.clip(cnt_ / np.percentile(cnt_[cnt_ > 20], 90), 0, 1) ** .7 * .20
tint = np.stack([gaussian_filter(np.bincount(cl, weights=rgb[sub[m], k], minlength=n ** 3).reshape(n, n, n), .6) for k in range(3)], 3) / (cnt_[..., None] + 1e-6)
for z, y, x in zip(*np.nonzero(thick > .07)):
    if q.random() < .5: continue      # half as many, each twice as strong: the same look for half the work
    j = q.uniform(.15, .85, 3); c = np.clip(tint[z, y, x], 0, 255).astype(int)
    puffs += [int((x + j[0]) / n * 4096), int((y + j[1]) / n * 4096), int((z + j[2]) / n * 4096), int(c[0]), int(c[1]), int(c[2]), int(min(.5, thick[z, y, x] * 1.9) * q.uniform(.6, 1.35) * 100)]
print('puffs', haze, 'and for languages', len(puffs) // 7 - haze)

# ---- tiles: each keeps its best-known artists and hands the rest to eight smaller ones
nodes = {}; idx = np.arange(N); z = 0
mbid = ids
while len(idx):
    c = np.minimum((P[idx] * 2 ** z).astype(np.int64), 2 ** z - 1); key = c[:, 2] << 40 | c[:, 1] << 20 | c[:, 0]
    o = np.argsort(key, kind='stable'); idx, key = idx[o], key[o]
    u, start, cnt = np.unique(key, return_index=True, return_counts=True)
    rank = np.arange(len(idx)) - np.repeat(start, cnt)
    # how crowded it is around each artist, blended between cubes, so that thinning out never shows a cube's edge
    q = P[idx] * 2 ** z - .5; lo = np.floor(q).astype(np.int64); f = q - lo; crowd = np.zeros(len(idx)); top_ = 2 ** z - 1
    for i in (0, 1):
        for j in (0, 1):
            for k in (0, 1):
                n_ = np.clip(lo + [i, j, k], 0, top_); kk = n_[:, 2] << 40 | n_[:, 1] << 20 | n_[:, 0]; at_ = np.minimum(np.searchsorted(u, kk), len(u) - 1)
                crowd += np.where(u[at_] == kk, cnt[at_], 0) * np.abs(1 - i - f[:, 0]) * np.abs(1 - j - f[:, 1]) * np.abs(1 - k - f[:, 2])
    here = np.repeat(cnt, cnt); keep = (rank + .5) / here < np.where(z > 11, 1, np.minimum(1, PER_TILE * .8 / np.maximum(1, crowd)) + (here < 120)) if z else rank < PER_TILE
    got = np.add.reduceat(keep, start)
    for k, s, m in zip(u.tolist(), start.tolist(), cnt.tolist()):
        nodes[(z, k & 0xFFFFF, k >> 20 & 0xFFFFF, k >> 40)] = dict(ids=idx[s:s + m][keep[s:s + m]], total=m)
    idx = np.sort(idx[~keep]); z += 1
kids = lambda t: [k for k in ((t[0] + 1, 2 * t[1] + i, 2 * t[2] + j, 2 * t[3] + k) for k in (0, 1) for j in (0, 1) for i in (0, 1)) if k in nodes]
# ---- files: tiles that are near each other travel together
# The biggest cubes, which every overview needs, travel together in the first files.
def morton(t): return sum(((t[1 + a] >> b & 1) << (3 * b + a)) for b in range(t[0]) for a in range(3))
def bundle(q, load):
    out, g, s = [], [], 0
    for t in q:
        if g and s + load(t) > PER_FILE: out.append(g); g, s = [], 0
        g.append(t); s += load(t)
    return out + ([g] if g else [])
files = bundle(sorted((t for t in nodes if t[0] < 4), key=lambda t: (t[0], morton(t))), lambda t: len(nodes[t]['ids']))
todo = bundle(sorted((t for t in nodes if t[0] == 4), key=morton), lambda t: nodes[t]['total'])
while todo:
    q = todo.pop(0); f, load = [], 0
    while q and load < PER_FILE: t = q.pop(0); f.append(t); load += len(nodes[t]['ids']); q += kids(t)
    files.append(f)
    groups, g, s = [], [], 0
    for t in sorted(q, key=lambda t: (t[0], t[3] >> 1, t[2] >> 1, t[1] >> 1)):
        if g and s + nodes[t]['total'] > PER_FILE: groups.append(g); g, s = [], 0
        g.append(t); s += nodes[t]['total']
    if g: groups.append(g)
    todo += groups
os.makedirs(OUT, exist_ok=True)
for f in os.listdir(OUT):
    if re.fullmatch(r'[tn]\d+\.js|find\.js', f): os.remove(os.path.join(OUT, f))
# what someone is (1 a person, 2 a group, 0 not known) and which sub-genre of their style, in one character
mark = lambda i: str(kind[fame_o[i]]) if sg[i] < 0 else chr(256 + (code[sg[i]] - 1) * 3 + kind[fame_o[i]])
order, index, seen, place = {}, [], 0, np.zeros(N, int)
for fi, f in enumerate(files):
    raw, said = [], []
    for t in f:
        ids = nodes[t]['ids']; q = np.clip(((P[ids] * 2 ** t[0] - [t[1], t[2], t[3]]) * 2048).astype(np.int64), 0, 2047)
        v = q[:, 0] | q[:, 1] << 11 | q[:, 2] >> 1 << 22 | sub[ids].astype(np.int64) << 32   # 11, 11 and 10 bits, then 8 for the style
        raw.append(np.stack([v >> 8 * k & 255 for k in range(5)], 1).astype(np.uint8).tobytes())
        order[t] = len(index); index.append([*t, len(ids), nodes[t]['total'], fi])
        place[ids] = seen + np.arange(len(ids)); seen += len(ids)
        said += [mark(i) + re.sub(r'\s+', ' ', names[fame_o[i]])[:60] for i in ids]
    open(f'{OUT}/t{fi}.js', 'w').write(f'skyTile({fi},"{base64.b64encode(b"".join(raw)).decode()}")')
    open(f'{OUT}/n{fi}.js', 'w').write(f'skyNames({fi},' + json.dumps('\n'.join(said), ensure_ascii=False).replace('\u2028', ' ').replace('\u2029', ' ') + ')')
assert seen == N
# ---- the best-known artists, for asking by name: name, number in the sky, style, a well-known album
top = np.nonzero(sub[:FIND * 2] < 255)[0][:FIND]; clean = lambda x: re.sub(r'[\t\n\r\u2028\u2029]+', ' ', x)
open(f'{OUT}/find.js', 'w').write('skyFind(' + json.dumps('\n'.join('\t'.join([clean(names[fame_o[i]]), np.base_repr(place[i], 36).lower(), clean(best[fame_o[i]][1])[:60] if fame_o[i] in best else '']) for i in top), ensure_ascii=False) + ')')
inv = {v: k for k, v in mbid.items()}; MADE = time.strftime('%Y-%m-%d %H:%M')
# ---- everyone's permanent ID, 16 bytes each, in the order of their numbers, after when the map was made: saved artists are found by it on the next map
all_ids = np.zeros((N + 1, 16), np.uint8); all_ids[0] = np.frombuffer(MADE.encode(), np.uint8)
all_ids[place + 1] = np.frombuffer(bytes.fromhex(''.join(inv[i].replace('-', '') for i in fame_o.tolist())), np.uint8).reshape(N, 16)
open(os.path.join(OUT, '..', 'ids.bin'), 'wb').write(all_ids.tobytes())
if IDS:
    json.dump([inv[fame_o[i]] for i in top], open(IDS, 'w'))
mine = {}
for q in json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'mine.json'))):
    c = [i for i in range(N) if names[fame_o[i]].lower() == q.lower()][:1]
    if c: mine[q] = [*[round(float(v), 5) for v in P[c[0]]], int(place[c[0]]), int(sub[c[0]])]
log('yours', mine)
where = lambda m: [round(float(v), 4) for v in np.median(P[m], 0)]
from scipy.spatial import cKDTree
def crowd_at(m, middle=True):      # a style is hollow in the middle, so its name sits where most of its better-known artists are, near the middle
    i = np.nonzero(m)[0]; i = i[np.argsort(-fame[i], kind='stable')[:3000]]; q = P[i]; mid = np.median(P[m], 0); d = np.linalg.norm(q - mid, axis=1); r = np.median(d) + 1e-9
    t = cKDTree(q); near_ = t.query_ball_point(q, r * .35, return_length=True); j = np.argmax(near_ * (d < 1.3 * r) * (1 - .3 * np.minimum(1, d / (1.3 * r))) if middle else near_)
    return [round(float(v), 4) for v in np.median(q[t.query_ball_point(q[j], r * .2)], 0)]
gsub = np.append(gs, [-1] * (1 + LN))[sub]
meta = dict(total=N, known=int((sub < S).sum()), source='MusicBrainz, 23 December 2026', made=MADE, mine=mine, genres=[dict(name=g[0], at=where(gsub == gi), count=int((gsub == gi).sum())) for gi, g in enumerate(G)],
  styles=[dict(name=s['name'], g=s['g'], at=None if s['name'].lower() == G[s['g']][0].lower() or not (sub == i).any() else crowd_at(sub == i), count=int((sub == i).sum()), rgb=s['rgb']) for i, s in enumerate(styles)] + [dict(name='No genre yet', g=-1, at=None, count=int((sub == S).sum()), rgb=[150, 156, 166])]
    + [dict(name=l + ('' if l.endswith('languages') else ' music'), g=-1, lang=1, at=crowd_at(sub == S + 1 + k, False) if (sub == S + 1 + k).any() else None, count=int((sub == S + 1 + k).sum()), rgb=[int(x) for x in rgb[S + 1 + k]]) for k, l in enumerate(lang.NAMES)],
  subs=[[o['name'], o['s'], *crowd_at(sg == o['k']), o['n']] for o in subs],
  tiles=index, puffs=puffs, haze=haze)
open(f'{OUT}/index.js', 'w').write('window.SKY_DATA=' + json.dumps(meta, separators=(',', ':')))
sizes = [os.path.getsize(f'{OUT}/t{i}.js') for i in range(len(files))]
print('tiles', len(index), 'levels', z, 'files', len(files), 'MB', sum(sizes) / 1e6, 'names MB', sum(os.path.getsize(f'{OUT}/n{i}.js') for i in range(len(files))) / 1e6, 'find MB', os.path.getsize(f'{OUT}/find.js') / 1e6, 'file kB', min(sizes) // 1000, max(sizes) // 1000, 'index kB', os.path.getsize(f'{OUT}/index.js') // 1000)

# ---- who worked with whom, among the best known: for routes. One line an artist: gap to a later artist, how, what
KINDS = {'member of band': 'm', 'collaboration': 'c', 'instrumental supporting musician': 's', 'supporting musician': 's', 'vocal supporting musician': 's', 'subgroup': 'g', 'founder': 'f', 'conductor position': 'd', 'artistic director': 'd', 'composer-in-residence': 'd', 'is person': 'i'}
no = np.full(N, -1); no[fame_o[top]] = np.arange(len(top)); back = np.empty(N, int); back[fame_o] = np.arange(N); E = {}
is_person = np.array(kind) == 1; b0 = np.array(born)
def link(a, b, how, what='', w=0):
    a, b = sorted((int(no[a]), int(no[b])))
    if a < 0 or a == b: return
    e = E.setdefault((a, b), ['', '', -1, 0])
    if how != 'r': e[0] = e[0] if e[0] and 'micsgfd'.index(e[0]) < 'micsgfd'.index(how) else how
    else:
        e[3] += 1
        if w > e[2]: e[1:3] = what, w
for i, l in enumerate(near):
    if no[i] >= 0:
        for k, t in l:
            if t in KINDS and k in mbid: link(i, mbid[k], KINDS[t])
NOT = re.compile(r"\bvs\b|sampler|bootleg|\bsplit|tribute|history of|mash|greatest|best of|collection|versus|live from|broadcast|\bmeets\b|radio|hits|volume|vol\.|classics|collected|/ ", re.I)
for l in open(f'{SRC}/duos.jsonl', 'rb'):
    who, yr, title, v, typ, glue, sort = orjson.loads(l)
    # splits, samplers and mash-ups put people on one record who never worked together
    if typ not in ('Album', 'EP', 'Single') or set(sort) & {'Compilation', 'DJ-mix', 'Mixtape/Street', 'Audiobook', 'Interview', 'Spokenword', 'Remix'} or NOT.search(title) or any(re.search(r'/|\bvs|versus|\||;|:|^,? ?$', g, re.I) and not re.fullmatch(r', ?', g) for g in glue): continue
    who = [mbid[w] for w in who if w in mbid]
    if len(set(who)) < 2 or len(set(who)) != len(who): continue
    # a record of long-dead composers isn't people working together
    if not yr or any(is_person[i] and (not b0[i] or yr - b0[i] > 85 or yr < b0[i] + 8) for i in who) or sum(is_person[i] and b0[i] > 0 or not is_person[i] for i in who) < len(who): continue
    if any(own0[i] and gs[sub[back[i]]] == 10 and is_person[i] and yr - b0[i] > 70 for i in who if sub[back[i]] < S): continue
    for x in range(len(who)):
        for y in range(x): link(who[x], who[y], 'r', f'{clean(title)[:44]}\x1f{yr}', v * 3 + (typ == 'Album') * 2 + 1)
print('links', len(E), Counter(e[0] or 'r' for e in E.values()))
g = sparse.csr_matrix((np.ones(len(E)), tuple(np.array(list(E)).T)), (len(top), len(top)))
_, lab = sparse.csgraph.connected_components(g, False); big = np.bincount(lab).argmax()
print('reachable', [(k, round(float((lab[:k] == big).mean()), 3)) for k in (100, 1000, 10000, 30000, 100000)])
lines = [[] for _ in top]
for (a, b), e in sorted(E.items()): lines[a].append(np.base_repr(b - a, 36).lower() + '|' + e[0] + '|' + (e[1].replace('|', '/') if not e[0] or e[3] else ''))
open(f'{OUT}/links.js', 'w').write('skyLinks(' + json.dumps('\n'.join('\t'.join(l) for l in lines), ensure_ascii=False).replace('\u2028', ' ').replace('\u2029', ' ') + ')')
# ---- wormholes: people who worked together but sit far apart, each with a style of their own
cand = []
for (a, b), e in E.items():
    i, j = top[a], top[b]
    if e[0] == 'i' or max(a, b) > 40000 or sub[i] >= S or sub[j] >= S or not (own0[fame_o[i]] and own0[fame_o[j]]) or gs[sub[i]] == gs[sub[j]]: continue
    d = float(np.linalg.norm(P[i] - P[j]))
    if d < .2: continue
    cand.append((np.log1p(max(a, b)) * 1.6 + np.log1p(min(a, b)) - 2.2 * d - .25 * min(e[3], 4) - (.5 if e[1] else 0), a, b, e))
cand.sort(key=lambda c: c[0]); print('far pairs', len(cand)); cand = cand[:9000]
import heapq
useg, usea = Counter(), Counter(); heap = [(c[0], k) for k, c in enumerate(cand)]; heapq.heapify(heap); holes = []
cost = lambda c: c[0] + 1.1 * useg[tuple(sorted((int(gs[sub[top[c[1]]]]), int(gs[sub[top[c[2]]]]))))] + 2.5 * (usea[c[1]] + usea[c[2]])
while heap and len(holes) < 2600:
    v, k = heapq.heappop(heap); c = cand[k]; w = cost(c)
    if w > v + 1e-9: heapq.heappush(heap, (w, k)); continue
    holes.append(c); useg[tuple(sorted((int(gs[sub[top[c[1]]]]), int(gs[sub[top[c[2]]]]))))] += 1; usea[c[1]] += 1; usea[c[2]] += 1
nm = lambda a: clean(names[fame_o[top[a]]])
row = lambda a: [nm(a), int(place[top[a]]), int(sub[top[a]]), *[round(float(v), 5) for v in P[top[a]]]]
for c in holes[:40]: print('  ', nm(c[1]), '<>', nm(c[2]), c[3][0], c[3][1].replace('\x1f', ' '))
# ---- which styles join first as you loosen "how alike": average linkage over shared artists and closeness on the map
from scipy.cluster.hierarchy import linkage
from scipy.spatial.distance import squareform
live = [i for i in range(S) if meta['styles'][i]['count']]; pos = np.array([meta['styles'][i]['at'] or meta['genres'][styles[i]['g']]['at'] for i in live])
co = np.asarray((W.T @ W).todense())[np.ix_(live, live)]; q = np.sqrt(np.diag(co)); co = co / (q[:, None] * q)
far = np.linalg.norm(pos[:, None] - pos[None], axis=2)
D2 = .45 * (1 - np.clip(co / np.percentile(co[~np.eye(len(live), dtype=bool)], 99), 0, 1)) * .3 + far; np.fill_diagonal(D2, 0); D2 = (D2 + D2.T) / 2
Z = linkage(squareform(D2, checks=False), 'average'); groups = {i: [i] for i in range(len(live))}; joins = []
for k, (a, b, d, _) in enumerate(Z):
    A, B = groups.pop(int(a)), groups.pop(int(b)); sub2 = D2[np.ix_(A, B)]; x, y = np.unravel_index(sub2.argmin(), sub2.shape)
    joins.append([live[A[x]], live[B[y]], round(float(d), 4)]); groups[len(live) + k] = A + B
print('joins', len(joins), [joins[int(len(joins) * f)][2] for f in (0, .25, .5, .75, .9, .999)])
open(f'{OUT}/holes.js', 'w').write('skyHoles(' + json.dumps(dict(joins=joins, holes=[[*row(c[1]), *row(c[2]), c[3][0], c[3][1].replace('\x1f', '|')] for c in holes]), ensure_ascii=False, separators=(',', ':')).replace('\u2028', ' ').replace('\u2029', ' ') + ')')
print('links MB', os.path.getsize(f'{OUT}/links.js') / 1e6, 'holes kB', os.path.getsize(f'{OUT}/holes.js') // 1000)
