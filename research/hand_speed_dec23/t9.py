from lib import *; import sys,math,json
from multiprocessing import Pool
RP=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','inwindow',''); sys.path.insert(0,RP); import feats
Mo=json.load(open(RP+'inwin_model_ship.json')); lgt=lambda p:math.log(p/(1-p))
def pu_(r):
    tf=r['T']/300; x=dict(lmu=lgt(r['mu']),z=r['z'],m5=r['m5'],m15=r['m15'],m30=r['m30'],m60=r['m60'],tb15=r['tb15'],tb60=r['tb60'],dmu10=r['dmu']*10,tf=tf,lmu_tf=lgt(r['mu'])*tf,z_tf=r['z']*tf); return 1/(1+math.exp(-(Mo['b0']+sum(w*x[k] for k,w in zip(Mo['keys'],Mo['w'])))))
def day(d):
    out=[]; n=0
    try: K=np.concatenate([np.load(f'bn/BTCUSDT_1s/{x}.npy') for x in (d-86400,d) if os.path.exists(f'bn/BTCUSDT_1s/{x}.npy')])
    except Exception: return out,0
    ti=K[:,0]
    for M,t,o,s,p,z in days('btc',d,d+1):
        w=int(M[0]); a,b=np.searchsorted(ti,[w-120,w+300]); 
        if b-a<380: continue
        n+=1; bn=[[int(x[0])-w,x[4],x[5],x[6]] for x in K[a:b]]; k=(t>=-30)&(t<300); key=(t[k]+30)*4+o[k]*2+s[k]; tr={}
        pk,zk=p[k],z[k]; u,inv=np.unique(key,return_inverse=True); mn=np.full(len(u),9.); mx=np.zeros(len(u)); np.minimum.at(mn,inv,pk); np.maximum.at(mx,inv,pk); sz=np.bincount(inv,zk); pz=np.bincount(inv,pk*zk)
        for j,c in enumerate(u): tr[f'{c//4-30},{c//2%2},{c%2}']=[mn[j],mx[j],pz[j]/sz[j] if sz[j] else None,sz[j]]
        done={1:False,10:False}
        for r in feats.build(dict(w=w,up=int(M[1]),bn=bn,tr=tr)):
            if not .02<r['mu']<.98: continue
            q=pu_(r)
            for dr,pm in ((1,q),(-1,1-q)):
                mk=r['mu'] if dr>0 else 1-r['mu']
                if not(pm-(mk+fee(mk))>=.15 and .55<=mk<.85): continue
                for lag in (1,10):
                    if done[lag]: continue
                    f=(r['fu'] if dr>0 else r['fd']) if lag==1 else (r['fu10'] if dr>0 else r['fd10'])
                    if f: out.append((lag,w,f[0],f[1],float((M[1]>0)==(dr>0)))); done[lag]=True
                break
            if all(done.values()): break
    return out,n
if __name__=='__main__':
    a,b=ts(sys.argv[1]),ts(sys.argv[2])
    with Pool(4) as P: R=P.map(day,range(a,b,86400),chunksize=2)
    n=sum(r[1] for r in R); x=np.array([y for r in R for y in r[0]]); np.save(f't9_{sys.argv[1]}.npy',x); print(sys.argv[1],sys.argv[2],'windows',n)
    for lag,nm in ((1,'1-5 s'),(10,'10-15 s')):
        g=x[x[:,0]==lag]; print(f' {nm}: won {100*g[:,4].mean():.1f}% price {100*g[:,2].mean():.1f} typical',rep(g[:,4]/(g[:,2]+fee(g[:,2]))-1),'| cautious',rep(g[:,4]/(g[:,3]+fee(g[:,3]))-1))
    g=x[x[:,0]==10]; mo=np.array([dt.datetime.fromtimestamp(v,dt.timezone.utc).month for v in g[:,1]]); ro=g[:,4]/(g[:,2]+fee(g[:,2]))-1; print(' by month',' '.join(f'{m}: {100*ro[mo==m].mean():+.1f} ({(mo==m).sum()})' for m in sorted(set(mo))))
