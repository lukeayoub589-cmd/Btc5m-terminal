# In-window model (Dec 22 2026)

Calls during the window, checked every 10 s from 0:10 to 4:40. Page code: `js/inwin.js`.

## Data
- Every 5m window: official result (Gamma), Binance 1-second klines from −120 s to +300 s, and every Polymarket trade
  (data-api v2/trades) aggregated per second, per outcome and side (`fetch_iw.py`).
- Training / development: Nov 20–Dec 22 (every 2nd window), Nov 1–19 and Oct 18–31 (every window).
- Hold-out, never used until the final check: Sep 20–Oct 17 (8,064 windows).
- Rows (`feats.py`): one per window per check second; every input uses data from before that second only.
  Entry price = real taker BUY trades on our side in the first second with any, from 1 s (the "600 ms" fill at
  1-second resolution) or 10 s (a person clicking) after the check: that second's average price (typical) or its
  highest (cautious). Fee: today's 0.05·p·(1−p) on every test, although Oct–Nov 19 actually charged 0.01.

## Model
Logistic regression on: logit of Polymarket's UP price (10 s trade average; the page uses the 10 s average of the
order-book mid), its change since 30–40 s earlier, BTC's move since the open in volatility units, momentum over
5/15/30/60 s, Binance taker-buy share over 15/60 s, time left, and two time interactions.
Shipped coefficients: `inwin_model_ship.json` (fit Oct 18–Dec 22). `parity.js` checks that the page's JavaScript
reproduces the Python numbers on real windows (max difference 2.5e−16).

## Rule
Call a side when model chance − (Polymarket price + fee) ≥ 15 points and Polymarket prices that side at 55–85¢.
Chosen among 30 margin/price-band variants using Nov 20–Dec 9 only, aiming at the 10–15 s delay (`human.py`).

## Results
| Test | Calls | Won | ROI 1–5 s | ROI 10–15 s |
|---|---|---|---|---|
| Dec 10–22 (validation for the rule choice) | 311 | – | – | +5.7% ±5.3 |
| Oct 18–Nov 19 (model fit on Nov 20–Dec 22) | 2,615 | – | +3.5% ±1.7 | +0.3% ±1.8 |
| **Hold-out Sep 20–Oct 17** (model fit on Oct 18–Dec 22, checked once) | 2,161 | 78.5% | **+3.9%** (+2.0 to +5.9) | **+1.6%** (−0.7 to +3.8) |
| Hold-out, cautious price | 2,161 | 78.5% | +1.1% (−0.8 to +3.1) | +0.5% (−1.7 to +2.6) |
| **Backtest Aug 20–Sep 19** (31 days never used for anything; shipped model and rule unchanged; `backtest_aug.py`) | 2,184 / 2,159 | 76.7% / 76.4% | **+1.2%** (−0.8 to +3.1) | **−1.3%** (−3.2 to +0.9) |
| Backtest, cautious price | 2,184 / 2,159 | | −2.0% (−3.8 to −0.1) | −2.4% (−4.3 to −0.2) |
| Backtest, hand speed, only at or under the card's max price | 1,438 | 71.4% | | −1.7% (−4.8 to +1.0) |
| **Both clean periods together** (Aug 20–Oct 17) | 4,345 / 4,292 | 77.6% / 77.3% | **+2.5%** (+1.0 to +3.9), cautious −0.4% | **+0.2%** (−1.4 to +1.7), cautious −0.9% |

The model predicts slightly better than Polymarket's own price (hold-out log-loss 0.4949 vs 0.5023).
Verdict after the Aug 20–Sep 19 backtest (Dec 22, asked for by Luke): **no edge at hand-clicking speed** (+0.2% over 4,292 calls in both clean periods, range −1.4 to +1.7; negative in 4 of 5 August–September weeks). At bot speed (1–5 s) a small edge at typical prices (+2.5%) that disappears at cautious prices (−0.4%). Prices are real taker trades; fee 0.05 × p(1−p) (the real rate then was 0.01: −0.4% at hand speed in August–September).

## Tried and dropped (all reported, including losers)
- 8-point rule at any price: hold-out +0.8% (1–5 s), −2.0% (10–15 s), 253 calls/day.
- Gradient-boosted trees: overfit (train +10%, test ≈ +1%).
- 30/60 s scalps of the Polymarket price (`scalp_model.py`): +2.6% at 1–5 s, ≈ 0% at 10–15 s, −1.1% cautious.
- Resting limit orders 1¢ under the price (`maker.py`): filled orders won 47%, unfilled 71%: −2.5% to −8.5%.
- "Don't chase" guard at the delayed price (`guard.py`): worse at 10–15 s (−3.0%).
- Settlement-average (60 s TWAP) fix to the distance input and a 60 s-average opening price (`variants.py`): better
  log-loss, not better ROI on the validation weeks; not used.
- Polymarket's own price by bucket (`calib.py`): sides under 30¢ lose 8–30% at 10–15 s; favourites ≈ break-even.
- Walk-forward by week (`walk.py`, 8-point rule): +0.6% to +5.2% a week at 1–5 s, about −0.6% at 10–15 s.

## Calibration at calls (Dec 22, report only)
Over all 10-second checks Aug 20–Sep 19 (199,190 checks), the shipped model is well calibrated (each 10-point bucket within ~1.5 points) and beats Polymarket's own price (log-loss 0.502 vs 0.509). At the moment of a call it isn't: calls are where the model disagrees most with the market, and that's where it's most often wrong.

| Model chance at the call | Calls (Aug 20–Oct 17) | Model said | Won | Typical buy price at 10–15 s |
|---|---|---|---|---|
| 70–80% | 1,214 | 76.9% | 72.3% | 71.1¢ |
| 80–85% | 1,335 | 82.6% | 75.1% | 75.3¢ |
| 85–90% | 1,173 | 87.3% | 81.2% | 79.6¢ |
| 90%+ | 631 | 92.4% | 86.5% | 85.5¢ |
| all | 4,353 | 83.7% | 77.6% | 76.7¢ |

The price you actually get 10–15 s after a call plus the fee is about equal to the real win rate in every bucket: that's the "no edge at hand speed" result seen another way. The page now shows the "won" column on the call card (display only). The max price (model chance − 2 points) is unchanged; a max based on the "won" column would be about 6¢ lower, but choosing it from these same periods would be tuning on test data.

