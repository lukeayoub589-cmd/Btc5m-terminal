import json, numpy as np, datetime as dt
R = json.load(open('/tmp/sc/fc_rows.json'))
ts = lambda d: int(dt.datetime.strptime(d, '%Y-%m-%d').replace(tzinfo=dt.timezone.utc).timestamp())
P = {'A Aug 20-Sep 19': (ts('2026-08-20'), ts('2026-09-20')), 'B Sep 20-Oct 17': (ts('2026-09-20'), ts('2026-10-18')), 'C Oct 18-Dec 21 (inwin in-sample)': (ts('2026-10-18'), ts('2026-12-22'))}
def ll(y, p): p = np.clip(p, 1e-4, 1 - 1e-4); return float(-np.mean(y * np.log(p) + (1 - y) * np.log(1 - p)))
def br(y, p): return float(np.mean((p - y) ** 2))
def acc(y, p): return float(np.mean((p > 0.5) == (y == 1)))
for name, (a, b) in P.items():
    Q = [r for r in R if a <= r['w'] < b]
    print(f'\n== {name}: {len({r["w"] for r in Q})} windows')
    print('  time | n     | log-loss: Polymarket / model / BTC-only | Brier: Poly / model / BTC | right side: Poly / model / BTC')
    for s in sorted({r['s'] for r in Q}):
        q = [r for r in Q if r['s'] == s]
        y = np.array([r['y'] for r in q]); pm = np.array([r['mkt'] for r in q]); pi = np.array([r['inw'] for r in q]); pd = np.array([r['dist'] for r in q])
        print(f"  {s//60}:{s%60:02d} | {len(q):5d} | {ll(y,pm):.4f} / {ll(y,pi):.4f} / {ll(y,pd):.4f} | {br(y,pm):.4f} / {br(y,pi):.4f} / {br(y,pd):.4f} | {100*acc(y,pm):.1f}% / {100*acc(y,pi):.1f}% / {100*acc(y,pd):.1f}%")
    q = Q; y = np.array([r['y'] for r in q]); pm = np.array([r['mkt'] for r in q]); pi = np.array([r['inw'] for r in q])
    # paired bootstrap of the log-loss difference (model - Polymarket), by window
    ws = np.array([r['w'] for r in q]); uw, inv = np.unique(ws, return_inverse=True)
    d = -(y * np.log(np.clip(pi, 1e-4, 1)) + (1 - y) * np.log(np.clip(1 - pi, 1e-4, 1))) + (y * np.log(np.clip(pm, 1e-4, 1)) + (1 - y) * np.log(np.clip(1 - pm, 1e-4, 1)))
    per = np.bincount(inv, d) ; cnt = np.bincount(inv)
    rng = np.random.default_rng(0); bs = []
    for _ in range(300):
        k = rng.integers(0, len(uw), len(uw)); bs.append(per[k].sum() / cnt[k].sum())
    print(f'  all points: model minus Polymarket log-loss {d.mean():+.4f} (90% {np.percentile(bs,5):+.4f} to {np.percentile(bs,95):+.4f}); negative = model better')
    # calibration of the model and Polymarket, all points
    for nm, p in (('Polymarket', pm), ('model', pi)):
        cal = []
        for lo in np.arange(0, 1, 0.1):
            m = (p >= lo) & (p < lo + 0.1)
            if m.sum() > 200: cal.append(f"{lo:.1f}-{lo+0.1:.1f}: said {100*p[m].mean():.0f}% won {100*y[m].mean():.0f}%")
        print(f'  calibration {nm}: ' + ' | '.join(cal))
