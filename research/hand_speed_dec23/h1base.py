from lib import *; import pandas as pd
d=pd.read_pickle('h1_2026-08-14.pkl'); f=lambda p:fee(p,.01); d['mid']=(d.ask+d.bid)/2
u=pd.DataFrame(dict(w=d.w,s=d.s,m=d.mid,win=d.up,px=d.pu,wt=d.tu)); v=pd.DataFrame(dict(w=d.w,s=d.s,m=1-d.mid,win=1-d.up,px=d.pd,wt=d.td)); S=pd.concat([u,v]); print('no later buy: %.1f%%, they won %.1f%%'%(100*S.px.isna().mean(),100*S.win[S.px.isna()].mean()))
S=S[S.px.notna()]; S['roi']=S.win/(S.px+f(S.px))-1; S['b']=pd.cut(S.m,[0,.1,.2,.3,.4,.5,.6,.7,.8,.9,1]); S['tb']=pd.cut(S.s,[0,600,1200,1800,2400,3000,3600])
print((100*S.pivot_table(index='tb',columns='b',values='roi',observed=True)).round(1).to_string()); print(S.pivot_table(index='tb',columns='b',values='w',aggfunc='nunique',observed=True).to_string()); print('up rate',d.groupby('w').up.first().mean(),'buy UP always',100*u.assign(r=u.win/(u.px+f(u.px))-1).r.mean(),'buy DOWN always',100*v.assign(r=v.win/(v.px+f(v.px))-1).r.mean())
