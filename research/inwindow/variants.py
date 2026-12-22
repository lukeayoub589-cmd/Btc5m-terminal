"""Variant selection on the TRAINING weeks only: fit Nov 20-Dec 9, validate Dec 10-22. Test weeks untouched."""
import json, math, sys, numpy as np
from sklearn.linear_model import LogisticRegression
fee = lambda p: 0.05 * p * (1 - p)
lg = lambda p: math.log(p / (1 - p))
def F(r, zk):
    tf = r['T'] / 300; z = r[zk]
    return [lg(r['mu']), z, r['m5'], r['m15'], r['m30'], r['m60'], r['tb15'], r['tb60'], r['dmu'] * 10, tf, lg(r['mu']) * tf, z * tf]
if __name__ != "__main__": sys.argv = [sys.argv[0], "tr_rows.json"]
R = [r for r in json.load(open(sys.argv[1])) if 0.02 < r['mu'] < 0.98]
extra = [r for f in sys.argv[2:] for r in json.load(open(f)) if 0.02 < r['mu'] < 0.98]
split = 1797033600  # 2026-12-10 00:00Z
A = [r for r in R if r['w'] < split]; B = [r for r in R if r['w'] >= split]
def sim(Rs, P, margin=0.08, lag=1):
    seen = set(); out = []
    for r, pu in zip(Rs, P):
        if r['w'] in seen: continue
        for d, pm in ((1, pu), (-1, 1 - pu)):
            mk = r['mu'] if d > 0 else 1 - r['mu']
            if pm - (mk + fee(mk)) < margin: continue
            f = (r['fu'] if d > 0 else r['fd']) if lag == 1 else (r['fu10'] if d > 0 else r['fd10'])
            if not f: continue
            seen.add(r['w']); c = f[0] + fee(f[0])
            out.append((1 / c - 1) if (r['up'] == 1) == (d > 0) else -1.0); break
    a = np.array(out); return len(a), 100 * a.mean()
if __name__ == '__main__':
    yB = np.array([r['up'] for r in B])
    ll = lambda y, p: -np.mean(y * np.log(p) + (1 - y) * np.log(1 - p))
    print('validation windows', len({r['w'] for r in B}), '| market log-loss %.4f' % ll(yB, np.array([r['mu'] for r in B])))
    for name, zk, trainset in (('V0 close at open, sqrt(T)', 'z', A), ('V1 60 s avg at open, sqrt(T)', 'zA', A), ('V2 60 s avg + settlement-average fix', 'zT', A), ('V3 = V2 + Aug 14-Sep 19 training', 'zT', A + extra)):
        if not trainset: continue
        lr = LogisticRegression(max_iter=3000).fit(np.array([F(r, zk) for r in trainset]), np.array([r['up'] for r in trainset]))
        p = lr.predict_proba(np.array([F(r, zk) for r in B]))[:, 1]
        n, roi = sim(B, p); n2, roi2 = sim(B, p, lag=10)
        late = [i for i, r in enumerate(B) if r['T'] <= 60]
        print(f"{name:40s} val log-loss {ll(yB, p):.4f} (last minute {ll(yB[late], p[late]):.4f}) | calls {n} ROI {roi:+.1f}% | 10-15 s delay ROI {roi2:+.1f}%")
