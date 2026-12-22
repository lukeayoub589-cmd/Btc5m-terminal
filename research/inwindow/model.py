"""Fit on train rows (Nov 20-Dec 22, already used for tuning), test on Nov 1-19 rows (never used).
Trades: first decision second in a window where model P(side) - (Polymarket price + fee) >= margin;
filled at real taker BUY trades on that side 1-5 s later (vwap, and the max price as the cautious case)."""
import json, math, sys
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import HistGradientBoostingClassifier
fee = lambda p: 0.05 * p * (1 - p)
lg = lambda p: math.log(p / (1 - p))
def X(R):
    return np.array([[lg(r['mu']), r['z'], r['m5'], r['m15'], r['m30'], r['m60'], r['tb15'], r['tb60'], r['dmu'] * 10,
                      math.copysign(math.log1p(abs(r['pf30'])), r['pf30']), r['T'] / 300, lg(r['mu']) * r['T'] / 300, r['z'] * r['T'] / 300] for r in R])
def sim(R, p, margin, smin=0, smax=300, cautious=False, lag=1):
    best = {}
    for r, pu in zip(R, p):
        if not (smin <= r['s'] < smax): continue
        for d, pm, f in ((1, pu, r['fu'] if lag == 1 else r['fu10']), (-1, 1 - pu, r['fd'] if lag == 1 else r['fd10'])):
            mk = r['mu'] if d > 0 else 1 - r['mu']
            if pm - (mk + fee(mk)) >= margin and f and r['w'] not in best:
                px = f[1] if cautious else f[0]
                best[r['w']] = (px + fee(px), (r['up'] == 1) == (d > 0), r['s'])
    T = list(best.values())
    if not T: return dict(n=0)
    ret = np.array([(1 / c - 1) if win else -1.0 for c, win, s in T])
    bs = [np.mean(np.random.default_rng(i).choice(ret, len(ret))) for i in range(300)]
    return dict(n=len(T), hit=np.mean([w for c, w, s in T]), cost=np.mean([c for c, w, s in T]), roi=ret.mean(), lo=np.percentile(bs, 5), hi=np.percentile(bs, 95))
def fmt(d): return 'n=0' if not d['n'] else f"n={d['n']:5d} hit {100*d['hit']:5.1f}% cost {100*d['cost']:5.1f}c ROI {100*d['roi']:+6.1f}% (90% range {100*d['lo']:+.1f} to {100*d['hi']:+.1f})"
if __name__ == '__main__':
    tr = [r for r in json.load(open(sys.argv[1])) if 0.02 < r['mu'] < 0.98]
    te = [r for r in json.load(open(sys.argv[2])) if 0.02 < r['mu'] < 0.98]
    ytr = np.array([r['up'] for r in tr]); yte = np.array([r['up'] for r in te])
    print('train rows', len(tr), 'windows', len({r['w'] for r in tr}), '| test rows', len(te), 'windows', len({r['w'] for r in te}))
    ll = lambda y, p: -np.mean(y * np.log(np.clip(p, 1e-4, 1)) + (1 - y) * np.log(np.clip(1 - p, 1e-4, 1)))
    models = {}
    models['market'] = (None, lambda R: np.array([r['mu'] for r in R]))
    lr = LogisticRegression(C=1.0, max_iter=2000).fit(X(tr), ytr); models['logistic'] = (lr, lambda R: lr.predict_proba(X(R))[:, 1])
    gb = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=15, min_samples_leaf=200, l2_regularization=1.0, random_state=0).fit(X(tr), ytr)
    models['boosted'] = (gb, lambda R: gb.predict_proba(X(R))[:, 1])
    for name, (m, f) in models.items():
        ptr, pte = f(tr), f(te)
        print(f"{name:9s} log-loss train {ll(ytr, ptr):.4f} test {ll(yte, pte):.4f} | accuracy test {np.mean((pte > .5) == yte)*100:.1f}%")
    for name in ('logistic', 'boosted'):
        f = models[name][1]; ptr, pte = f(tr), f(te)
        # pick the margin on TRAIN only
        cands = [(mg, sim(tr, ptr, mg)) for mg in (0.0, 0.02, 0.04, 0.06, 0.08, 0.10)]
        cands = [(mg, d) for mg, d in cands if d['n'] >= 200]
        mg = max(cands, key=lambda x: x[1]['roi'])[0] if cands else 0.04
        print(f"\n{name}: margin chosen on train = {mg:.2f}")
        print('  train            ', fmt(sim(tr, ptr, mg)))
        print('  TEST all         ', fmt(sim(te, pte, mg)))
        print('  TEST cautious px ', fmt(sim(te, pte, mg, cautious=True)))
        print('  TEST human delay 10-15 s', fmt(sim(te, pte, mg, lag=10)))
        print('  TEST human delay, cautious', fmt(sim(te, pte, mg, cautious=True, lag=10)))
        for a, b, lab in ((0, 50, '0-45s'), (50, 180, '50-175s'), (180, 300, '180-280s')):
            print(f'  TEST {lab:12s}', fmt(sim(te, pte, mg, a, b)))
