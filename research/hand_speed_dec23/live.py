# samples real order books before the open (public data), to check that prices from past trades are honest. -95 s .. -5 s, every ~3 s
import asyncio,time,json
from net import *
AS=('btc','eth','sol','xrp'); OUT=open('livebooks.jsonl','a')
def cost(levels,usd):   # average price to spend usd, levels sorted best first
    spent=sh=0
    for p,z in levels:
        t=min(z,(usd-spent)/p); spent+=t*p; sh+=t
        if spent>=usd-1e-6: return round(spent/sh,5)
    return None
async def one(s,a,w):
    e=await get(s,'https://gamma-api.polymarket.com/events',{'slug':f'{a}-updown-5m-{w}','_':int(time.time())})
    if not e: return
    m=e[0]['markets'][0]; tok=json.loads(m['clobTokenIds'])[0]
    while time.time()<w-95: await asyncio.sleep(1)
    while (n:=time.time())<w-5:
        b=await get(s,'https://clob.polymarket.com/book',{'token_id':tok},2); t=time.time()
        if b and 'bids' in b:
            B=sorted(((float(x['price']),float(x['size'])) for x in b['bids']),reverse=True); A=sorted((float(x['price']),float(x['size'])) for x in b['asks']); D=[(round(1-p,4),z) for p,z in B]
            OUT.write(json.dumps([a,w,round(t-w,2),B[:1],A[:1],cost(A,10),cost(D,10),cost(A,25),cost(D,25),cost(A,100),cost(D,100)])+'\n'); OUT.flush()
        await asyncio.sleep(max(0,3-(time.time()-n)))
async def main():
    async with session(12) as s:
        while True:
            w=(int(time.time())+100)//300*300+300
            await asyncio.sleep(max(0,w-110-time.time())); await asyncio.gather(*[one(s,a,w) for a in AS]); await asyncio.sleep(6)
asyncio.run(main())
