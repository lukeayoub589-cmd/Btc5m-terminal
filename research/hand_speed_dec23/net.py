import aiohttp,asyncio,ssl,os,json,time,random
CA=os.path.expanduser('~/.ccr/ca-bundle.crt')
stat={'n':0,'429':0,'err':0}
def session(n):
    ctx=ssl.create_default_context(cafile=CA)
    return aiohttp.ClientSession(trust_env=True,connector=aiohttp.TCPConnector(limit=n,ssl=ctx),timeout=aiohttp.ClientTimeout(total=45))
async def get(s,u,params=None,tries=8):
    for i in range(tries):
        try:
            async with s.get(u,params=params) as r:
                stat['n']+=1
                if r.status==200: return await r.json(content_type=None)
                if r.status in(429,503): stat['429']+=1; await asyncio.sleep(float(r.headers.get('Retry-After',1))*(1+random.random())); continue
                if r.status in(400,404): return {'error':await r.text()}
        except Exception as e: stat['err']+=1
        await asyncio.sleep(.5*(i+1)*(1+random.random()))
    return None
