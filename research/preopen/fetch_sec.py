# For every 5m window open n (Nov 20 - Dec 22), fetch Binance 1s klines for [n-60s, n-20s): the part of the last
# minute that is known 20 s before the open. Saves {n: [o, h, l, c, v, bv]}.
import json, subprocess, sys, os
from concurrent.futures import ThreadPoolExecutor
k = json.load(open('/tmp/oos/ho.json'))
start = 1795132800000  # Nov 20 00:00 UTC
opens = sorted({x['t'] for x in k if x['t'] % 300000 == 0 and x['t'] >= start})
out_p = '/tmp/pre/sec.json'
out = json.load(open(out_p)) if os.path.exists(out_p) else {}
todo = [n for n in opens if str(n) not in out]
print('windows', len(opens), 'todo', len(todo), file=sys.stderr)
def job(n):
    u = f'https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1s&startTime={n-60000}&endTime={n-20001}&limit=40'
    for _ in range(3):
        r = subprocess.run(['curl', '-s', '-m', '15', u], capture_output=True, text=True).stdout
        try:
            a = json.loads(r)
            if isinstance(a, list): break
        except Exception: a = None
    if not a: return n, None
    return n, [float(a[0][1]), max(float(x[2]) for x in a), min(float(x[3]) for x in a), float(a[-1][4]), sum(float(x[5]) for x in a), sum(float(x[9]) for x in a), len(a), a[-1][0]]
with ThreadPoolExecutor(16) as ex:
    for i, (n, v) in enumerate(ex.map(job, todo)):
        if v: out[str(n)] = v
        if i % 1000 == 0: print(i, file=sys.stderr); json.dump(out, open(out_p, 'w'))
json.dump(out, open(out_p, 'w')); print('saved', len(out), file=sys.stderr)
