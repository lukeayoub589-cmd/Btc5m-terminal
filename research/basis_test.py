# Basis test (Dec 22): rolling 20-window median Binance-Chainlink gap vs the gap at each window's own open.
# Needs data/ho.json (1m Binance klines) and data/all_out.json (official outcomes).
import json, statistics as S
k=json.load(open('data/ho.json')); oc=json.load(open('data/all_out.json'))
m1={x['t']//1000:x for x in k} if isinstance(k[0],dict) else {x[0]//1000:x for x in k}
def o(t): c=m1.get(t); return None if c is None else (c['o'] if isinstance(c,dict) else float(c[1]))
start=1795132800  # Nov 20
Ws=sorted(int(w) for w in oc if int(w)>=start-30000 and oc[w].get('ptb'))
hist=[]  # (W, basis_at_open)
res={'median20':{}, 'at_open':{}, 'none(binance only)':{}}
ferr={'median20':[], 'at_open':[]}
for W in Ws:
    ptb=oc[str(W)]['ptb']; bo=o(W)
    if bo is None: continue
    b_open=bo-ptb
    prev=[b for (w,b) in hist if w<=W-600][-20:]
    hist.append((W,b_open))
    if W<start or len(prev)<20 or oc[str(W)].get('win') is None: continue
    med=S.median(prev); win=oc[str(W)]['win']
    for t in (60,120,180,240,300):
        px=o(W+t)
        if px is None: continue
        for name,b in (('median20',med),('at_open',b_open)):
            pred=1 if px-b>=ptb else -1
            res[name].setdefault(t,[]).append(pred==win)
        res['none(binance only)'].setdefault(t,[]).append((1 if px>=bo else -1)==win)
    fin=oc[str(W)].get('fin'); pc=o(W+300)
    if fin and pc:
        ferr['median20'].append(abs(pc-med-fin)); ferr['at_open'].append(abs(pc-b_open-fin))
n=len(ferr['median20'])
print(f"windows Nov 20-Dec 20 with official result: {n}")
print("Accuracy predicting the official result from the Binance price t seconds into the window:")
print("  t(s)   " + "  ".join(f"{k:>20s}" for k in res))
for t in (60,120,180,240,300):
    print(f"  {t:4d}  "+"  ".join(f"{100*sum(res[k][t])/len(res[k][t]):19.2f}%" for k in res))
print("Error estimating Polymarket's final price (Binance close - basis):")
for k2,v in ferr.items(): print(f"  {k2:10s} median ${S.median(v):.1f}  mean ${S.mean(v):.1f}  90th ${sorted(v)[int(.9*len(v))]:.1f}")
# disagreements
