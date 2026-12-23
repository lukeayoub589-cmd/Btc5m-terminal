import json, numpy as np, datetime as dt
from scipy.stats import norm
R = json.load(open('/tmp/sc/fc_rows.json'))
Q = {int(k): v for k, v in json.load(open('/tmp/sc/fc_q.json')).items()}
T = lambda *a: int(dt.datetime(*a, tzinfo=dt.timezone.utc).timestamp())
A0, A1, B1 = T(2026,8,20), T(2026,9,20), T(2026,10,18)
print('median $ miss of the centre: BTC-only centre vs centre moved to match the model chance; and how often price to beat sits on the wrong side of each centre vs the model')
for s in (30, 60, 120, 180, 240, 270):
    for name, f in (('Sep20-Oct17', lambda w: A1 <= w < B1), ('Oct18-Dec21', lambda w: w >= B1)):
        q = [r for r in R if r['s'] == s and f(r['w']) and r['fin'] is not None]
        m = (Q[s][4] - Q[s][0]) / 2.563
        c = np.array([r['c'] for r in q]); sd = np.array([r['sd'] for r in q]); fin = np.array([r['fin'] for r in q]); ptb = np.array([r['ptb'] for r in q])
        p = np.clip(np.array([r['inw'] for r in q]), .02, .98)
        c2 = ptb + norm.ppf(p) * sd * m
        disagree = np.mean((c > ptb) != (p > .5))
        print(f' {s:3d}s {name} n={len(q)}  miss BTC-only {np.median(np.abs(fin-c)):6.1f}  model-matched {np.median(np.abs(fin-c2)):6.1f}   range centre and model chance on different sides: {100*disagree:.1f}%')
