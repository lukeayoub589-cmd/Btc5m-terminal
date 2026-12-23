from lib import *; import sys,pandas as pd
a,b=ts(sys.argv[1]),ts(sys.argv[2])
C='w s up ask bid aa ab pu pum tu pd pdm td z m10 m30 m60 m300 m900 m1800 m3600 tb30 tb300 lsg'.split()
d=pd.DataFrame(np.concatenate([np.load(f) for f in sorted(glob.glob('iw/*.npy')) if a<=int(os.path.basename(f)[:-4])<b]),columns=C); d=d[(d.aa<30)&(d.ab<30)]
d['mid']=((d.ask+d.bid)/2).clip(.01,.99); F=Fade('BTCUSDT'); W=np.unique(d.w).astype(int); Wt=np.arange(ts('2025-01-04'),ts('2026-02-11'),300); y=F.proxy(Wt); lg=lambda p:np.log(p/(1-p))
f1=pd.Series(lg(fit(F.feat(Wt,1),y)(F.feat(W,1))),W); d['fade']=f1.reindex(d.w.astype(int)).values; d['lm']=lg(d.mid); d['zz']=d.z.clip(-5,5)
day=(d.w//86400).astype(int); fold=(day//7)%4     # week blocks, 4-fold
S0={'market only':['lm'],'mkt+mech':['lm','zz'],'mkt+mech+fade':['lm','zz','fade'],'mkt+mech+fade+mom':['lm','zz','fade','m10','m30','m60','m300','tb30','tb300']}
print('days',day.nunique())
for s in sorted(d.s.unique()):
    k=(d.s==s).values; x=d[k]; yy=x.up.values; line=f'{int(s):4d} n={len(x)} '
    for nm,cs in S0.items():
        X=x[cs].values; P=np.zeros(len(x)); fo=fold[k].values
        for q in range(4): P[fo==q]=fit(X[fo!=q],yy[fo!=q],10)(X[fo==q])
        ll=-np.mean(yy*np.log(P)+(1-yy)*np.log(1-P)); d.loc[d.index[k],'P_'+nm]=P
        up=P-x.pu-fee(x.pu); dn=1-P-x.pd-fee(x.pd); r=[]
        # decide with quotes known at s: ask + fee vs model; pay the real price 12 s later
        eu=P-(x.ask+fee(x.ask)); ed=(1-P)-((1-x.bid)+fee(1-x.bid)); side=np.where(eu>=ed,0,1); e=np.maximum(eu,ed); px=np.where(side==0,x.pu,x.pd); win=np.where(side==0,yy,1-yy)
        g=(e>=.02)&~np.isnan(px); ro=win[g]/(px[g]+fee(px[g]))-1; line+=f'| {nm} ll {ll:.4f} calls>=2pt {g.sum()} ROI {100*ro.mean():+.1f}±{165*ro.std()/max(g.sum(),1)**.5:.1f} '
    print(line,flush=True)
d.to_pickle('iwfit.pkl')
