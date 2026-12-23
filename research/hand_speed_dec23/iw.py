# in/near-window model: market price + mechanical (60 s average settlement) chance + fade score + momentum. builds features; design days only unless told otherwise
from lib import *; import sys,pandas as pd
from scipy.stats import norm
from multiprocessing import Pool
SS=[-30,-20,-10,0,10,20,30,45,60,75,90,120,150,180,210]
def build(d):
    f=f'iw/{d}.npy'
    if os.path.exists(f): return
    p=f'{R}bn/BTCUSDT_1s/'
    try: K=np.concatenate([np.load(f'{p}{x}.npy') for x in (d-86400,d) if os.path.exists(f'{p}{x}.npy')]); G=np.load(f'grid/btc/{d}.npy')
    except Exception: return
    full=np.arange(d-7200,d+86400); j=np.searchsorted(K[:,0],full,side='right')-1
    if j[0]<0: return
    L=np.log(K[j,4]); mis=K[j,0]!=full; V=np.where(mis,0,K[j,5]); B=np.where(mis,0,K[j,6]); r2=np.concatenate([[0],np.cumsum(np.diff(L,prepend=L[0])**2)]); cv=np.concatenate([[0],np.cumsum(V)]); cb=np.concatenate([[0],np.cumsum(B)]); cL=np.concatenate([[0],np.cumsum(L)]); off=d-7200
    # 5 s returns vol (less bounce)
    G=G[np.isin(G[:,1],SS)]; w=G[:,0].astype(int); s=G[:,1].astype(int); e=w+s-off   # e = first second not known
    ok=(e<=len(L)); G,w,s,e=G[ok],w[ok],s[ok],e[ok]; o=w-off; S=L[e-1]
    l5=np.arange(0,61)[None,:]*10; m=L[(e-1)[:,None]-l5]; sg=np.maximum(np.sqrt((np.diff(m,axis=1)**2).mean(1)/10),1e-6)   # per sqrt(second), 10-minute lookback on 10 s steps
    n0=np.clip(np.minimum(e,o)-(o-60),0,60); K0=(np.where(n0>0,cL[np.minimum(e,o)]-cL[np.minimum(o-60,e)],0)+S*(60-n0))/60
    T=300-s; veff=np.where(s<0,T-40-20-0*s+20,T-40).clip(5); z=(S-K0)/(sg*np.sqrt(veff))
    mom=lambda h:(S-L[e-1-h])/(sg*np.sqrt(h)); tb=lambda h:(cb[e]-cb[e-h])/np.maximum(cv[e]-cv[e-h],1e-9)-.5
    np.save(f,np.c_[G,z,mom(10),mom(30),mom(60),mom(300),mom(900),mom(1800),mom(3600),tb(30),tb(300),np.log(sg)])
if __name__=='__main__':
    os.makedirs('iw',exist_ok=True); a,b=ts(sys.argv[1]),ts(sys.argv[2])
    with Pool(3) as P: P.map(build,range(a,b,86400))
    print(len(glob.glob('iw/*.npy')))
