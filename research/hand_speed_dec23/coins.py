from lib import *; import sys
Y=sys.argv[1]; B=Fade(Y); a0=B.T0+3*86400; fo=['2024-01-01','2024-07-01','2025-01-01','2025-07-01','2026-02-11']
W=np.arange(a0-a0%300+300,ts('2026-02-11'),300); y=B.proxy(W); dow=((W//86400+4)%7); we=((dow==0)|(dow==6))
for lead in (1,2):
    X=B.feat(W,lead); P=np.full(len(W),np.nan)
    for a,b in zip(fo,fo[1:]): tr=W<ts(a)-3600; te=(W>=ts(a))&(W<ts(b)); P[te]=fit(X[tr],y[tr])(X[te])
    for g,gn in ((we,'weekend'),(~we,'weekday')):
        s=''
        for lo,hi in ((.03,.04),(.04,.05),(.05,.07),(.07,.5)): k=g&(abs(P-.5)>=lo)&(abs(P-.5)<hi); s+=f'| {lo}-{hi}: {100*((P[k]>.5)==(y[k]>0)).mean():.1f}% n={k.sum()} '
        s2=' '.join('%.1f'%(100*((P[k]>.5)==(y[k]>0)).mean()) for a,b in zip(fo,fo[1:]) for k in [g&(W>=ts(a))&(W<ts(b))&(abs(P-.5)>=.05)])
        print(Y,'lead',lead,gn,s,'| by half-year >=.05:',s2)
