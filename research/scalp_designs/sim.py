"""Scalp designs on real Polymarket trades (research only; nothing here changes the page).
usage: python3 sim.py design files.npz... [--params k=0.08,H=120,th=0.05] [--all]
Designs: lag (BTC moved, Polymarket hasn't caught up), model (in-window model chance vs the ask).
Entry: taker at real trades 10-15 s after the signal (hand) / 1-5 s (bot); skip if 3c+ above the signal-time ask.
Exit: resting limit sell at entry + k (maker, no fee; filled only when trades go through it), else sell at the
time limit H as a taker 5-10 s later (hand) / 1-5 s (bot). No stop. Taker fee 0.05 p(1-p). Side priced 15-85c."""
import sys, json, math, numpy as np
from math import erf, sqrt, log
FEE = lambda p: 0.05 * p * (1 - p)
Phi = lambda x: 0.5 * (1 + erf(x / sqrt(2)))
M = json.load(open(__import__('os').path.join(__import__('os').path.dirname(__file__), '..', 'inwindow', 'inwin_model_ship.json')))
B0, WV = M['b0'], np.array(M['w'])
lg = lambda p: log(p / (1 - p))
def load(files):
    D = [np.load(f) for f in files]
    return {k: np.concatenate([d[k] for d in D]) for k in D[0].files}
def side_series(X, i, o):
    """ask typ, ask hi, bid typ, bid lo for side o (0 UP, 1 DOWN) of window i; index s+30."""
    if o == 0: return X['aT'][i], X['aH'][i], X['bT'][i], X['bL'][i]
    return 1 - X['bT'][i], 1 - X['bL'][i], 1 - X['aT'][i], 1 - X['aH'][i]
def first(arr, a, b):
    for s in range(a, b + 1):
        v = arr[s + 30]
        if v == v: return v, s
    return None, None
def worst(arr, a, b, hi):
    xs = arr[a + 30:b + 31]; xs = xs[xs == xs]
    return None if not len(xs) else (xs.max() if hi else xs.min())
def latest(arr, s):
    for u in range(s - 1, s - 11, -1):
        v = arr[u + 30]
        if v == v: return v
    return None
def signals(X, i, design, th):
    """yield (s, side) candidate signals for window i, in time order."""
    bc = X['bc'][i]; bv = X['bv'][i]; bb = X['bb'][i]; mN = X['mN'][i]; mD = X['mD'][i]; ptb = float(X['ptb'][i])
    g = lambda r: bc[r + 120]
    if not (g(-1) == g(-1)): return
    rets = np.diff(np.log(bc)); rets = np.nan_to_num(rets)
    c1 = np.concatenate([[0], np.cumsum(rets)]); c2 = np.concatenate([[0], np.cumsum(rets ** 2)])
    cm = np.concatenate([[0], np.cumsum(mN)]); cd = np.concatenate([[0], np.cumsum(mD)])
    cv = np.concatenate([[0], np.cumsum(bv)]); cb = np.concatenate([[0], np.cumsum(bb)])
    mu_avg = lambda a, b: (cm[b + 30] - cm[a + 30]) / (cd[b + 30] - cd[a + 30]) if cd[b + 30] - cd[a + 30] > 0 else None
    bopen = np.nanmean(bc[60:120]); basis = bopen - ptb
    for s in range(10, 271, 5):
        # returns r in s-120..s-1: rets index j = r+120-1 (ret of r vs r-1) -> c over [s-120+119, s-1+119]
        a, b = s - 120 + 119, s - 1 + 120
        n = b - a; m1 = (c1[b] - c1[a]) / n; var = (c2[b] - c2[a]) / n - m1 * m1
        sig = max(sqrt(max(var, 0)), 1e-6); T = 300 - s; pc = g(s - 1)
        if design == 'model':
            mu = mu_avg(s - 10, s)
            if mu is None: continue
            mu = min(0.99, max(0.01, mu)); old = mu_avg(s - 40, s - 30); dmu = 0 if old is None else mu - old
            z = log(pc / g(-1)) / (sig * sqrt(T))
            mom = lambda k: log(pc / g(s - 1 - k)) / (sig * sqrt(k))
            tb = lambda k: ((cb[s + 120] - cb[s - k + 120]) / (cv[s + 120] - cv[s - k + 120]) - 0.5) if cv[s + 120] - cv[s - k + 120] > 0 else 0
            tf = T / 300
            x = np.array([lg(mu), z, mom(5), mom(15), mom(30), mom(60), tb(15), tb(60), dmu * 10, tf, lg(mu) * tf, z * tf])
            pu = 1 / (1 + math.exp(-(B0 + WV @ x)))
            yield s, (pu, 1 - pu)
        else:  # lag: change in BTC-implied fair value minus change in Polymarket price over the last 15 s
            m_now, m_old = mu_avg(s - 5, s), mu_avg(s - 20, s - 15)
            if m_now is None or m_old is None: continue
            fv = lambda p, TT: Phi(log((p - basis) / ptb) / (sig * sqrt(TT)))
            gap = (fv(pc, T) - fv(g(s - 16), T + 15)) - (m_now - m_old)
            yield s, gap
