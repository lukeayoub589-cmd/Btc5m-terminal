# is the reversal stronger in quiet markets generally (not just weekends)? Binance only, walk-forward to Feb 11 2026
from lib import *; import sys
lead=int(sys.argv[1]); B=Fade('BTCUSDT'); a0=B.T0+32*86400; W=np.arange(a0-a0%300+300,ts('2026-02-11'),300); y=B.proxy(W); X=B.feat(W,lead)
i=((W-B.T0)//60-lead-1).astype(int); cv,c2=B.cv,B.c2; va=lambda h:(cv[i]-cv[i-h])/h; sg=lambda h:np.sqrt((c2[i]-c2[i-h])/h)
q60=np.log(va(60)/va(43200)); q1d=np.log(va(1440)/va(43200)); s60=np.log(np.maximum(sg(60),1e-7)/sg(43200)); s1d=np.log(sg(1440)/sg(43200))
dow=((W//86400+4)%7); we=((dow==0)|(dow==6))*1.; Z=X[:,:7]; I=lambda *f:np.hstack([X]+[Z*g[:,None] for g in f])
S={'base':X,'weekend':I(we),'vol 60m':I(q60),'vol 1d':I(q1d),'sig 1d':I(s1d),'sig 60m':I(s60),'weekend+vol60':I(we,q60),'vol60+vol1d':I(q60,q1d),'weekend+vol60+vol1d':I(we,q60,q1d)}
fo=['2024-01-01','2024-07-01','2025-01-01','2025-07-01','2026-02-11']; Ps={}
for nm,XX in S.items():
    P=np.full(len(W),np.nan)
    for a,b in zip(fo,fo[1:]): tr=W<ts(a)-3600; te=(W>=ts(a))&(W<ts(b)); P[te]=fit(XX[tr],y[tr])(XX[te])
    k=~np.isnan(P); p,yt=P[k],y[k]; ll=np.log(2)+np.mean(yt*np.log(p)+(1-yt)*np.log(1-p)); o=np.argsort(-abs(p-.5)); h=(p>.5)==(yt>0); f=lambda q:100*h[o[:int(len(o)*q)]].mean(); Ps[nm]=P
    print(f'lead {lead} {nm:20s} gain {1e5*ll:5.1f} top1% {f(.01):.1f} 3% {f(.03):.1f} 5% {f(.05):.1f} 10% {f(.1):.1f}',flush=True)
P=Ps['base']; k=~np.isnan(P)&(abs(P-.5)>=.05); h=((P>.5)==(y>0))
print('base calls hit by quietness: 60m volume vs 30d, weekday/weekend')
for lo,hi in ((-9,-1),(-1,-.5),(-.5,0),(0,.5),(.5,9)):
    g=k&(q60>=lo)&(q60<hi); print(f'  ln(vol60/30d) {lo}..{hi}: weekday {100*h[g&(we==0)].mean():.1f}% n={(g&(we==0)).sum()} weekend {100*h[g&(we>0)].mean():.1f}% n={(g&(we>0)).sum()}')
