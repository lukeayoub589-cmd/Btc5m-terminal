import json, sys, statistics as S
R = [r for r in json.load(open(sys.argv[1])) if r['win'] is not None]
fee = lambda p: 0.05 * p * (1 - p)
def pct(xs, q): xs = sorted(xs); return xs[min(len(xs) - 1, int(q * len(xs)))]
def maxp(pw, r=.05, me=.01):
    T = pw - me; d = (1 + r) ** 2 - 4 * r * T
    return None if T <= 0 or d < 0 else ((1 + r) - d ** .5) / (2 * r)
def line(X):
    if not X: return 'n=0'
    n = len(X); w = sum(x[0] for x in X); rets = [(1 / x[1] - 1) if x[0] else -1 for x in X]
    se = S.pstdev(rets) / n ** .5
    return f"n={n:4d} hit {100*w/n:5.1f}%  avg cost {100*sum(x[1] for x in X)/n:5.1f}c  ROI {100*sum(rets)/n:+6.1f}% (±{196*se:.1f})  P&L ${10*sum(rets):+8.2f} at $10/call"
from datetime import datetime, timezone
d0 = datetime.fromtimestamp(min(r['t'] for r in R)/1000, timezone.utc).date(); d1 = datetime.fromtimestamp(max(r['t'] for r in R)/1000, timezone.utc).date()
print(f"pre-open calls with an official result: {len(R)} ({d0} to {d1}), hit {100*sum(r['win'] for r in R)/len(R):.1f}%")
for g in ['A+', 'A', 'B']:
    G = [r for r in R if r['grade'] == g]; print(f"  grade {g}: n={len(G)} hit {100*sum(r['win'] for r in G)/max(1,len(G)):.1f}%")
B = [('-20..0 s (before open)', -20, 0), ('-10..0 s', -10, 0), ('0..15 s (after open)', 0, 15)]
for vname, mode in (('first trade at/after the signal', 'first'), ('median trade', .5), ('cautious: 80th pct trade', .8)):
    print(f"\n== price = {vname}; + taker fee 0.05*p(1-p); no extra delay")
    for name, a, b in B:
        L, Lg = [], []
        for r in R:
            ps = [(t, p) for t, p, s in r['buys'] if a <= t < b]
            if not ps: continue
            p = sorted(ps)[0][1] if mode == 'first' else pct([x[1] for x in ps], mode)
            c = p + fee(p); L.append((r['win'], c))
            mp = maxp(r['pWin']) if r['pWin'] else None
            if mp is not None and p <= mp + 1e-9: Lg.append((r['win'], c))
        print(f"  {name:24s} all calls:           {line(L)}")
        print(f"  {'':24s} only if <= max price: {line(Lg)}")
# weekly split for the main rule (median, -20..0, <= max)
print('\nweekly, median trade -20..0 s, only if <= max price:')
wk = {}
for r in R:
    ps = [p for t, p, s in r['buys'] if -20 <= t < 0]
    if not ps: continue
    p = pct(ps, .5); mp = maxp(r['pWin']) if r['pWin'] else None
    if mp is None or p > mp: continue
    k = datetime.fromtimestamp(r['t']/1000, timezone.utc).strftime('%G-W%V'); wk.setdefault(k, []).append((r['win'], p + fee(p)))
for k in sorted(wk): print(' ', k, line(wk[k]))
