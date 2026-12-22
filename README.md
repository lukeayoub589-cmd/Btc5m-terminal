# BTC 5m Up/Down terminal

A browser tool for Polymarket "Bitcoin Up or Down" 5-minute markets. Plain HTML/CSS/JS, no build step.

**Run it:** open `index.html` in Chrome/Firefox/Safari, or serve the folder (`npx serve .` / any static host). It pulls live BTC data straight from the exchange in your browser. Add `#demo` to the URL to force the simulated feed.

```
index.html          layout
css/styles.css      dark terminal theme, responsive grid
js/indicators.js    EMA, ATR, RSI, pivots, structure, order blocks, FVGs, liquidity sweeps
js/engine.js        confluence scoring, hard filters, grading, confidence, levels, signal lifecycle
js/data.js          Binance REST + WebSocket, failover, clock sync, simulator
js/preopen.js       paper test of pre-open calls at real asks, now and 600 ms later
js/poly.js          Polymarket market (Gamma), order books (CLOB), taker fees, official results
js/ui.js            rendering + canvas chart
js/app.js           15s loop, mode toggle, persistence
```

## Live data and the 15-second refresh

- Every 15 s, aligned to :00/:15/:30/:45 of exchange time, it fetches BTCUSDT 1m (200), 5m (300), 15m (200), 1h (120) klines and the top-100 order book.
- A WebSocket `aggTrade` stream keeps the price live between refreshes and checks invalidation on every tick.
- Failover order: `api.binance.com` → `data-api.binance.vision` → `api.binance.us` → Coinbase. `api.binance.com` refuses US IPs (HTTP 451), and the data-api mirror takes over automatically. This path was tested live. Coinbase has no taker-buy volume, so pressure is estimated from close location and down-weighted 30%. The primary source is retried hourly. If the live trade stream goes quiet for 4 s, the price is polled over REST every 2 s. The header also shows the price on Polymarket's Chainlink scale (Binance minus the latest published basis). The countdown ticks 4 times a second and rounds up, like Polymarket's timer.
- Clock is synced to the exchange's server time each minute so the window boundaries match Polymarket's.
- Every candle set is validated (count, monotonic time, finite prices, not lagging). If every source fails on first load, the page switches to a simulated feed with a banner, and it probes the live feed again every 4th cycle.
- Zones, pivots and sweeps are detected on **closed candles only** (no repainting). The live price is used for reactions, distance and invalidation.

## Polymarket odds, fees and settlement

