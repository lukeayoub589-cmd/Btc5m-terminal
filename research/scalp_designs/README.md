# Scalp designs at hand speed (Dec 23 2026): none survive

Question: is there any scalp entry/exit design that survives price noise, the taker fee on both legs and a person
clicking 10-15 s after the alert? Asked after the page's own scalp rules lost about 8-11% per trade
(`research/scalp_replay.js`, README "Scalp mode").

Data: real Polymarket trades per second and Binance 1 s closes per window (`research/inwindow/fetch_iw.py`), turned
into per-second arrays by `build_arrays.py`. No order-book history exists, so the ask and bid are rebuilt from trades
(taker buys/sells of each side and the mirrored other side). Fee 0.05·p(1−p) per taker leg; maker legs free.
Design dates: Aug 20-Sep 19 2026 (8,646 windows). Held back: Sep 20-Oct 17 (8,063) for the model design (the
in-window model was fit on Oct 18-Dec 22), Oct 18-Dec 21 (14,059) for the lag design. Each checked once.

Designs (`sim.py`), sides priced 15-85¢, at most 2 per window, one at a time, no stop:
- **model**: in-window model chance − (ask + fee) ≥ 5/10/15 points.
- **lag**: BTC-implied fair value moved more than Polymarket's price in the last 15 s, by ≥ 3/5/8¢.
- Entry: taker 10-15 s after the signal (skipped if 3¢+ above the signal-time ask), or a resting limit buy 1-2¢
  under (maker, filled only when trades go through it, within 30 s).
- Exit: resting limit sell 3/4/5/8¢ above the entry (maker), else sell at 60/120 s as a taker 5-10 s later.

Results, hand speed, typical prices (cautious = worst trade price in the 5 s on each leg):
| Design (Aug 20-Sep 19) | Best ROI per trade | Range over settings |
|---|---|---|
| model, taker entry (18 settings) | −6.1% (10 pts, no limit sell, 120 s; 3,556 trades) | −6.1% to −21.3% |
| lag, taker entry (18 settings) | −7.0% (3¢, no limit sell, 60 s; 15,271 trades) | −7.0% to −14.4% |
| model, limit-order entry (12) | −13.8% | −13.8% to −17.6% |
| lag, limit-order entry (12) | −15.2% | −15.2% to −18.1% |

Held-back check of the two best: model −5.8% (−8.9 to −2.4), 3,473 trades, Sep 20-Oct 17; lag −8.2%
(−9.0 to −7.5), 24,482 trades, Oct 18-Dec 21. Cautious prices: about −22%.
Speed is the problem: the same model design at bot speed (fill 1-5 s after the signal, sell 1-5 s after 120 s)
made +6.2% (+3.8 to +8.6) on Aug 20-Sep 19 and +4.6% (+2.2 to +7.3) held back, but −17%/−16% at cautious prices,
and at 5-8 s it already lost (−6.8% / −5.2%). An alerts-only page can't act in 1-5 s, and the page never trades.
Limit sells cut winners short (prices kept moving the same way), and limit buys filled mostly when the price was
falling through them, so both made things worse.

Run: `python3 build_arrays.py windows.jsonl out.npz`, then `python3 sim.py model|lag files.npz --all`
(taker grid), `--maker` (limit-order entries) or `--params=th=0.10,k=0,H=120 [--fast]`.
