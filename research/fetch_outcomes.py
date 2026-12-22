"""Download official Polymarket results for BTC 5m Up/Down windows (Chainlink priceToBeat, finalPrice, winner).
usage: python fetch_outcomes.py START_YYYY-MM-DD END_YYYY-MM-DD OUT.json   (uses curl for the proxy-friendly fetch)"""
import json, subprocess, sys, datetime as dt
ts = lambda s: int(dt.datetime.strptime(s, '%Y-%m-%d').replace(tzinfo=dt.timezone.utc).timestamp())
start, end, out_path = ts(sys.argv[1]), ts(sys.argv[2]), sys.argv[3]
wins = list(range(start, end, 300)); out = {}
for i in range(0, len(wins), 40):
    q = ''.join(f'&slug=btc-updown-5m-{w}' for w in wins[i:i + 40])
    r = subprocess.run(['curl', '-s', '-m', '30', f'https://gamma-api.polymarket.com/events?limit=50{q}'], capture_output=True, text=True)
    try: evs = json.loads(r.stdout)
    except Exception: continue
    for ev in evs:
        md = ev.get('eventMetadata') or {}; m = (ev.get('markets') or [{}])[0]
        try: p = [float(x) for x in json.loads(m.get('outcomePrices') or '[]')]
        except Exception: p = []
        win = 1 if p and p[0] > 0.99 else -1 if p and p[1] > 0.99 else None
        out[int(ev['slug'].rsplit('-', 1)[1])] = {'ptb': md.get('priceToBeat'), 'fin': md.get('finalPrice'), 'win': win}
json.dump(out, open(out_path, 'w')); print(len(out), sum(1 for v in out.values() if v['win']))
