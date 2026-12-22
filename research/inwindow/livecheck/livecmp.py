"""Live-vs-test check for the in-window model.
For every check the live page logged (/tmp/t/checks_live.jsonl), rebuild the same check offline the way the model was
tested (research/inwindow/feats.py: Polymarket UP price from TRADES, Binance 1 s klines) and compare inputs, the
model's chance and the call decision. The page uses order-book mids instead of trades, which is the main difference."""
import json, math, subprocess, sys, time
sys.path.insert(0, '/mnt/project-files/btc5m-terminal/research/inwindow')
import feats

def get(u):
    for _ in range(4):
        r = subprocess.run(['curl', '-s', '-m', '30', u], capture_output=True, text=True)
        try: return json.loads(r.stdout)
        except Exception: time.sleep(1)
    return None

def fetch(w):
    ev = get(f'https://gamma-api.polymarket.com/events?slug=btc-updown-5m-{w}&_={int(time.time())}')
    if not ev: return None
    m = ev[0]['markets'][0]
    try: op = [float(x) for x in json.loads(m['outcomePrices'])]
    except Exception: op = [0.5, 0.5]
    up = 1 if op[0] == 1.0 else 0 if op[1] == 1.0 else None
    k = get(f'https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1s&limit=1000&startTime={(w-120)*1000}&endTime={(w+300)*1000-1}')
    bn = [[x[0] // 1000 - w, float(x[4]), float(x[5]), float(x[9])] for x in k]
    agg = {}; cur = None
    for _ in range(30):
        d = get(f'https://data-api.polymarket.com/v2/trades?conditionId={m["conditionId"]}&limit=1000' + (f'&cursor={cur}' if cur else ''))
        if not d or 'data' not in d: break
        for t in d['data']:
            s = t['timestamp'] - w
            if s < -30 or s >= 300: continue
            key = f"{s},{t['outcome_index']},{0 if t['side']=='BUY' else 1}"
            a = agg.setdefault(key, [9, 0, 0.0, 0.0])
            p, z = float(t['price']), float(t['size'])
            a[0] = min(a[0], p); a[1] = max(a[1], p); a[2] += p * z; a[3] += z
        if not d['data'] or min(x['timestamp'] for x in d['data']) < w - 30 or not d['pagination'].get('has_more'): break
        cur = d['pagination']['next_cursor']
    return {'w': w, 'up': up if up is not None else -1, 'bn': bn,
            'tr': {k2: [v[0], v[1], round(v[2] / v[3], 5) if v[3] else None, round(v[3], 2)] for k2, v in agg.items()}}

M = json.load(open('/mnt/project-files/btc5m-terminal/research/inwindow/inwin_model_ship.json'))
lg = lambda p: math.log(p / (1 - p)); fee = lambda p: 0.05 * p * (1 - p)
def p_up(r):
    tf = r['T'] / 300
    x = dict(lmu=lg(r['mu']), z=r['z'], m5=r['m5'], m15=r['m15'], m30=r['m30'], m60=r['m60'], tb15=r['tb15'], tb60=r['tb60'],
             dmu10=r['dmu'] * 10, tf=tf, lmu_tf=lg(r['mu']) * tf, z_tf=r['z'] * tf)
    e = M['b0'] + sum(w * x[k] for k, w in zip(M['keys'], M['w']))
    return 1 / (1 + math.exp(-e))
def call(pu, mu):
    if not (0.02 < mu < 0.98): return 0
    for d, pm, mk in ((1, pu, mu), (-1, 1 - pu, 1 - mu)):
        if pm - (mk + fee(mk)) >= 0.15 and 0.55 <= mk < 0.85: return d
    return 0

live = {}
for l in open(sys.argv[1] if len(sys.argv) > 1 else '/tmp/t/checks_live.jsonl'):
    c = json.loads(l)
    if 'w' in c and not c.get('err') and c.get('pUp') is not None: live[(c['w'] // 1000, c['s'])] = c
now = time.time()
wins = sorted({w for w, s in live if w + 300 + 420 < now})
print(f'live checks logged: {len(live)} in {len({w for w, s in live})} windows; comparing {len(wins)} finished windows')
rows = []
for w in wins:
    rec = fetch(w)
    if not rec: continue
    for r in feats.build(rec):
        L = live.get((w, r['s']))
        if not L: continue
        po = p_up(r)
        rows.append(dict(w=w, s=r['s'], mu_live=L['mu'], mu_test=r['mu'], p_live=L['pUp'], p_test=po,
                         z_live=L['x']['z'], z_test=r['z'], call_live=L.get('call', call(L['pUp'], L['mu'])), call_test=call(po, r['mu'])))
json.dump(rows, open((sys.argv[2] if len(sys.argv) > 2 else '/tmp/iw/livecmp_rows.json'), 'w'))
if rows:
    import numpy as np
    a = lambda k: np.array([x[k] for x in rows])
    dmu, dp, dz = np.abs(a('mu_live') - a('mu_test')), np.abs(a('p_live') - a('p_test')), np.abs(a('z_live') - a('z_test'))
    print(f'checks compared: {len(rows)}')
    print(f'Polymarket UP price, page (book mid) vs test (trades): median gap {100*np.median(dmu):.1f} pts, 90th pct {100*np.percentile(dmu,90):.1f}, max {100*dmu.max():.1f}')
    print(f'BTC move z: median gap {np.median(dz):.3f}, max {dz.max():.3f}')
    print(f'model chance: median gap {100*np.median(dp):.1f} pts, 90th pct {100*np.percentile(dp,90):.1f}, max {100*dp.max():.1f}')
    cl, ct = a('call_live'), a('call_test')
    print(f'call decisions: same {np.mean(cl == ct)*100:.1f}% | page called {int((cl!=0).sum())} checks, test {int((ct!=0).sum())}, both same side {int(((cl!=0)&(cl==ct)).sum())}')
    for x in rows:
        if x['call_live'] != x['call_test']: print('  differs:', x)
