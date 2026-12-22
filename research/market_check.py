"""Price check: what did Polymarket charge for the side we picked? For each actionable call in a rows file
(oos_dump.js output) it fetches the Up token's 1-minute price history (data-api v2) and scores P&L
buying at (a) 60 s before the open and (b) the open, plus an assumed 1c spread and the taker fee.
WARNING: prices-history stamps each price at the START of its bucket. 'pre' is therefore from before the signal exists
(it needs BTC data up to the open), so its ROI is INVALID and is kept only to show the earlier mistake. 'first' is the open.
usage: python market_check.py ROWS.json OUTCOMES.json [SINCE_UNIX]"""
import json, subprocess, sys
rows = json.load(open(sys.argv[1])); oc = json.load(open(sys.argv[2])); since = int(sys.argv[3]) if len(sys.argv) > 3 else 0
act = [r for r in rows if r['act'] and r['t'] // 1000 >= since and oc.get(str(r['t'] // 1000), {}).get('win')]
get = lambda u: json.loads(subprocess.run(['curl', '-s', '-m', '30', u], capture_output=True, text=True).stdout or 'null')
tok = {}
for i in range(0, len(act), 40):
    q = ''.join(f"&slug=btc-updown-5m-{r['t'] // 1000}" for r in act[i:i + 40])
    for ev in get(f'https://gamma-api.polymarket.com/events?limit=50{q}') or []:
        tok[int(ev['slug'].rsplit('-', 1)[1])] = json.loads(ev['markets'][0]['clobTokenIds'])[0]
fee = lambda p: 0.05 * p * (1 - p)
res = {'pre': [], 'first': []}
for r in act:
    w = r['t'] // 1000; t = tok.get(w)
    if not t: continue
    h = (get(f'https://data-api.polymarket.com/v2/prices-history?tokenId={t}&start={w - 60}&end={w + 60}&bucketSeconds=60') or {}).get('data') or []
    px = {d['timestamp']: d['price'] for d in h}
    win = oc[str(w)]['win'] == r['dir']
    for k, ts in (('pre', w - 60), ('first', w)):
        if ts not in px: continue
        p = px[ts] if r['dir'] > 0 else 1 - px[ts]
        p = min(0.99, p + 0.01)  # pay the spread
        c = p + fee(p); res[k].append((win, c, r['grade']))
for k, L in res.items():
    if not L: print(k, 'no data'); continue
    n = len(L); w = sum(x[0] for x in L); cost = sum(x[1] for x in L) / n
    pnl = sum((1 / c - 1) if win else -1 for win, c, g in L)
    print(f"{k:5s}: n={n} hit {100*w/n:.1f}% avg cost {100*cost:.1f}c  ROI per $1 staked {100*pnl/n:+.1f}%")
    for g in ['A+', 'A', 'B']:
        G = [x for x in L if x[2] == g]
        if G: print(f"   {g}: n={len(G)} hit {100*sum(x[0] for x in G)/len(G):.1f}% cost {100*sum(x[1] for x in G)/len(G):.1f}c ROI {100*sum((1/c-1) if wn else -1 for wn,c,_ in G)/len(G):+.1f}%")
