import sys,asyncio,json,os,numpy as np,datetime as dt
from zoneinfo import ZoneInfo
from net import *
A={'btc':'bitcoin','eth':'ethereum'}[sys.argv[1]]; S,E=sys.argv[2:4]; X=sys.argv[1]
ts=lambda s:int(dt.datetime.strptime(s,'%Y-%m-%d').replace(tzinfo=dt.timezone.utc).timestamp())
os.makedirs(f'pm/{X}1h',exist_ok=True); NY=ZoneInfo('America/New_York')
def slugs(w):
    l=dt.datetime.fromtimestamp(w,NY); h=l.strftime('%I').lstrip('0')+l.strftime('%p').lower(); b=f"{A}-up-or-down-{l.strftime('%B').lower()}-{l.day}"
    return [f'{X}-updown-1h-{w}',f'{b}-{l.year}-{h}-et',f'{b}-{h}-et']
async def day(s,d,sem):
    f=f'pm/{X}1h/{d}.npz'
    if os.path.exists(f): return
    q=[('slug',x) for h in range(24) for x in slugs(d+3600*h)]+[('limit','100')]; r=await get(s,'https://gamma-api.polymarket.com/events',q); ev={}
    for e in r or []:
        m=e['markets'][0]
        try: w=int(dt.datetime.fromisoformat((m.get('eventStartTime') or '').replace('Z','+00:00')).timestamp())
        except Exception: continue
        if d<=w<d+86400: ev[w]=(e,m)
    async def one(w):
        e,m=ev[w]; meta=e.get('eventMetadata') or {}
        try: op=[float(x) for x in json.loads(m['outcomePrices'])]
        except Exception: return
        if sorted(op)!=[0.,1.]: return
        T=[];cur=None
        async with sem:
            while True:
                p={'conditionId':m['conditionId'],'limit':1000}
                if cur: p['cursor']=cur
                r=await get(s,'https://data-api.polymarket.com/v2/trades',p)
                if not r or 'data' not in r: return
                T+=[(t['timestamp']-w,t['outcome_index'],t['side']!='BUY',float(t['price']),float(t['size'])) for t in r['data']]; cur=r['pagination'].get('next_cursor')
                if not cur or not r['pagination']['has_more']: break
        return (w,int(op[0]==1.),meta.get('priceToBeat') or np.nan,meta.get('finalPrice') or np.nan,(m.get('feeSchedule') or {}).get('rate',np.nan),float(m.get('volume') or 0)),T[::-1]
    R=[x for x in await asyncio.gather(*[one(w) for w in sorted(ev)]) if x]; M=np.array([x[0] for x in R],float).reshape(-1,6); n=np.array([len(x[1]) for x in R],int); Y=np.array([t for x in R for t in x[1]],float).reshape(-1,5)
    np.savez_compressed(f+'.tmp.npz',M=M,n=n,t=Y[:,0].astype('i4'),o=Y[:,1].astype('i1'),s=Y[:,2].astype('i1'),p=Y[:,3].astype('f4'),z=Y[:,4].astype('f4')); os.rename(f+'.tmp.npz',f); print(X,'1h',dt.datetime.utcfromtimestamp(d).date(),len(ev),len(R),len(Y),stat,flush=True)
async def main():
    sem=asyncio.Semaphore(24)
    async with session(30) as s:
        D=list(range(ts(S),ts(E),86400))[::-1]
        for i in range(0,len(D),3): await asyncio.gather(*[day(s,d,sem) for d in D[i:i+3]])
asyncio.run(main())
