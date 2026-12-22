"""Human-speed check with a 'don't chase' guard: signal at s (margin chosen on train), the buyer's order fills
10-15 s later; skip the trade if that price + fee is above the max price shown (model chance at s minus 2 pts)."""
import json, sys, numpy as np
from sklearn.linear_model import LogisticRegression
from model import X, fee
tr = [r for r in json.load(open(sys.argv[1])) if 0.02 < r['mu'] < 0.98]
te = [r for r in json.load(open(sys.argv[2])) if 0.02 < r['mu'] < 0.98]
lr = LogisticRegression(max_iter=2000).fit(X(tr), np.array([r['up'] for r in tr]))
pte = lr.predict_proba(X(te))[:, 1]
def run(lag, cautious, guard, margin=0.08):
    seen = set(); out = []
    for r, pu in zip(te, pte):
        if r['w'] in seen: continue
        for d, pm in ((1, pu), (-1, 1 - pu)):
            mk = r['mu'] if d > 0 else 1 - r['mu']
            if pm - (mk + fee(mk)) < margin: continue
            f = (r['fu'] if d > 0 else r['fd']) if lag == 1 else (r['fu10'] if d > 0 else r['fd10'])
            if not f: continue
            px = f[1] if cautious else f[0]; c = px + fee(px)
            seen.add(r['w'])
            if guard and c > pm - 0.02: break   # price ran past the max: skip this window
            out.append((1 / c - 1) if (r['up'] == 1) == (d > 0) else -1.0)
            break
    a = np.array(out); bs = [np.mean(np.random.default_rng(i).choice(a, len(a))) for i in range(300)]
    return f"n={len(a):5d} hit {100*np.mean(a>0):5.1f}% ROI {100*a.mean():+5.1f}% (90% range {100*np.percentile(bs,5):+.1f} to {100*np.percentile(bs,95):+.1f})"
for lag in (1, 10):
    for g in (False, True):
        print(f"delay {'0.6-5 s' if lag == 1 else '10-15 s'} guard {'on ' if g else 'off'} typical:", run(lag, False, g), '| cautious:', run(lag, True, g))
