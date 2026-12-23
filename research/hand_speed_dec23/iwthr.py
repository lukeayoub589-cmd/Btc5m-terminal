from lib import *; import pandas as pd
d=pd.read_pickle('iwfit.pkl'); 
for nm in ('mkt+mech','mkt+mech+fade','mkt+mech+fade+mom'):
    P=d['P_'+nm]; eu=P-(d.ask+fee(d.ask)); ed=(1-P)-((1-d.bid)+fee(1-d.bid)); side=np.where(eu>=ed,0,1); e=np.maximum(eu,ed); px=np.where(side==0,d.pu,d.pd); win=np.where(side==0,d.up,1-d.up); q=np.where(side==0,d.ask,1-d.bid)
    for lo,hi in ((-300,-5),(0,60),(75,210)):
        for th in (.03,.05,.08,.12):
            k=d[(e>=th)&~np.isnan(px)&(d.s>=lo)&(d.s<=hi)].drop_duplicates('w'); ix=k.index; m=pd.Series(np.arange(len(d)),d.index)[ix].values
            r=win[m]/(px[m]+fee(px[m]))-1; r0=win[m]/(q[m]+fee(q[m]))-1; print(f'{nm:18s} s {lo}..{hi} first call per window edge>={th}: n={len(m)} won {100*win[m].mean():.1f}% price at call {100*q[m].mean():.1f} at +12s {100*px[m].mean():.1f} | ROI at call price {100*r0.mean():+.1f} | hand {100*r.mean():+.1f} ±{165*r.std()/len(m)**.5:.1f}')
