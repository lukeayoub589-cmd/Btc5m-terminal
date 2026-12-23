# weekend vs weekday reversal, by half-year, Binance proxy results, walk-forward; base vs weekend-interaction model
from lib import *; import sys
lead=int(sys.argv[1]); B=Fade('BTCUSDT'); a0=B.T0+3*86400; W=np.arange(a0-a0%300+300,ts('2026-02-11'),300); y=B.proxy(W); X=B.feat(W,lead)
dow=((W//86400+4)%7); we=((dow==0)|(dow==6)); XW=np.hstack([X,X*we[:,None]])
fo=['2024-01-01','2024-07-01','2025-01-01','2025-07-01','2026-02-11']; A=np.full((2,len(W)),np.nan)
for a,b in zip(fo,fo[1:]):
    tr=W<ts(a)-3600; te=(W>=ts(a))&(W<ts(b)); A[0,te]=fit(X[tr],y[tr])(X[te]); A[1,te]=fit(XW[tr],y[tr])(XW[te])
for nm,P in zip(('base','weekend model'),A):
    for g,gn in ((we,'weekend'),(~we,'weekday')):
        s=''
        for a,b in list(zip(fo,fo[1:]))+[(fo[0],fo[-1])]:
            k=g&(W>=ts(a))&(W<ts(b))&(abs(P-.5)>=.05); h=(P[k]>.5)==(y[k]>0); s+=f'| {100*h.mean():.1f}% n={k.sum()} '
        print(f'lead {lead} {nm:14s} {gn} edge>=5pts:',s)
