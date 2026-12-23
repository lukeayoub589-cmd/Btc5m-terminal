# call EARLY: evaluate the 1-minute model on bars ending at open-X s (X=60..110) from 1 s data, buy 12 s later. design data: Aug 14 - Dec 22
from lib import *; import sys,pandas as pd
a,b=ts(sys.argv[1]),ts(sys.argv[2]); lag=int(sys.argv[3]) if len(sys.argv)>3 else 12
F=Fade('BTCUSDT'); Wt=np.arange(ts('2025-01-04'),ts('2026-02-11'),300); y=F.proxy(Wt); m1,m2=fit(F.feat(Wt,1),y),fit(F.feat(Wt,2),y)
S=bars('BTCUSDT','1s',a-2*86400,b); t0=int(S[0,0]); C=S[:,4]; cv=np.concatenate([[0],np.cumsum(S[:,5])]); cb=np.concatenate([[0],np.cumsum(S[:,6])]); L=np.log(C)
lg=lambda p:np.log(p/(1-p))
def feat_at(w,x):
    e=w-x-t0           # index of first second NOT known
    c=L[e-1-60*np.arange(0,1441)]           # minute closes ending at open-x
    r=-np.diff(c); v=max(np.sqrt((r[:60]**2).mean()),1e-6); sd=np.sqrt((r**2).mean()); z=[np.clip((c[0]-c[h])/(v*h**.5),-4,4) for h in F.H]
    ex=lambda q:np.sign(q)*max(abs(q)-1.5,0); tb=lambda h:(cb[e]-cb[e-60*h])/max(cv[e]-cv[e-60*h],1e-9)-.5
    return z+[ex(z[3]),ex(z[2]),z[3]*np.log(v/sd),tb(5),tb(15)]
XS=(60,70,80,90,100,110,120); rows=[]
for M,t,o,s,p,z in days('btc',a,b):
    w=int(M[0])
    if w-t0<90000 or w-t0>len(L): continue
    buys=[np.where((o==q)&(s==0)&(p*z>=1))[0] for q in (0,1)]; r=[w,M[1]]
    for x in XS:
        f=np.array([feat_at(w,x)]); f1,f2=lg(m1(f)[0]),lg(m2(f)[0]); k=(x-60)/60; P=1/(1+np.exp(-((1-k)*f1+k*f2))); side=0 if P>.5 else 1; j=buys[side]; q=np.searchsorted(t[j],-x+lag); r+=[P,p[j[q]] if q<len(j) else np.nan]
    rows.append(r)
d=np.array(rows); np.save(f'early_{sys.argv[1]}_{lag}.npy',d); dow=(d[:,0]//86400+4)%7; we=(dow==0)|(dow==6); print('windows',len(d),'days %.0f'%(len(d)/288))
for g,gn in ((d[:,0]>0,'all'),(we,'weekend'),(~we,'weekday')):
    for i,x in enumerate(XS):
        P,px=d[:,2+2*i],d[:,3+2*i]; s=''
        for e in (.04,.05,.06):
            k=g&(abs(P-.5)>=e)&~np.isnan(px); win=(P[k]>.5)==(d[k,1]>0); roi=win/(px[k]+fee(px[k]))-1; lo,hi=boot(roi,500); s+=f' | >={e}: n={k.sum()} won {100*win.mean():.1f} at {100*px[k].mean():.1f}c ROI {100*roi.mean():+.1f} ({100*lo:+.0f},{100*hi:+.0f})'
        print(f'{gn:8s} call at -{x}s',s)
