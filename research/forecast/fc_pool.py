import json, numpy as np, datetime as dt
R = json.load(open('/tmp/sc/fc_rows.json'))
T = lambda *a: int(dt.datetime(*a, tzinfo=dt.timezone.utc).timestamp())
cut = T(2026,10,18)
Q = [r for r in R if r['w'] < cut]
print('windows', len({r['w'] for r in Q}), 'from', dt.datetime.utcfromtimestamp(min(r['w'] for r in Q)), 'to', dt.datetime.utcfromtimestamp(max(r['w'] for r in Q)))
def ll(y, p): p = np.clip(p, 1e-4, 1 - 1e-4); return float(-np.mean(y * np.log(p) + (1 - y) * np.log(1 - p)))
for s in (10, 30, 60, 120, 180, 240, 270):
    q = [r for r in Q if r['s'] == s]; y = np.array([r['y'] for r in q]); pm = np.array([r['mkt'] for r in q]); pi = np.array([r['inw'] for r in q])
    print(f"{s:3d}s n={len(q)} right: model {100*np.mean((pi>.5)==(y==1)):.1f}%  Polymarket {100*np.mean((pm>.5)==(y==1)):.1f}%   log-loss model {ll(y,pi):.4f} Poly {ll(y,pm):.4f}  Brier {np.mean((pi-y)**2):.4f} / {np.mean((pm-y)**2):.4f}")
