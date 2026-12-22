"""Backtest of the in-window call exactly as it runs on the page, on Aug 20-Sep 19 2026.

Why this period: it was never used to fit, choose or check anything for this model. (Aug 14-19 was used to train a
variant that was dropped, so it is left out; Sep 20-Oct 17 was the one-time hold-out; Oct 18-Dec 22 is training.)
Written before looking at any result. Nothing here is tuned:
  model  = the shipped coefficients (inwin_model_ship.json = js/inwin.js), no refit
  rule   = rule H as on the page: model chance - (Polymarket price + fee) >= 15 pts, side priced 55-85c,
           Polymarket price inside (2c, 98c); first such 10-second check in a window, one call per window
  inputs = feats.py (Polymarket price = 10 s trade average, Binance 1 s klines), all from before the check
  price  = real taker BUY trades on the called side:
           A) same as the Sep 20-Oct 17 hold-out: first second with trades in s+1..s+5 ("fast") or s+10..s+14
              ("hand speed"); a check with no such trade moves on to the next check
           B) no skipping: the first qualifying check is the call; price = first trade from s+1 (fast) or s+10
              (hand speed) up to s+30; calls with no trade in that time are counted and reported, not priced
           C) like B at hand speed, but only buying when the price is at or under the card's max price
              (max: price + fee = model chance - 2 pts), as the card tells you ("don't chase")
           typical = that second's average price, cautious = its highest price
  fee    = 0.05 * p * (1 - p) (today's rate; the real rate then was 0.01, shown once for reference)
Primary number: A, hand speed, typical price.
usage: backtest_aug.py data/aug_a1.jsonl data/aug_a2.jsonl ..."""
import json, math, sys, numpy as np
sys.path.insert(0, '/mnt/project-files/btc5m-terminal/research/inwindow')
import feats

M = json.load(open('/mnt/project-files/btc5m-terminal/research/inwindow/inwin_model_ship.json'))
lg = lambda p: math.log(p / (1 - p))
FEE = 0.05
fee = lambda p, r=FEE: r * p * (1 - p)
START, END = 1787184000, 1789862400  # 2026-08-20 00:00Z, 2026-09-20 00:00Z

def p_up(r):
    tf = r['T'] / 300
    x = dict(lmu=lg(r['mu']), z=r['z'], m5=r['m5'], m15=r['m15'], m30=r['m30'], m60=r['m60'], tb15=r['tb15'], tb60=r['tb60'],
             dmu10=r['dmu'] * 10, tf=tf, lmu_tf=lg(r['mu']) * tf, z_tf=r['z'] * tf)
    e = M['b0'] + sum(w * x[k] for k, w in zip(M['keys'], M['w']))
    return 1 / (1 + math.exp(-e))

def max_price(T, r=FEE):  # price + r*price*(1-price) = T
    T = T - 0.02
    d = (1 + r) ** 2 - 4 * r * T
    return ((1 + r) - math.sqrt(d)) / (2 * r)

def side_ok(pm, mk):
    return pm - (mk + fee(mk)) >= 0.15 and 0.55 <= mk < 0.85

wins = {}
for f in sys.argv[1:]:
    for l in open(f):
        rec = json.loads(l)
        if START <= rec['w'] < END: wins[rec['w']] = rec
days = len(wins) / 288

A = {1: [], 10: []}; B = {1: [], 10: []}; noB = {1: 0, 10: 0}; C = []; nC_skip = 0; calls_by_week = {}
for w in sorted(wins):
    rec = wins[w]
    tr = {}
    for k, v in rec['tr'].items():
        s, o, sd = map(int, k.split(',')); tr[(s, o, sd)] = v
    rows = [r for r in feats.build(rec) if 0.02 < r['mu'] < 0.98]
    first = None; doneA = {1: False, 10: False}
    for r in rows:
        pu = p_up(r)
        for d, pm in ((1, pu), (-1, 1 - pu)):
            mk = r['mu'] if d > 0 else 1 - r['mu']
            if not side_ok(pm, mk): continue
            win = (r['up'] == 1) == (d > 0)
            if first is None: first = (r, d, pm, win)
            for lag in (1, 10):  # method A
                if doneA[lag]: continue
                f = (r['fu'] if d > 0 else r['fd']) if lag == 1 else (r['fu10'] if d > 0 else r['fd10'])
                if f: A[lag].append((f[0], f[1], win, w)); doneA[lag] = True
            break
    if first is None: continue
    r, d, pm, win = first
    o = 0 if d > 0 else 1
    for lag in (1, 10):  # method B
        fill = None
        for t in range(r['s'] + lag, min(r['s'] + 31, 300)):
            v = tr.get((t, o, 0))
            if v and v[2] is not None: fill = (v[2], v[1]); break
        if fill: B[lag].append((fill[0], fill[1], win, w))
        else: noB[lag] += 1
        if lag == 10 and fill:  # method C
            if fill[0] <= max_price(pm) + 1e-9: C.append((fill[0], fill[1], win, w))
            else: nC_skip += 1

def stats(T, cautious=False, rate=FEE, ndays=None):
    ndays = ndays or days
    if not T: return 'n=0'
    ret = np.array([(1 / (px + fee(px, rate)) - 1) if win else -1.0 for typ, mx, win, w in T for px in [mx if cautious else typ]])
    cost = np.mean([(mx if cautious else typ) + fee(mx if cautious else typ, rate) for typ, mx, win, w in T])
    bs = [np.mean(np.random.default_rng(i).choice(ret, len(ret))) for i in range(1000)]
    return f"{len(ret):5d} calls ({len(ret)/ndays:.0f}/day)  won {100*np.mean([t[2] for t in T]):5.1f}%  avg cost {100*cost:4.1f}c  ROI {100*ret.mean():+5.1f}%  (90% range {100*np.percentile(bs,5):+.1f} to {100*np.percentile(bs,95):+.1f})"

print(f"windows {len(wins)} ({days:.1f} days), Aug 20-Sep 19 2026; model and rule as shipped; fee 0.05*p*(1-p)\n")
print("A) same method as the hold-out")
for lag, lab in ((1, 'fast (1-5 s)'), (10, 'hand speed (10-15 s)')):
    print(f"   {lab:22s} typical  {stats(A[lag])}")
    print(f"   {lab:22s} cautious {stats(A[lag], True)}")
print("B) no skipping: first qualifying check, first trade up to 30 s later")
for lag, lab in ((1, 'fast (from 1 s)'), (10, 'hand speed (from 10 s)')):
    print(f"   {lab:22s} typical  {stats(B[lag])}   no trade within 30 s: {noB[lag]}")
    print(f"   {lab:22s} cautious {stats(B[lag], True)}")
print(f"C) hand speed, only at or under the card's max price (skipped {nC_skip} calls priced above it)")
print(f"   {'':22s} typical  {stats(C)}")
print(f"   {'':22s} cautious {stats(C, True)}")
print(f"\nreference: A hand speed typical at the fee actually charged then (0.01): {stats(A[10], False, 0.01)}")
print("\nby week (A, hand speed, typical):")
for k in range(5):
    a, b = START + k * 7 * 86400, min(START + (k + 1) * 7 * 86400, END)
    T = [t for t in A[10] if a <= t[3] < b]
    import datetime as dt
    print(f"   {dt.datetime.utcfromtimestamp(a):%b %d}-{dt.datetime.utcfromtimestamp(b - 1):%b %d}: {stats(T, ndays=(b - a) / 86400)}")
