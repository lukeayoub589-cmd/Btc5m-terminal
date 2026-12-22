# Pages through data-api.polymarket.com /v2/trades for one market (conditionId). Used by timing.py.
import json, subprocess, sys
def get(u): return json.loads(subprocess.run(['curl','-s','-m','30',u],capture_output=True,text=True).stdout or 'null')
def window_trades(cid, W, stop_before):
    out=[]; cur=None
    for _ in range(40):
        u=f'https://data-api.polymarket.com/v2/trades?conditionId={cid}&limit=1000'+(f'&cursor={cur}' if cur else '')
        d=get(u)
        if not d or 'data' not in d: return out, d
        out+=d['data']
        if not d['data'] or min(x['timestamp'] for x in d['data'])<stop_before or not d['pagination'].get('has_more'): break
        cur=d['pagination']['next_cursor']
    return out, None
if __name__=='__main__':
    cid=sys.argv[1]; W=int(sys.argv[2])
    T,err=window_trades(cid,W,W-120)
    print(len(T), err, min(x['timestamp'] for x in T)-W, max(x['timestamp'] for x in T)-W)
    import collections
    b=collections.Counter((x['timestamp']-W)//15*15 for x in T if x['side']=='BUY')
    print(sorted(b.items())[:12])
