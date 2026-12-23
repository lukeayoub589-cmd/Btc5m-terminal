from lib import *; import sys,pandas as pd
from scipy.stats import norm
d=pd.read_pickle('h1_2026-08-14.pkl'); lg=lambda p:np.log(p/(1-p)); d['mid']=((d.ask+d.bid)/2).clip(.01,.99); d['lm']=lg(d.mid); d['f']=lg(norm.cdf(d.z).clip(.003,.997)); d['T']=1-d.s/3600
fold=((d.w//86400).astype(int)//7%4).values; y=d.up.values
for nm,cs in {'market':['lm'],'fair':['f'],'market+fair':['lm','f'],'all':['lm','f','m5','m15','m60']}.items():
    X=d[cs].values; X=np.hstack([X,X*d['T'].values[:,None]]); P=np.zeros(len(d))
    for q in range(4): P[fold==q]=fit(X[fold!=q],y[fold!=q],10)(X[fold==q])
    print(nm,'logloss %.4f'%(-np.mean(y*np.log(P)+(1-y)*np.log(1-P)))); d['P_'+nm]=P
for nm in ('market+fair','all','fair'):
    P=d['P_'+nm]; f=lambda p:fee(p,.01); eu=P-(d.ask+f(d.ask)); ed=(1-P)-((1-d.bid)+f(1-d.bid)); side=np.where(eu>=ed,0,1); e=np.maximum(eu,ed).values; px=np.where(side==0,d.pu,d.pd); wt=np.where(side==0,d.tu,d.td); win=np.where(side==0,d.up,1-d.up); qa=np.where(side==0,d.aa,d.ab)
    for th in (.02,.04,.06,.1):
        k=d.reset_index(drop=True)[(e>=th)&~np.isnan(px)&(qa<30)].drop_duplicates('w').index.values
        if len(k)<10: continue
        r=win[k]/(px[k]+f(px[k]))-1; print(f'{nm:12s} edge>={th} first per hour n={len(k)} won {100*win[k].mean():.1f}% price {100*px[k].mean():.1f} wait {np.median(wt[k]):.0f}s ROI {100*r.mean():+.1f} ±{165*r.std()/len(k)**.5:.1f}')
