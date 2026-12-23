from lib import *; import pandas as pd
from scipy.stats import norm
lg=lambda p:np.log(p/(1-p)); f=lambda p:fee(p,.01)
def prep(x): d=pd.read_pickle(x).reset_index(drop=True); d['mid']=((d.ask+d.bid)/2).clip(.01,.99); X=np.c_[lg(d.mid),lg(norm.cdf(d.z).clip(.003,.997))]; T=(1-d.s/3600).values[:,None]; return d,np.hstack([X,X*T])
a,XA=prep('h1_2026-08-14.pkl'); b,XB=prep('h1_2026-02-12.pkl'); P=fit(XA,a.up.values,10)(XB); d=b
eu=P-(d.ask+f(d.ask)); ed=(1-P)-((1-d.bid)+f(1-d.bid)); side=np.where(eu>=ed,0,1); e=np.maximum(eu,ed).values; px=np.where(side==0,d.pu,d.pd); win=np.where(side==0,d.up,1-d.up); qa=np.where(side==0,d.aa,d.ab)
k=d[(e>=.02)&~np.isnan(px)&(qa<30)].drop_duplicates('w').index.values; r=win[k]/(px[k]+f(px[k]))-1; print('T7 hours',d.w.nunique(),'calls',len(k),'won %.1f%% price %.1f'%(100*win[k].mean(),100*px[k].mean()),rep(r)); p7=px[k]+.007; print('  0.7c worse',rep(win[k]/(p7+f(p7))-1))
