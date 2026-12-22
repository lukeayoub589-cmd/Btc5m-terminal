"""Final in-window model, limited to inputs the page has live (no Polymarket trade-flow input: the public
trade feed lags about a minute). Fit on Nov 20-Dec 22; scored once on Oct 18-Nov 19 (never used)."""
import json, math, sys, numpy as np
from sklearn.linear_model import LogisticRegression
fee = lambda p: 0.05 * p * (1 - p)
lg = lambda p: math.log(p / (1 - p))
KEYS = ['lmu', 'z', 'm5', 'm15', 'm30', 'm60', 'tb15', 'tb60', 'dmu10', 'tf', 'lmu_tf', 'z_tf']
def feat(r):
    tf = r['T'] / 300
    return [lg(r['mu']), r['z'], r['m5'], r['m15'], r['m30'], r['m60'], r['tb15'], r['tb60'], r['dmu'] * 10, tf, lg(r['mu']) * tf, r['z'] * tf]
tr = [r for r in json.load(open('tr_rows.json')) if 0.02 < r['mu'] < 0.98]
te = [r for f in ('te_rows.json', 'te_oct_rows.json') for r in json.load(open(f)) if 0.02 < r['mu'] < 0.98]
lr = LogisticRegression(max_iter=3000).fit(np.array([feat(r) for r in tr]), np.array([r['up'] for r in tr]))
def sim(R, P, margin, lag=1, cautious=False):
    seen = set(); out = []; per_day = {}
    for r, pu in zip(R, P):
        if r['w'] in seen: continue
        for d, pm in ((1, pu), (-1, 1 - pu)):
            mk = r['mu'] if d > 0 else 1 - r['mu']
            if pm - (mk + fee(mk)) < margin: continue
            f = (r['fu'] if d > 0 else r['fd']) if lag == 1 else (r['fu10'] if d > 0 else r['fd10'])
            if not f: continue
            seen.add(r['w']); px = f[1] if cautious else f[0]; c = px + fee(px)
            out.append((1 / c - 1) if (r['up'] == 1) == (d > 0) else -1.0)
            per_day[r['w'] // 86400] = per_day.get(r['w'] // 86400, 0) + 1
            break
    a = np.array(out); bs = [np.mean(np.random.default_rng(i).choice(a, len(a))) for i in range(400)]
    return f"n={len(a):5d} ({np.mean(list(per_day.values())):.0f}/day) hit {100*np.mean(a>0):5.1f}% ROI {100*a.mean():+5.1f}% (90% range {100*np.percentile(bs,5):+.1f} to {100*np.percentile(bs,95):+.1f})"
ptr = lr.predict_proba(np.array([feat(r) for r in tr]))[:, 1]
pte = lr.predict_proba(np.array([feat(r) for r in te]))[:, 1]
c = [(m, sim(tr, ptr, m)) for m in (0.04, 0.06, 0.08, 0.10)]
for m, s in c: print('train margin', m, s)
M = 0.08
print('chosen margin (train, kept from the earlier fit):', M)
yte = np.array([r['up'] for r in te]); mte = np.array([r['mu'] for r in te])
ll = lambda y, p: -np.mean(y * np.log(p) + (1 - y) * np.log(1 - p))
print(f"TEST log-loss model {ll(yte, pte):.4f} vs Polymarket price {ll(yte, mte):.4f}; windows {len({r['w'] for r in te})}")
print('TEST 600 ms typical  ', sim(te, pte, M))
print('TEST 600 ms cautious ', sim(te, pte, M, cautious=True))
print('TEST 10-15 s typical ', sim(te, pte, M, lag=10))
print('TEST 10-15 s cautious', sim(te, pte, M, lag=10, cautious=True))
json.dump({'keys': KEYS, 'b0': float(lr.intercept_[0]), 'w': [float(x) for x in lr.coef_[0]], 'margin': M,
           'trained': 'Nov 20-Dec 22 2026, every 2nd window, decisions every 10 s from 10 s to 280 s'}, open('inwin_model.json', 'w'), indent=1)
print(open('inwin_model.json').read())
