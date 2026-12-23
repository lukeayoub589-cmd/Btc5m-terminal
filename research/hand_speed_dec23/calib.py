# (1) ROI of buying each side at hand speed by time and price bucket (2) does the fade score add to the market price?
from lib import *; import sys,pandas as pd
from sklearn.linear_model import LogisticRegression
a,b=ts(sys.argv[1]),ts(sys.argv[2]); fr=.05
X=np.concatenate([np.load(f) for f in glob.glob('grid/btc/*.npy') if a<=int(os.path.basename(f)[:-4])<b])
d=pd.DataFrame(X,columns='w s up ask bid aa ab pu pum tu pd pdm td'.split()); d['mid']=(d.ask+d.bid)/2; d=d[d.mid.between(.005,.995)]
print('windows',d.w.nunique())
# side-stacked
u=d.assign(m=d.mid,win=d.up,px=d.pu,wait=d.tu); v=d.assign(m=1-d.mid,win=1-d.up,px=d.pd,wait=d.td); S=pd.concat([u,v]); S=S[S.px.notna()]; S['roi']=S.win/(S.px+fee(S.px,fr))-1
S['b']=pd.cut(S.m,[0,.1,.2,.3,.4,.45,.5,.55,.6,.7,.8,.9,.95,1]); 
print((100*S.pivot_table(index='s',columns='b',values='roi',aggfunc='mean',observed=True)).round(1).to_string())
print(S.pivot_table(index='s',columns='b',values='roi',aggfunc='size',observed=True).to_string())
F=Fade('BTCUSDT'); W=np.unique(d.w).astype(int); Wt=np.arange(ts('2025-01-04'),ts('2026-02-11'),300); y=F.proxy(Wt); p1=fit(F.feat(Wt,1),y)(F.feat(W,1)); p2=fit(F.feat(Wt,2),y)(F.feat(W,2)); lg=lambda p:np.log(p/(1-p)); m1=pd.Series(lg(p1),W); m2=pd.Series(lg(p2),W)
print('coef of fade score given market price (1=full extra info, 0=already priced)')
for s in sorted(d.s.unique()):
    k=d[d.s==s]; f=(m2 if s<=-60 else m1).reindex(k.w.astype(int)).values; Z=np.c_[lg(k.mid.clip(.01,.99)),f]; 
    m=LogisticRegression(C=1e6).fit(Z,k.up); q=m.predict_proba(Z)[:,1]; H=np.linalg.inv((np.c_[Z,np.ones(len(Z))]*(q*(1-q))[:,None]).T@np.c_[Z,np.ones(len(Z))]); print(int(s),len(k),'market',m.coef_[0][0].round(2),'fade',m.coef_[0][1].round(2),'±',(1.96*H[1,1]**.5).round(2),' corr(mkt,fade)',np.corrcoef(Z.T)[0,1].round(2))
