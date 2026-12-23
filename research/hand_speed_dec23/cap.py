# does "only buy at or under a max price" help? ROI by (model chance - price - fee) at the moment of buying. ETH = all dates; BTC = design dates only
from lib import *; import pandas as pd
def tab(nm,P,px,win,w,fr):
    k=~np.isnan(px); P,px,win,w=P[k],px[k],win[k],w[k]; e=P-px-fee(px,fr); roi=win/(px+fee(px,fr))-1
    for lo,hi in ((-1,-.02),(-.02,0),(0,.01),(.01,.02),(.02,.03),(.03,.05),(.05,1)):
        g=(e>=lo)&(e<hi); 
        if g.sum()>20: print(f'{nm} model-cost {100*lo:+.0f}..{100*hi:+.0f}pt: n={g.sum()} price {100*px[g].mean():.1f} won {100*win[g].mean():.1f}',rep(roi[g]))
    for c in (0,.01,.02,.03):
        g=e>=c; l=g&(w>=ts('2026-11-21')); print(f'   {nm} buy only if cost <= model-{100*c:.0f}pt: {rep(roi[g])} | since Nov 21: {rep(roi[l])} of {(w>=ts("2026-11-21")).sum()}')
d=np.load('t45_eth_2026-02-20.npy'); tab('ETH early',d[:,2],d[:,5],d[:,1],d[:,0],.01)
d=pd.read_pickle('fade_eth_2026-02-20.pkl'); tab('ETH current-rule',d.x.values,d.b12.values,d.win.values,d.w.values,.01)
d=np.load('t45_btc_2026-08-15.npy'); tab('BTC early',d[:,2],d[:,5],d[:,1],d[:,0],.05)
