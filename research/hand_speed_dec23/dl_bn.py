"""usage: dl_bn.py SYMBOL INTERVAL START END CONC -> bn/SYMBOL_INTERVAL/DAYorMONTHchunk.npy  cols: t(s),o,h,l,c,vol,takerbuy"""
import sys,asyncio,os,numpy as np,datetime as dt
from net import *
Y,I,S,E,CONC=sys.argv[1],sys.argv[2],sys.argv[3],sys.argv[4],int(sys.argv[5])
ts=lambda s:int(dt.datetime.strptime(s,'%Y-%m-%d').replace(tzinfo=dt.timezone.utc).timestamp())
D=f'bn/{Y}_{I}'; os.makedirs(D,exist_ok=True); step={'1s':1,'1m':60}[I]; CH={'1s':86400,'1m':86400*20}[I]
async def chunk(s,a,b,sem):
    f=f'{D}/{a}.npy'
    if os.path.exists(f): return
    async def one(t):
        async with sem:
            r=await get(s,'https://data-api.binance.vision/api/v3/klines',{'symbol':Y,'interval':I,'limit':1000,'startTime':t*1000,'endTime':min(b,t+1000*step)*1000-1})
        assert isinstance(r,list),(t,r); return [(x[0]/1000,float(x[1]),float(x[2]),float(x[3]),float(x[4]),float(x[5]),float(x[9])) for x in r]
    R=await asyncio.gather(*[one(t) for t in range(a,b,1000*step)])
    np.save(f,np.array([x for r in R for x in r])); print(Y,I,dt.datetime.utcfromtimestamp(a).date(),sum(map(len,R)),stat,flush=True)
async def main():
    sem=asyncio.Semaphore(CONC); a,b=ts(S),ts(E)
    async with session(CONC+4) as s:
        for t in range(a,b,CH): await chunk(s,t,min(b,t+CH),sem)
asyncio.run(main())
