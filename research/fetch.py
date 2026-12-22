"""Download BTCUSDT 1m candles from a Binance REST host.
usage: python fetch.py HOST [START_YYYY-MM-DD END_YYYY-MM-DD] [OUT]
Without dates it fetches the last 30 days into real.json."""
import json, urllib.request, time, sys, datetime as dt
host = sys.argv[1]
if len(sys.argv) >= 4:
    ts = lambda s: int(dt.datetime.strptime(s, '%Y-%m-%d').replace(tzinfo=dt.timezone.utc).timestamp() * 1000)
    start, end = ts(sys.argv[2]), ts(sys.argv[3])
    out_path = sys.argv[4] if len(sys.argv) > 4 else 'real.json'
else:
    end = int(time.time() * 1000) // 60000 * 60000; start = end - 30 * 86400 * 1000
    out_path = 'real.json'
out = []; t = start
while t < end:
    u = f"https://{host}/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=1000&startTime={t}"
    k = json.load(urllib.request.urlopen(u, timeout=20))
    if not k: break
    for r in k:
        if r[6] < end: out.append({"t": r[0], "o": float(r[1]), "h": float(r[2]), "l": float(r[3]), "c": float(r[4]), "v": float(r[5]), "bv": float(r[9]), "closed": True})
    t = k[-1][0] + 60000
json.dump(out, open(out_path, 'w')); print(len(out), out[0]['c'], out[-1]['c'])
