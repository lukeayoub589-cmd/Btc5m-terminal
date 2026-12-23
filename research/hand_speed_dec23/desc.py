# descriptive only: T3 by month and weekend, wait time, and price vs. model
from lib import *; import sys,pandas as pd
d=pd.read_pickle(sys.argv[1]); fr=float(sys.argv[2]); d=d[d.b12.notna()].copy(); d['roi']=d.win/(d.b12+fee(d.b12,fr))-1; d['m']=[dt.datetime.fromtimestamp(x,dt.timezone.utc).month for x in d.w]; dow=(d.w//86400+4)%7; d['we']=(dow==0)|(dow==6)
print('by month',' '.join(f'{m}: {100*g.roi.mean():+.1f} ({len(g)}, won {100*g.win.mean():.1f} at {100*g.b12.mean():.1f})' for m,g in d.groupby('m')))
print('weekend',rep(d.roi[d.we]),'weekday',rep(d.roi[~d.we])); print('lead2',rep(d.roi[d.l==2]),'lead1',rep(d.roi[d.l==1])); q=pd.cut(d.d12,[0,20,40,80,400]); print('by wait for the first buy:',' | '.join(f'{k}: {rep(g.roi)}' for k,g in d.groupby(q,observed=True)))
