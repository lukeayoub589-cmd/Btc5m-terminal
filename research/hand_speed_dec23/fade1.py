# fade rule: taker at +12 s vs resting limit at the best bid. args: asset symbol fitstart fitend teststart testend feerate
import sys; from lib import *
A,S,fa,fb,ta,tb,fr=sys.argv[1],sys.argv[2],*map(ts,sys.argv[3:7]),float(sys.argv[7])
F=Fade(S); P={}
rows=[]
Ws=np.arange(ta,tb,300); u,lead,p1,p2=signal(F,Ws,fa,fb); sig={int(w):(x,l) for w,x,l in zip(Ws,u,lead) if x==x}
nwin=0; prox=[]
for M,t,o,s,p,z in days(A,ta,tb):
    nwin+=1; w=int(M[0])
    if w not in sig: continue
    x,l=sig[w]; side=0 if x>.5 else 1; win=float((M[1]>0)==(side==0)); t0=-60*l
    ask=(o==side)==(s==0)      # print at our ask: BUY ours, or SELL other
    px=np.where(o==side,p,1-p) # price of our side
    r=dict(w=w,l=l,win=win,x=max(x,1-x))
    for lag in (1,12,20):
        k=np.where((t>=t0+lag)&(o==side)&(s==0)&(p*z>=1))[0]; r[f'b{lag}']=p[k[0]] if len(k) else np.nan; r[f'd{lag}']=t[k[0]]-t0 if len(k) else np.nan
    pre=t<=t0+12; kb=np.where(pre&~ask)[0]; ka=np.where(pre&ask)[0]
    bid=np.floor(np.median(px[kb[-3:]])*100+.5)/100 if len(kb) else np.nan; a_=np.median(px[ka[-3:]]) if len(ka) else np.nan
    r['bid']=bid; r['ask']=a_
    for off in (0,1,2):
        b=round(bid-off/100,2); post=(t>t0+12)&(t<=0)&~ask; r[f'thr{off}']=bool((post&(px<b-.004)).any()); r[f'vol{off}']=z[post&(px<=b+.004)].sum(); r[f'lim{off}']=b
        post2=(t>t0+12)&(t<=60)&~ask; r[f'thrL{off}']=bool((post2&(px<b-.004)).any())
    rows.append(r)
import pandas as pd; d=pd.DataFrame(rows); d.to_pickle(f'fade_{A}_{sys.argv[5]}.pkl')
print(A,'windows',nwin,'days %.0f'%(nwin/288),'calls',len(d),'won %.1f%%'%(100*d.win.mean()),'avg bid %.3f ask %.3f'%(d.bid.mean(),d.ask.mean()))
for lag in (1,12,20):
    b=d[f'b{lag}']; k=b.notna(); c=b+fee(b,fr); print(f' taker +{lag}s avg {b.mean():.3f} median wait {d[f"d{lag}"].median():.0f}s',rep((d.win/c-1)[k]))
for off in (0,1,2):
    b=d[f'lim{off}']; ok=b.notna()
    for nm,k in (('through by open',d[f'thr{off}']),('vol>=500',d[f'vol{off}']>=500),('vol>=1500',d[f'vol{off}']>=1500),('any touch',d[f'vol{off}']>0),('through by open+60s',d[f'thrL{off}'])):
        k=k&ok; print(f' limit bid-{off}c {nm:20s} filled {k.sum()}/{ok.sum()} at {b[k].mean():.3f} won {100*d.win[k].mean():.1f}% | unfilled won {100*d.win[ok&~k].mean():.1f}% |',rep((d.win/b-1)[k]))
