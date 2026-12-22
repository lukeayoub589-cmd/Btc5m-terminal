"""Secondary check of the human-speed rule (margin 0.15, side price 55-85c, fill 10-15 s later) on Oct 18-Nov 19,
with the model fit on Nov 20-Dec 22 only. Rule fixed beforehand (chosen on Nov 20-Dec 9)."""
import json, numpy as np
from sklearn.linear_model import LogisticRegression
from variants import F, fee, R as TR
from human import run
te = [r for f in ('te_oct_rows.json', 'te_rows.json') for r in json.load(open(f)) if 0.02 < r['mu'] < 0.98]
lr = LogisticRegression(max_iter=3000).fit(np.array([F(r, 'z') for r in TR]), np.array([r['up'] for r in TR]))
p = lr.predict_proba(np.array([F(r, 'z') for r in te]))[:, 1]
for lag in (10, 1):
    n, m, se = run(te, p, 0.15, 0.55, 0.85, lag=lag)
    print(f'Oct 18-Nov 19, fill {"10-15 s" if lag == 10 else "1-5 s"} later: n={n} ({n/32.5:.0f}/day) ROI {100*m:+.1f}% ±{164*se:.1f}')
