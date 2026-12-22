"""Is Polymarket's own price biased? Training weeks only (Nov 20-Dec 22). For each check, buy the side priced in a
bucket, filled at real taker buys 10-15 s later (human speed), 5% fee formula. One entry per window per bucket."""
import json, numpy as np, sys
fee = lambda p: 0.05 * p * (1 - p)
R = [r for r in json.load(open(sys.argv[1])) if 0.01 < r['mu'] < 0.99]
B = [(0.05, .15), (.15, .3), (.3, .45), (.45, .55), (.55, .7), (.7, .85), (.85, .95)]
TB = [(0, 100), (100, 200), (200, 290)]
print('side price bucket | time in window | n windows | win % | avg price | ROI at 10-15 s')
for lo, hi in B:
    for a, b in TB:
        out = {}; mus = []
        for r in R:
            if not (a <= r['s'] < b): continue
            for d in (1, -1):
                mk = r['mu'] if d > 0 else 1 - r['mu']
                if lo <= mk < hi and (r['w'], d) not in out:
                    f = r['fu10'] if d > 0 else r['fd10']
                    if not f: continue
                    c = f[0] + fee(f[0]); win = (r['up'] == 1) == (d > 0)
                    out[(r['w'], d)] = ((1 / c - 1) if win else -1.0, win, mk)
        if len(out) < 100: continue
        v = np.array([x[0] for x in out.values()]); wr = np.mean([x[1] for x in out.values()]); m = np.mean([x[2] for x in out.values()])
        se = v.std() / np.sqrt(len(v))
        print(f"{lo:.2f}-{hi:.2f} | {a:3d}-{b:3d}s | {len(v):5d} | {100*wr:5.1f}% | {100*m:5.1f}c | {100*v.mean():+5.1f}% ± {100*1.64*se:.1f}")