def run(X, design, th, k, H, speed, mj=0):
    out = []
    la, lb = {'hand': (10, 15), 'fast': (5, 8), 'bot': (1, 5)}[speed]
    xa, xb = {'hand': (5, 10), 'fast': (3, 6), 'bot': (1, 5)}[speed]
    for i in range(len(X['w'])):
        busy = -1; n = 0; up = int(X['up'][i])
        for s, sg in signals(X, i, design, th):
            if s <= busy or n >= 2: continue
            for o in (0, 1):
                aT, aH, bT, bL = side_series(X, i, o)
                ref = latest(aT, s)
                if ref is None or not (0.15 <= ref <= 0.85): continue
                if design == 'model':
                    p = sg[o]
                    if p - (ref + FEE(ref)) < th: continue
                else:
                    if (sg if o == 0 else -sg) < th: continue
                if mj:  # resting limit buy at ref - mj, placed at s+la, good for 30 s; fills only if trades go through it
                    Lb = round(ref - mj, 2); e = None
                    for u in range(s + la, min(s + la + 30, 280) + 1):
                        v = bL[u + 30]
                        if v == v and v <= Lb - 0.01: e = u; break
                    if e is None: break
                    f = fc = Lb
                else:
                    f, fs = first(aT, s + la, s + lb)
                    if f is None or f > ref + 0.03: break
                    fc = worst(aH, s + la, s + lb, True)
                    e = s + lb
                tx = min(e + H, 285)
                L = min(0.99, round(f + k, 2)) if k else None
                got = None
                if L is not None:
                    for u in range(e + 1, tx + 1):
                        v = aH[u + 30]
                        if v == v and v >= L + 0.01: got = (L, u); break
                if got: xt = xc = got[0]; fee_x = 0; why = 'tp'; tend = got[1]
                else:
                    xt, us = first(bT, tx + xa, tx + xb)
                    if xt is None: xt, us = first(bT, tx + xb + 1, 299)
                    if xt is None: xt = xc = float(up if o == 0 else 1 - up); fee_x = None; why = 'settled'
                    else: xc = worst(bL, tx + xa, max(tx + xb, us), False); fee_x = 1; why = 'time'
                    tend = tx + xb
                def roi(e_, x_):
                    c = e_ + (0 if mj else FEE(e_)); return (x_ - (FEE(x_) if fee_x else 0) - c) / c
                out.append(dict(w=int(X['w'][i]), s=s, o=o, f=float(f), roi=roi(f, xt), roiC=roi(fc, xc), why=why))
                busy = tend; n += 1
                break
    return out
def summ(R, key='roi'):
    a = np.array([r[key] for r in R])
    if not len(a): return 'n=0'
    rng = np.random.default_rng(0); bs = [a[rng.integers(0, len(a), len(a))].mean() for _ in range(400)]
    return f"n={len(a):5d} won {100*np.mean(a>0):5.1f}% ROI {100*a.mean():+6.2f}% (90% {100*np.percentile(bs,5):+.2f} to {100*np.percentile(bs,95):+.2f})"
if __name__ == '__main__':
    design = sys.argv[1]; files = [a for a in sys.argv[2:] if a.endswith('.npz')]
    X = load(files)
    days = (X['w'].max() - X['w'].min()) / 86400
    if '--maker' in sys.argv:
        for th in ((0.05, 0.10) if design == 'model' else (0.03, 0.05)):
            for mj in (0.01, 0.02):
                for k in (0.03, 0.05, 0):
                    R = run(X, design, th, k, 120, 'hand', mj)
                    tp = sum(r['why'] == 'tp' for r in R)
                    print(f"{design} MAKER entry {mj:.2f} under, th={th:.2f} k={k:.2f} H=120 hand: {summ(R)} | cautious exit {summ(R,'roiC').split('ROI ')[1].split(' (')[0]} | tp {tp} | {len(R)/days:.1f}/day", flush=True)
    elif '--all' in sys.argv:
        ths = (0.05, 0.10, 0.15) if design == 'model' else (0.03, 0.05, 0.08)
        for th in ths:
            for k in (0.04, 0.08, 0):
                for H in (60, 120):
                    R = run(X, design, th, k, H, 'hand')
                    tp = sum(r['why'] == 'tp' for r in R)
                    print(f"{design} th={th:.2f} k={k:.2f} H={H:3d} hand: {summ(R)} | cautious {summ(R,'roiC').split('ROI ')[1].split(' (')[0]} | tp {tp} | {len(R)/days:.1f}/day", flush=True)
    else:
        p = dict(kv.split('=') for kv in [a for a in sys.argv if a.startswith('--params=')][0][9:].split(','))
        th, k, H = float(p['th']), float(p['k']), int(p['H'])
        for spd in (('fast',) if '--fast' in sys.argv else ('hand', 'bot')):
            R = run(X, design, th, k, H, spd)
            print(f"{design} th={th} k={k} H={H} {spd}: {summ(R)} | cautious {summ(R,'roiC')} | exits {dict((w, sum(r['why']==w for r in R)) for w in ('tp','time','settled'))} | {len(R)/days:.1f}/day | windows {len(X['w'])}")
            mid = np.median(X['w'])
            print('   first half', summ([r for r in R if r['w'] < mid]), '| second half', summ([r for r in R if r['w'] >= mid]))
