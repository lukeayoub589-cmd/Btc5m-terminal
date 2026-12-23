# BTC 1-hour market: does a Binance fair value beat the market price at hand speed? Design Aug 14 - Dec 22 only
from lib import *; import sys,pandas as pd
a,b=ts(sys.argv[1]),ts(sys.argv[2]); D=bars('BTCUSDT','1m',a-3*86400,b); T0=int(D[0,0]); L=np.log(D[:,4]); O=np.log(D[:,1]); r=np.diff(L,prepend=L[0]); c2=np.cumsum(r**2)
SS=np.arange(60,3600,60); rows=[]
for M,t,o,s,p,z in days('btc1h',a,b):
    w=int(M[0]); i0=(w-T0)//60; o0=O[i0]; up=np.where(o==0,p,1-p); ask=(o==0)==(s==0); ok=p*z>=1; ia,ib=np.where(ask&ok)[0],np.where(~ask&ok)[0]; bu,bd=[np.where((o==q)&(s==0)&ok)[0] for q in (0,1)]
    for g in SS:
        i=i0+g//60-1          # last closed bar
        v1=np.sqrt((c2[i]-c2[i-60])/60); v2=np.sqrt((c2[i]-c2[i-1440])/1440); sg=max(np.sqrt(.5*v1**2+.5*v2**2),1e-6); T=60-g/60
        j=np.searchsorted(t[ia],g)-1; k=np.searchsorted(t[ib],g)-1
        if j<0 or k<0: continue
        rr=[w,g,M[1],(L[i]-o0)/(sg*T**.5),(L[i]-L[i-5])/(sg*5**.5),(L[i]-L[i-15])/(sg*15**.5),(L[i]-L[i-60])/(sg*60**.5),up[ia[j]],up[ib[k]],g-t[ia[j]],g-t[ib[k]]]
        for q in (bu,bd):
            u=np.searchsorted(t[q],g+12); rr+=[p[q[u]],t[q[u]]-g] if u<len(q) else [np.nan,np.nan]
        rows.append(rr)
d=pd.DataFrame(rows,columns='w s up z m5 m15 m60 ask bid aa ab pu tu pd td'.split()); d.to_pickle(f'h1_{sys.argv[1]}.pkl'); print('hours',d.w.nunique(),'rows',len(d),'median quote age s',d.aa.median(),d.ab.median(),'median wait for a buy',d.tu.median(),'spread seen',(d.ask-d.bid).median().round(3))
