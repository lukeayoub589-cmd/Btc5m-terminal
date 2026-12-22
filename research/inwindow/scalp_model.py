"""Scalp test: buy one side at s (filled at real taker BUY trades 1-5 s later), sell it H seconds later at real
taker SELL trades (the bid). Both taker fees. Model predicts Polymarket's UP-price change over the next 30 s.
Fit on train weeks, threshold chosen on train, scored on the Nov 1-19 test weeks."""
import json, math, sys
import numpy as np
from sklearn.linear_model import Ridge
from model import X, fee
def trades(R, pred, th, H, cautious=False, lag=1):
    done = {}; out = []
    for r, pr in zip(R, pred):
        if abs(pr) < th or r['s'] + H > 285: continue
        d = 1 if pr > 0 else -1
        if lag == 1: f = r['fu'] if d > 0 else r['fd']; x = r[f'xu{H}'] if d > 0 else r[f'xd{H}']
        else: f = r['fu10'] if d > 0 else r['fd10']; x = r['xu70'] if d > 0 else r['xd70']
        if not f or not x: continue
        key = (r['w'], r['s'] // 60)  # at most one scalp per minute of a window
        if key in done: continue
        done[key] = 1
        e = f[1] if cautious else f[0]; xp = x[1] if cautious else x[0]
        cost = e + fee(e); pnl = xp - fee(xp) - cost
        out.append(pnl / cost)
    return np.array(out)
def fmt(a):
    if not len(a): return 'n=0'
    bs = [np.mean(np.random.default_rng(i).choice(a, len(a))) for i in range(300)]
    return f"n={len(a):5d} win {100*np.mean(a>0):5.1f}% avg ROI {100*a.mean():+6.2f}% (90% range {100*np.percentile(bs,5):+.2f} to {100*np.percentile(bs,95):+.2f})"
tr = [r for r in json.load(open(sys.argv[1])) if 0.05 < r['mu'] < 0.95 and r.get('mu30') is not None]
te = [r for r in json.load(open(sys.argv[2])) if 0.05 < r['mu'] < 0.95 and r.get('mu30') is not None]
ytr = np.array([r['mu30'] - r['mu'] for r in tr])
m = Ridge(alpha=10).fit(X(tr), ytr)
ptr, pte = m.predict(X(tr)), m.predict(X(te))
yte = np.array([r['mu30'] - r['mu'] for r in te])
print('rows', len(tr), len(te), '| corr(pred, move 30s) train %.3f test %.3f' % (np.corrcoef(ptr, ytr)[0, 1], np.corrcoef(pte, yte)[0, 1]))
for H in (30, 60):
    c = [(th, trades(tr, ptr, th, H)) for th in (0.01, 0.02, 0.03, 0.04, 0.05)]
    c = [(th, a) for th, a in c if len(a) >= 200]
    th = max(c, key=lambda x: x[1].mean())[0] if c else 0.03
    print(f'hold {H}s: threshold chosen on train {th:.2f}')
    print('  train', fmt(trades(tr, ptr, th, H)))
    print('  TEST ', fmt(trades(te, pte, th, H)))
    print('  TEST cautious prices', fmt(trades(te, pte, th, H, True)))
    if H == 60:
        print('  TEST, human delay (buy 10-15 s after the signal, sell 70 s after)', fmt(trades(te, pte, th, H, lag=10)))
        print('  TEST, human delay, cautious', fmt(trades(te, pte, th, H, True, lag=10)))
