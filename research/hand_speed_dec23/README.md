# Search for rules that pay at hand speed (Dec 23 2026)

Question: is there any entry rule on Polymarket's BTC 5-minute markets (or close relatives) that makes money after fees when a person clicks about 12 s after the alert?

**Answer: none proven.** The before-open call already on the page is still the best one: +2.0% per call over all 3,182 priced calls Feb 12 - Dec 22 2026 (90% range -0.7 to +4.6). Nothing tried here beats it.

## Data
- Every taker trade in every BTC 5m window Feb 12 - Dec 22 2026 (about 90,000 windows), ETH 5m Feb 20 - Dec 22 (88,088 windows), BTC 1-hour Feb 12 - Dec 22 (7,512 hours). Official results.
- Binance 1-minute bars since 2023 (BTC, ETH, SOL, XRP) and 1-second bars since Feb 2026 (BTC, ETH). SOL and XRP 5m trades Feb 20 - Dec 22 (88,000 windows each).
- Buy price = first real taker buy of at least $1 on our side, 12 s or more after the signal. Fee charged: 0.05 x p x (1-p) on BTC 5m (today's rate, on every date), 0.01 on ETH and the 1-hour market.
- `livecmp.py`: against live order books, the real $10 ask was 0.1c above that price on BTC (6 windows, standard error 0.1c). On SOL and XRP it was 2c and 5c above, so their test prices are too good.

## Tests written down first, then run once (`PREREG1.md`)
| Test | Dates | Calls | Won | Avg price | Return per call (90% range) | Verdict |
|---|---|---|---|---|---|---|
| T1 current before-open call | Feb 12 - Aug 13 | 1,854 | 54.5% | 53.2c | +0.4% (-3.2 to +4.0) | not proven |
| T2 same calls, limit order at the bid, no fee | Feb 12 - Aug 13 | 845 filled | 54.1% | 52.7c | +3.1% (-2.2 to +8.3); from Aug 14 on, -0.1% over 905 | not proven |
| T4 call at 1:20 instead of 1:00 | Feb 12 - Aug 13 | 1,517 | 53.6% | 53.4c | -1.5% (-5.5 to +2.4) | fails |
| T6 T4 + max price | Feb 12 - Aug 13 | 731 | 52.0% | 51.2c | -0.5% (-6.4 to +5.3) | fails |
| T3 current rule on ETH 5m | Feb 20 - Dec 22 | 12,588 | 55.4% | 53.4c | +3.2% (+1.9 to +4.6) | held up, but see below |
| T5 T4 on ETH 5m | Feb 20 - Dec 22 | 10,441 | 55.5% | 53.4c | +3.7% (+2.1 to +5.1) | held up, but see below |
| T7 BTC 1-hour, fair value vs market | Feb 12 - Aug 13 | 3,859 | 58.7% | 58.6c | -0.1% (-2.6 to +2.3) | fails |
| T3 current rule on SOL 5m | Feb 20 - Dec 22 | 2,195 | 54.6% | 52.9c | +3.2% (0.0 to +6.7) at trade prices | not reachable, see below |
| T3 current rule on XRP 5m | Feb 20 - Dec 22 | 3,681 | 55.4% | 52.7c | +4.7% (+2.0 to +7.4) at trade prices | not reachable, see below |
| T8 side priced 80c+ in the first 45 s | Feb 12 - Aug 13 | 2,759 | 84.0% | 83.1c | +0.3% (-1.1 to +1.7) | not proven |
| **T9 the page's in-window call, frozen** | Feb 12 - Aug 13 | 16,423 | 75.9% | 76.2c | **-1.6% (-2.4 to -0.9)** | **loses at hand speed** |

**The in-window call (T9).** Same code gives the published +1.6% / 2,161 calls on Sep 20 - Oct 17 and -1.3% on Aug 20 - Sep 19, so the scoring matches. Bought 1-5 s after the check it made +4.0% at typical prices and +0.7% at cautious ones, so the edge exists but is gone 10 s later. With the two earlier test periods: 20,715 calls, about -1.3%. Until Aug 7 these markets settled on a single price instead of a 60 s average; Aug 7-13 alone gives -1.4% (666 calls).

**SOL and XRP aren't reachable.** Buys there are rare (median wait about 60 s), so the first trade isn't the price you'd get. In 7 live windows, the UP ask plus the DOWN ask went from 1.05 to about 1.15 on XRP, and from 1.02 to about 1.10 on SOL, in the last minute. One or two cents worse per share wipes out the XRP result.

**ETH is not usable now.** In the week of Nov 23 the price of the called side rose from about 53c to 55-56c, the same as the model's own chance (56%). Since then: -1.5% over 1,045 calls (-5.9 to +3.2). The BTC 5m fee went from 0.01 to 0.05 on Nov 20 while ETH stayed at 0.01; bots moving to ETH would explain it, but that is a guess.

T1 leak: the thresholds of the before-open call were picked with Binance results up to Jul 2026 (never prices), so Feb-Aug is near-clean, not clean. All of these dates are now used up.

## Looked at on Aug 14 - Dec 22 only, and dropped
- **In-window, 4 models** (market price, + 60 s-average fair value, + before-open score, + momentum), 15 times from -30 s to 3:30: all beat the market's own forecast by a hair, return between -10% and +1% at +12 s for calls with a 2-point edge. The price has already moved by then.
- **Buying favourites or longshots** by price and time: sides under 20c mostly lose 10-90%; favourites sit near zero (T8 was the best-looking corner).
- **Next-hour reversal** on the 1-hour market: -3.7% over 3,134 calls. It worked on Binance in 2023-24 and has faded.
- **Sharper before-open signal** (Binance only, walk-forward to Feb 2026): ETH/SOL/XRP moves, volume and volatility levels, and time of day add nothing useful. A weekend term helps a little (weekend calls won 57.1%, weekday 53.8%, 30,241 calls 2024 to Feb 2026), but at real BTC prices Feb-Dec 2026 weekends return +2.3% and weekdays +1.8%: Polymarket already charges more on weekends.

12 ideas, well over 100 settings looked at. The two that looked best on Aug-Dec (T4 at +7.5%, T7 at +3.5%) both failed on fresh dates, which is what picking the best of many does.

## What 200 calls can show
At these prices one call swings about 97% of the stake, so the 90% range is about +-11% after 200 calls, +-5% after 1,000 and +-3% after 3,000. Two hundred calls can catch a big edge or a big loss. They can't confirm an edge of 2%.

## Files
`dl_*.py` download, `lib.py` loader and the before-open model, `fade1.py` T1-T3, `run45.py` T4-T6, `t7.py` `t8.py` `t9.py` T7-T9, `grid.py` `iw.py` `iwfit.py` `iwthr.py` `calib.py` in-window, `h1*.py` 1-hour, `xasset.py` `quiet.py` `wk.py` `coins.py` signal work, `out_*.txt` raw output.
