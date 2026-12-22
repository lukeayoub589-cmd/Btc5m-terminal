"""Fit the direction model in js/engine.js (MODEL) against official Polymarket results.
usage: python fit_model.py ROWS1.json [ROWS2.json ...] --outcomes OUT1.json [OUT2.json ...] [--train-until 2026-10] 
Rows come from oos_dump.js (standard mode); outcomes from fetch_outcomes.py. Prints held-out accuracy by edge band
and a month-by-month walk-forward, and writes model.json (paste b0/w into engine.js)."""
import json, sys, datetime as dt, numpy as np
from sklearn.linear_model import LogisticRegression
a = sys.argv[1:]; i = a.index('--outcomes'); rows_f = a[:i]; rest = a[i + 1:]
until = '2026-10'
if '--train-until' in rest: j = rest.index('--train-until'); until = rest[j + 1]; rest = rest[:j] + rest[j + 2:]
oc = {}
for f in rest: oc.update(json.load(open(f)))
seen, R = set(), []
for f in rows_f:
    for r in json.load(open(f)):
        o = oc.get(str(r['t'] // 1000))
        if r['t'] in seen or not o or not o['win']: continue
        seen.add(r['t']); r['off'] = o['win']; R.append(r)
K = ['htf', 'str', 'ob', 'fvg', 'sweep', 'press', 'mom']
X = lambda r: [r['fx'][k] for k in K] + [r['r1'], r['r3'], r['r5'], r['r15'], r['r60'], (r['tb'] - .5) * 10, r['score'] / 100]
mon = lambda r: dt.datetime.fromtimestamp(r['t'] / 1000, dt.UTC).strftime('%Y-%m')
fit = lambda S: LogisticRegression(C=0.01, max_iter=3000).fit(np.array([X(r) for r in S]), np.array([r['off'] > 0 for r in S]))
tr = [r for r in R if mon(r) <= until]; te = [r for r in R if mon(r) > until]
m = fit(tr)
json.dump({'b0': float(m.intercept_[0]), 'w': [float(x) for x in m.coef_[0]]}, open('model.json', 'w'))
print('train', len(tr), 'test', len(te), 'b0', round(m.intercept_[0], 5), 'w', [round(x, 5) for x in m.coef_[0]])
p = m.predict_proba(np.array([X(r) for r in te]))[:, 1]; y = np.array([r['off'] > 0 for r in te]); e = np.abs(p - .5)
for lo, hi in [(0, .02), (.02, .03), (.03, .04), (.04, .05), (.05, .07), (.07, 1)]:
    s = (e >= lo) & (e < hi)
    if s.sum(): print(f'  held-out edge {lo}-{hi}: n={s.sum()} acc={np.mean((p[s] > .5) == y[s]):.3f}')
ms = sorted(set(mon(r) for r in R))
for mo in ms[2:]:
    T = [r for r in R if mon(r) < mo]; S = [r for r in R if mon(r) == mo]; mm = fit(T)
    pp = mm.predict_proba(np.array([X(r) for r in S]))[:, 1]; yy = np.array([r['off'] > 0 for r in S]); s = np.abs(pp - .5) >= .03
    print(f'  walk-forward {mo}: all {np.mean((pp > .5) == yy):.3f}, edge>=0.03 n={s.sum()} acc={np.mean((pp[s] > .5) == yy[s]):.3f}')
