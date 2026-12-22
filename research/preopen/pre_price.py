# Price the pre-open calls (signal at -20 s) at real Polymarket trades on our side between -20 s and the open.
import json, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, 'research'); import trades
rows = json.load(open(sys.argv[1])); oc = json.load(open('/tmp/oos/all_out.json'))
act = [r for r in rows if r['act']]
get = lambda u: json.loads(subprocess.run(['curl', '-s', '-m', '30', u], capture_output=True, text=True).stdout or 'null')
meta = {}
for i in range(0, len(act), 40):
    q = ''.join(f"&slug=btc-updown-5m-{r['t']//1000}" for r in act[i:i+40])
    for ev in get(f'https://gamma-api.polymarket.com/events?limit=50{q}&_=1') or []:
        m = ev['markets'][0]
        meta[int(ev['slug'].rsplit('-', 1)[1])] = {'cid': m['conditionId'], 'res': m.get('outcomePrices')}
print('meta', len(meta), file=sys.stderr)
def job(r):
    W = r['t'] // 1000; m = meta.get(W)
    if not m: return None
    T, err = trades.window_trades(m['cid'], W, W - 30)
    side = 'Up' if r['dir'] > 0 else 'Down'
    buys = [(x['timestamp'] - W, x['price'], x['size']) for x in T if x['side'] == 'BUY' and x['outcome'] == side and -30 <= x['timestamp'] - W < 45]
    o = oc.get(str(W)); win = None
    if o and o.get('win') is not None: win = (o['win'] == r['dir'])
    elif m['res']:
        p = json.loads(m['res'])
        if p in (['1', '0'], ['0', '1']): win = ((p[0] == '1') == (r['dir'] > 0))
    return {**r, 'win': win, 'buys': buys, 'err': err}
with ThreadPoolExecutor(10) as ex: res = [x for x in ex.map(job, act) if x]
json.dump(res, open(sys.argv[2], 'w'))
print('done', len(res), sum(1 for x in res if x['win'] is not None), file=sys.stderr)
