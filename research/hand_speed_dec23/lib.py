import numpy as np,glob,os,functools,datetime as dt
R=os.environ.get('DATA','./').rstrip('/')+'/'   # folder with pm/ and bn/
ts=lambda s:int(dt.datetime.strptime(s,'%Y-%m-%d').replace(tzinfo=dt.timezone.utc).timestamp())
def bars(sym,iv='1m',a=None,b=None):
    fs=sorted(glob.glob(f'{R}bn/{sym}_{iv}/*.npy'),key=lambda f:int(os.path.basename(f)[:-4]))
    if a: fs=[f for f in fs if int(os.path.basename(f)[:-4])>a-86400*21]
    if b: fs=[f for f in fs if int(os.path.basename(f)[:-4])<b]
    K=np.concatenate([x for x in map(np.load,fs) if len(x)]); _,ix=np.unique(K[:,0],return_index=True); K=K[ix]; st={'1m':60,'1s':1}[iv]
    full=np.arange(K[0,0],K[-1,0]+st,st); j=np.searchsorted(K[:,0],full,side='right')-1; D=K[j].copy(); miss=K[j,0]!=full
    D[miss,1]=D[miss,2]=D[miss,3]=D[miss,4]; D[miss,5:]=0; D[:,0]=full; return D
class Fade:
    H=(1,3,5,10,15,30,60)
    def __init__(s,sym):
        s.D=D=bars(sym); s.T0=int(D[0,0]); s.C=D[:,4]; s.L=np.log(s.C); s.M=D[:,1:5].mean(1); r=np.concatenate([[0],np.diff(s.L)]); s.c2=np.cumsum(r**2); s.cv=np.cumsum(D[:,5]); s.cb=np.cumsum(D[:,6])
    def feat(s,W,lead):
        i=((np.asarray(W)-s.T0)//60-lead-1).astype(int); L,c2,cv,cb=s.L,s.c2,s.cv,s.cb
        v=np.maximum(np.sqrt((c2[i]-c2[i-60])/60),1e-6); sd=np.maximum(np.sqrt((c2[i]-c2[i-1440])/1440),1e-6)
        X=[np.clip((L[i]-L[i-h])/(v*np.sqrt(h)),-4,4) for h in s.H]; z5,z10=X[2],X[3]; ex=lambda z:np.sign(z)*np.maximum(abs(z)-1.5,0)
        tb=lambda h:(cb[i]-cb[i-h])/np.maximum(cv[i]-cv[i-h],1e-9)-.5
        return np.array(X+[ex(z10),ex(z5),z10*np.log(v/sd),tb(5),tb(15)]).T
    def proxy(s,W): j=((np.asarray(W)-s.T0)//60).astype(int); return (s.M[j+4]>=s.M[j-1]).astype(float)
def fit(X,y,l2=50):
    m,sd=X.mean(0),X.std(0); Z=np.c_[np.ones(len(X)),(X-m)/sd]; b=np.zeros(Z.shape[1]); Rr=np.eye(len(b))*l2; Rr[0,0]=0
    for _ in range(12): p=1/(1+np.exp(-Z@b)); b+=np.linalg.solve((Z*(p*(1-p))[:,None]).T@Z+Rr,Z.T@(y-p)-Rr@b)
    return lambda Q:1/(1+np.exp(-np.c_[np.ones(len(Q)),(Q-m)/sd]@b))
def signal(F,W,a,b):
    """fade rule as shipped: model fit on proxy results in [a,b); returns pUp of the call (nan=no call) and lead"""
    Wt=np.arange(a,b-600,300); y=F.proxy(Wt); p2=fit(F.feat(Wt,2),y)(F.feat(W,2)); p1=fit(F.feat(Wt,1),y)(F.feat(W,1))
    k2=abs(p2-.5)>=.045; k1=abs(p1-.5)>=.05
    return np.where(k2,p2,np.where(k1,p1,np.nan)),np.where(k2,2,1),p1,p2
def days(asset,a=0,b=1<<40):
    for f in sorted(glob.glob(f'{R}pm/{asset}/*.npz'),key=lambda f:int(os.path.basename(f)[:-4])if 'tmp' not in f else 0):
        if 'tmp' in f: continue
        d=int(os.path.basename(f)[:-4])
        if a<=d<b:
            z=np.load(f); M,n=z['M'],z['n']; e=np.concatenate([[0],np.cumsum(n)]); t,o,s,p,q=z['t'],z['o'],z['s'],z['p'],z['z']
            for i in range(len(M)):
                k=slice(e[i],e[i+1]); yield M[i],t[k],o[k],s[k],p[k].astype(float),q[k].astype(float)
def boot(r,n=2000,seed=0):
    r=np.asarray(r,float); g=np.random.default_rng(seed); m=np.array([r[g.integers(0,len(r),len(r))].mean() for _ in range(n)]); return np.percentile(m,[5,95])
fee=lambda p,k=.05:k*p*(1-p)
def rep(r,w=None):
    r=np.asarray(r,float)
    if len(r)<5: return f'n={len(r)}'
    lo,hi=boot(r); return f'n={len(r)} ROI {100*r.mean():+.1f}% ({100*lo:+.1f} to {100*hi:+.1f})'
