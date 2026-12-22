"""Score the comparison thread's pre-open fade rule ONCE on the untouched hold-out Sep 20-Oct 17 2026.
Rule (fixed by them beforehand): at open-120 s lead-2 model, call if |pUp-0.5| >= 0.045; otherwise at open-60 s
lead-1 model, call if |pUp-0.5| >= 0.05. Price: first real taker buy on our side at signal+12 s or later
(through the open and into the window if needed, so no call is skipped), and signal+1 s for a fast fill.
Fee 0.05*p*(1-p). Every call counted."""
import json, math, numpy as np
M = json.load(open('/mnt/project-files/tool-comparison/preopen_fade_model.json'))
K = json.load(open('k1m_hold.json')); idx = {k[0]: i for i, k in enumerate(K)}
C = [float(k[4]) for k in K]; V = [float(k[5]) for k in K]; B = [float(k[9]) for k in K]
fee = lambda p: 0.05 * p * (1 - p)
def fade(n, m):
    lr = lambda a, b: math.log(C[a] / C[b])
    vol = lambda h: math.sqrt(sum(lr(j, j - 1) ** 2 for j in range(n - h + 1, n + 1)) / h)
    s = max(vol(60), 1e-6); sd = vol(1440); cl = lambda x: max(-4, min(4, x))
    z = [cl(lr(n, n - h) / (s * math.sqrt(h))) for h in (1, 3, 5, 10, 15, 30, 60)]
    ex = lambda x: math.copysign(max(abs(x) - 1.5, 0), x)
    tb = lambda h: sum(B[j] for j in range(n - h + 1, n + 1)) / max(sum(V[j] for j in range(n - h + 1, n + 1)), 1e-9) - .5
    x = z + [ex(z[3]), ex(z[2]), z[3] * math.log(s / sd), tb(5), tb(15)]
    e = m['b'][0] + sum((v - m['mean'][k]) / m['sd'][k] * m['b'][k + 1] for k, v in enumerate(x))
    return 1 / (1 + math.exp(-e))
# check against their test vectors where bars are available
pre = {}
for f in ('data/hold_pre1.jsonl', 'data/hold_pre2.jsonl', 'data/hold_pre3.jsonl', 'data/hold_pre4.jsonl'):
    for l in open(f): r = json.loads(l); pre[r['w']] = r
inw = {}
for l in open('data/hold_all.jsonl'): r = json.loads(l); inw[r['w']] = r['tr']
def first_buy(w, o, t0):
    # first second >= t0 (relative to open) with a taker BUY on outcome o; pre-open data, then in-window data
    for src, a, b in ((pre[w]['tr'], max(t0, -150), 0), (inw.get(w, {}), max(t0, -30), 300)):
        for s in range(a, b):
            v = src.get(f'{s},{o},0')
            if v: return v, s
    return None, None
calls = []
for w, rec in sorted(pre.items()):
    out = None
    for lead, edge in ((2, 0.045), (1, 0.05)):
        bar_open = (w - lead * 60 - 60) * 1000
        n = idx.get(bar_open)
        if n is None or n < 1441: continue
        p = fade(n, M['leads'][str(lead)])
        if abs(p - 0.5) >= edge: out = (lead, p); break
    if not out: continue
    lead, p = out; d = 1 if p > 0.5 else -1; o = 0 if d > 0 else 1; ps = p if d > 0 else 1 - p
    sig = -lead * 60
    win = (rec['up'] == 1) == (d > 0)
    row = {'w': w, 'lead': lead, 'p': ps, 'win': win}
    for lab, lag in (('fast', 1), ('human', 12)):
        v, sec = first_buy(w, o, sig + lag)
        row[lab] = (v[2], v[1], sec) if v else None
    calls.append(row)
days = len(pre) / 288
def rep(lab, cautious=False, capped=False):
    r = []
    for c in calls:
        f = c[lab]
        if not f: continue
        px = f[1] if cautious else f[0]; cost = px + fee(px)
        if capped and cost >= c['p']: continue
        r.append((1 / cost - 1) if c['win'] else -1.0)
    a = np.array(r); bs = [np.mean(np.random.default_rng(i).choice(a, len(a))) for i in range(500)]
    return f"n={len(a)} ({len(a)/days:.1f}/day) won {100*np.mean(a>0):.1f}% ROI {100*a.mean():+.1f}% (90% range {100*np.percentile(bs,5):+.1f} to {100*np.percentile(bs,95):+.1f})"
print(f'hold-out windows {len(pre)} ({days:.1f} days); calls {len(calls)}; lead 2: {sum(c["lead"]==2 for c in calls)}, lead 1: {sum(c["lead"]==1 for c in calls)}; won {100*np.mean([c["win"] for c in calls]):.1f}%')
print('unpriced calls (no taker buy on our side before the window ended):', sum(1 for c in calls if not c['human']))
avg = lambda lab: 100 * np.mean([c[lab][0] for c in calls if c[lab]])
print(f'avg price: fast {avg("fast"):.1f}c, human {avg("human"):.1f}c')
for lab in ('fast', 'human'):
    print(f'{lab:5s} typical  ', rep(lab)); print(f'{lab:5s} cautious ', rep(lab, True)); print(f'{lab:5s} only if cost < model chance', rep(lab, False, True))
