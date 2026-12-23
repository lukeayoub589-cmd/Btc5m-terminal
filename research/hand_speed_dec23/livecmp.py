# real ask for $10 at the moment vs the price my backtests use (first real taker buy >= $1 from then on)
import asyncio,json,collections,numpy as np,time
from net import *
R=[json.loads(l) for l in open('livebooks.jsonl')]; W={}
for r in R: W.setdefault((r[0],r[1]),[]).append(r)
async def main():
    out=collections.defaultdict(list)
    async with session(10) as s:
        for (a,w),v in W.items():
            if time.time()<w+400: continue
            e=await get(s,'https://gamma-api.polymarket.com/events',{'slug':f'{a}-updown-5m-{w}'}); cid=e[0]['markets'][0]['conditionId']; T=[];cur=None
            while True:
                p={'conditionId':cid,'limit':1000}
                if cur: p['cursor']=cur
                d=await get(s,'https://data-api.polymarket.com/v2/trades',p); T+=[(t['timestamp']-w,t['outcome_index'],t['side'],float(t['price']),float(t['price'])*float(t['size'])) for t in d['data']]; cur=d['pagination'].get('next_cursor')
                if not cur or not d['pagination']['has_more']: break
            T.sort(key=lambda x:x[0])
            for r in v:
                if not -90<=r[2]<=-40: continue
                for side in (0,1):
                    f=[t for t in T if t[0]>=np.ceil(r[2]) and t[1]==side and t[2]=='BUY' and t[4]>=1]
                    if f and r[5+side]: out[a].append((w,r[2],r[5+side],f[0][3],f[0][0]-r[2]))
    for a,x in out.items():
        x=np.array(x); d=x[:,2]-x[:,3]; g=[d[x[:,0]==w].mean() for w in np.unique(x[:,0])]; print(a,'windows',len(g),'samples',len(d),'real $10 ask minus test price: mean %.2fc, median %.2fc, by-window s.e. %.2fc'%(100*np.mean(g),100*np.median(d),100*np.std(g)/len(g)**.5),'avg ask %.3f'%x[:,2].mean())
asyncio.run(main())
