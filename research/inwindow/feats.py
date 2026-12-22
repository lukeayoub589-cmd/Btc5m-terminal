"""Build in-window decision rows. Every input uses data from before the decision second s only.
Row per (window, s) for s in 10..280 step 10. Entry price = taker BUY trades on that side in the first
second with any, from s+1 to s+5 (the '600 ms later' fill at 1-second resolution)."""
import json, math, sys
import numpy as np
S_LIST = list(range(10, 290, 10))
def load(path):
    for l in open(path):
        yield json.loads(l)
def build(rec):
    w = rec['w']; bn = {r[0]: r for r in rec['bn']}
    if -1 not in bn: return []
    secs = sorted(bn)
    close = lambda r: bn[r][1] if r in bn else None
    # forward-fill closes on the grid -120..299
    grid = {}; last = None
    for r in range(-120, 300):
        if r in bn: last = bn[r][1]
        grid[r] = last
    vol = {r: (bn[r][2], bn[r][3]) if r in bn else (0.0, 0.0) for r in range(-120, 300)}
    tr = {}
    for k, v in rec['tr'].items():
        s, o, side = map(int, k.split(',')); tr[(s, o, side)] = v  # v = [min, max, vwap, size]
    def poly_up(a, b):
        # Polymarket's UP price from trades in seconds [a, b): UP trades at p, DOWN trades at 1-p, size-weighted
        num = den = 0.0
        for s in range(a, b):
            for o in (0, 1):
                for side in (0, 1):
                    v = tr.get((s, o, side))
                    if v and v[2] is not None:
                        p = v[2] if o == 0 else 1 - v[2]
                        num += p * v[3]; den += v[3]
        return num / den if den else None
    def flow(a, b):
        # net taker buying of UP minus DOWN (shares), seconds [a, b)
        n = 0.0
        for s in range(a, b):
            for o, sg in ((0, 1), (1, -1)):
                bv = tr.get((s, o, 0)); sv = tr.get((s, o, 1))
                n += sg * ((bv[3] if bv else 0) - (sv[3] if sv else 0))
        return n
    def sellfill(o, s):
        for t in range(s, s + 5):
            v = tr.get((t, o, 1))
            if v: return v[2], v[0], t - s   # vwap, min (cautious), delay
        return None
    def minsell(o, a, b):
        m = None
        for t in range(a, b):
            v = tr.get((t, o, 1))
            if v and (m is None or v[0] < m): m = v[0]
        return m
    def fill(o, s, lag=1):
        for t in range(s + lag, s + lag + 5):
            v = tr.get((t, o, 0))
            if v: return v[2], v[1], t - s   # vwap, max, delay seconds
        return None
    p0 = grid[-1]
    rows = []
    for s in S_LIST:
        pc = grid[s - 1]
        if pc is None or p0 is None: continue
        rets = [math.log(grid[r] / grid[r - 1]) for r in range(s - 120, s) if grid[r] and grid[r - 1]]
        sig = max(np.std(rets), 1e-6) if len(rets) > 60 else None
        if sig is None: continue
        T = 300 - s
        z = math.log(pc / p0) / (sig * math.sqrt(T))
        pa = [grid[r] for r in range(-60, 0) if grid[r]]
        p0a = sum(pa) / len(pa)
        zA = math.log(pc / p0a) / (sig * math.sqrt(T))
        if T >= 60: zT = math.log(pc / p0a) / (sig * math.sqrt(T - 40))
        else:
            known = [grid[r] for r in range(240, s)]
            M = (sum(known) + pc * T) / 60
            zT = math.log(M / p0a) / (sig * math.sqrt(T ** 3 / 10800))
        mom = lambda k: math.log(pc / grid[s - 1 - k]) / (sig * math.sqrt(k)) if grid.get(s - 1 - k) else 0.0
        def tb(k):
            v = sum(vol[r][0] for r in range(s - k, s)); b = sum(vol[r][1] for r in range(s - k, s))
            return (b / v - 0.5) if v > 0 else 0.0
        mu = poly_up(s - 10, s); mu_old = poly_up(s - 40, s - 30)
        if mu is None: continue
        mu = min(0.99, max(0.01, mu))
        fu = fill(0, s); fd = fill(1, s)
        rows.append(dict(w=w, s=s, up=rec['up'], z=z, zA=zA, zT=zT, m5=mom(5), m15=mom(15), m30=mom(30), m60=mom(60),
                         tb15=tb(15), tb60=tb(60), mu=mu, dmu=(mu - mu_old) if mu_old is not None else 0.0,
                         pf30=flow(s - 30, s), T=T,
                         fu=fu, fd=fd, xu30=sellfill(0, s + 31), xd30=sellfill(1, s + 31), xu60=sellfill(0, s + 61), xd60=sellfill(1, s + 61),
                         mu30=poly_up(s + 25, s + 35), fu10=fill(0, s, 10), fd10=fill(1, s, 10),
                         xu70=sellfill(0, s + 70), xd70=sellfill(1, s + 70),
                         msu1=minsell(0, s + 1, s + 31), msd1=minsell(1, s + 1, s + 31), msu10=minsell(0, s + 10, s + 40), msd10=minsell(1, s + 10, s + 40)))
    return rows
if __name__ == '__main__':
    out = []
    for rec in load(sys.argv[1]): out += build(rec)
    json.dump(out, open(sys.argv[2], 'w'))
    print(len(out), 'rows from', sys.argv[1])
