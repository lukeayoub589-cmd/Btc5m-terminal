"""Forecast check: chance BTC finishes above the price to beat, at points in the window, vs real results.
Forecasters: Polymarket (10 s trade-weighted UP price), inwin-1 (the page's in-window model), BTC-only (distance
to the price to beat with the 60 s settlement average, Binance 1 s minus a rolling basis). Also a finish-price
range (centre + spread) checked against the official final price."""
import json, math, sys, numpy as np
from math import erf, sqrt, log
sys.path.insert(0, '/tmp/sc')
PAGE = 1
Phi = lambda x: 0.5 * (1 + erf(x / sqrt(2)))
M = json.load(open('/mnt/project-files/btc5m-terminal/research/inwindow/inwin_model_ship.json')); B0, WV = M['b0'], np.array(M['w'])
lg = lambda p: log(p / (1 - p))
FIN = {int(k): v for k, v in json.load(open('/tmp/sc/fin.json')).items()}
files = ['aug_a1', 'aug_a2', 'aug_a3', 'aug_a4', 'hold_all', 'test_oct', 'test_nov', 'train']
D = [np.load(f'/tmp/sc/arr/{f}.npz') for f in files]
X = {k: np.concatenate([d[k] for d in D]) for k in ('w', 'up', 'ptb', 'mN', 'mD', 'bc', 'bv', 'bb')}
order = np.argsort(X['w']); X = {k: v[order] for k, v in X.items()}
S = [10, 30, 60, 90, 120, 150, 180, 210, 240, 255, 270, 285]
rows = []; hist = []
for i in range(len(X['w'])):
    w = int(X['w'][i]); bc = X['bc'][i]; ptb = float(X['ptb'][i]); up = int(X['up'][i])
    g = lambda r: bc[r + 120]
    if not (g(-1) == g(-1)): continue
    bopen = bc[119] if PAGE else np.nanmean(bc[60:120])
    if len(hist) >= 5:
        hb = np.array(hist[-20:]); basis = float(np.median(hb)); sb = max(1.0, 1.4826 * float(np.median(np.abs(hb - basis))))
    else: basis = None
    if bopen == bopen: hist.append(bopen - ptb)
    if basis is None: continue
    cm = np.concatenate([[0], np.cumsum(X['mN'][i])]); cd = np.concatenate([[0], np.cumsum(X['mD'][i])])
    cv = np.concatenate([[0], np.cumsum(X['bv'][i])]); cb = np.concatenate([[0], np.cumsum(X['bb'][i])])
    mu_avg = lambda a, b: (cm[b + 30] - cm[a + 30]) / (cd[b + 30] - cd[a + 30]) if cd[b + 30] - cd[a + 30] > 0 else None
    rets = np.nan_to_num(np.diff(np.log(bc)))
    fin = FIN.get(w)
    for s in S:
        pc = g(s - 1)
        r = rets[s - 120 + 119: s - 1 + 120]
        sig = max(float(np.std(r)), 1e-6); T = 300 - s
        mu = mu_avg(s - 10, s)
        if mu is None or pc != pc: continue
        mu = min(0.99, max(0.01, mu)); old = mu_avg(s - 40, s - 30) if s >= 40 else None; dmu = 0 if old is None else mu - old
        z = log(pc / g(-1)) / (sig * sqrt(T))
        mom = lambda k: log(pc / g(s - 1 - k)) / (sig * sqrt(k))
        tb = lambda k: ((cb[s + 120] - cb[s - k + 120]) / (cv[s + 120] - cv[s - k + 120]) - 0.5) if cv[s + 120] - cv[s - k + 120] > 0 else 0
        tf = T / 300
        x = np.array([lg(mu), z, mom(5), mom(15), mom(30), mom(60), tb(15), tb(60), dmu * 10, tf, lg(mu) * tf, z * tf])
        p_in = 1 / (1 + math.exp(-(B0 + WV @ x)))
        # BTC-only finish model on Chainlink's scale: final = mean of seconds 240..299.
        sd1 = sig * pc  # $ per second
        now_cl = pc - basis
        if s <= 240:
            centre = now_cl; var = sd1 ** 2 * ((240 - s) + 60 / 3)
        else:
            known = [g(u) - basis for u in range(240, s)]
            m = 300 - s
            centre = (sum(known) + now_cl * m) / 60; var = sd1 ** 2 * m ** 3 / (3 * 60 ** 2)
        sd = sqrt(var + sb ** 2)
        p_d = min(0.999, max(0.001, Phi((centre - ptb) / sd)))
        rows.append(dict(w=w, s=s, y=up, mkt=mu, inw=p_in, dist=p_d, c=centre, sd=sd, sdb=sqrt(var), fin=fin, ptb=ptb))
json.dump(rows, open('/tmp/sc/fc_rows_page.json' if PAGE else '/tmp/sc/fc_rows.json', 'w'))
print(len(rows), 'rows')
