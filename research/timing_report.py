import json, sys, statistics as S
R=[]
for f in sys.argv[1:]: R+=json.load(open(f))
R=[r for r in R if r['win'] is not None]
fee=lambda p: 0.05*p*(1-p)
B=[('before open (-20..0s)',-20,0),('0-15s',0,15),('15-30s',15,30),('30-45s',30,45)]
EDGE={'A+':.07,'A':.05,'B':.03}
def maxp(pw,r=.05,me=.01):
    T=pw-me; a=r; b=-(1+r); c=T; d=b*b-4*a*c
    return (-b-d**.5)/(2*a)
def pct(xs,q): xs=sorted(xs); return xs[min(len(xs)-1,int(q*len(xs)))]
print(f"calls with a result: {len(R)}  ({sum(r['win'] for r in R)/len(R)*100:.1f}% won)")
for variant,q in (('median fill',.5),('conservative (80th pct fill)',.8)):
    print(f"\n== price = {variant} of real taker-side BUY trades of our side in the bucket; + taker fee 0.05*p(1-p); no extra delay")
    for name,a,b in B:
        L=[];Lg=[]
        for r in R:
            ps=[p for t,p,s in r['buys'] if a<=t<b]
            if not ps: continue
            p=pct(ps,q); c=p+fee(p)
            L.append((r['win'],c,r['grade']))
            pw=min(.7,.5+1.8*EDGE[r['grade']])  # grade floor edge -> conservative pWin
            if p<=maxp(pw): Lg.append((r['win'],c,r['grade']))
        def line(X):
            if not X: return 'n=0'
            n=len(X); w=sum(x[0] for x in X); pnl=sum((1/x[1]-1) if x[0] else -1 for x in X)
            # bootstrap-free rough CI on ROI: sd of per-call returns
            rets=[(1/x[1]-1) if x[0] else -1 for x in X]; se=S.pstdev(rets)/n**.5
            return f"n={n:4d} hit {100*w/n:5.1f}%  avg cost {100*sum(x[1] for x in X)/n:5.1f}c  ROI {100*pnl/n:+6.1f}% (±{196*se:.1f})"
        print(f"  {name:22s} all calls: {line(L)}")
        print(f"  {'':22s} only if <= max price: {line(Lg)}")
