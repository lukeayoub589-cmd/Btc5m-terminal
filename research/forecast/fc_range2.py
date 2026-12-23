# Range scaled by past misses: fit z-quantiles on Aug 20-Sep 19 only, then check later dates once.
import json, numpy as np, datetime as dt
R = json.load(open('/tmp/sc/fc_rows.json'))
T = lambda *a: int(dt.datetime(*a, tzinfo=dt.timezone.utc).timestamp())
A0, A1, B1 = T(2026,8,20), T(2026,9,20), T(2026,10,18)
S = sorted({r['s'] for r in R})
Q = {}
print('Fit on Aug 20-Sep 19: multipliers on the spread for the 10/25/75/90% edges')
for s in S:
    z = np.array([(r['fin'] - r['c']) / r['sd'] for r in R if r['s'] == s and A0 <= r['w'] < A1 and r['fin'] is not None])
    Q[s] = np.percentile(z, [10, 25, 50, 75, 90])
    print(f' {s:3d}s n={len(z)} ' + ' '.join(f'{v:+.2f}' for v in Q[s]))
json.dump({str(k): list(v) for k, v in Q.items()}, open('/tmp/sc/fc_q.json', 'w'))
for name, f in (('CHECK Sep 20-Oct 17', lambda w: A1 <= w < B1), ('CHECK Oct 18-Dec 21', lambda w: w >= B1)):
    print(f'== {name}')
    print(' time | windows | middle-half range width $ | inside middle half (want 50%) | 80% range width $ | inside 80% range (want 80%)')
    for s in (10, 30, 60, 120, 180, 240, 270, 285):
        q = [r for r in R if r['s'] == s and f(r['w']) and r['fin'] is not None]
        e = np.array([r['fin'] - r['c'] for r in q]); sd = np.array([r['sd'] for r in q]); z = e / sd
        i50 = (z > Q[s][1]) & (z < Q[s][3]); i80 = (z > Q[s][0]) & (z < Q[s][4])
        print(f" {s//60}:{s%60:02d} | {len(q)} | {np.median((Q[s][3]-Q[s][1])*sd):6.0f} | {100*i50.mean():.1f}% | {np.median((Q[s][4]-Q[s][0])*sd):6.0f} | {100*i80.mean():.1f}%")
