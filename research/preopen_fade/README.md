# Before-open call ("pre-open fade")

Built in the comparison thread (scripts in the project's `tool-comparison/scripts/`), checked once here.

- Model: `preopen_fade_model.json`. Logistic regression on Binance BTCUSDT 1-minute bars: moves over 1/3/5/10/15/30/60 minutes in units of the last hour's volatility (clipped at ±4), two "excess move" terms, a volatility-regime term and taker-buy share over 5/15 minutes. Lead 2 = last bar closes 2:00 before the open; lead 1 = 1:00 before.
- Trained on Jan 2025-Jul 2026 Binance history only (l2 = 50). Rule fixed before the hold-out check: lead 2 call if |P(up) − 0.5| ≥ 0.045, otherwise lead 1 call if ≥ 0.05.
- `holdout_check.py`: the one check on Sep 20-Oct 17 2026 (8,064 windows, never used to build either model). Price = the first real taker buy on the called side at signal + 12 s or later (into the window if none before the open, so no call is skipped), fee 0.05 × p(1−p).

| Buying | Calls | Won | Avg price | ROI after fees (90% range) |
|---|---|---|---|---|
| +1 s, typical | 424 (15.1/day) | 57.1% | 52.6¢ | +6.1% (−1.1 to +13.9) |
| +1 s, cautious | 424 | 57.1% | | +6.0% (−1.2 to +13.8) |
| +12 s, typical | 424 | 57.1% | 52.9¢ | +5.6% (−1.5 to +13.2) |
| +12 s, cautious | 424 | 57.1% | | +5.5% (−1.6 to +13.1) |
| +12 s, only if ask + fee < model chance | 335 | 56.7% | | +6.4% (−2.3 to +14.8) |

- The JS port (`js/fade.js`) matches the Python reference on all 10 test vectors to 1e-5.
- Safety rail added on the page: never call with a last-10-minute move of 1x normal size or more in the call's direction. On the hold-out this never happened (0 of 424), so the result above is unchanged.
- Verdict: consistent with the comparison thread's own test (combined 1,866 calls, about +5.1% ± 4.1), but not proven: the range includes a loss. Live record of 200 calls decides.
