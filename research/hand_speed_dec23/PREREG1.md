# Written 2026-12-23T05:11:29Z, before any look at these prices
Fixed tests (no choices left to make after seeing results):
T1  BTC 5m, Feb 12 - Aug 13 2026, real Polymarket trades never price-tested before. Before-open fade exactly as shipped (lead 2 if |p-.5|>=.045,
    else lead 1 if >=.05), model refit on Binance 2025-01-04..2026-02-11 only. Buy = first real taker buy (>= $1) on our side 12 s or more after the
    signal, running into the window if needed. Fee .05*p*(1-p). Pass = 90% range above 0. Known leak: the thresholds were picked with Binance
    results up to Jul 2026 (not prices), so this is near-clean, not clean.
T2  Same signals, resting limit at the best bid placed at +12 s, cancelled at the open, filled only if a trade goes through the price. Fee 0.
T3  Same rule on ETH (primary), SOL, XRP 5m markets, Feb 20 - Dec 22 2026, model refit on that coin's own Binance bars 2025-01-04..2026-02-11,
    same thresholds, fee .01*p*(1-p) (the real rate for non-BTC crypto). Buy as in T1. Never looked at before.
# Added 2026-12-23T05:24:18Z, Feb-Aug BTC prices and ETH prices still not looked at
T4  "Early" before-open call. At open-80 s, the same 12 inputs on 1-minute bars ending at -80 s (built from 1 s data); logit P = 2/3 lead-1 model + 1/3 lead-2 model;
    call if |P-.5| >= .045. Buy = first real taker buy >= $1 at 12 s or more after the signal. Fee .05. Test Feb 12 - Aug 13 2026.
    Chosen on Aug 15 - Dec 22 from 7 call times x 3 thresholds (21 looks), because the market reprices at exactly -60 s when the 1-minute bar closes.
# Added 2026-12-23T05:27:21Z, Feb-Aug BTC prices and all ETH prices/results still not looked at
T5  T4's rule on ETH 5m (ETH bars, ETH-fitted lead-1/lead-2 models 2025-01-04..2026-02-11, call at -80 s, threshold .045), fee .01, Feb 20 - Dec 22 2026.
Verdict rule for T1, T4, T5: 90% range above 0 = "holds up"; mean > 0 but range includes 0 = "not proven"; mean <= 0 = "fails".
Also report every one with 0.7c worse prices (recorder thread's finding that first trades look about 0.7c better than the real $10 ask).
# Added 2026-12-23T05:47:15Z. ETH results have now been seen (T3 +3.2%, T5 +3.7%, but zero to negative since late Nov, when ETH prices moved to the model's value).
# BTC Feb 12 - Aug 13 still not looked at.
T6  T4 plus a max price: buy only if price + fee <= model chance - 1 point at the moment of buying (a limit at the max price, no fill = no trade).
    Chosen on ETH (all dates) and BTC Aug 15 - Dec 22, from 4 margins. Test on BTC Feb 12 - Aug 13 2026, +12 s, fee .05. This is the main candidate.
# Results Dec 23: T1 +0.4% (n=1,849), T2 no better, T4 -1.5% (fails), T6 -0.5% (fails). Early call and max price do NOT hold up on BTC Feb-Aug.
# Added 2026-12-23T06:08:46Z, before any look at Feb-Aug 1-hour markets
T7  BTC 1-hour market: logistic model on market price + Binance fair value (each also x time left), fitted on Aug 14 - Dec 22 only; first check each hour (every 60 s)
    where model - (ask + fee) >= 2 points with quotes under 30 s old; buy = first real taker buy >= $1 at +12 s or later; fee .01. Test Feb 12 - Aug 13 2026.
    Best of 16 looks on the design dates (+3.5% +-2.9), so expect most of it to vanish.
# Added 2026-12-23T06:13:16Z. Feb-Aug BTC has only been opened for the before-open tests (T1, T2, T4, T6); no in-window result on those dates has been looked at.
T8  Early favourite: at 0:20, 0:30 or 0:45 (first that fits), a side priced 80c or more (mid of last prints): buy it 12 s later. Fee .05. Suggested by the Aug 14 - Dec 22 table.
T9  The page's in-window call exactly as frozen (inwin_model_ship.json, margin 15 pts, 55-85c, one call per window), scored the way backtest_aug.py scores it:
    primary = hand speed (10-14 s), typical price, fee .05. Test Feb 12 - Aug 13 2026. Check first that this code gives about 2,161 calls / +1.6% on Sep 20 - Oct 17.
