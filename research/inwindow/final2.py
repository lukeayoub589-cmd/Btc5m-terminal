"""Ship model: fit on Oct 18-Dec 22 2026 (every window we have outside the hold-out). Final check, once, on the
untouched hold-out Sep 20-Oct 17 2026. Rules fixed beforehand:
  rule H (shipped unless it does worse than rule F at the 10-15 s delay): margin 0.15, side priced 55-85c
  rule F: margin 0.08, any price
Prices: real taker buys on that side 1-5 s after the check ('600 ms') or 10-15 s after (human); vwap of that second,
or its highest price (cautious). Fee: today's formula 0.05*p*(1-p) (the hold-out weeks had a 0.01 rate)."""
import json, math, sys, numpy as np
from sklearn.linear_model import LogisticRegression
from variants import F, fee
lg = lambda p: math.log(p / (1 - p))
train = [r for f in ('te_oct_rows.json', 'te_rows.json', 'tr_rows.json') for r in json.load(open(f)) if 0.02 < r['mu'] < 0.98]
hold = [r for r in json.load(open('hold_rows.json')) if 0.02 < r['mu'] < 0.98]
lr = LogisticRegression(max_iter=4000).fit(np.array([F(r, 'z') for r in train]), np.array([r['up'] for r in train]))
p = lr.predict_proba(np.array([F(r, 'z') for r in hold]))[:, 1]
y = np.array([r['up'] for r in hold]); mu = np.array([r['mu'] for r in hold])
ll = lambda y, q: -np.mean(y * np.log(q) + (1 - y) * np.log(1 - q))
days = len({r['w'] for r in hold}) / 288
print(f"train rows {len(train)} windows {len({r['w'] for r in train})} | hold-out rows {len(hold)} windows {len({r['w'] for r in hold})} ({days:.1f} days)")
print(f"hold-out log-loss: model {ll(y, p):.4f}  Polymarket price {ll(y, mu):.4f}  | accuracy model {100*np.mean((p>.5)==y):.1f}% market {100*np.mean((mu>.5)==y):.1f}%")
def run(margin, lo, hi, lag, cautious):
    seen = set(); out = []; costs = []
    for r, pu in zip(hold, p):
        if r['w'] in seen: continue
        for d, pm in ((1, pu), (-1, 1 - pu)):
            mk = r['mu'] if d > 0 else 1 - r['mu']
            if pm - (mk + fee(mk)) < margin or not (lo <= mk < hi): continue
            f = (r['fu'] if d > 0 else r['fd']) if lag == 1 else (r['fu10'] if d > 0 else r['fd10'])
            if not f: continue
            seen.add(r['w']); px = f[1] if cautious else f[0]; c = px + fee(px); costs.append(c)
            out.append((1 / c - 1) if (r['up'] == 1) == (d > 0) else -1.0); break
    a = np.array(out); bs = [np.mean(np.random.default_rng(i).choice(a, len(a))) for i in range(500)]
    return f"n={len(a):5d} ({len(a)/days:.0f}/day) won {100*np.mean(a>0):5.1f}% avg cost {100*np.mean(costs):4.1f}c ROI {100*a.mean():+5.1f}% (90% range {100*np.percentile(bs,5):+.1f} to {100*np.percentile(bs,95):+.1f})"
for name, g in (('rule H (15 pts, 55-85c)', (0.15, 0.55, 0.85)), ('rule F (8 pts, any price)', (0.08, 0.0, 1.0))):
    print(name)
    for lag, lab in ((1, '600 ms (1-5 s)'), (10, 'human (10-15 s)')):
        print(f"   {lab:16s} typical  {run(*g, lag, False)}")
        print(f"   {lab:16s} cautious {run(*g, lag, True)}")
json.dump({'keys': ['lmu', 'z', 'm5', 'm15', 'm30', 'm60', 'tb15', 'tb60', 'dmu10', 'tf', 'lmu_tf', 'z_tf'], 'b0': float(lr.intercept_[0]), 'w': [float(x) for x in lr.coef_[0]],
           'trained': 'Oct 18-Dec 22 2026, decisions every 10 s from 10 s to 280 s'}, open('inwin_model_ship.json', 'w'), indent=1)
print(json.dumps({'b0': float(lr.intercept_[0]), 'w': [float(x) for x in lr.coef_[0]]}))