- **Market:** the current window's market is `btc-updown-5m-<window start, unix seconds>` on `gamma-api.polymarket.com/events?slug=…`. It gives the Up/Down CLOB token ids, the fee schedule and, once published, `eventMetadata.priceToBeat` and `finalPrice`.
- **Odds:** both order books come from `clob.polymarket.com/book?token_id=…` every 5 s and at every 15 s evaluation. The price shown is the average fill for your stake (walking the asks), or the best ask if the book is thinner than your stake.
- **Fee:** taker fee per share = `rate × p × (1 − p)`, read from the market's `feeSchedule` (currently rate 0.05, exponent 1, so 1.25¢ a share at 50¢). Makers pay nothing.
- **Edge gate:** a call is made only when `P(win) − (price + fee) ≥ min edge` (default 1¢, set under "Odds & alert settings"). P(win) is the model's calibrated win chance (below), combined with the distance to the price to beat. With no live odds you can type the UP price by hand; with neither, no call is made.
- **All three hosts send `Access-Control-Allow-Origin: *`**, so this runs from any static page with no backend. Tested live on Dec 21 2026.
- **Chainlink:** Polymarket settles on Chainlink BTC/USD. Its public live Chainlink stream (`ws-live-data`) was retired in late 2026 and the replacement (PolyBolt) needs CLOB API keys, which must not go in a web page. So the terminal uses the Chainlink numbers Polymarket publishes: `priceToBeat` for the open (or the previous window's `finalPrice`, which is the same number), `finalPrice` for the close, and the official Up/Down result. Polymarket publishes these about 5–15 minutes after the window. While a window is live, distance is measured as Binance's move since its own open, which equals the Chainlink move as long as the Binance−Chainlink basis (median +$58) stays put.
- **Settlement order:** official Polymarket result → Chainlink open/final price → Binance 5m candle (only after 30 minutes with nothing from Polymarket). Binance's verdict is stored alongside, and the page counts how often it disagreed.

## Action panel (top of the page)

One answer for right now, updated twice a second:
- **BUY UP / BUY DOWN** while a call is live, with **"Pay up to"**: the highest price where the calibrated win chance still beats price + taker fee by your minimum edge (solves p + r·p(1−p) = P(win) − min edge). If the market has already moved past it, it switches to **TOO LATE** so you don't chase.
- **GET READY: UP/DOWN** in the last 40 s before a window opens when the provisional call is B or better, with the next market's live price (its book is read every 2 s), so you can buy before the jump. In the last 30 s the header also shows a compact countdown: `Next UP B · 0:12 · edge +3.1¢`.
- **OPEN: UP/DOWN** in the first seconds of the new window: the panel and odds switch to the new market instantly (the market was preloaded during GET READY) and the max price stays on screen until the first live evaluation confirms or drops the call.
- The max price is large and colour-coded: green while the current price is 2¢+ under it, amber within 2¢, red above it.
- **WAIT** lists every check that blocked the call, with its detail (e.g. `blocked: 15m/1h not opposing (HTF -0.73); price and odds fresh (trade 12s · book 0.4s)`).
- **Open on Polymarket** goes straight to the right market (the next one during GET READY).
- **Buy/sell pressure**: taker buy vs sell share over the last 5 minutes and the order-book imbalance near the price. This is context. The model already uses it, and it *fades* it: heavy buying at this horizon slightly favours DOWN.
- Near-settled sides (under 5¢ or over 95¢) never show an edge or pass the odds gate.
- If the market prices our side more than 15¢ below our win chance, the call is blocked as "market strongly disagrees": Polymarket traders see the live Chainlink price and we don't. In the priced history, 85 of 90 calls cost 55¢ or more in the first minute, so a real call almost never looks like that.

## Live log, P&L and alerts

- Every call records the side's price, fee, all-in cost, P(win) and edge at the moment it fired. Once settled, P&L is `stake / cost − stake` for a win and `−stake` for a loss (stake set in the settings, default $10). The stats strip shows hit rate vs break-even, P&L and ROI, hit rate by grade, and how many Chainlink-settled calls Binance would have scored differently. Copy CSV exports all of it.
- **Paper fills:** each call records the best ask when it fired (*Signal*) and the price your stake actually gets walking the order book plus the taker fee (*Paper fill*); P&L uses the paper fill. A second column (*+600ms*) re-reads the book 600 ms later, as if your order arrived with that delay, and the stats strip shows P&L at that delayed price too.
- **Adaptive calibration:** win chance = 0.5 + k·model edge. k starts at the held-out 1.8× and blends toward what the last 80 settled live calls imply, weighted n/(n+60), hard-bounded to 1.4–2.2× (no change until 10 live calls). Shown in the stats strip. The minimum edge setting can't go below 0.5¢. Only the edge gate moves; the hard filters and signal cap never change.
- **Data freshness:** the header shows the age of the last Binance trade and the last Polymarket book read. New calls are blocked while either is over 10 s old.
- **Basis:** the footer of the odds panel shows the median Binance−Chainlink basis over the last 20 published windows and its spread (median abs deviation). When the spread is large the "clear of price to beat" filter widens (2.5× the spread, minimum $12).
- **Chart:** price to beat (solid amber, Binance scale), invalidation (red dashed; `inv?` before a call fires) and the nearest opposing zone (red band, for context).
- **Model freshness:** under the stats strip: training window, test window, coefficient date, and a "due for a refit" warning after 35 days.
- **Next-window preview:** in the last 40 s of each window the model runs on the live price as if the minute had closed, and the next window's order book (already listed) is read every 2 s, so you see the likely call, what that side costs right now and the edge, before the open. Whether this can be bought at a profit is unproven (see the correction under Results). In one live test the side the model picked went from ~50¢ before the open to 73¢ six seconds after it.
- **Alerts** (bell button): a heads-up chime when the preview shows A/A+ in the last 10 s, then a synthesized bird "tweet" tone, a browser notification, a vibration on phones, and the tab title change, for A and A+ calls issued in the first 45 s of a window. Turning alerts on asks for notification permission and unlocks audio. Browsers only alert while the page is open (it can be in a background tab).

## Trading logic (v3: trained on Polymarket's official results)

**Why it changed.** The v2 engine (fade momentum/pressure/gaps, trade held sweeps) was tuned on Binance candles. Scored against Polymarket's *official* Chainlink results on 208 days it never saw (May 1–Nov 20 2026), it won only **51.8%** (A+ 55.6%), about break-even after the fee, and Scalp won 48.5%. Binance's 5m candle disagrees with the official result in 8–12% of windows, and Binance trades ~$58 above Chainlink, so much of that edge was Binance-only noise.

**Direction model.** P(Up) at the window open is a logistic regression fitted on May–Oct 2026 (51,782 windows) against official results. Inputs, all known at the open and computed on closed candles only:

| Input | Weight |
|---|---|
| Last 1m Binance return (÷ 1m volatility) | **+0.146** (biggest: Chainlink's opening print lags the exchanges, so a fresh move tends to carry into the result) |
| Pressure factor (taker buys, CVD, book) | −0.159 (faded) |
| Liquidity sweep factor | +0.070 |
| HTF trend factor | −0.059 |
| Momentum factor | +0.053 |
| 5m return | −0.048 |
| Confluence score (standard weights) | +0.034 |
| 5-min taker-buy share | +0.032 |
| structure, 3m/15m/60m returns, OB, FVG | small (−0.024 … +0.008) |

**Grades** come from the model's edge |P − 50%|, with held-out (Nov–Dec) accuracy per band: **A+ ≥ 7 pts (72%)**, **A ≥ 5 (63%)**, **B ≥ 3 (59–63%)**, C ≥ 2 (54%), D ≥ 1, F. Confidence = edge ÷ 10 pts × 100. Win chance used by the odds gate = 50% + 1.8 × edge, capped at 70% (the model is under-confident: the true held-out edge was about 2.4× its own).

The factor table below is still computed every 15 s and shown on the page; the factors now feed the model instead of a hand-weighted sum.

| Factor | What it measures |
|---|---|
| Liquidity sweep | Wick through a confirmed swing high/low that closed back inside within the last 3 bars (5m) / 5 bars (1m), still holding |
| Volume/pressure | Taker-buy ratio (5×1m), 15-minute CVD, 5m volume expansion, book imbalance within ±0.15% |
| Momentum | 1m and 5m rate of change vs ATR, RSI exhaustion |
| Fair value gaps | Unfilled 3-candle imbalances ≥0.08×ATR |
| Structure | 5m HH/HL vs LH/LL, EMA9/21, break of structure |
| HTF trend | 15m EMA20/50 + slope + structure, 1h EMA20/50 |
| Order blocks | Last opposite candle before a ≥1.2×ATR displacement; unbroken |

## Filter change (Dec 22)

The "room to move" (opposing zone nearby) and "volatility floor" checks are now shown for information only. On Nov 20–Dec 20 official results (held out from training), B-or-better leans:

| | calls/day | hit rate |
|---|---|---|
| Old filters (all must pass) | 13.6 | 64.8% |
| Blocked only by room to move | 9.7 | 67.1% |
| Blocked only by volatility floor | 8.7 | 64.6% |
| **New: HTF conflict + chop + shock filters only** | **41.3** | **65.5%** (A+ 75.0%, A 68.1%, B 62.0%) |

Weekly hit rate with the new filters: 65%, 62%, 64%, 69%, 69%. These counts are before the odds check: a call still only fires while the side costs less than its max price, and only in the first 45 s.

## Price to beat

Polymarket's official price to beat (a Chainlink 60 s average ending at the open) appears on Gamma 1–5 minutes after the open. Until then the page estimates it: Binance 1 s closes averaged over the same 60 s, minus the median gap between that average and the official value over the last 20 windows. On 40 recent windows: median error $1.80, 90% within $3.40, worst $6.20; labelled "est. ±$5". Calls are blocked until either value is available, and results never settle on an estimate.

## Results against official Polymarket results

Full engine (model + every filter + the signal cap), evaluated at each window open:

| Period | Mode | Calls | Official hit rate | A+ | A | B |
|---|---|---|---|---|---|---|
| Nov 20–Dec 21 2026 (not trained on, **not clean**) | Standard | 379 | **64.6%** ±5.0 | 73.5% (68) | 68.8% (96) | 60.0% (215) |
| Nov 20–Dec 21 2026 (not trained on, not clean) | Scalp | 118 | 66.1% ±9.0 | 72% (18) | 75% (28) | 61% (72) |
| May–Nov 20 2026 (mostly training) | Standard | 2,789 | 56.9% | 61.0% | 57.7% | 55.4% |

**Not a clean out-of-sample result:** the filters and factors were designed on Nov 25–Dec 21 data, which overlaps this test, so 64.6% is probably too high. "Held out" elsewhere in this file only means the model's weights weren't trained on those days.

Month-by-month walk-forward (train on all earlier months, test the next) for model edge ≥ 3 pts: Jul 52.8%, Aug 48.7%, Sep 58.2%, Oct 61.1%, Nov 62.7%, Dec 63.5%. The effect has grown since late summer; it was absent in August.

**What Polymarket charged** (research/market_check.py, the 110 held-out Standard calls that still have price history):

| Buy at | Avg cost incl. 1¢ spread + fee | Hit | ROI per $1 |
|---|---|---|---|
| 60 s before the open (**invalid: before the signal existed**) | 54.8¢ | 65.5% | ~~+19.6%~~ |
| At the open | 65.0¢ | 65.5% | **+1.4%** |

**Correction, Dec 22 2026: the +19.6% is invalid.** `prices-history` stamps each price at the start of its minute, so the "last minute before the open" row bought 60 s before the open, while the signal uses BTC data up to the open. Checked on 120 recent windows: in-window prices track BTC at the start of their minute (correlation 0.81–0.87) better than at the end (0.65–0.73), and the price stamped 60 s before the open barely reflects the last minute's move (0.16) while the one stamped at the open does (0.80). So most of that move is already priced in at the open. Checked live too, in the 12:55 AM PT window on Dec 22: the price stamped 60 s before the open was 46¢; the live book was 46.5¢ at the start of that minute and 30.5¢ at its end. The +1.4% also assumes a 1¢ spread and no delay, on 110 calls, so it can't be told apart from zero. Whether any edge can be bought in the last 40 s is **unproven**. `js/preopen.js` now logs the real ask when each pre-open call first appears and again 600 ms later, settled by Polymarket's official result. Judge it by the 600 ms P&L after at least 200 filled calls. The page shows a provisional next-window call in the last 20 seconds (with a heads-up chime for A/A+ when alerts are on), evaluates at :00 of each window, and only calls a side when its *live* ask plus fee is below the calibrated win chance.

**Second-level data didn't help.** Adding Binance 1-second returns over the last 5/10/20/30 s and the last 10 s of taker flow (research/fetch_seconds.py, Oct–Dec 2026, 23,328 windows; trained Oct–Nov, tested Dec) moved held-out accuracy from 58.0% to 58.2% overall, with no gain in any edge band. The 1-minute inputs already capture the lag, so the model stays on 1-minute data.

Caveats: 31 held-out days (±5 points); the factor definitions and filters were designed on Nov 25–Dec 21 data before this model existed; and other bots exploit the same Chainlink lag, so the edge can shrink. Trust the live P&L log over these numbers.

**Hard no-trade zones** (any one forces NEUTRAL). Filters 2–9 were kept from v2; with them on, held-out B-or-better calls won 64.6% versus about 62% for model edge ≥ 3 pts alone.
1. Feed older than 25 s.
2. ATR5 below its 15th percentile over the last 100 bars (dead tape).
3. Shock candle: 1m range over 3.5×ATR1.
4. 15m/1h trend opposing the call (HTF score ≤ −0.35 in the call's direction).
5. Timing: no new calls after 0:45 into the window (both modes).
6. After the first minute, too close to the price to beat (within $12 or 0.15×ATR5, wider in the last 90 s), because Binance and Chainlink differ (median $58 level gap) and disagree on direction near the line.
7. An opposing OB/FVG directly ahead or price sitting inside one (0.25×ATR5 standard, 0.6×ATR1 scalp).
8. Mid-range chop: price in the middle 30% of the last hour's range with no trigger and model edge under 5 points.
9. 1m RSI over 80 for UP or under 20 for DOWN.
10. The side's live Polymarket price plus taker fee is not at least the minimum edge below the calibrated win chance (or no odds at all).

**Signal cap:** at most 2 calls per window, at least 45 s apart. The second must beat the first's confidence, and a reversal inside a window needs A+.

**Confidence decay**
- Standard: full for 45 s, then fades linearly to 35%, then expires at 90 s.
- Scalp: full for 30 s, then expires at 60 s.
- Ring and bar go green → amber → blinking red. Reconfirmations are counted but don't reset the clock, because the edge goes away as the market prices the move in.

**Invalidation**
- Long: the nearest structural level below price that is 0.35×ATR1 to 2×ATR5 away. Candidates are a sweep low, a bullish OB or FVG low, or a 1m swing low, minus a 0.1×ATR1 buffer.
- If no structure fits, the stop is 1×ATR5 (scalp 1.5×ATR1). Shorts mirror this.
- The call dies the moment a live trade goes through the level, or when the engine flips with |score| ≥ 35.
- The target is the nearest opposing liquidity: a swing, an opposing OB or an opposing FVG.

**P(Up) during the window** = Φ(ln(price/open) / (σ₁ₛ·√T) + dir·2.5·(P_win − 0.5)), where σ comes from the last 60 1m returns, T is the seconds left, and P_win is the calibrated model win chance above. The odds panel shows the edge of each side against its live price after the fee.

**Scalp opportunities** (always shown) come from 1m triggers: a reclaimed sweep, an FVG retest, or an OB bounce/rejection. Risk is 0.3–3×ATR1, reward runs to the next 1m swing, and setups need 0.8–8R. Setups that agree with 5m structure are listed first. These are continuation-style setups and were **not** part of the replay, so treat them as context.

## History and honesty

- Every call is settled by Polymarket's official result where possible (see settlement order above), with the hit rate shown by grade. History is stored in your browser (localStorage); simulated calls are kept separate and never saved.
- No system guarantees a win rate. 5-minute BTC moves are close to random, and late-window calls mostly reflect what the market already prices in. Judge the tool by its own logged hit rate against the prices you actually pay.

## Publishing updates

Run `sh tools/bump.sh` before each commit. It stamps a new build id into `index.html` (asset `?v=` params) and `version.json`. Open pages check `version.json` every minute and reload themselves (once per version; after the entry window if a call is live). Push to both `main` and `gh-pages`.

## Re-running the research

- `python research/fetch.py data-api.binance.vision 2026-05-01 2026-11-20 oos.json` downloads 1m candles for any date range (no dates = last 30 days into `real.json`).
- `python research/fetch_outcomes.py 2026-05-01 2026-11-20 outcomes.json` downloads Polymarket's official result, priceToBeat and finalPrice for every 5m window (40 windows per Gamma request, about 10 minutes for 7 months).
- `python research/fit_model.py rows_may_nov.json rows_nov_dec.json --outcomes out1.json out2.json --train-until 2026-10` refits the direction model (paste b0/w into `MODEL` in engine.js) and prints held-out and walk-forward accuracy. `python research/market_check.py rows.json outcomes.json` prices the calls against Polymarket's history (needs `data-api.polymarket.com`; about 2 weeks of history is kept).
- `node research/oos_dump.js oos.json standard rows.json` evaluates the engine at every window open (with the model inputs); `node research/oos_report.js rows.json` summarises it against Binance; `node research/score_official.js rows.json outcomes.json oos.json` scores it against official results and measures Binance disagreement and basis.
- `node research/replay.js real.json standard|scalp` runs the full engine with the signal manager; `node research/window_open.js standard 0` shows the effect of each filter.
