# BTC 5m Up/Down terminal

A browser tool for Polymarket "Bitcoin Up or Down" 5-minute markets. Plain HTML/CSS/JS, no build step.

**Run it:** open `index.html` in Chrome/Firefox/Safari, or serve the folder (`npx serve .` / any static host). It pulls live BTC data straight from the exchange in your browser. Add `#demo` to the URL to force the simulated feed.

```
index.html          layout
css/styles.css      dark terminal theme, responsive grid
js/indicators.js    EMA, ATR, RSI, pivots, structure, order blocks, FVGs, liquidity sweeps
js/engine.js        confluence scoring, hard filters, grading, confidence, levels, signal lifecycle
js/data.js          Binance REST + WebSocket, failover, clock sync, simulator
js/poly.js          Polymarket market (Gamma), order books (CLOB), taker fees, official results
js/scalp.js         scalp plans, trade tracker, wallet fills, order-book recorder (scalp calls stopped Dec 23 2026)
js/preopen.js       separate paper test of pre-open calls at real asks, now and 600 ms later
js/inwin.js         in-window model: checks every 10 s from 0:10 to 4:40, calls, their own record (btc5m.inwin.v1)
js/fade.js          before-open call 2:00 / 1:00 before each open, its own record (btc5m.fade.v1)
js/forecast.js      finish forecast: likely finish price range (display only, no calls or records)
js/rounds.js        BTC 15m market (price to beat, odds) and recent 5m/15m results (information only)
js/chart.js         main chart: 30s-1h, zoom/pan, targets, indicators, order blocks, levels, patterns, pen, forecast fan
js/depth.js         Binance order book, latest/largest trades, liquidity walls, Polymarket books
js/scanner.js       Polymarket Up/Down odds across 10 markets (odds only, no calls)
js/quick.js         Quick view: one phone screen with our call, 15m odds, small chart, flow, live comments, voice
js/analysis.js      Analysis panels: live odds, chart readings, timeframe agreement, risk watch, walls
js/position.js      My position: a fill you type in, valued at the live bids after fees (btc5m.position.v1)
js/tz.js            clock-time formatting for the Settings time zone
js/ui.js            rendering + canvas chart
js/app.js           evaluation loop, main card, pre-open calls, scalp wiring, persistence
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

## Main card (top of the page)

One card answers "what do I do now": **WAIT yellow, UP green, DOWN red**. Those colours are used for calls only.

Layout (Dec 22 redesign 2, look only; calls and records unchanged): the call sits in one dark glass card at the top. WAIT shows an amber word; on a call the card glows green (UP) or red (DOWN) and shows the max price, the reason and an Open on Polymarket button. A countdown ring shows the time left in the window. Below it, section links lead to This window, Chart, Track record, Model inputs and How it works. The older model's records, filters and factors are folded away. Amber, green and red are used only for the call; everything else is grey, white and an indigo accent. Type: Manrope for headings and the call word, Inter for text and numbers.

**In-window call (since Dec 22).** Every 10 s from 0:10 to 4:40 the in-window model (`js/inwin.js`, research in `research/inwindow/`) estimates the chance the window settles UP from Polymarket's own price (10 s average of the order-book mid and its change over the last 30-40 s), BTC's move since the open in volatility units, BTC momentum over 5/15/30/60 s, Binance taker-buy share and time left. It calls a side when the model's chance beats Polymarket's price plus the taker fee by 15 points and Polymarket prices that side at 55-85¢. One call per window. The card shows the max price (model chance minus 2 points, fee included) and says "don't chase" when the side costs more. On WAIT it shows the model's latest lean next to Polymarket's price and why there is no call.

Held-out test (fit Oct 18-Dec 22 2026, checked once on Sep 20-Oct 17 2026, 8,064 windows, real taker buys, fee 0.05 × p(1−p)): 2,161 calls (77/day), 78.5% won, average cost 75.8¢; ROI +3.9% (90% range +2.0 to +5.9) buying 1-5 s after the check, +1.1% at a cautious price, **+1.6% (−0.7 to +3.8) buying 10-15 s after**, +0.5% cautious. So: a small edge at bot speed, about break-even and unproven at hand speed.

Backtest on Aug 20-Sep 19 2026 (Dec 22; 31 days never used to fit, choose or check anything; shipped model and rule unchanged; `research/inwindow/backtest_aug.py`; real taker trades; fee 0.05 × p(1−p)): 2,159 calls at 10-15 s, 76.4% won, average cost 77.5¢, **ROI −1.3% (−3.2 to +0.9)**, cautious −2.4%; at 1-5 s +1.2% (−0.8 to +3.1), cautious −2.0%; buying only at or under the card's max price −1.7%. Both clean periods together (Aug 20-Oct 17, 4,292 calls): **+0.2% (−1.4 to +1.7) at hand speed**, +2.5% (+1.0 to +3.9) at 1-5 s typical, −0.4% cautious. **Verdict: no edge at hand-clicking speed.**

Live check (Dec 22, 12:00-12:50 UTC): every check the published page made in 10 windows (266) was logged and rebuilt offline exactly the tested way (`research/inwindow/feats.py`, Polymarket trades from data-api). BTC inputs were identical, the model's chance differed by a median 0.3 points (90th percentile 1.8), and 264 of 266 decisions matched. The 2 that differed were early-window checks where Polymarket's order-book mid (what the page reads) and its trade prices (what the test used) were far apart; of the page's 2 calls, 1 was also a test call. The check found a timing bug, now fixed: checks ran 0.4 s after each 10 s mark, but data-api.binance.vision shows a second's bar about 1.1 s after it ends, so the last second was still forming; checks now wait until it is final. Polymarket's public activity feed on ws-live-data was tried as a live trade source and dropped: it is a small sample (16 trades in 30 s across all markets, none for BTC 5m).

**Before-open call (since Dec 22, unproven).** A strip under the main call (`js/fade.js`, model and tests in `research/preopen_fade/`). 2:00 before each open a model on Binance 1-minute bars calls a side if it says 54.5% or more; otherwise it checks again 1:00 before the open and calls at 55% or more. It mostly leans against BTC's recent move and never calls with a big last-10-minute move (real Polymarket bets placed that way lost 5-8%). Buy before the open, only while ask + fee is under the model's chance (about 53-54¢). Trained on Binance history Jan 2025-Jul 2026 only; checked once on Sep 20-Oct 17 2026: 424 calls (15/day), 57.1% won, average price 52.9¢, **+5.6% (−1.5 to +13.2) buying at the first trade 12 s or more after the signal**, +6.1% within 1 s. Weekend and weekday calls are recorded apart (weekends did better in the history tests; too few calls to filter on).

Both calls keep their own record of 200 calls, priced at the ask when called, again 600 ms later and again about 12 s later (hand speed). Since Dec 23 the in-window call's prices always come from a book requested after the call (and after the 600 ms / 11 s mark); before that, a book read just before the call, or a request already in flight, could be used. The CSV shows how many ms after the call each book was requested (book_ms_after_call, ms_to_600ms_book). This is a pricing fix, not a model change, so the count continues. Calls are settled by Polymarket's official result (Details → Calls / Before-open calls, with CSV export). The stats line adds P&L for only the calls priced at or under the max, and a 90% range once 20 calls have settled. Unsettled calls are looked up for 3 days. The older before-open model still logs in the background but no longer shows on the card.

The window card shows BTC, the price to beat and the distance on Polymarket's Chainlink scale (marked "est." where estimated), the in-window model's chance of UP (with the time of its last check) next to Polymarket's price, and both sides' prices with fees. Binance price, the basis and buy/sell pressure are in its "More" section.

## Rebuild from the Modernbtc recordings (Dec 23)

Luke filmed six recordings of another BTC tool and asked for every part of it in our own version, the chart first and its one-screen "TikTok bot" view most of all. Our design, wording and code; none of their calls, name or art. Feature list and how each was handled: `/mnt/project-files/modernbtc-study/checklist-all-six-recordings.md` (project files).

- **Quick / Full switch** (header, saved in `btc5m.view.v1`). Quick is the default on a phone-sized screen the first time. Quick view (`js/quick.js`), top to bottom: BTC, market condition, our 5m call card (same call and alert as the big card, "Hold to result", today's record, last rounds this page watched, average call time), the 15m market (odds only: no tested 15m rule), the live comment box (voice off by default, muted for 8 s when a call alert plays), then a small chart with Last 3 close-up and candle words, 60 s buy/sell bar and liquidity walls. On a 393 x 731 phone screen the cards and the comment box are fully visible (comment box ends at about 503 px); the chart starts on screen and the bar and walls are a short scroll below. A bar above it shows the before-open call and Open on Polymarket / I bought.
- **Chart** (`js/chart.js`), **Analysis** (`js/analysis.js`), **Depth**, **Markets**: information only, no calls. Chart readings are labelled as readings, not the reasons for the forecast.
- **Copied ideas we tested before showing** (all Aug 14-Dec 22 2026, real price 12 s later, 5% fee): "unofficial lean" comments lost 1.0% a bet on 5m (36,895) and 1.1% on 15m (12,454); buying the 75c+ 15m favourite at 8:30/9:30/10:30 lost 1.0% (11,962); an "all readings agree" check added nothing (-0.8% with and without). Shown as information with those results, never as calls.
- **My position** (`js/position.js`): side, average price and shares typed in by you; sell value = polymarket.com's live bids walked for your share count minus the taker fee; P&L if it settles each way; filed by the official result after the close. No account access.
- **Settings** (gear): view; fee for display (5% polymarket.com or 11% Polymarket US: changes only your position's P&L and the max price shown; calls, records and the 200-call count always use 5%); time zone; chart interval, candle count and layers (written to `btc5m.chart.v1`); which full-page panels show; voice. Saved in `btc5m.settings.v1`.
- **Data feeds** (tap the dot/clock in the header): age and source of each feed. **Pop-out window** (Document Picture-in-Picture): Chrome/Edge on a computer only; the button is hidden where the browser lacks it (iPhone).
- **Left out:** their calls and win rates (no proof; counted a touch of the exit target as a win, no fees), exit targets / "Target hit" (holding beat selling early in our tests), Kalshi (no 5m BTC market; reading it from here not tested), API key / order ticket / auto-trading, language, trial, chat, second-device lock, auto zoom, comment highlight on the chart, their art; their Alerts page wasn't visible in the recordings.
- **Fixes after the comparison thread's check (same day):** Quick view and the pop-out say when a call's price is over its max; the page leads with the fullest tests (in-window -1.6% over 16,423 calls Feb 12-Aug 13 2026 at 12 s; before-open +2.0% (-0.7 to +4.6) over 3,182 calls Feb 12-Dec 22); >99% / <1% instead of 100% / 0%; today's P&L at the page's stake; 15m bids/asks cleared on a new window; one last-minute distance (60 s average) everywhere; the price falls back to REST every 2 s when the stream is quiet; pattern tags (hammer, breakout, breakdown, failed breakout/breakdown, EMA cross, volume spike), swing dots, a 15m odds chip, call-reminder and before-open comments, 3 min interval, volume switch, white closing bar in the last 30 s.
- **Signal map on the Full chart (Dec 24, Luke: "make the same indicator", meaning the Bucko AI chart indicator):** our own code copying its look: LONG/SHORT labels, supply/demand, gap and REJ boxes, a VOL + READY/CHOP/EXPANDING badge, plus a 15s interval. Sizes from his v5.2 settings panel shown in his videos (bucko-study/lessons.md); box edges and removal are our guesses. Label rule (close past the last 2/2 swing) matched 10 of 10 of his labels in Luke's recordings with 4 extra LONGs, worked out on those same labels; his "min 4 bars" and "anti-whipsaw 5" gates, read our way, gave 9 of 10 and were not used. No grade: his 11 checks are not public. Closed candles only (his labels change live). Untested for profit, display only, on by default, off under Chart tools. Calls, filters, rule files and the 200-call count untouched.
- **TikTok bot restored (Dec 24, Luke: "Restore TikTok bot"):** the simpler Quick view is undone; Quick is back to the full one-screen view (before-open strip and buttons, BTC block, both cards, comment box with voice, chart, flow, walls). Its big BTC number, chart tags, levels, order block and comment prices are now on Chainlink's scale (Binance minus the gap the call card uses; Binance spot shown under the big number), and price comments wait until that gap is known. Display only.
- **Chart like the recordings (Dec 24, Luke: crowded and unclear, make it like the tool he filmed):** a Live distance to target card on top (same number as the call card), intervals, one row of bars / Chart tools / Expand with the switches folded away (saved as `tools` in `btc5m.chart.v1`), Polymarket 5m and 15m odds chips, a BTC 5M CLOSES IN bar, then the chart with one chip for our 5m call. All price labels on the chart are on Chainlink's scale (Binance candles minus the same gap the call card uses), so the BTC tag, the price-to-beat lines and the distance agree; geometry is unchanged. Removed from the plot: the odds/forecast chips (odds moved above), the words "finish range" and "close"; swing dots now come with Patterns. Display only.
- **Simpler Quick view (Dec 23 evening, Luke: too much on it, keep the TikTok bot):** Quick now shows only our 5-minute call (big word, time left, a plain-words line such as "No call yet. Do nothing." or "Our pick for this window is UP. Pay 50¢ or less, then hold to the end. Paper only for now.", and Most to pay / Price now on a call), the talking comment box with its voice button, a before-open strip only when there is a before-open call, and the Polymarket / I bought buttons. The BTC block, 15m card, card rows, record strip, chart, flow and walls are hidden by CSS (the comments still read them) and are all in Full. Calls, rules and records unchanged.
- **Second check (same day):** Quick view on a phone: slim header and bar, the comment box moved straight under the two cards so both cards and the comment box show on a 393 x 731 screen; shorter don't-chase text ("80¢, over max: skip"); comments in the last minute use the same 60 s average distance as the card; chart target tags say "(spot)" because they are drawn at the Binance equivalent (official price to beat is on the card); breakout tag no longer claims breakouts "often fail" (untested). Older issue fixed at the same time: for the first seconds after the page opens, the Chainlink estimate used this window's own Binance-Chainlink gap and could be tens of dollars off; the estimate, distance, Risk watch and chart target lines now show a dash ("Distance (loading)") until the gap has 5 windows behind it. Display only: `app.basis`, the calls and the records are unchanged.

## Where BTC finishes: the forecast card (Dec 23)

Below the call card. Luke asked (Dec 23) to stop scalping and make the page predict where BTC finishes after the 5 minutes. A forecast only: neutral colours, labelled "not a buy signal", no alert, no record, and it changes nothing about the calls or their counts.

- **Chance it ends above the price to beat** = the in-window model's chance of UP at its latest 10-second check (0:10 to 4:40), next to Polymarket's price at that check and now.
- **Likely finish price**, a middle-half range and an 8-in-10 range, from BTC alone (`js/forecast.js`): the Chainlink estimate now (after 4:00, the 60 s settlement average with the seconds already in), BTC's last 120 s of movement scaled to the time left, widened to match past misses (set on Aug 20-Sep 19 2026 only). A strip shows the ranges and where the price to beat sits.
- **Test** (`research/forecast/README.md`; official results, real Polymarket trades, Binance 1 s data): on Aug 20-Oct 17 2026 (16,702 windows, dates the model was not fit on) the side the model favoured won 65.2% at 0:30, 75.3% at 2:00, 92.1% at 4:00; Polymarket's own 10 s trade price at the same second: 64.7%, 74.9%, 91.3%. The model's log-loss and Brier beat Polymarket's at every time checked, by a little. But Polymarket's price 0-5 s later already beats the model, so it is not ahead in a way a person can use (consistent with the in-window calls losing about 1.6% at hand speed). The 8-in-10 range held the official final price 75-78% of the time on Sep 20-Oct 17 and 77-84% on Oct 18-Dec 21.
- All dates through Dec 22 2026 are used up. Only new windows can confirm it.

**Scalp calls stopped (Dec 23).** The page no longer shows, sounds or makes scalp calls, and the Standard/Scalp switch is gone (an old saved "Scalp" setting opens in Standard). Any scalp trade already open would still be tracked to its exit. The saved scalp record (browser key `btc5m.scalp.v1`) is kept and shown under Track record → Scalp calls, with its CSV. Reason: the scalp rules lost money in every past-trade test (below).

## Alerts (current calls)

The bell button turns alerts on (it asks for notification permission and unlocks audio). Each in-window call ("BTC 5m: UP now", with the model's chance, Polymarket's price, the max price and time left) and each before-open call ("BTC 5m: next window UP", with the max price) plays the alert sound (`sounds/alert.mp3`, Luke's chosen file; a synthesized tweet if it can't load), shows a browser notification, vibrates phones and changes the tab title. On a computer this works with the page in a background tab (a small worker keeps the 10-second checks on time even when the browser slows the page's own timers). Phones pause background tabs, so on a phone alerts only arrive while the page is on screen. While alerts are on, the page asks the phone to keep the screen on (Screen Wake Lock; iPhone Safari 16.4+, Home Screen app iOS 18.4+). Browsers only allow sound after a tap on the page, and a reload (auto-updates too) resets that; the bell then reads "Tap for sound" until any tap. On iPhone the alert briefly switches the page's audio type to "playback" (iOS 17+) so the ring/silent switch doesn't mute it; that pauses other audio for about 1.5 s. Not yet tried on a real iPhone. Locked-phone alerts would need a push server, which a GitHub Pages site doesn't have.

## Older model: live log, P&L and alerts (still logged in the background, not shown on the card)

- Every call records the side's price, fee, all-in cost, P(win) and edge at the moment it fired. Once settled, P&L is `stake / cost − stake` for a win and `−stake` for a loss (stake set in the settings, default $10). The stats strip shows hit rate vs break-even, P&L and ROI, hit rate by grade, and how many Chainlink-settled calls Binance would have scored differently. Copy CSV exports all of it.
- **Paper fills:** each call records the best ask when it fired (*Signal*) and the price your stake actually gets walking the order book plus the taker fee (*Paper fill*); P&L uses the paper fill. A second column (*+600ms*) re-reads the book 600 ms later, as if your order arrived with that delay, and the stats strip shows P&L at that delayed price too.
- **Adaptive calibration:** win chance = 0.5 + k·model edge. k starts at the held-out 1.8× and blends toward what the last 80 settled live calls imply, weighted n/(n+60), hard-bounded to 1.4–2.2× (no change until 10 live calls). Shown in the stats strip. The minimum edge setting can't go below 0.5¢. Only the edge gate moves; the hard filters and signal cap never change.
- **Data freshness:** the header shows the age of the last Binance trade and the last Polymarket book read. New calls are blocked while either is over 10 s old.
- **Basis:** the footer of the odds panel shows the median Binance−Chainlink basis over the last 20 published windows and its spread (median abs deviation). When the spread is large the "clear of price to beat" filter widens (2.5× the spread, minimum $12).
- **Chart:** Binance prices. Price to beat as its Binance equivalent (solid white), invalidation (blue dashed), target (purple) and the nearest opposing zone (grey band). OB/FVG zones have a toggle (off by default). The chart fills the space beside the window card.
- **Every paper call logs** entry time relative to the open (negative = before), the ask, your stake's fill, the fee, the +600 ms fill and Polymarket's official result.
- **Model freshness:** under the stats strip: training window, test window, coefficient date, and a "due for a refit" warning after 35 days.
- **Next-window preview:** in the last 40 s of each window the model runs on the live price as if the minute had closed, and the next window's order book (already listed) is read every 2 s, so you see the likely call, what that side costs right now and the edge, before the open. (An early live observation suggested the edge was here; the clean before-open test later found no proven edge for this older model.)
- **Alerts** (bell button): a heads-up chirp when the next window shows A/A+ in the last 30 s, then the alert sound, a browser notification, a vibration on phones and a tab-title change when the pre-open call is recorded, and on every scalp exit (take profit, stop, time exit). Turning alerts on asks for notification permission and unlocks audio. Browsers only alert while the page is open (it can be in a background tab).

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

Polymarket's official price to beat (a Chainlink 60 s average ending at the open) appears on Gamma about 37 s after the open (Dec 22 checks; it used to take 1–5 minutes). Until then the page estimates it: Binance 1 s closes averaged over the same 60 s, minus the median gap between that average and the official value over the last 20 windows. On 40 recent windows: median error $1.80, 90% within $3.40, worst $6.20; labelled "est. ±$5". Calls are blocked until either value is available, and results never settle on an estimate.

## Results against official Polymarket results

Full engine (model + every filter + the signal cap), evaluated at each window open:

| Period | Mode | Calls | Official hit rate | A+ | A | B |
|---|---|---|---|---|---|---|
| Nov 20–Dec 21 2026 (not trained on, **not clean**) | Standard | 379 | **64.6%** ±5.0 | 73.5% (68) | 68.8% (96) | 60.0% (215) |
| Nov 20–Dec 21 2026 (not trained on, not clean) | Scalp | 118 | 66.1% ±9.0 | 72% (18) | 75% (28) | 61% (72) |
| May–Nov 20 2026 (mostly training) | Standard | 2,789 | 56.9% | 61.0% | 57.7% | 55.4% |

Month-by-month walk-forward (train on all earlier months, test the next) for model edge ≥ 3 pts: Jul 52.8%, Aug 48.7%, Sep 58.2%, Oct 61.1%, Nov 62.7%, Dec 63.5%. The effect has grown since late summer; it was absent in August.

**When to buy.** Two corrections, both Dec 22 2026:

1. **The old "+19.6% bought before the open" is invalid.** `prices-history` stamps each price at the start of its minute, so that row bought 60 s before the open, before the signal existed (it needs BTC data up to the open). Checked on 120 recent windows and live in the 12:55 AM PT window. Script kept in `research/market_check.py` with a warning.
2. **Re-test on real Polymarket trades** (data-api `/v2/trades`, every fill on our side in each time slice) for 1,337 calls with the current filters, Nov 20–Dec 22, 65.2% won; fee 0.05·p(1−p) added; no extra delay:

| Bought | Avg cost | ROI at typical (median) fill | ROI at cautious (80th pct) fill | Only if ≤ max price (typical / cautious) |
|---|---|---|---|---|
| 20 s before the open † | 60.6¢ | +7.6% ±4.3 | +3.1% | +14.4% (n=299) / +9.4% (n=166) |
| 0–15 s after | 63.6¢ | +2.1% | −2.9% | +3.2% / −0.3% |
| 15–30 s after | 64.4¢ | +0.3% | −4.0% | −6.0% / −12.9% |
| 30–45 s after | 64.6¢ | −0.5% | −4.6% | −5.8% / −13.2% |

† **Overstated (look-ahead):** this row priced the call *as made at the open* with trades from up to 20 s earlier, before that call existed. The strongest input is the last minute's move, so the call 20 s early can differ. The after-open rows don't have this problem. Trade records include maker fills, so they are real prices but not pure asks.

**Clean before-open test (Dec 22, `research/preopen/`).** The signal recomputed 20 s before each open from 1-second Binance data, exactly like the page's preview: 1,089 calls, Nov 20–Dec 22, 59.9% won. Priced at real Polymarket trades on our side between −20 s and the open, fee included, no extra delay: **+2.7%** (first trade), **+1.4%** (median trade), **−2.3%** (80th pct), each about ±5%. Only at or under the max price: −3.6% (median). After the open: +0.2% / −5.0%. **No edge after fees, before or after the open.** The page still shows and paper-trades the calls (that is the live test), labelled "No proven edge · Paper only".

**Trying to be more selective didn't help (Dec 22).** Same 1,079 priced calls, split in time: Nov 20–Dec 6 and Dec 6–Dec 22. Each rule was picked on one half and checked on the other (first trade after the signal, taker fee included):
- Only call when Polymarket already agrees (our side ≥ 55¢): −1.4% in the first half, +8.4% in the second. Not stable.
- By grade: B was best in the first half (+6.7%) but flat in the second (+0.2%); A+ and A were the reverse.
- A blend of our number and Polymarket's price, fit on one half: −8.4% (186 calls) and −7.3% (205 calls) on the other half, worse than taking every call (+3.6% and +1.9%).
No rule beat "all calls" on the half it wasn't fit on, so the model, weights and filters are unchanged. Both halves were already used to set calibration, so even these numbers are not fully clean.

**Basis test.** The Binance−Chainlink gap used for distance is the median of the last 20 windows. Tested on 8,923 windows (Nov 20–Dec 20) against the gap measured at each window's own open, predicting the official result from Binance t seconds in: 60 s 68.3% vs 66.1%, 120 s 76.2% vs 73.2%, 180 s 83.8% vs 81.3%, 240 s 92.2% vs 88.6%. Final-price error: median $13.9 vs $19.1. The median stays. Script: `research/basis_test.py`.

**Is Nov 20–Dec 21 out-of-sample?** Not fully. The coefficients (Dec 21 update) were fit on May–Oct only, but the 1.8× calibration and 70% cap, the factor definitions and filters, the 1-second-data decision and the Dec 22 filter change were all chosen while looking at Nov 20–Dec 21. Treat the numbers above as in-sample for those choices. The clean test is the live paper record from Dec 22 on, labelled "Unproven" until 200 calls.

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

## Scalp mode (paper only; calls stopped Dec 23 2026, kept for the record)

Scalps buy one side's shares at the ask and sell them back at the bid before the window ends. Triggers are 1m setups (reclaimed sweep, FVG retest, OB reaction); everything else is in share prices:
- **Every call shows** side, max entry, take-profit, stop, exit-by time, net win and net loss per share after costs, and the break-even win rate. If anything is missing, the card shows WAIT.
- **Real book prices only:** entry = your stake walked through the asks; exits are read from the bids for your share count (never mid or last price). TP/stop are the book mid moved by the model's fair-value change between now and the BTC target/invalidation, read on the bid side.
- **Costs:** taker fee 0.05·p(1−p) on the buy and on the sell (Polymarket charges takers at match time on both sides; makers pay nothing), the spread, expected slippage for your size from today's bid depth, and an extra 1¢ on stops for gaps.
- **Rule:** net reward ≥ 1× net risk after all costs (replaces "reward ≥ 0.8× risk"). Only shares priced 15–85¢; take-profit at most 15¢ above the mid and the stop at most 10¢ below it, so a scalp can't turn into a bet on the result. No call if the spread is over 3¢, the book can't fill the stake or absorb the exit, data is over 5 s old, or there are under 45 s to the exit time (exit by 2 minutes after entry and at least 30 s before the window closes). Max 2 per window.
- **Card words (Dec 22):** UP/DOWN = buy that side now, at or under the max entry, then tap I bought. HOLD = you logged a buy; keep it. SELL = sell your shares now (take profit, stop or time). WAIT = nothing to do, including when a call's price has run past the max entry (the card still lists the sell levels in case you bought). A paper call never shows HOLD. During a scalp the ring counts down to the sell-by time. Exit alerts sound only in Scalp mode or for a trade you logged. The scalp record shows at the top of Track record in Scalp mode, with its own Copy CSV and no Clear button.
- **Tracker:** after you log a buy, HOLD / SELL with the current sell price for your shares and net P&L, in the call's colour. Sound + notification on every exit. It stays until shares are zero and shows shares left after partial sells. The stop is locked: never widen it, average down or hold to the result. Paper exits are recorded at the actual bid, so a gap through the stop shows the worse fill. If the price or book feed stops for 10 s during a trade: a flashing "DATA LOST, check Polymarket" banner.
- **Your fills:** optional public wallet address (stored only in your browser's localStorage, never in this code). The page reads Polymarket's public activity feed every 5 s for the call's token and shows "Not filled", "Partly filled: X of Y shares" or "Filled", with your real average price and shares, and "Cancel order, don't chase" when unfilled and the price is past max entry. Polymarket caches that feed ~15 s; the delay is shown under Settings. "I bought" / "I sold" buttons are the manual backup (price and shares only). The page never asks for a private key, seed phrase or password.
- **Records:** paper-with-model, paper-against-model (labelled "Against main model, paper only") and real trades are kept separately: trades, win rate, average net win, average net loss, P&L after fees, worst losing streak.
- **Tested Dec 22 2026: loses money** (`research/scalp_replay.js`). The page's own engine (1m setups) and scalp planner, rules unchanged, run on past windows with real Polymarket trades (data from `research/inwindow/fetch_iw.py`), engine checked every 15 s, $10 stake, taker fee 0.05·p(1−p) on both legs (today's rate). Entry at real trades 1–5 s after the call (bot speed) or 10–15 s after (hand speed), skipped if above the card's max entry; exit when the bid reaches the take-profit or stop (or BTC crosses the stop level) or at the sell-by time, sold at real trades 1–5 s / 10–15 s later. "Cautious" = the worst trade price in those 5 s on both legs.

| Dates (2026) | Calls | Filled, bot | Won | ROI per trade, bot (typical / cautious) | Filled, hand | Won | ROI, hand (typical / cautious) |
|---|---|---|---|---|---|---|---|
| Aug 20–Sep 19 | 890 | 598 | 26.6% | −9.8% (−12.9 to −6.7) / −27.1% | 549 | 29.1% | −11.8% (−15.5 to −8.0) / −29.6% |
| Sep 20–Oct 17 | 899 | 616 | 26.5% | −7.6% (−10.9 to −4.6) / −23.1% | 559 | 27.0% | −9.4% (−13.3 to −4.9) / −27.1% |
| Oct 18–Oct 31 | 420 | 276 | 27.9% | −5.7% (−10.5 to −0.5) / −21.6% | 246 | 31.3% | −9.0% (−15.4 to −2.8) / −28.2% |
| Nov 1–Nov 19 | 490 | 346 | 26.3% | −9.1% (−13.2 to −5.0) / −26.3% | 304 | 24.7% | −16.4% (−21.1 to −11.6) / −32.4% |
| Nov 20–Dec 21 (about half the windows) | 336 | 235 | 23.0% | −7.5% (−13.1 to −1.4) / −21.8% | 214 | 27.6% | −9.7% (−17.3 to −2.0) / −30.3% |
| All | 3,035 | 2,071 | | about −8.2% | 1,872 | | about −11.2% |

Ranges are 90% bootstrap ranges. About a third of calls had already moved above the max entry 1–5 s later (skipped). About 3 in 4 filled trades hit the stop, at a median of 9–14 s after the fill (1–6 s at hand speed): the stop sits a median 6–7¢ under the bid and the take-profit 14¢ over the ask, and the share price moves more than that in seconds. Calls with the main model lost too (−4% to −16% depending on period and speed). Requiring two observed seconds before a share-price stop or take-profit (to rule out odd single prints) gave the same result (Aug 20–Sep 19: −10.3% bot, −12.7% hand).
What-ifs, not used (typical prices; Aug 20–Sep 19, then Sep 20–Dec 21): no share-price stop (BTC stop, take-profit and time kept) −4.6% / −2.5% at bot speed and −11.2% / −11.3% at hand speed; no stops or take-profit, sell at the sell-by time −15.7% / −13.2% bot and −13.9% / −12.8% hand. None comes close to break-even at hand speed.
Limits: no historical order books exist, so the ask and bid are rebuilt from trades (taker buys/sells of each side and the mirrored other side), the planner sees the latest of those from the 10 s before each check, book depth is assumed enough for $10, and the engine runs every 15 s instead of every second. The Aug–Nov markets charged a lower fee than today's 0.05 rate used here. An earlier separate test of 30–60 s scalps of the Polymarket price (`research/inwindow/scalp_model.py`) also found about 0% at hand speed.
- **Other scalp designs, Dec 23** (`research/scalp_designs/`): 60 settings of model-gap and BTC-leads-Polymarket scalps, with taker or limit-order entries and limit-order or timed exits, all lost money at hand speed (best −6.1% per trade on Aug 20–Sep 19, −5.8% held back on Sep 20–Oct 17). The model design made +4.6% held back only at bot speed (1–5 s), and already lost at 5–8 s. No candidate was added to the page.

## History and honesty

- Every call is settled by Polymarket's official result where possible (see settlement order above), with the hit rate shown by grade. History is stored in your browser (localStorage); simulated calls are kept separate and never saved.
- No system guarantees a win rate. 5-minute BTC moves are close to random, and late-window calls mostly reflect what the market already prices in. Judge the tool by its own logged hit rate against the prices you actually pay.

## Publishing updates

Run `sh tools/bump.sh` before each commit. It stamps a new build id into `index.html` (asset `?v=` params) and `version.json`. Open pages check `version.json` every minute and reload themselves once per version, only at 4:42-4:55 of a window (after the last in-window check and after any before-open call has been priced), so updates apply within about 5 minutes. Push to both `main` and `gh-pages`.

## Re-running the research

- `python research/fetch.py data-api.binance.vision 2026-05-01 2026-11-20 oos.json` downloads 1m candles for any date range (no dates = last 30 days into `real.json`).
- `python research/fetch_outcomes.py 2026-05-01 2026-11-20 outcomes.json` downloads Polymarket's official result, priceToBeat and finalPrice for every 5m window (40 windows per Gamma request, about 10 minutes for 7 months).
- `python research/fit_model.py rows_may_nov.json rows_nov_dec.json --outcomes out1.json out2.json --train-until 2026-10` refits the direction model (paste b0/w into `MODEL` in engine.js) and prints held-out and walk-forward accuracy. `python research/market_check.py rows.json outcomes.json` prices the calls against Polymarket's history (needs `data-api.polymarket.com`; about 2 weeks of history is kept).
- `node research/oos_dump.js oos.json standard rows.json` evaluates the engine at every window open (with the model inputs); `node research/oos_report.js rows.json` summarises it against Binance; `node research/score_official.js rows.json outcomes.json oos.json` scores it against official results and measures Binance disagreement and basis.
- `node research/replay.js real.json standard|scalp` runs the full engine with the signal manager; `node research/window_open.js standard 0` shows the effect of each filter.

### Accuracy check against Polymarket (Dec 22, 7:40–8:00 PM UTC)
A phone-sized browser on the live code was read every 2 s for 4 windows, next to Polymarket's own numbers (crypto-price API for the official open/close, CLOB order books):
- Price to beat: official value shown from about 37 s after the open, matching to the cent. The estimate before that was $4.6–6.2 low (2 windows).
- "BTC now (Chainlink est.)": $6.5–15 below the official close (3 windows). It's Binance minus the 20-window median gap; Polymarket's live Chainlink feed (PolyBolt) needs API keys, so a public page can't read it. The calls don't use this number.
- Buy UP/DOWN: same as the book's best ask at the median; up to ~2 s behind when prices moved fast. The book now refreshes every second instead of every 2 s.
- Timer: within 1 s of the real window time (it rounds up).
- Win chance at a call: the in-window model's chance is about 6 points too high at calls (83.7% stated vs 77.6% won, 4,353 test calls Aug 20–Oct 17). The card now also shows how often past calls at that level won. Calls, rule and max price are unchanged. The before-open model's chance was close (55.6% stated vs 57.1% won, 424 calls).

