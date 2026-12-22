# Clean before-open test (Dec 22 2026)

Question: does buying the call's side in the last 20 s before a window opens make money after fees, at prices that were really available?

Method (no look-ahead):
1. `fetch_sec.py`: Binance 1 s klines for [open − 60 s, open − 20 s) for every window Nov 20–Dec 22 (9,311 windows).
2. `oos_pre.js`: the current engine, evaluated like the live page's next-window preview: the last minute is known only up to −20 s and treated as closed at that price. A call = B or better with no blocking filter (the odds check is done in step 3).
3. `pre_price.py`: every real trade on our side (data-api `/v2/trades`, BUY of our outcome) between −20 s and the open; official result from Gamma.
4. `report.py`: ROI after the taker fee 0.05·p·(1−p), no extra delay. Output in `results_dec22.txt`.

Result: 1,089 calls, 59.9% won. ROI +2.7% (first trade after the signal), +1.4% (median trade), −2.3% (80th percentile), each about ±5%. Buying only at or under the page's max price: −3.6% at the median trade. After the open: +0.2% median, −5.0% cautious. **No edge after fees.**

Caveats: trade records include maker fills (real prices, not pure asks); filters and settings were chosen on this same period, which would flatter the result, not hurt it.
