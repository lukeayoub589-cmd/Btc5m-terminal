"""Human-speed variants, chosen on Nov 20-Dec 9 only and checked once on Dec 10-22. Entry = real taker buys
10-15 s after the check, 5% fee formula, one entry per window."""
import json, numpy as np
from sklearn.linear_model import LogisticRegression
from variants import F, fee, A, B
def run(R, P, margin, lo=0.0, hi=1.0, lag=10):
    seen = set(); out = []
    for r, pu in zip(R, P):
        if r['w'] in seen: continue
        for d, pm in ((1, pu), (-1, 1 - pu)):
            mk = r['mu'] if d > 0 else 1 - r['mu']
            if pm - (mk + fee(mk)) < margin or not (lo <= mk < hi): continue
            f = (r['fu10'] if d > 0 else r['fd10']) if lag == 10 else (r['fu'] if d > 0 else r['fd'])
            if not f: continue
            seen.add(r['w']); c = f[0] + fee(f[0])
            out.append((1 / c - 1) if (r['up'] == 1) == (d > 0) else -1.0); break
    a = np.array(out)
    return (len(a), a.mean() if len(a) else 0, a.std() / np.sqrt(max(1, len(a))))
if __name__ == "__main__":
    lr = LogisticRegression(max_iter=3000).fit(np.array([F(r, 'z') for r in A]), np.array([r['up'] for r in A]))
    pA = lr.predict_proba(np.array([F(r, 'z') for r in A]))[:, 1]; pB = lr.predict_proba(np.array([F(r, 'z') for r in B]))[:, 1]
    grid = [(m, lo, hi) for m in (0.04, 0.06, 0.08, 0.10, 0.12, 0.15) for lo, hi in ((0, 1), (0.3, 1), (0.5, 1), (0.55, 0.85), (0.7, 1))]
    res = [(g, run(A, pA, *g)) for g in grid]
    res = [x for x in res if x[1][0] >= 150]
    res.sort(key=lambda x: -x[1][1])
    print('variants tried on Nov 20-Dec 9:', len(grid))
    for g, (n, m, se) in res[:5]: print('  fit-period best', g, f'n={n} ROI {100*m:+.1f}% ±{164*se:.1f}')
    g = res[0][0]; n, m, se = run(B, pB, *g)
    print('chosen', g, f'-> Dec 10-22 check: n={n} ROI {100*m:+.1f}% ±{164*se:.1f}')
