"""usage: dl_pm.py ASSET START END PART NPARTS CONC  -> pm/ASSET/DAY.npz (taker trades of every 5m window, raw)"""
import sys,asyncio,time,json,os,numpy as np,datetime as dt
from net import *
A,S,E,PART,NP,CONC=sys.argv[1],sys.argv[2],sys.argv[3],int(sys.argv[4]),int(sys.argv[5]),int(sys.argv[6])
ts=lambda s:int(dt.datetime.strptime(s,'%Y-%m-%d').replace(tzinfo=dt.timezone.utc).timestamp())
os.makedirs(f'pm/{A}',exist_ok=True)
async def day(s,d,sem):
    f=f'pm/{A}/{d}.npz'
    if os.path.exists(f): return
    ev={}
    for i in range(0,288,48):
        q=[('slug',f'{A}-updown-5m-{d+300*j}') for j in range(i,i+48)]+[('limit','100')]
        r=await get(s,'https://gamma-api.polymarket.com/events',q)
        for e in (r if isinstance(r,list) else []): ev[int(e['slug'].rsplit('-',1)[1])]=e
    good=[]
    for w in sorted(ev):
        m=ev[w]['markets'][0]
        try: op=[float(x) for x in json.loads(m['outcomePrices'])]
        except Exception: continue
        if sorted(op)==[0.,1.]: good.append((w,m,op,ev[w].get('eventMetadata') or {}))
    async def grp(g):
        cid={m['conditionId']:w for w,m,_,_ in g}; T={w:[] for w,_,_,_ in g}; cur=None
        async with sem:
            while True:
                p={'conditionId':','.join(cid),'limit':1000}
                if cur: p['cursor']=cur
                r=await get(s,'https://data-api.polymarket.com/v2/trades',p)
                if not r or 'data' not in r: raise RuntimeError(str(r)[:200])
                for t in r['data']: w=cid[t['condition_id']]; T[w].append((t['timestamp']-w,t['outcome_index'],t['side']!='BUY',float(t['price']),float(t['size'])))
                cur=r['pagination'].get('next_cursor')
                if not cur or not r['pagination']['has_more']: break
        return [((w,int(op[0]==1.),meta.get('priceToBeat') or np.nan,meta.get('finalPrice') or np.nan,(m.get('feeSchedule') or {}).get('rate',np.nan),float(m.get('volume') or 0)),T[w][::-1]) for w,m,op,meta in g]
    R=[x for g in await asyncio.gather(*[grp(good[i:i+8]) for i in range(0,len(good),8)]) for x in g]
    M=np.array([x[0] for x in R],float).reshape(-1,6); n=np.array([len(x[1]) for x in R],int)
    X=np.array([t for x in R for t in x[1]],float).reshape(-1,5)
    np.savez_compressed(f+'.tmp.npz',M=M,n=n,t=X[:,0].astype('i4'),o=X[:,1].astype('i1'),s=X[:,2].astype('i1'),p=X[:,3].astype('f4'),z=X[:,4].astype('f4')); os.rename(f+'.tmp.npz',f)
    print(A,dt.datetime.utcfromtimestamp(d).date(),'events',len(ev),'ok',len(R),'trades',len(X),'req',stat,flush=True)
async def main():
    sem=asyncio.Semaphore(CONC)
    async with session(CONC+8) as s:
        days=list(range(ts(S),ts(E),86400))[::-1][PART::NP]
        for i in range(0,len(days),2): await asyncio.gather(*[day(s,d,sem) for d in days[i:i+2]])
asyncio.run(main())
