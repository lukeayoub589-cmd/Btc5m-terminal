"""Resting limit order instead of a market buy (makers pay no fee). Signal as in model.py (margin chosen on train).
Bid = Polymarket price for our side at the signal minus 1c, rounded down to the cent. Counted as filled only if a
taker SELL on our side trades strictly below the bid (cautious) or at/below it (typical) while it rests for 30 s,
starting 1 s (bot) or 10 s (human) after the signal. Reports filled and unfilled signals separately."""
import json, sys, math, numpy as np
from sklearn.linear_model import LogisticRegression
from model import X, fee
tr = [r for r in json.load(open(sys.argv[1])) if 0.02 < r['mu'] < 0.98]
te = [r for r in json.load(open(sys.argv[2])) if 0.02 < r['mu'] < 0.98]
lr = LogisticRegression(max_iter=2000).fit(X(tr), np.array([r['up'] for r in tr]))
pte = lr.predict_proba(X(te))[:, 1]
def ci(a):
    bs = [np.mean(np.random.default_rng(i).choice(a, len(a))) for i in range(300)]
    return f"{100*a.mean():+5.1f}% (90% range {100*np.percentile(bs,5):+.1f} to {100*np.percentile(bs,95):+.1f})"
for lag in (1, 10):
    for strict in (True, False):
        seen = set(); filled = []; unfilled_win = []
        for r, pu in zip(te, pte):
            if r['w'] in seen: continue
            for d, pm in ((1, pu), (-1, 1 - pu)):
                mk = r['mu'] if d > 0 else 1 - r['mu']
                if pm - (mk + fee(mk)) < 0.08: continue
                seen.add(r['w'])
                b = math.floor((mk - 0.01) * 100) / 100
                ms = r[f"ms{'u' if d > 0 else 'd'}{lag}"]
                win = (r['up'] == 1) == (d > 0)
                if ms is not None and (ms < b if strict else ms <= b): filled.append((1 / b - 1) if win else -1.0)
                else: unfilled_win.append(win)
                break
        a = np.array(filled)
        print(f"start {lag:2d}s, {'strict' if strict else 'at-or-below'}: signals {len(filled)+len(unfilled_win)}, filled {len(a)} "
              f"(hit {100*np.mean(a>0):.1f}%), unfilled hit {100*np.mean(unfilled_win):.1f}% | filled ROI {ci(a)}")
