# next-hour reversal: raw check on Binance, then on the design-period 1h markets at real prices. features end 60 s before the hour
from lib import *; import sys
B=Fade('BTCUSDT'); L=B.L; O=np.log(B.D[:,1])
def XX(W,lead=1):
    i=((W-B.T0)//60).astype(int)-1-lead; v=np.sqrt((B.c2[i]-B.c2[i-60])/60).clip(1e-6); return np.array([np.clip((L[i]-L[i-h])/(v*h**.5),-4,4) for h in (1,3,5,10,15,30,60,120,240,480,1440)]).T
def yy(W,H=60): i0=((W-B.T0)//60).astype(int); return (L[i0+H-1]>=O[i0]).astype(float)
if __name__=='__main__':
    a0=B.T0+3*86400; W=np.arange(a0-a0%3600+3600,ts('2026-12-22'),3600); X=XX(W); y=yy(W); yr=np.array([2023+int((w-ts('2023-01-01'))//(365.25*86400)) for w in W])
    print('hit rate of "bet against the last h-minute move" for the next hour, by year')
    for j,h in enumerate((1,3,5,10,15,30,60,120,240,480,1440)): print(h,' '.join(f'{q}: {100*((X[yr==q,j]<0)==(y[yr==q]>0)).mean():.1f}' for q in (2023,2024,2025,2026)), '| big moves >1.5:',f'{100*((X[abs(X[:,j])>1.5,j]<0)==(y[abs(X[:,j])>1.5]>0)).mean():.1f} n={(abs(X[:,j])>1.5).sum()}')
    hr=(W%86400)//3600; print('by hour UTC (60m move):',' '.join(f'{q}:{100*((X[hr==q,6]<0)==(y[hr==q]>0)).mean():.0f}' for q in range(24)))
    tr=(W<ts('2026-02-11')); m=fit(X[tr],y[tr]); a,b=map(ts,sys.argv[1:3]); R=[]
    for M,t,o,s,p,z in days('btc1h',a,b):
        w=int(M[0]); P=m(XX(np.array([w])))[0]; side=0 if P>.5 else 1; k=np.where((o==side)&(s==0)&(p*z>=1)&(t>=-48))[0]
        if len(k): R.append((w,max(P,1-P),(M[1]>0)==(side==0),p[k[0]],t[k[0]]+60, M[1]==yy(np.array([w]))[0]))
    R=np.array(R,float); print('hours',len(R),'result agrees with Binance %.3f'%R[:,5].mean())
    for e in (.5,.52,.54,.56,.58): k=R[:,1]>=e; r=R[k,2]/(R[k,3]+fee(R[k,3],.01))-1; print(f'P>={e}: n={k.sum()} won {100*R[k,2].mean():.1f} price {100*R[k,3].mean():.1f} wait {np.median(R[k,4]):.0f}s',rep(r))
