"""python3 -I pack.py raw want.json mapdir : ten artists to a sheet, a row each, and the list of which albums have a cover"""
import sys,json,os,io
from PIL import Image
raw,w,out=sys.argv[1:]; want=json.load(open(w)); os.makedirs(out+'/c',exist_ok=True); have={}; size=odd=0; N=120; rows=[]
for r,v in want.items():
    tiles=[]; idx=''
    for i in range(len(v['albums'])):
        f=f'{raw}/{r}_{i}.jpg'
        if not os.path.exists(f): continue
        try: im=Image.open(f); im.load()
        except Exception: odd+=1; continue
        a,b=im.size
        if min(a,b)<48 or b/a>1.7: odd+=1; continue
        # a booklet folded open: the front is the right-hand page
        n=min(a,b); x=a-n if a/b>1.65 else (a-n)//2; im=im.convert('RGB').crop((x,(b-n)//2,x+n,(b-n)//2+n)).resize((N,N),Image.LANCZOS); tiles.append(im); idx+=str(i)
    if not tiles: continue
    have[r]=[len(rows),idx]; rows.append(tiles)
for g in range(0,len(rows),10):
    s=Image.new('RGB',(N*10,N*10)); [s.paste(t,(k*N,y*N)) for y,ts in enumerate(rows[g:g+10]) for k,t in enumerate(ts)]
    p=f'{out}/c/{g//10}.webp'; s.save(p,quality=72,method=6); size+=os.path.getsize(p)
open(out+'/covers.js','w').write('skyCovers('+json.dumps(have,separators=(',',':'))+')')
print('artists',len(have),'covers',sum(len(v[1]) for v in have.values()),'odd',odd,'MB',round(size/1e6,1))
