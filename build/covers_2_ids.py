"""tar -xO | python3 -I ids.py want.json out.json : release-group ids for the wanted artists' albums"""
import sys,json,re
try: import orjson; loads=orjson.loads
except ImportError: loads=json.loads
want=json.load(open(sys.argv[1])); by={v['mbid']:k for k,v in want.items()}
clean=lambda x: re.sub(r'[\s\u2028\u2029]+',' ',x).strip()
pat=re.compile(rb'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'); keys={m.encode() for m in by}
found={}; n=0
for l in sys.stdin.buffer:
    if not l.startswith(b'{'): continue
    n+=1
    if keys.isdisjoint(pat.findall(l)): continue
    o=loads(l); y=(o.get('first-release-date') or '')[:4]; y=int(y) if y.isdigit() else 0; t=clean(o.get('title') or '')[:90]
    for c in o.get('artist-credit') or []:
        r=by.get((c.get('artist') or {}).get('id'))
        if r is None: continue
        for i,(k,yy,tt) in enumerate(want[r]['albums']):
            if tt.lower()==t.lower() and yy==y: found.setdefault(r,{}).setdefault(str(i),[]).append([o['id'],len(o.get('releases') or []),o.get('primary-type'),o.get('secondary-types') or []])
json.dump(found,open(sys.argv[2],'w')); print('read',n,'matched',sum(len(v) for v in found.values()),'of',sum(len(v['albums']) for v in want.values()))
