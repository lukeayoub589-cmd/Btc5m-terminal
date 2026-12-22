"""Walk-forward: each week is scored by a model fit only on earlier weeks (Oct 18 onward). No tuning."""
import json, math, numpy as np
from sklearn.linear_model import LogisticRegression
from variants import F, sim, fee
rows = [r for f in ('te_oct_rows.json', 'te_rows.json', 'tr_rows.json') for r in json.load(open(f)) if 0.02 < r['mu'] < 0.98]
rows.sort(key=lambda r: (r['w'], r['s']))
t0 = 1792281600  # 2026-10-18
wk = lambda w: (w - t0) // (7 * 86400)
import datetime as dt
for k in range(1, 10):
    tr = [r for r in rows if wk(r['w']) < k]; te = [r for r in rows if wk(r['w']) == k]
    if not te: break
    lr = LogisticRegression(max_iter=3000).fit(np.array([F(r, 'z') for r in tr]), np.array([r['up'] for r in tr]))
    p = lr.predict_proba(np.array([F(r, 'z') for r in te]))[:, 1]
    n, roi = sim(te, p); n2, roi2 = sim(te, p, lag=10)
    d0 = dt.datetime.utcfromtimestamp(t0 + k * 7 * 86400).strftime('%b %d')
    print(f"week of {d0}: windows {len({r['w'] for r in te}):4d} calls {n:4d} | 600 ms ROI {roi:+5.1f}% | 10-15 s ROI {roi2:+5.1f}%")
