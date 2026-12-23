# price of the fade side over time before the open, for strong signals (design data only, Aug 14 2026 on)
from lib import *; import pandas as pd
F=Fade('BTCUSDT'); a,b=ts('2026-08-14'),ts('2026-12-23'); Ws=np.arange(a,b,300); u,lead,p1,p2=signal(F,Ws,ts('2025-01-04'),ts('2026-02-11')); ix={int(w):i for i,w in enumerate(Ws)}
T=[-240,-180,-150,-120,-110,-100,-90,-80,-70,-60,-50,-40,-30,-20,-10,0]
rows=[]
for M,t,o,s,p,z in days('btc',a,b):
    i=ix[int(M[0])]
    if max(abs(p1[i]-.5),abs(p2[i]-.5))<.03: continue
    r=[M[0],M[1],p1[i],p2[i]]
    for side in (0,1):
        k=np.where((o==side)&(s==0)&(p*z>=1))[0]
        for g in T:
            q=np.searchsorted(t[k],g); r.append(p[k[q]] if q<len(k) and t[k[q]]<g+30 else np.nan)
    rows.append(r)
d=np.array(rows); n=len(T)
print('           n   won | avg buy price of our side at',T)
for nm,P in (('p1',d[:,2]),('p2',d[:,3])):
    for lo,hi in ((.03,.04),(.04,.05),(.05,.07),(.07,.5)):
        k=(abs(P-.5)>=lo)&(abs(P-.5)<hi); up=P[k]>.5; win=(d[k,1]>0)==up; px=np.where(up[:,None],d[k,4:4+n],d[k,4+n:]); m=np.nanmean(px,0)
        print(nm,lo,hi,k.sum(),'%.1f'%(100*win.mean()),'|',' '.join('%.1f'%(100*x) for x in m)); 
        roi=[np.nanmean(np.where(np.isnan(px[:,j]),np.nan,win/(px[:,j]+fee(px[:,j]))-1)) for j in range(n)]; print('                    ROI',' '.join('%+.1f'%(100*x) for x in roi))
