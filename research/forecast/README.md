# Finish forecast: where BTC ends the 5-minute window (Dec 23 2026)

Luke asked (Dec 23) to drop scalping and make the page predict where BTC finishes after the 5 minutes.
The page now shows a "Where BTC finishes" card. It is a forecast only: it never makes a call, an alert or a record.

## What the card shows

- **Chance it ends above the price to beat** = the in-window model's chance of UP (js/inwin.js, `inwin-1`, unchanged)
  at its latest 10-second check (0:10 to 4:40).
- **Likely finish price and range** = js/forecast.js, from BTC alone:
  - centre: Chainlink estimate now = Binance 1 s close (last full second) minus the median of
    (Binance 60 s average before the open minus the official price to beat) over the last 20 windows; after 4:00,
    the 60 s settlement average with the seconds already in;
  - spread: 1 s volatility over the last 120 s scaled to the time left (and to the 60 s average), plus
    1.4826 × MAD of that basis (at least $1);
  - range edges: the 10/25/50/75/90% points of past misses in units of that spread, fit on **Aug 20-Sep 19 2026 only**
    (`range_edges_fit_aug20_sep19.json`), then checked once on later dates.
- The JS matches the Python test code exactly (400 random checks, `fc_js_test.js`: $0.000000 / 0.00000% apart).

## Data

Official results and final prices from Gamma, Polymarket real trades (data-api v2/trades) and Binance 1 s klines,
Aug 20-Dec 21 2026 (30,760 windows with all data). Arrays built by research/scalp_designs/build_arrays.py,
final prices by build_fin.py. "Polymarket's price" = the 10 s average of real trades (UP-equivalent) ending at the
check second. The model's weights were fit on Oct 18-Dec 22, so only Aug 20-Oct 17 is out of sample for it
(Sep 20-Oct 17 was its one-time hold-out, Aug 20-Sep 19 a later backtest; neither was used to fit it).

## 1. Chance of finishing above: model vs Polymarket (Aug 20-Oct 17 2026, 16,702 windows)

| At | Checks | Right side: model | Right side: Polymarket | Log-loss model / Polymarket | Brier model / Polymarket |
|---|---|---|---|---|---|
| 0:10 | 16,684 | 61.0% | 60.0% | 0.6590 / 0.6609 | 0.2331 / 0.2344 |
| 0:30 | 16,684 | 65.2% | 64.7% | 0.6280 / 0.6333 | 0.2189 / 0.2215 |
| 1:00 | 16,685 | 69.0% | 68.4% | 0.5881 / 0.5933 | 0.2016 / 0.2039 |
| 2:00 | 16,681 | 75.3% | 74.9% | 0.5003 / 0.5040 | 0.1662 / 0.1676 |
| 3:00 | 16,583 | 82.8% | 82.5% | 0.3782 / 0.3851 | 0.1207 / 0.1230 |
| 4:00 | 15,658 | 92.1% | 91.3% | 0.2001 / 0.2138 | 0.0599 / 0.0640 |
| 4:30 | 13,921 | 97.2% | 97.0% | 0.0761 / 0.0860 | 0.0212 / 0.0230 |

(Fewer checks late in the window: Polymarket had no trade in the 10 s before the check.)
Each period on its own (fc_report.py): the model's log-loss and Brier beat Polymarket's at every time checked, in
Aug 20-Sep 19, Sep 20-Oct 17 and Oct 18-Dec 21 (the last is the model's fit period). Over all checks, model minus
Polymarket log-loss: -0.0071 (90% -0.0079 to -0.0064) Aug 20-Sep 19, -0.0075 (-0.0082 to -0.0069) Sep 20-Oct 17.
Both are calibrated: e.g. when the model said 45% UP, 45% won (Aug 20-Sep 19), Polymarket 45% -> 43%.

A BTC-only chance (distance to the price to beat over the range's spread) was worse than both until about 4:15.

## 2. Is the model ahead of Polymarket? Only by seconds (fc_lead.py)

Log-loss, Aug 20-Oct 17, same windows in each row (windows with a Polymarket trade in every span):

| At | Windows | Model at the check | Poly 10 s to check | Poly last 3 s | Poly next 0-5 s | Poly 5-10 s later | Poly 10-15 s later |
|---|---|---|---|---|---|---|---|
| 0:30 | 16,614 | 0.6279 | 0.6331 | 0.6300 | 0.6229 | 0.6162 | 0.6092 |
| 1:00 | 16,585 | 0.5879 | 0.5931 | 0.5908 | 0.5822 | 0.5752 | 0.5696 |
| 2:00 | 16,520 | 0.5026 | 0.5063 | 0.5032 | 0.4950 | 0.4837 | 0.4747 |
| 3:00 | 15,644 | 0.3991 | 0.4061 | 0.4018 | 0.3877 | 0.3710 | 0.3584 |
| 4:00 | 10,558 | 0.2922 | 0.3092 | 0.2979 | 0.2607 | 0.2188 | 0.1828 |
| 4:30 | 5,264 | 0.1932 | 0.2090 | 0.1921 | 0.1519 | 0.1153 | 0.0796 |

Polymarket's price in the next 0-5 seconds already beats the model. So the forecast is about as good as the market
at the same second, slightly better, but the market catches up before a person can click. That matches the buy
tests: this model's calls lose about 1.6% at hand speed (research/hand_speed_dec23). **Not an edge; a read of the window.**

## 3. Finish-price range, checked once on dates it was not fit on (fc_range2.py)

| At | Sep 20-Oct 17: middle-half width / inside (want 50%) | 8-in-10 width / inside (want 80%) | Oct 18-Dec 21: middle-half / inside | 8-in-10 / inside |
|---|---|---|---|---|
| 0:10 | $73 / 48.3% | $161 / 77.4% | $95 / 53.5% | $211 / 83.7% |
| 0:30 | $69 / 48.6% | $151 / 77.3% | $91 / 53.9% | $199 / 83.3% |
| 1:00 | $62 / 47.4% | $140 / 78.0% | $82 / 53.1% | $185 / 83.3% |
| 2:00 | $52 / 48.1% | $112 / 76.9% | $70 / 54.9% | $152 / 84.1% |
| 3:00 | $37 / 48.7% | $80 / 77.7% | $51 / 54.0% | $109 / 83.9% |
| 4:00 | $16 / 47.0% | $35 / 77.2% | $22 / 50.0% | $47 / 81.6% |
| 4:30 | $7 / 45.4% | $14 / 76.7% | $9 / 47.8% | $17 / 78.5% |
| 4:45 | $5 / 46.8% | $10 / 75.2% | $6 / 48.2% | $12 / 77.0% |

8,054 and 14,046 windows at 0:10 (fewer late, when Polymarket had no trade; the range itself doesn't need one).
Widths are medians. Without the widening (plain volatility, fc_range.py) the "80%" range held only 60-74%.
The basis must be the 60 s-average one (as the page's price-to-beat estimate uses): with the at-open gap the
basis noise is much larger and ranges from 4:30 on came out about 3-4 times too wide (fc_eval_page.py).
Tried: moving the range centre to match the model's chance: larger misses at every time (fc_range3.py), not used.

## What is used up

All BTC 5m dates Feb 12-Dec 22 2026 are now used for forecast ideas too. Only new windows can confirm the forecast.
