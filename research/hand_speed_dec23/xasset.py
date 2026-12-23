# does adding other coins' recent moves improve the before-open forecast? Walk-forward on Binance proxy results only.
from lib import *; import sys
lead=int(sys.argv[1]); F={s:Fade(s) for s in ('BTCUSDT','ETHUSDT','SOLUSDT','XRPUSDT')}; B=F['BTCUSDT']
a0=max(f.T0 for f in F.values())+3*86400; W=np.arange(a0-a0%300+300,ts('2026-02-11'),300); y=B.proxy(W)
XB=B.feat(W,lead); XO=np.hstack([F[s].feat(W,lead)[:,:7] for s in ('ETHUSDT','SOLUSDT','XRPUSDT')]); av=np.mean([F[s].feat(W,lead)[:,:7] for s in ('ETHUSDT','SOLUSDT','XRPUSDT')],0)
res=XB[:,:7]-av
dow=((W//86400+4)%7); we=((dow==0)|(dow==6))*1.; hr=(W%86400)//3600
sets={'base':XB,'+others all z':np.hstack([XB,XO]),'+avg others':np.hstack([XB,av]),'+residual & |res|':np.hstack([XB,res,np.sign(res)*np.maximum(abs(res)-1,0)]),
 'base x weekend':np.hstack([XB,XB[:,:7]*we[:,None]]),'base x hour sin/cos':np.hstack([XB,XB[:,:7]*np.cos(hr*np.pi/12)[:,None],XB[:,:7]*np.sin(hr*np.pi/12)[:,None]]),'+others+weekend':np.hstack([XB,av,XB[:,:7]*we[:,None],av*we[:,None]])}
folds=['2024-01-01','2024-07-01','2025-01-01','2025-07-01','2026-02-11']
for nm,X in sets.items():
    P=np.full(len(W),np.nan)
    for a,b in zip(folds,folds[1:]):
        tr=W<ts(a)-3600; te=(W>=ts(a))&(W<ts(b)); P[te]=fit(X[tr],y[tr])(X[te])
    k=~np.isnan(P); p,yt=P[k],y[k]; ll=-np.mean(yt*np.log(p)+(1-yt)*np.log(1-p)); o=np.argsort(-abs(p-.5)); h=(p>.5)==(yt>0)
    f=lambda q:100*h[o[:int(len(o)*q)]].mean()
    print(f'lead {lead} {nm:22s} logloss gain vs coin flip {1e5*(np.log(2)-ll):6.1f}e-5 | hit top 1% {f(.01):.1f} 3% {f(.03):.1f} 5% {f(.05):.1f} 10% {f(.1):.1f} 20% {f(.2):.1f} | n top5 {int(len(o)*.05)} ±{196*(.25/(len(o)*.05))**.5:.1f}',flush=True)
