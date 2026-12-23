"""Compact per-second arrays per window for scalp research. s = -30..299 (index s+30) for Polymarket, -120..299 for Binance.
UP ask obs = taker BUY UP or 1 - taker SELL DOWN; UP bid obs = taker SELL UP or 1 - taker BUY DOWN (books mirror).
typ = mean of available vwaps; hi/lo = extreme trade prices. NaN = no trade that second."""
import json, sys, numpy as np
N = 330; NB = 420
rows = []
W, UP, PTB = [], [], []
A = {k: [] for k in ('aT', 'aH', 'aL', 'bT', 'bL', 'bH', 'mN', 'mD', 'bc', 'bv', 'bb')}
for line in open(sys.argv[1]):
    r = json.loads(line)
    if not r.get('ptb') or not r.get('bn') or not r.get('tr'): continue
    aT = np.full(N, np.nan); aH = np.full(N, np.nan); aL = np.full(N, np.nan); bT = np.full(N, np.nan); bL = np.full(N, np.nan); bH = np.full(N, np.nan)
    mN = np.zeros(N); mD = np.zeros(N)
    tr = {}
    for k, v in r['tr'].items():
        s, o, side = map(int, k.split(','))
        if -30 <= s < 300 and v[2] is not None: tr[(s, o, side)] = v
    for s in range(-30, 300):
        i = s + 30
        a = []; b = []
        x = tr.get((s, 0, 0))
        if x: a.append((x[2], x[0], x[1]))
        x = tr.get((s, 1, 1))
        if x: a.append((1 - x[2], 1 - x[1], 1 - x[0]))
        x = tr.get((s, 0, 1))
        if x: b.append((x[2], x[0], x[1]))
        x = tr.get((s, 1, 0))
        if x: b.append((1 - x[2], 1 - x[1], 1 - x[0]))
        if a: aT[i] = np.mean([y[0] for y in a]); aL[i] = min(y[1] for y in a); aH[i] = max(y[2] for y in a)
        if b: bT[i] = np.mean([y[0] for y in b]); bL[i] = min(y[1] for y in b); bH[i] = max(y[2] for y in b)
        for o in (0, 1):
            for side in (0, 1):
                x = tr.get((s, o, side))
                if x:
                    p = x[2] if o == 0 else 1 - x[2]
                    mN[i] += p * x[3]; mD[i] += x[3]
    bc = np.full(NB, np.nan); bv = np.zeros(NB); bb = np.zeros(NB)
    for x in r['bn']:
        j = x[0] + 120
        if 0 <= j < NB: bc[j] = x[1]; bv[j] = x[2]; bb[j] = x[3]
    # forward fill closes
    last = np.nan
    for j in range(NB):
        if np.isnan(bc[j]): bc[j] = last
        else: last = bc[j]
    W.append(r['w']); UP.append(r['up']); PTB.append(r['ptb'])
    for k, v in zip(A, (aT, aH, aL, bT, bL, bH, mN, mD, bc, bv, bb)): A[k].append(v.astype(np.float32) if k not in ('bc',) else v)
np.savez_compressed(sys.argv[2], w=np.array(W), up=np.array(UP), ptb=np.array(PTB), **{k: np.array(v) for k, v in A.items()})
print(sys.argv[1], len(W))
