# T4/T5 as pre-registered. args: asset SYMBOL start end fee
from lib import *; import sys
A,Y=sys.argv[1:3]; a,b=ts(sys.argv[3]),ts(sys.argv[4]); fr=float(sys.argv[5])
F=Fade(Y); Wt=np.arange(ts('2025-01-04'),ts('2026-02-11'),300); y=F.proxy(Wt); m1,m2=fit(F.feat(Wt,1),y),fit(F.feat(Wt,2),y)
S=bars(Y,'1s',a-2*86400,b); t0=int(S[0,0]); cv=np.concatenate([[0],np.cumsum(S[:,5])]); cb=np.concatenate([[0],np.cumsum(S[:,6])]); L=np.log(S[:,4]); lg=lambda p:np.log(p/(1-p))
rows=[]; W=[]; 
def feats(W,x):
    e=W-x-t0; c=L[(e-1)[:,None]-60*np.arange(0,1441)[None,:]]; r=-np.diff(c,axis=1); v=np.maximum(np.sqrt((r[:,:60]**2).mean(1)),1e-6); sd=np.maximum(np.sqrt((r**2).mean(1)),1e-6); z=[np.clip((c[:,0]-c[:,h])/(v*h**.5),-4,4) for h in F.H]
    ex=lambda q:np.sign(q)*np.maximum(abs(q)-1.5,0); tb=lambda h:(cb[e]-cb[e-60*h])/np.maximum(cv[e]-cv[e-60*h],1e-9)-.5
    return np.array(z+[ex(z[3]),ex(z[2]),z[3]*np.log(v/sd),tb(5),tb(15)]).T
allW=np.arange(max(a,t0+90000-(t0%300)+300),b,300); P=np.concatenate([1/(1+np.exp(-(2/3*lg(m1(f))+1/3*lg(m2(f))))) for w in np.array_split(allW,max(1,len(allW)//2000)) for f in [feats(w,80)]]); sig=dict(zip(allW.tolist(),P))
n=0; miss=0
for M,t,o,s,p,z in days(A,a,b):
    w=int(M[0])
    if w not in sig: continue
    n+=1; Q=sig[w]
    if abs(Q-.5)<.045: continue
    side=0 if Q>.5 else 1; k=np.where((o==side)&(s==0)&(p*z>=1))[0]; r=[w,(M[1]>0)==(side==0),max(Q,1-Q)]
    for g in (3,12,20): q=np.searchsorted(t[k],-80+g); r+=[p[k[q]],t[k[q]]+80] if q<len(k) else [np.nan]*2
    rows.append(r)
d=np.array(rows,float); np.save(f't45_{A}_{sys.argv[3]}.npy',d); print(A,sys.argv[3],sys.argv[4],'windows',n,'(%.0f days)'%(n/288),'calls',len(d),'(%.1f/day)'%(len(d)/n*288),'won %.1f%%'%(100*d[:,1].mean()),'model said %.1f%%'%(100*d[:,2].mean()),'no price',int(np.isnan(d[:,5]).sum()))
dow=(d[:,0]//86400+4)%7; we=(dow==0)|(dow==6); mo=np.array([dt.datetime.fromtimestamp(x,dt.timezone.utc).month for x in d[:,0]])
for j,g in ((3,3),(5,12),(7,20)):
    px=d[:,j]; k=~np.isnan(px); roi=d[:,1]/(px+fee(px,fr))-1; p7=px+.007; print(f'  buy +{g}s avg {100*np.nanmean(px):.1f}c wait {np.nanmedian(d[:,j+1]):.0f}s',rep(roi[k]),'| 0.7c worse',rep((d[:,1]/(p7+fee(p7,fr))-1)[k]))
px=d[:,5]; k=~np.isnan(px); roi=d[:,1]/(px+fee(px,fr))-1
print('  +12s weekend',rep(roi[k&we]),'| weekday',rep(roi[k&~we])); print('  by month',' '.join(f'{m}: {100*roi[k&(mo==m)].mean():+.0f}% ({(k&(mo==m)).sum()})' for m in sorted(set(mo))))
if '--cap' in sys.argv:
    for g,j in ((3,3),(12,5),(20,7)):
        px=d[:,j]; k=d[:,2]-px-fee(px,fr)>=.01; pw=px+.007; k7=d[:,2]-pw-fee(pw,fr)>=.01
        print(f'  T6 max price, +{g}s: price {100*px[k].mean():.1f} won {100*d[k,1].mean():.1f}%',rep((d[:,1]/(px+fee(px,fr))-1)[k]),'| if every price is 0.7c worse',rep((d[:,1]/(pw+fee(pw,fr))-1)[k7]))
    px=d[:,5]; k=d[:,2]-px-fee(px,fr)>=.01; print('  T6 by month',' '.join(f'{m}: {100*roi[k&(mo==m)].mean():+.0f}% ({(k&(mo==m)).sum()})' for m in sorted(set(mo))))
