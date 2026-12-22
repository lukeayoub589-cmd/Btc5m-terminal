"""Pre-open Polymarket trades for each window: per-second aggregates for [-150, 0) s, per outcome and side.
usage: fetch_pre.py START END OUT.jsonl"""
import json, subprocess, sys, datetime as dt, threading
from concurrent.futures import ThreadPoolExecutor
def get(u):
    for _ in range(4):
        r = subprocess.run(['curl', '-s', '-m', '30', u], capture_output=True, text=True)
        try: return json.loads(r.stdout)
        except Exception: pass
    return None
ts = lambda s: int(dt.datetime.strptime(s, '%Y-%m-%d').replace(tzinfo=dt.timezone.utc).timestamp())
wins = list(range(ts(sys.argv[1]), ts(sys.argv[2]), 300))
done = set()
try:
    for l in open(sys.argv[3]): done.add(json.loads(l)['w'])
except FileNotFoundError: pass
lock = threading.Lock(); out = open(sys.argv[3], 'a')
def one(w):
    if w in done: return
    ev = get(f'https://gamma-api.polymarket.com/events?slug=btc-updown-5m-{w}')
    if not ev: return
    m = ev[0]['markets'][0]
    try: op = [float(x) for x in json.loads(m['outcomePrices'])]
    except Exception: return
    if sorted(op) != [0.0, 1.0]: return
    agg = {}; cur = None
    for _ in range(40):
        d = get(f'https://data-api.polymarket.com/v2/trades?conditionId={m["conditionId"]}&limit=1000' + (f'&cursor={cur}' if cur else ''))
        if not d or 'data' not in d: return
        for t in d['data']:
            s = t['timestamp'] - w
            if s < -150 or s >= 0: continue
            key = f"{s},{t['outcome_index']},{0 if t['side']=='BUY' else 1}"
            a = agg.setdefault(key, [9, 0, 0.0, 0.0])
            p, z = float(t['price']), float(t['size'])
            a[0] = min(a[0], p); a[1] = max(a[1], p); a[2] += p * z; a[3] += z
        if not d['data'] or min(x['timestamp'] for x in d['data']) < w - 150 or not d['pagination'].get('has_more'): break
        cur = d['pagination']['next_cursor']
    rec = {'w': w, 'up': 1 if op[0] == 1.0 else 0, 'tr': {k: [v[0], v[1], round(v[2] / v[3], 5) if v[3] else None, round(v[3], 2)] for k, v in agg.items()}}
    with lock: out.write(json.dumps(rec, separators=(',', ':')) + '\n'); out.flush()
with ThreadPoolExecutor(12) as ex: list(ex.map(one, wins))
print('done')
