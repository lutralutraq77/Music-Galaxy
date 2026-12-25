import json,re,sys
A='/home/user/artifact/map/'
ids=json.load(open('/home/user/sky-build2/ids4.json'))
book=json.loads(open(A+'find.js').read()[len('skyFind('):-1]).split('\n')
names=[l.split('\t')[0] for l in book]
idx=open('/home/user/artifact/map/index.js').read()
d=open('/home/user/artifact/data.js').read()
print(len(ids),len(names),names[:12],file=sys.stderr)
mine=re.findall(r"name: ['\"]([^'\"]+)['\"]",d); print(mine[:20],file=sys.stderr)
low={n.lower():i for i,n in reversed(list(enumerate(names)))}
ranks=list(range(500))+[low[m.lower()] for m in mine if m.lower() in low and low[m.lower()]>=500]
print(len(ranks),ranks[500:],[m for m in mine if m.lower() not in low],file=sys.stderr)
out={}
for r in sorted(set(ranks)):
    s=json.loads(re.match(r'skyAlbums\(\d+,(.*)\)\s*;?$',open(f'{A}a{r//1000}.js').read(),re.S).group(1)).split('\n')[r%1000]
    out[r]={'mbid':ids[r],'name':names[r],'albums':[[t[0],int(t[1:5]),t[5:]] for t in s.split('\t') if t]}
json.dump(out,open('want.json','w'))
print(sum(len(v['albums']) for v in out.values()),'albums',{k:v for k,v in list(out.items())[:1]},file=sys.stderr)
