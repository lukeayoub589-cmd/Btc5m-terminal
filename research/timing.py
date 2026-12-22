# Entry-timing test (Dec 22): prices each held-out call at real Polymarket trade prices before the open and 0-15/15-30/30-45 s after.
# Usage: python research/timing.py <unix from> <unix to> > timing.json ; python research/timing_report.py timing.json
# Needs data/ho_rows2.json (node research/oos_dump.js) and data/all_out.json (research/fetch_outcomes.py).
import json, subprocess, sys, statistics as S
from concurrent.futures import ThreadPoolExecutor
import trades
rows=json.load(open('data/ho_rows2.json')); oc=json.load(open('data/all_out.json'))
lo=int(sys.argv[1]); hi=int(sys.argv[2])
act=[r for r in rows if r['act'] and lo<=r['t']//1000<hi]
print('calls',len(act),file=sys.stderr)
get=lambda u: json.loads(subprocess.run(['curl','-s','-m','30',u],capture_output=True,text=True).stdout or 'null')
meta={}
for i in range(0,len(act),40):
    q=''.join(f"&slug=btc-updown-5m-{r['t']//1000}" for r in act[i:i+40])
    for ev in get(f'https://gamma-api.polymarket.com/events?limit=50{q}') or []:
        m=ev['markets'][0]; md=ev.get('eventMetadata') or {}
        meta[int(ev['slug'].rsplit('-',1)[1])]={'cid':m['conditionId'],'ptb':md.get('priceToBeat'),'fin':md.get('finalPrice'),'res':m.get('outcomePrices')}
def job(r):
    W=r['t']//1000; m=meta.get(W)
    if not m: return None
    T,err=trades.window_trades(m['cid'],W,W-30)
    side='Up' if r['dir']>0 else 'Down'
    buys=[(x['timestamp']-W,x['price'],x['size']) for x in T if x['side']=='BUY' and x['outcome']==side and -30<=x['timestamp']-W<45]
    o=oc.get(str(W)); win=None
    if o and o.get('win') is not None: win=(o['win']==r['dir'])
    elif m['res']:
        p=json.loads(m['res']); 
        if p in (['1','0'],['0','1']): win=((p[0]=='1')==(r['dir']>0))
    return {'t':W,'dir':r['dir'],'grade':r['grade'],'pUp':r['pUp'],'win':win,'buys':buys,'err':err}
with ThreadPoolExecutor(8) as ex: res=[x for x in ex.map(job,act) if x]
json.dump(res,open(sys.argv[3],'w'))
print('done',len(res),sum(1 for x in res if x['win'] is not None),file=sys.stderr)
