"""python3 -I get.py want.json ids.json outdir [limit] : finds each album's front cover and saves its small picture"""
import sys,json,os,time,urllib.request,urllib.error,re,threading
from concurrent.futures import ThreadPoolExecutor
want=json.load(open(sys.argv[1])); ids=json.load(open(sys.argv[2])); out=sys.argv[3]; lim=int(sys.argv[4]) if len(sys.argv)>4 else 10**9
class No(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*a,**k): return None
op=urllib.request.build_opener(No); hdr={'User-Agent':'album-cover-mockup/1.0'}
def ask(u):
    for t in range(6):
        try:
            with op.open(urllib.request.Request(u,headers=hdr),timeout=40) as r: return r.status,r.read(),''
        except urllib.error.HTTPError as e:
            if e.code in(301,302,303,307,308): return e.code,b'',e.headers.get('Location') or ''
            if e.code in(404,400): return e.code,b'',''
        except Exception: pass
        time.sleep(2*2**t)
    return 0,b'',''
kinds={'A':'Album','E':'EP','S':'Single'}
def one(j):
    r,i=j; f=f'{out}/{r}_{i}'
    if os.path.exists(f+'.jpg') or os.path.exists(f+'.no'): return 'had'
    c=sorted(ids[r][i],key=lambda x:(x[2]!=kinds.get(want[r]['albums'][int(i)][0],x[2]),-x[1]))
    for g in c[:2]:
        code,_,loc=ask(f'https://coverartarchive.org/release-group/{g[0]}/front-250')
        if code==0: return 'fail'
        m=re.search(r'/(mbid-[0-9a-f-]{36})/',loc)
        if not m: continue
        code,b,loc=ask('https://archive.org/services/img/'+m[1])
        if code==0: return 'fail'
        if code==200 and b[:2]==b'\xff\xd8': open(f+'.jpg','wb').write(b); return 'ok'
    open(f+'.no','w').close(); return 'none'
jobs=[(r,i) for r in sorted(ids,key=int) for i in ids[r]][:lim]; n={}; t0=time.time()
with ThreadPoolExecutor(8) as ex:
    for k,s in enumerate(ex.map(one,jobs),1):
        n[s]=n.get(s,0)+1
        if k%200==0: print(k,len(jobs),n,round(time.time()-t0),flush=True)
print('DONE',len(jobs),n,round(time.time()-t0))
