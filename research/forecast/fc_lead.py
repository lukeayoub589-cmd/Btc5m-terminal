# How many seconds ahead of Polymarket is the model? Compare model at s with Polymarket's trade price over later spans.
import json, numpy as np, datetime as dt
files = ['aug_a1', 'aug_a2', 'aug_a3', 'aug_a4', 'hold_all']
D = [np.load(f'/tmp/sc/arr/{f}.npz') for f in files]
X = {k: np.concatenate([d[k] for d in D]) for k in ('w', 'mN', 'mD')}
idx = {int(w): i for i, w in enumerate(X['w'])}
R = [r for r in json.load(open('/tmp/sc/fc_rows.json')) if r['w'] < int(dt.datetime(2026,10,18,tzinfo=dt.timezone.utc).timestamp())]  # < Oct 18
def ll(y, p): p = np.clip(p, 1e-4, 1 - 1e-4); return float(-np.mean(y * np.log(p) + (1 - y) * np.log(1 - p)))
cmN = np.cumsum(np.pad(X['mN'], ((0, 0), (1, 0))), axis=1); cmD = np.cumsum(np.pad(X['mD'], ((0, 0), (1, 0))), axis=1)
def mk(i, a, b):
    d = cmD[i, b + 30] - cmD[i, a + 30]
    return None if d <= 0 else min(.99, max(.01, (cmN[i, b + 30] - cmN[i, a + 30]) / d))
print('Aug 20-Oct 17 (model never fit on these dates). log-loss, same windows in each row')
print(' time | n | model@s | Poly 10s avg to s | Poly last 3 s | Poly s..s+5 | Poly s+5..s+10 | Poly s+10..s+15 | Poly s+20..s+30')
for s in (30, 60, 120, 180, 240, 270):
    q = [r for r in R if r['s'] == s]
    out = []
    for r in q:
        i = idx[r['w']]
        v = [mk(i, s - 3, s), mk(i, s, s + 5), mk(i, s + 5, s + 10), mk(i, s + 10, s + 15), mk(i, s + 20, min(s + 30, 299))]
        if None in v: continue
        out.append([r['y'], r['inw'], r['mkt']] + v)
    a = np.array(out); y = a[:, 0]
    print(f" {s//60}:{s%60:02d} | {len(a)} | " + ' | '.join(f'{ll(y, a[:, k]):.4f}' for k in range(1, 8)))
