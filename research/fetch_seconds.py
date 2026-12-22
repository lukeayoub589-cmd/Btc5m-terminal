"""Fetch Binance 1-second closes for the 120 s before every 5m window open.
usage: python fetch_seconds.py START_YYYY-MM-DD END_YYYY-MM-DD OUT.json"""
import json, subprocess, sys, datetime as dt
from concurrent.futures import ThreadPoolExecutor
ts = lambda s: int(dt.datetime.strptime(s, '%Y-%m-%d').replace(tzinfo=dt.timezone.utc).timestamp())
wins = list(range(ts(sys.argv[1]), ts(sys.argv[2]), 300))
def get(w):
    u = f'https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1s&limit=120&startTime={(w - 120) * 1000}&endTime={w * 1000 - 1}'
    for _ in range(3):
        r = subprocess.run(['curl', '-s', '-m', '20', u], capture_output=True, text=True)
        try:
            k = json.loads(r.stdout)
            if isinstance(k, list): return w, [[(x[0] // 1000) - w, float(x[4]), float(x[5]), float(x[9])] for x in k]
        except Exception: pass
    return w, None
out = {}
with ThreadPoolExecutor(10) as ex:
    for w, k in ex.map(get, wins):
        if k: out[w] = k
json.dump(out, open(sys.argv[3], 'w')); print(len(out), 'of', len(wins))
