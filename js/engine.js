/* Signal engine: confluence scoring, hard no-trade gates, grading, confidence,
 * invalidation/targets, scalp setups, and the signal lifecycle (cap, decay, outcomes).
 * Pure functions of (market data, mode, time). Exposed as window.ENGINE.
 */
(function (root) {
  'use strict';
  const I = root.IND;
  const { clamp, last } = I;
  const W = 300; // Polymarket window length, seconds
  const HIST_CAP = 300;

  const MODES = {
    standard: {
      label: 'Standard',
      // Signs come from a 30-day out-of-sample replay on real Binance data (see README):
      // at the 5m horizon BTC mean-reverts, so short-term momentum, pressure, structure and fresh
      // gaps are FADED (negative weight); liquidity sweeps are the one factor that works as-is.
      weights: { htf: 10, str: -10, ob: 0, fvg: -20, sweep: 25, press: -20, mom: -20 },
      hold: 45, expire: 90,          // seconds: full confidence until hold, linear fade to expire
      entryUntil: 45,                // replay: the edge is at the window open and gone by ~1:00
      opposeDist: 0.25,              // x ATR5: opposing zone too close
    },
    scalp: {
      label: 'Scalp',
      weights: { htf: 0, str: -10, ob: -10, fvg: -15, sweep: 25, press: -20, mom: -20 },
      hold: 30, expire: 60,
      entryUntil: 45,
      opposeDist: 0.6,               // x ATR1
    },
  };

  const isBlocking = g => !g.ok && !g.info && !g.na;

  const FACTOR_LABELS = {
    htf: 'HTF trend (15m + 1h)',
    str: 'Market structure',
    ob: 'Order blocks',
    fvg: 'Fair value gaps',
    sweep: 'Liquidity sweep',
    press: 'Volume / pressure',
    mom: 'Momentum',
  };

  /* Direction model: logistic regression for P(Polymarket resolves Up), fitted on May–Oct 2026 window
   * opens against OFFICIAL Polymarket (Chainlink) results, then tested untouched on Nov–Dec 2026.
   * Inputs, all known at the window open: the 7 raw factor readings, Binance returns over the last
   * 1/3/5/15/60 closed minutes (in units of 1m volatility × √minutes), 5-minute taker-buy share and the
   * confluence score. The biggest single input is the last minute's move: Chainlink's opening print lags
   * the exchanges, so a fresh 1m move tends to carry into the result. (research/fit_model.py) */
  const MODEL = {
    trained: 'May–Oct 2026', tested: 'Nov 20–Dec 21 2026', updated: '2026-12-21',
    keys: ['htf', 'str', 'ob', 'fvg', 'sweep', 'press', 'mom', 'r1', 'r3', 'r5', 'r15', 'r60', 'tb', 'score'],
    b0: -0.0063,
    w: [-0.05933, -0.02415, -0.00659, -0.00157, 0.06968, -0.15925, 0.05342, 0.14626, -0.0157, -0.04794, 0.00842, -0.01435, 0.03214, 0.03356],
  };
  // Edge thresholds |P − 0.5| for each grade, and the calibration from model edge to win chance.
  // Held-out Nov–Dec accuracy by edge: 0.03–0.04 58.8%, 0.04–0.05 63.3%, 0.05–0.07 63.0%, ≥0.07 72.2%.
  // The model is under-confident (true edge ≈ 2.4× its own); we use 1.8× and cap at 70%.
  const EDGE = { Ap: 0.07, A: 0.05, B: 0.03, C: 0.02, D: 0.01 }, CALIB = 1.8, PCAP = 0.70;

  const GRADES = ['A+', 'A', 'B', 'C', 'D', 'F'];
  const gradeRank = g => GRADES.indexOf(g); // lower = better
  const isHighGrade = g => gradeRank(g) <= 2; // A+, A, B are actionable

  function windowInfo(now) {
    const start = Math.floor(now / (W * 1000)) * W * 1000;
    const elapsed = (now - start) / 1000;
    return { start, end: start + W * 1000, elapsed, remaining: W - elapsed };
  }

  // --- zone scoring helpers -------------------------------------------------
  // Score how well price is reacting from a support (side=+1) / resistance (side=-1) zone.
  function zoneReaction(zones, side, c, price, A) {
    let best = 0, which = null;
    const recent = c.slice(-3);
    for (const z of zones) {
      let s = 0;
      if (side > 0) {
        const touched = recent.some(x => x.l <= z.hi + 0.05 * A);
        if (touched && price > z.hi) s = 1;                                  // tapped and left upward
        else if (price >= z.lo && price <= z.hi) s = price > (z.lo + z.hi) / 2 ? 0.6 : 0.35; // inside zone
        else if (price > z.hi && price - z.hi <= 1.0 * A) s = 0.35;          // support just below
      } else {
        const touched = recent.some(x => x.h >= z.lo - 0.05 * A);
        if (touched && price < z.lo) s = 1;
        else if (price >= z.lo && price <= z.hi) s = price < (z.lo + z.hi) / 2 ? 0.6 : 0.35;
        else if (price < z.lo && z.lo - price <= 1.0 * A) s = 0.35;
      }
      if (z.touches > 2) s *= 0.6; // zones decay with repeated tests
      if (z.fill != null && z.fill > 0.95) s *= 0.5; // almost fully filled gap
      if (s > best) { best = s; which = z; }
    }
    return { s: best, zone: which };
  }

  function sweepScore(sw, price, ages) {
    let bull = 0, bear = 0;
    if (sw.bull && price > sw.bull.level) bull = ages[Math.min(sw.bull.age, ages.length - 1)];
    if (sw.bear && price < sw.bear.level) bear = ages[Math.min(sw.bear.age, ages.length - 1)];
    return { bull, bear };
  }

  // --- main evaluation ------------------------------------------------------
  function evaluate(d, modeKey, now) {
    const M = MODES[modeKey] || MODES.standard;
    const { m1, m5, m15, h1 } = d;
    const price = d.price || last(m1).c;
    const win = windowInfo(now);

    const a1 = I.atr(m1), a5 = I.atr(m5), a15 = I.atr(m15), ah = I.atr(h1);
    // Zones, pivots and sweeps are detected on CLOSED candles only (no repainting);
    // the live price is used only for reactions, distance and invalidation.
    const closedOnly = c => (c.length && c[c.length - 1].closed === false) ? c.slice(0, -1) : c;
    const m1c = closedOnly(m1), m5c = closedOnly(m5), m15c = closedOnly(m15);
    const a1c = a1.slice(0, m1c.length), a5c = a5.slice(0, m5c.length), a15c = a15.slice(0, m15c.length);
    const A1 = last(a1), A5 = last(a5), A15 = last(a15), AH = last(ah);

    // Window open ("price to beat"): the 5m candle that starts at the window boundary.
    const wc5 = m5.find(x => x.t === win.start);
    const wc1 = m1.find(x => x.t === win.start);
    // Right after the boundary the exchange may not have opened the new candle yet: use the last close.
    const preC = m1.filter(x => x.t < win.start);
    const bnOpen = wc5 ? wc5.o : wc1 ? wc1.o : win.elapsed < 30 && preC.length ? preC[preC.length - 1].c : null;
    // Polymarket settles on Chainlink BTC/USD. When the app has the Chainlink open and price
    // (d.ref), distance to the price to beat is measured on that feed instead of Binance.
    const ref = d.ref && d.ref.open && d.ref.price ? d.ref : null;
    const windowOpen = ref ? ref.open : bnOpen;
    const refPrice = ref ? ref.price : price;

    const f = {}, notes = {};

    // 1) Higher timeframe: 15m EMA20/50 spread + slope + structure, 1h EMA spread.
    {
      const c15 = m15.map(x => x.c), ch = h1.map(x => x.c);
      const e20 = I.ema(c15, 20), e50 = I.ema(c15, 50);
      const t15 = clamp((last(e20) - last(e50)) / (0.6 * A15));
      const slope = clamp(((last(e20) - e20[e20.length - 4]) / A15) * 2);
      const s15 = I.structure(m15c, 2).bias;
      const eh20 = I.ema(ch, 20), eh50 = I.ema(ch, 50);
      const th = clamp((last(eh20) - last(eh50)) / (0.6 * AH));
      f.htf = clamp(0.35 * t15 + 0.2 * slope + 0.2 * s15 + 0.25 * th);
      notes.htf = `15m ${t15 >= 0 ? 'EMA20>50' : 'EMA20<50'}, slope ${slope >= 0 ? '+' : ''}${slope.toFixed(2)}, 1h ${th >= 0 ? 'up' : 'down'}`;
      f._t15 = t15; f._th = th;
    }

    // 2) Structure on 5m (standard) or 5m+1m (scalp).
    const st5 = I.structure(m5c, 2);
    {
      const c5 = m5.map(x => x.c);
      const x5 = clamp((last(I.ema(c5, 9)) - last(I.ema(c5, 21))) / (0.4 * A5));
      const s5 = clamp(0.45 * st5.bias + 0.35 * x5 + 0.2 * st5.bos);
      f._s5 = s5;
      if (modeKey === 'scalp') {
        const st1 = I.structure(m1c, 2);
        const c1 = m1.map(x => x.c);
        const x1 = clamp((last(I.ema(c1, 9)) - last(I.ema(c1, 21))) / (0.4 * A1));
        const s1 = clamp(0.45 * st1.bias + 0.35 * x1 + 0.2 * st1.bos);
        f.str = clamp(0.5 * s5 + 0.5 * s1);
        notes.str = `5m ${fmtBias(s5)}, 1m ${fmtBias(s1)}`;
      } else {
        f.str = s5;
        notes.str = `5m ${st5.bias > 0.5 ? 'HH/HL' : st5.bias < -0.5 ? 'LH/LL' : 'mixed'}${st5.bos ? (st5.bos > 0 ? ', BOS up' : ', BOS down') : ''}`;
      }
    }

    // 3) Order blocks. Standard: 5m + 15m. Scalp: 1m + 5m.
    const ob5 = I.orderBlocks(m5c, a5c), ob15 = I.orderBlocks(m15c, a15c), ob1 = I.orderBlocks(m1c, a1c);
    ob5.bull.forEach(z => z.tf = '5m'); ob5.bear.forEach(z => z.tf = '5m');
    ob15.bull.forEach(z => z.tf = '15m'); ob15.bear.forEach(z => z.tf = '15m');
    ob1.bull.forEach(z => z.tf = '1m'); ob1.bear.forEach(z => z.tf = '1m');
    const [obFast, obSlow, cFast, cSlow, AF, AS] = modeKey === 'scalp'
      ? [ob1, ob5, m1, m5, A1, A5] : [ob5, ob15, m5, m15, A5, A15];
    let obBull, obBear;
    {
      const bf = zoneReaction(obFast.bull, 1, cFast, price, AF), bs = zoneReaction(obSlow.bull, 1, cSlow, price, AS);
      const sf = zoneReaction(obFast.bear, -1, cFast, price, AF), ss = zoneReaction(obSlow.bear, -1, cSlow, price, AS);
      obBull = bf.s >= bs.s * 0.9 ? bf : bs;
      obBear = sf.s >= ss.s * 0.9 ? sf : ss;
      const bull = Math.max(bf.s, bs.s * 0.9), bear = Math.max(sf.s, ss.s * 0.9);
      f.ob = clamp(bull - bear);
      notes.ob = obNote(obBull, obBear);
    }

    // 4) Fair value gaps.
    const fv5 = I.fvgs(m5c, a5c), fv15 = I.fvgs(m15c, a15c), fv1 = I.fvgs(m1c, a1c);
    const [fvFast, fvSlow] = modeKey === 'scalp' ? [fv1, fv5] : [fv5, fv15];
    let fvBull, fvBear;
    {
      const bf = zoneReaction(fvFast.bull, 1, cFast, price, AF), bs = zoneReaction(fvSlow.bull, 1, cSlow, price, AS);
      const sf = zoneReaction(fvFast.bear, -1, cFast, price, AF), ss = zoneReaction(fvSlow.bear, -1, cSlow, price, AS);
      fvBull = bf.s >= bs.s * 0.8 ? bf : bs;
      fvBear = sf.s >= ss.s * 0.8 ? sf : ss;
      let bull = Math.max(bf.s, bs.s * 0.8) * 0.85, bear = Math.max(sf.s, ss.s * 0.8) * 0.85;
      // Fresh displacement gap (created in the last 2 bars) signals momentum in its direction.
      const n = (modeKey === 'scalp' ? m1c : m5c).length;
      if (fvFast.bull.some(z => z.i >= n - 2) && price > last(fvFast.bull).lo) bull = Math.max(bull, 0.5);
      if (fvFast.bear.some(z => z.i >= n - 2) && price < last(fvFast.bear).hi) bear = Math.max(bear, 0.5);
      f.fvg = clamp(bull - bear);
      notes.fvg = fvgNote(fvBull, fvBear);
    }

    // 5) Liquidity sweeps (must still hold: price back beyond the swept level).
    const sw5 = I.sweeps(m5c, 3, 30, 2), sw1 = I.sweeps(m1c, 5, 40, 2);
    {
      const s5 = sweepScore(sw5, price, [1, 0.75, 0.5, 0.3]);
      const s1 = sweepScore(sw1, price, [1, 0.8, 0.6, 0.45, 0.3, 0.2]);
      const [wf, ws] = modeKey === 'scalp' ? [0.6, 1] : [1, 0.5];
      const bull = Math.max(s5.bull * wf, s1.bull * ws), bear = Math.max(s5.bear * wf, s1.bear * ws);
      f.sweep = clamp(bull - bear);
      const parts = [];
      if (sw5.bull) parts.push(`5m lows swept @ ${fmt(sw5.bull.level)}${price > sw5.bull.level ? '' : ' (lost)'}`);
      if (sw5.bear) parts.push(`5m highs swept @ ${fmt(sw5.bear.level)}${price < sw5.bear.level ? '' : ' (lost)'}`);
      if (sw1.bull) parts.push(`1m lows swept @ ${fmt(sw1.bull.level)}`);
      if (sw1.bear) parts.push(`1m highs swept @ ${fmt(sw1.bear.level)}`);
      notes.sweep = parts.join(' · ') || 'No recent sweep';
    }

    // 6) Volume / pressure: taker-buy ratio, CVD, volume expansion, order book imbalance.
    {
      const r5 = m1.slice(-5), r15 = m1.slice(-15);
      const v5 = r5.reduce((s, x) => s + x.v, 0) || 1, b5 = r5.reduce((s, x) => s + x.bv, 0);
      const v15 = r15.reduce((s, x) => s + x.v, 0) || 1, cvd = r15.reduce((s, x) => s + (2 * x.bv - x.v), 0);
      const tb = clamp((b5 / v5 - 0.5) * 5);
      const cv = clamp((cvd / v15) * 3);
      // Volume expansion on 5m (forming bar scaled by elapsed fraction).
      const prev = m5.slice(-23, -3), avg = prev.reduce((s, x) => s + x.v, 0) / Math.max(prev.length, 1);
      const lastBars = m5.slice(-3).map((x, k, arr) => {
        if (k === arr.length - 1 && !x.closed) { const frac = clamp((now - x.t) / 300000, 0.15, 1); return x.v / frac; }
        return x.v;
      });
      const relVol = avg > 0 ? lastBars.reduce((s, v) => s + v, 0) / 3 / avg : 1;
      const mult = clamp(0.6 + 0.4 * relVol, 0.6, 1.3);
      const book = d.book ? clamp(d.book.imbalance * 1.5) : 0;
      let p = clamp((0.45 * tb + 0.4 * cv + 0.15 * book) * mult);
      if (d.estimatedFlow) p *= 0.7; // feed without real taker data
      f.press = p;
      f._relVol = relVol;
      notes.press = `Taker buy ${(100 * b5 / v5).toFixed(0)}%, CVD ${cv >= 0 ? '+' : ''}${cv.toFixed(2)}, vol ×${relVol.toFixed(2)}${d.book ? `, book ${d.book.imbalance >= 0 ? '+' : ''}${(d.book.imbalance * 100).toFixed(0)}%` : ''}${d.estimatedFlow ? ' (est.)' : ''}`;
    }

    // 7) Momentum with exhaustion guard.
    const r1 = I.rsi(m1.map(x => x.c), 14);
    {
      const roc1 = clamp((price - m1[m1.length - 6].c) / A1 / 2);
      const roc5 = clamp((price - m5[m5.length - 3].c) / A5 / 1.5);
      let exh = 0;
      if (r1 > 78) exh = -0.4; else if (r1 < 22) exh = 0.4;
      f.mom = clamp(0.5 * roc1 + 0.5 * roc5 + exh);
      notes.mom = `1m RSI ${r1.toFixed(0)}, ROC ${roc1 >= 0 ? '+' : ''}${roc1.toFixed(2)}`;
    }

    // --- aggregate --------------------------------------------------------
    const keys = Object.keys(M.weights);
    const active = keys.filter(k => M.weights[k] !== 0);
    const wsum = active.reduce((s, k) => s + Math.abs(M.weights[k]), 0);
    // vote[k] = which way factor k pushes the call (+1 = UP), after fading where the weight is negative.
    const vote = Object.fromEntries(keys.map(k => [k, Math.sign(M.weights[k] || 1) * f[k]]));
    const S = 100 * active.reduce((s, k) => s + M.weights[k] * f[k], 0) / wsum; // -100..100

    // Direction model, on closed 1m candles before the window opened (exactly as it was trained).
    // The model was fitted on the Standard-weight score, so it always uses that, whatever the mode.
    const SW = MODES.standard.weights, swk = Object.keys(SW).filter(k => SW[k]);
    const Sstd = 100 * swk.reduce((a, k) => a + SW[k] * f[k], 0) / swk.reduce((a, k) => a + Math.abs(SW[k]), 0);
    const pre = m1.filter(x => x.t < win.start && x.closed !== false);
    let pOpen = null;
    if (pre.length >= 62) {
      const cc = pre.map(x => x.c), L = cc.length - 1, c61 = cc.slice(-61);
      const rr = c61.slice(1).map((x, k) => Math.log(x / c61[k]));
      const sg = Math.max(I.stdev(rr), 1e-7);
      const ret = k => Math.log(cc[L] / cc[L - k]) / (sg * Math.sqrt(k));
      const t5 = pre.slice(-5), tb = t5.reduce((a, x) => a + x.bv, 0) / Math.max(1e-9, t5.reduce((a, x) => a + x.v, 0));
      const x = { ...f, r1: ret(1), r3: ret(3), r5: ret(5), r15: ret(15), r60: ret(60), tb: (tb - 0.5) * 10, score: Sstd / 100 };
      const lin = MODEL.b0 + MODEL.keys.reduce((a, k, j) => a + MODEL.w[j] * (Number.isFinite(x[k]) ? x[k] : 0), 0);
      pOpen = 1 / (1 + Math.exp(-lin));
    }
    const mEdge = pOpen == null ? 0 : Math.abs(pOpen - 0.5);
    const dir = pOpen == null || mEdge < 0.005 ? 0 : pOpen > 0.5 ? 1 : -1;
    const agree = active.filter(k => Math.sign(vote[k]) === dir && Math.abs(vote[k]) >= 0.15).length;
    const strongOpp = active.filter(k => Math.sign(vote[k]) === -dir && Math.abs(vote[k]) >= 0.5).length;
    const htfAligned = dir !== 0 && f.htf * dir > 0.15;
    const htfOpposed = dir !== 0 && f.htf * dir < -0.35;
    // Triggers: a held liquidity sweep in the call's direction, or a pressure+momentum exhaustion to fade.
    const trigger = dir === 0 ? null
      : f.sweep * dir > 0.4 ? 'liquidity sweep'
      : (vote.press * dir >= 0.5 && vote.mom * dir >= 0.5) ? 'exhaustion fade' : null;

    // Price-to-beat model: P(close >= open) given distance, time left, 1m realised vol and confluence drift.
    const c1 = m1.map(x => x.c).slice(-61);
    const rets = c1.slice(1).map((x, k) => Math.log(x / c1[k]));
    const sigSec = Math.max(I.stdev(rets) / Math.sqrt(60), 1e-6);
    const T = Math.max(win.remaining, 1);
    // Distance-only part first; the signal's measured edge (by grade) is added once the grade is known.
    const zDist = windowOpen ? Math.log(refPrice / windowOpen) / (sigSec * Math.sqrt(T)) : null;
    let pUp = zDist == null ? null : clamp(I.normCdf(zDist), 0.02, 0.98);

    // Confidence (0-100) is the model's edge on a 0.10 scale; grades come from held-out accuracy bands.
    const conf = dir === 0 ? 0 : clamp(mEdge / 0.1, 0, 1) * 100;
    const grade = mEdge >= EDGE.Ap ? 'A+' : mEdge >= EDGE.A ? 'A' : mEdge >= EDGE.B ? 'B' : mEdge >= EDGE.C ? 'C' : mEdge >= EDGE.D ? 'D' : 'F';
    const gradeWhy = pOpen == null ? ['not enough closed 1m history for the model'] : [];
    // d.calib: live-adapted calibration multiplier (bounded 1.4–2.2 by the app); default is the held-out fit.
    const calib = Number.isFinite(d.calib) ? clamp(d.calib, 1.4, 2.2) : CALIB;
    const pWinOpen = Math.min(PCAP, 0.5 + calib * mEdge);
    // Calibrated P(Up): shift the distance model by the grade's out-of-sample win rate (≈ Φ⁻¹ near 50%).
    if (zDist != null) pUp = clamp(I.normCdf(zDist + dir * (pWinOpen - 0.5) * 2.5066), 0.02, 0.98);

    // --- hard no-trade zones ------------------------------------------------
    const gates = [];
    // fail: the plain-words reason shown when it blocks; info: shown for context only, never blocks or counts as a pass.
    const gate = (id, label, ok, detail, fail, info) => gates.push({ id, label, ok, detail, fail: fail || label, info: !!info });
    const ageSec = (now - (d.priceTime || now)) / 1000;
    gate('fresh', 'Live data fresh', ageSec < 25 && !d.demoStale, ageSec < 25 ? `${Math.max(0, ageSec).toFixed(0)}s old` : `${ageSec.toFixed(0)}s old: stale feed`, `Price data is ${ageSec.toFixed(0)} seconds old`);
    const atrRank = I.pctRank(a5.slice(-100), A5);
    // Info only since Dec 22: on Nov 20–Dec 20 official results, calls this blocked hit 64.6% (only blocker)
    // vs 64.8% for calls that passed every filter, so it removed good calls without improving accuracy.
    gate('vol_floor', 'Volatility', true, `ATR5 ${fmt(A5)} (${(atrRank * 100).toFixed(0)}th pct)${atrRank < 0.15 ? ' · quiet market' : ''}`, null, true);
    const shock = Math.max(...m1.slice(-2).map(x => x.h - x.l)) / A1;
    gate('shock', 'No shock candle', shock < 3.5, `last 1m range ${shock.toFixed(1)}× ATR1`, `Shock candle: last minute moved ${shock.toFixed(1)}× its normal range`);
    gate('htf_conflict', '15m/1h not opposing', !htfOpposed, `HTF ${f.htf >= 0 ? '+' : ''}${f.htf.toFixed(2)}${htfAligned ? ' (aligned)' : ''}`, `15m/1h trend points the other way (${f.htf >= 0 ? '+' : ''}${f.htf.toFixed(2)})`);
    gate('timing', 'Inside entry window', win.elapsed <= M.entryUntil, `${fmtClock(win.elapsed)} / entries until ${fmtClock(M.entryUntil)}`, `Entry window closed (${fmtClock(win.elapsed)} in, entries until ${fmtClock(M.entryUntil)})`);
    const dist = windowOpen ? refPrice - windowOpen : 0;
    // Wider when the Binance−Chainlink basis has been unstable (d.basisMad = median abs deviation, $).
    // plus the uncertainty of an estimated price to beat (ref.err) when the official one isn't out yet.
    const closeBand = (Math.max(12, 0.15 * A5, 2.5 * (d.basisMad || 0)) + (ref && ref.err ? 2 * ref.err : 0)) * (win.remaining < 90 ? 1.5 : 1);
    const tooClose = windowOpen && win.elapsed > 60 && Math.abs(dist) < closeBand;
    gate('basis', 'Clear of price to beat', !tooClose, windowOpen ? `${dist >= 0 ? '+' : ''}${fmt(dist)} vs open` : 'open unknown', `Too close to price to beat: $${Math.abs(dist || 0).toFixed(0)} (needs $${closeBand.toFixed(0)})`);
    let blocker = null;
    if (dir !== 0) {
      const AA = modeKey === 'scalp' ? A1 : A5;
      const zones = dir > 0
        ? [...obFast.bear, ...obSlow.bear, ...fvFast.bear, ...fvSlow.bear].filter(z => z.hi > price)
        : [...obFast.bull, ...obSlow.bull, ...fvFast.bull, ...fvSlow.bull].filter(z => z.lo < price);
      const gap = z => dir > 0 ? Math.max(0, z.lo - price) : Math.max(0, price - z.hi); // 0 = price inside the zone
      const nearest = zones.sort((a, b) => gap(a) - gap(b))[0];
      if (nearest && gap(nearest) < M.opposeDist * AA) blocker = nearest;
      var opposing = nearest || null; // nearest opposing zone, drawn on the chart whether or not it blocks
    }
    // Info only since Dec 22: calls blocked only by an opposing zone hit 67.1% on held-out official results.
    gate('blocker', 'Room to move', true, blocker ? `opposing zone close: ${fmt(blocker.lo)}–${fmt(blocker.hi)}` : 'no opposing zone close', null, true);
    const rng = m5.slice(-12), rh = Math.max(...rng.map(x => x.h)), rl = Math.min(...rng.map(x => x.l));
    const pos = (price - rl) / Math.max(rh - rl, 1e-9);
    const chop = pos > 0.35 && pos < 0.65 && !trigger && mEdge < EDGE.A;
    gate('chop', 'Not mid-range chop', !chop, `price at ${(pos * 100).toFixed(0)}% of 1h range`, `Price stuck mid-range (${(pos * 100).toFixed(0)}% of the 1h range, no trigger)`);
    const exhausted = (dir > 0 && r1 > 80) || (dir < 0 && r1 < 20);
    gate('exhaustion', 'Not overextended', !exhausted, `1m RSI ${r1.toFixed(0)}`, `Overextended (1m RSI ${r1.toFixed(0)})`);

    const blocked = gates.filter(isBlocking);
    const actionable = dir !== 0 && blocked.length === 0 && isHighGrade(grade);
    const bias = actionable ? (dir > 0 ? 'UP' : 'DOWN') : 'NEUTRAL';

    // --- invalidation & target ------------------------------------------------
    const lv = levels(dir, price, { modeKey, A1, A5, sw5, sw1, ob5, ob1, fv5, fv1, ob15, fv15, m1: m1c, m5: m5c, obBull, obBear, fvBull, fvBear });

    // --- scalp setups (always computed from 1m) --------------------------------
    const scalps = scalpSetups({ m1: m1c, A1, A5, price, sw1, ob1, fv1, bias5: f._s5, now });

    return {
      t: now, demo: !!d.demo, mode: modeKey, price, window: { ...win, open: windowOpen, bnOpen, openSrc: ref ? (ref.src || 'chainlink') : 'binance', openErr: ref ? ref.err || 0 : null, basis: ref ? price - ref.price : 0, dist },
      factors: keys.map(k => ({ key: k, label: FACTOR_LABELS[k], value: f[k], vote: M.weights[k] ? vote[k] : 0, weight: M.weights[k], note: notes[k] })),
      score: S, dir, lean: dir > 0 ? 'UP' : dir < 0 ? 'DOWN' : 'FLAT', bias, actionable,
      sigSec, zShift: dir * (pWinOpen - 0.5) * 2.5066,
      grade, gradeWhy, conf: Math.round(conf), pUp, pOpen, pWinOpen, mEdge, calib, blocker, opposing: typeof opposing === 'undefined' ? null : opposing, agree, strongOpp, htfAligned, trigger,
      gates, blocked, invalidation: lv.inv, invalidationWhy: lv.invWhy, target: lv.tgt, targetWhy: lv.tgtWhy,
      atr: { m1: A1, m5: A5, m15: A15 }, rsi1: r1, sigSec,
      zones: { ob5, fv5, ob15, fv15, sw5, swings5: { highs: st5.highs.slice(-4), lows: st5.lows.slice(-4) } },
      scalps,
    };
  }

  /* Market-price gate: only call a side when the calibrated win chance beats what that side costs
   * on Polymarket right now (best ask / stake-sized fill + taker fee). `q` is the quote for the side
   * the engine leans to, or null when no odds are available (fail closed). Mutates and returns ev. */
  function applyEdge(ev, q, minEdge) {
    // Without a price to beat yet, fall back to the model's open-time win chance (never skip the gate).
    const pWin = ev.dir === 0 ? null : ev.pUp != null ? (ev.dir > 0 ? ev.pUp : 1 - ev.pUp) : ev.pWinOpen ?? null;
    if (ev.dir !== 0 && pWin == null) { ev.gates = ev.gates.filter(g => g.id !== 'edge'); ev.gates.push({ id: 'edge', label: 'Beats odds after fee', ok: false, detail: 'no win estimate yet', fail: 'No win estimate yet' }); ev.blocked = ev.gates.filter(isBlocking); ev.actionable = false; ev.bias = 'NEUTRAL'; ev.edge = null; return ev; }
    if (ev.dir === 0) {
      // No lean: there is no side to price, so this check doesn't apply (shown as N/A, never as a pass).
      ev.edge = null;
      ev.gates = ev.gates.filter(g => g.id !== 'edge');
      ev.gates.push({ id: 'edge', label: 'Beats odds after fee', ok: true, na: true, detail: 'N/A: no directional lean' });
      ev.blocked = ev.gates.filter(isBlocking); ev.actionable = false; ev.bias = 'NEUTRAL';
      return ev;
    }
    let ok = true, detail = '', fail = '';
    ev.edge = null;
    if (pWin != null) {
      if (!q) { ok = false; detail = 'no Polymarket odds: enter the UP price manually'; fail = 'No Polymarket prices'; }
      else if (q.price < 0.05 || q.price > 0.95) { ok = false; detail = `side priced ${(100 * q.price).toFixed(1)}¢: market has all but settled`; fail = `Market has all but settled (${(100 * q.price).toFixed(0)}¢)`; }
      else {
        const edge = pWin - q.cost;
        // An "edge" over 15¢ means the market strongly disagrees. Polymarket traders see the live Chainlink
        // price and we don't, so treat that as information against the call. Our historical calls were
        // almost never priced like this (85 of 90 cost 55¢+ in the first minute).
        const disagree = edge > 0.15;
        ok = edge >= minEdge && !disagree;
        ev.edge = { pWin, price: q.price, ask: q.ask ?? q.price, fee: q.fee, cost: q.cost, edge, src: q.src || 'live', depth: q.depth };
        detail = disagree ? `market strongly disagrees (prices this side at ${(100 * q.price).toFixed(0)}¢ vs our ${(100 * pWin).toFixed(0)}%)`
          : `win ${(100 * pWin).toFixed(1)}% vs cost ${(100 * q.cost).toFixed(1)}¢ → ${edge >= 0 ? '+' : '−'}${Math.abs(100 * edge).toFixed(1)}¢${ok ? '' : ` (need +${(100 * minEdge).toFixed(1)}¢)`}`;
        fail = disagree ? `Market strongly disagrees: prices our side at ${(100 * q.price).toFixed(0)}¢ vs our ${(100 * pWin).toFixed(0)}%`
          : `Too expensive: ${(100 * q.cost).toFixed(1)}¢ with fee vs ${(100 * pWin).toFixed(1)}% win chance`;
      }
    }
    ev.gates = ev.gates.filter(g => g.id !== 'edge');
    ev.gates.push({ id: 'edge', label: 'Beats odds after fee', ok, detail, fail });
    ev.blocked = ev.gates.filter(isBlocking);
    ev.actionable = ev.dir !== 0 && ev.blocked.length === 0 && isHighGrade(ev.grade);
    ev.bias = ev.actionable ? (ev.dir > 0 ? 'UP' : 'DOWN') : 'NEUTRAL';
    return ev;
  }

  function levels(dir, price, x) {
    const { A1, A5, modeKey } = x;
    const minGap = 0.35 * A1, maxGap = (modeKey === 'scalp' ? 1.2 : 2) * A5;
    const buf = 0.1 * A1;
    const sw1 = I.structure(x.m1, 2), sw5p = I.pivots(x.m5, 2);
    let inv = null, invWhy = '', tgt = null, tgtWhy = '';
    if (dir === 0) return { inv, invWhy, tgt, tgtWhy };
    const cands = [], targs = [];
    if (dir > 0) {
      if (x.sw5.bull) cands.push([x.sw5.bull.extreme, '5m sweep low']);
      if (x.sw1.bull) cands.push([x.sw1.bull.extreme, '1m sweep low']);
      [...x.ob5.bull, ...x.ob1.bull, ...x.ob15.bull].forEach(z => cands.push([z.lo, `${z.tf} bullish OB low`]));
      [...x.fv5.bull, ...x.fv1.bull].forEach(z => cands.push([z.lo, 'bullish FVG low']));
      sw1.lows.slice(-3).forEach(p => cands.push([p.p, '1m swing low']));
      const ok = cands.filter(([p]) => price - p >= minGap && price - p <= maxGap).sort((a, b) => b[0] - a[0]);
      if (ok.length) { inv = ok[0][0] - buf; invWhy = `below ${ok[0][1]}`; }
      else { inv = price - (modeKey === 'scalp' ? 1.5 * A1 : A5); invWhy = 'ATR stop (no structure in range)'; }
      sw5p.highs.slice(-6).forEach(p => targs.push([p.p, '5m swing high']));
      sw1.highs.slice(-4).forEach(p => targs.push([p.p, '1m swing high']));
      [...x.ob5.bear, ...x.ob15.bear].forEach(z => targs.push([z.lo, `${z.tf} bearish OB`]));
      [...x.fv5.bear].forEach(z => targs.push([z.lo, 'bearish FVG']));
      const tk = targs.filter(([p]) => p - price >= 0.3 * A1).sort((a, b) => a[0] - b[0]);
      if (tk.length) { tgt = tk[0][0]; tgtWhy = tk[0][1]; } else { tgt = price + A5; tgtWhy = '1× ATR5'; }
    } else {
      if (x.sw5.bear) cands.push([x.sw5.bear.extreme, '5m sweep high']);
      if (x.sw1.bear) cands.push([x.sw1.bear.extreme, '1m sweep high']);
      [...x.ob5.bear, ...x.ob1.bear, ...x.ob15.bear].forEach(z => cands.push([z.hi, `${z.tf} bearish OB high`]));
      [...x.fv5.bear, ...x.fv1.bear].forEach(z => cands.push([z.hi, 'bearish FVG high']));
      sw1.highs.slice(-3).forEach(p => cands.push([p.p, '1m swing high']));
      const ok = cands.filter(([p]) => p - price >= minGap && p - price <= maxGap).sort((a, b) => a[0] - b[0]);
      if (ok.length) { inv = ok[0][0] + buf; invWhy = `above ${ok[0][1]}`; }
      else { inv = price + (modeKey === 'scalp' ? 1.5 * A1 : A5); invWhy = 'ATR stop (no structure in range)'; }
      sw5p.lows.slice(-6).forEach(p => targs.push([p.p, '5m swing low']));
      sw1.lows.slice(-4).forEach(p => targs.push([p.p, '1m swing low']));
      [...x.ob5.bull, ...x.ob15.bull].forEach(z => targs.push([z.hi, `${z.tf} bullish OB`]));
      [...x.fv5.bull].forEach(z => targs.push([z.hi, 'bullish FVG']));
      const tk = targs.filter(([p]) => price - p >= 0.3 * A1).sort((a, b) => b[0] - a[0]);
      if (tk.length) { tgt = tk[0][0]; tgtWhy = tk[0][1]; } else { tgt = price - A5; tgtWhy = '1× ATR5'; }
    }
    return { inv, invWhy, tgt, tgtWhy };
  }

  function scalpSetups({ m1, A1, price, sw1, ob1, fv1, bias5 }) {
    const out = [];
    const st = I.structure(m1, 2);
    const nextHigh = st.highs.map(p => p.p).filter(p => p > price + 0.3 * A1).sort((a, b) => a - b)[0] ?? price + 2 * A1;
    const nextLow = st.lows.map(p => p.p).filter(p => p < price - 0.3 * A1).sort((a, b) => b - a)[0] ?? price - 2 * A1;
    const add = (dir, kind, inv, tgt, why) => {
      // Keep the stop outside normal 1m noise (>= 0.3 ATR1) and not absurdly wide (<= 3 ATR1).
      if (dir > 0) inv = Math.min(inv, price - 0.3 * A1); else inv = Math.max(inv, price + 0.3 * A1);
      const risk = Math.abs(price - inv), rew = Math.abs(tgt - price);
      if (risk > 3 * A1 || !Number.isFinite(rew)) return;
      out.push({ dir, kind, entry: price, inv, tgt, rr: rew / risk, aligned: Math.sign(bias5) === dir && Math.abs(bias5) > 0.15, why });
    };
    if (sw1.bull && price > sw1.bull.level && sw1.bull.age <= 3)
      add(1, 'Sell-side sweep reclaimed', sw1.bull.extreme - 0.1 * A1, nextHigh, `swept ${fmt(sw1.bull.level)}, ${sw1.bull.age}m ago`);
    if (sw1.bear && price < sw1.bear.level && sw1.bear.age <= 3)
      add(-1, 'Buy-side sweep rejected', sw1.bear.extreme + 0.1 * A1, nextLow, `swept ${fmt(sw1.bear.level)}, ${sw1.bear.age}m ago`);
    const bz = zoneReaction(fv1.bull, 1, m1, price, A1);
    if (bz.s >= 0.6) add(1, '1m FVG retest', bz.zone.lo - 0.1 * A1, nextHigh, `gap ${fmt(bz.zone.lo)}–${fmt(bz.zone.hi)}`);
    const sz = zoneReaction(fv1.bear, -1, m1, price, A1);
    if (sz.s >= 0.6) add(-1, '1m FVG retest', sz.zone.hi + 0.1 * A1, nextLow, `gap ${fmt(sz.zone.lo)}–${fmt(sz.zone.hi)}`);
    const bo = zoneReaction(ob1.bull, 1, m1, price, A1);
    if (bo.s >= 1) add(1, '1m OB bounce', bo.zone.lo - 0.1 * A1, nextHigh, `block ${fmt(bo.zone.lo)}–${fmt(bo.zone.hi)}`);
    const so = zoneReaction(ob1.bear, -1, m1, price, A1);
    if (so.s >= 1) add(-1, '1m OB rejection', so.zone.hi + 0.1 * A1, nextLow, `block ${fmt(so.zone.lo)}–${fmt(so.zone.hi)}`);
    return out.filter(s => s.rr > 0 && s.rr <= 8).sort((a, b) => (b.aligned - a.aligned) || (b.rr - a.rr)).slice(0, 4);
  }

  // --- formatting helpers used in notes -------------------------------------
  function fmt(x) { return x == null ? '—' : Math.abs(x) >= 1000 ? x.toLocaleString('en-US', { maximumFractionDigits: 0 }) : x.toFixed(1); }
  function fmtClock(s) { s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
  function fmtBias(v) { return v > 0.15 ? 'bull' : v < -0.15 ? 'bear' : 'flat'; }
  function obNote(b, s) {
    const p = [];
    if (b.zone && b.s > 0) p.push(`${b.zone.tf} bull OB ${fmt(b.zone.lo)}–${fmt(b.zone.hi)}${b.s >= 1 ? ' (reacting)' : ''}`);
    if (s.zone && s.s > 0) p.push(`${s.zone.tf} bear OB ${fmt(s.zone.lo)}–${fmt(s.zone.hi)}${s.s >= 1 ? ' (rejecting)' : ''}`);
    return p.join(' · ') || 'No active block near price';
  }
  function fvgNote(b, s) {
    const p = [];
    if (b.zone && b.s > 0) p.push(`bull FVG ${fmt(b.zone.lo)}–${fmt(b.zone.hi)}${b.s >= 1 ? ' (held)' : ''}`);
    if (s.zone && s.s > 0) p.push(`bear FVG ${fmt(s.zone.lo)}–${fmt(s.zone.hi)}${s.s >= 1 ? ' (rejected)' : ''}`);
    return p.join(' · ') || 'No open gap near price';
  }

  // --- signal lifecycle -------------------------------------------------------
  /* Rules:
   *  - A signal is issued only when the evaluation is actionable (grade B or better, all gates pass).
   *  - At most 2 high-grade signals per 5-minute window, at least 45s apart.
   *  - The 2nd one in a window must beat the 1st's confidence; if it reverses direction it must be A+.
   *  - Confidence holds for `hold` seconds, then fades linearly to 35% at `expire`, then the signal expires.
   *  - Invalidated immediately when live price trades through the invalidation level, or when the
   *    engine flips to the opposite side with score >= 35.
   *  - Re-evaluations that agree mark the signal "reconfirmed" but do not reset its decay clock.
   */
  function decay(ageSec, modeKey) {
    const M = MODES[modeKey] || MODES.standard;
    if (ageSec <= M.hold) return { k: 1, phase: 'fresh' };
    if (ageSec >= M.expire) return { k: 0, phase: 'expired' };
    const k = 1 - 0.65 * (ageSec - M.hold) / (M.expire - M.hold);
    return { k, phase: k > 0.7 ? 'aging' : 'stale' };
  }

  function createManager(saved) {
    const st = { active: null, history: [], ...(saved || {}) };
    const CAP = st.cap || HIST_CAP;
    st.history = Array.isArray(st.history) ? st.history.slice(-CAP) : [];
    // After a reload `active` is a separate JSON copy: re-link it to its history row.
    if (st.active) st.active = st.history.find(h => h.id === st.active.id) || null;
    const bootNow = Date.now();
    for (const h of st.history) if (h.status === 'live' && bootNow >= h.wStart + W * 1000) { h.status = 'expired'; h.endReason = 'window closed'; h.endT = h.wStart + W * 1000; }

    function step(ev, now) {
      const events = [];
      // A pre-open call becomes the live call the moment its window opens.
      const pend = st.history.find(h => h.status === 'pending' && h.wStart === ev.window.start && !!h.demo === !!ev.demo);
      if (pend && (!st.active || st.active.status !== 'live')) { pend.status = 'live'; st.active = pend; events.push('opened'); }
      for (const h of st.history) if (h.status === 'pending' && now >= h.wStart + W * 1000) { h.status = 'expired'; h.endReason = 'window closed'; h.endT = now; }
      const a = st.active;
      if (a) {
        const age = (now - Math.max(a.t, a.wStart)) / 1000; // a pre-open call's clock starts at the open
        if (a.status === 'live') {
          const crossed = a.dir > 0 ? ev.price <= a.inv : ev.price >= a.inv;
          const flipped = ev.dir === -a.dir && Math.abs(ev.score) >= 35;
          if (crossed) { a.status = 'invalidated'; a.endReason = `price through ${fmt(a.inv)}`; a.endT = now; events.push('invalidated'); }
          else if (flipped) { a.status = 'invalidated'; a.endReason = 'engine flipped'; a.endT = now; events.push('invalidated'); }
          else if (decay(age, a.mode).phase === 'expired') { a.status = 'expired'; a.endT = now; events.push('expired'); }
          else if (now >= a.wStart + W * 1000) { a.status = 'expired'; a.endReason = 'window closed'; a.endT = now; events.push('expired'); }
          else if (ev.actionable && ev.dir === a.dir) { a.reconfirms = (a.reconfirms || 0) + 1; a.lastConf = ev.conf; }
        }
      }
      const cur = st.active && st.active.status === 'live' ? st.active : null;
      if (!cur && ev.actionable) {
        const inWin = st.history.filter(h => h.wStart === ev.window.start && !!h.demo === !!ev.demo);
        const lastIssued = inWin[inWin.length - 1];
        let ok = inWin.length < 2;
        let why = ok ? '' : 'window cap reached (2)';
        if (ok && lastIssued) {
          if ((now - lastIssued.t) / 1000 < 45) { ok = false; why = 'cooldown'; }
          else if (ev.conf <= lastIssued.conf) { ok = false; why = '2nd signal must beat 1st confidence'; }
          else if (ev.dir !== lastIssued.dir && ev.grade !== 'A+') { ok = false; why = 'reversal inside a window needs A+'; }
        }
        if (ok) {
          const sig = {
            id: `${now}`, t: now, wStart: ev.window.start, mode: ev.mode, dir: ev.dir, grade: ev.grade,
            conf: ev.conf, pUp: ev.pUp, price: ev.price, open: ev.window.open, inv: ev.invalidation,
            tgt: ev.target, trigger: ev.trigger, status: 'live', reconfirms: 0, result: null, demo: ev.demo,
            openSrc: ev.window.openSrc, elapsed: Math.round(ev.window.elapsed),
            // Entry time relative to the open (s). Tested on real trade prices: the edge is before the open and
            // gone after it, so any in-window call is marked late.
            entryRel: Math.round((now - ev.window.start) / 1000), late: now > ev.window.start + 1000,
            // Odds at issue: what this side cost on Polymarket (price + taker fee) and the edge we saw.
            pWin: ev.edge ? ev.edge.pWin : null, mktPx: ev.edge ? ev.edge.price : null, fee: ev.edge ? ev.edge.fee : null,
            cost: ev.edge ? ev.edge.cost : null, edge: ev.edge ? ev.edge.edge : null, oddsSrc: ev.edge ? ev.edge.src : null,
            // Paper trading: best ask when the call fired vs the stake-sized fill (walking the book) + fee.
            ask: ev.edge ? ev.edge.ask : null, mEdge: ev.mEdge ?? null, calib: ev.calib ?? null,
          };
          st.active = sig;
          st.history.push(sig);
          if (st.history.length > CAP) st.history = st.history.slice(-CAP);
          events.push('issued');
        } else {
          st.suppressed = { t: now, why };
        }
      }
      return events;
    }

    // Pre-open call for the next window (made in its last 20 s from the preview). Counts toward that window's cap.
    function issuePre(sig) {
      if (st.history.some(h => h.wStart === sig.wStart && !!h.demo === !!sig.demo)) return false;
      const rec = { reconfirms: 0, result: null, ...sig, status: 'pending', late: false };
      st.history.push(rec);
      if (st.history.length > CAP) st.history = st.history.slice(-CAP);
      return rec; // the stored record, so later updates (the +600 ms fill) land on it
    }

    // Fast path for live ticks between evaluations: only checks the invalidation level.
    function tick(price, now) {
      const a = st.active;
      if (!a || a.status !== 'live') return false;
      if (a.dir > 0 ? price <= a.inv : price >= a.inv) {
        a.status = 'invalidated'; a.endReason = `price through ${fmt(a.inv)}`; a.endT = now; return true;
      }
      return false;
    }

    /* Resolve outcomes after the window closes. Priority, best first:
     *   1. the official Polymarket result (ref.official(wStart) -> +1/-1)
     *   2. Chainlink BTC/USD close >= open, from the live RTDS stream (ref.chainlink(wStart) -> {open, close})
     *   3. Binance 5m close >= open, only once 30 minutes have passed (Polymarket publishes in ~5–15 min) with neither of the above.
     * Binance's own verdict is always stored too (bnResult) so disagreements can be counted.
     * A provisional result can be upgraded by a better source later. */
    const RANK = { polymarket: 3, chainlink: 2, binance: 1 };
    function resolve(m5, now, ref) {
      let changed = false;
      for (const h of st.history) {
        if (h.result === 'n/a' || now < h.wStart + W * 1000 + 2000) continue;
        if (h.resSrc === 'polymarket') continue;
        if (now > h.wStart + 3 * 3600e3) { if (!h.result) { h.result = 'n/a'; changed = true; } continue; }
        const c = m5 && m5.find(x => x.t === h.wStart);
        const next = m5 && m5.find(x => x.t === h.wStart + W * 1000);
        if (c && (c.closed || next) && h.bnResult == null) { h.bnResult = c.c >= c.o ? 1 : -1; h.bnOpen = c.o; h.bnClose = c.c; changed = true; }
        let up = null, src = null;
        const off = !h.demo && ref && ref.official ? ref.official(h.wStart) : null;
        if (off) { up = off; src = 'polymarket'; }
        else {
          const cl = !h.demo && ref && ref.chainlink ? ref.chainlink(h.wStart) : null;
          if (cl && cl.open && cl.close) { up = cl.close >= cl.open ? 1 : -1; src = 'chainlink'; h.clOpen = cl.open; h.clClose = cl.close; }
          else if (h.bnResult != null && (h.demo || now > h.wStart + W * 1000 + 1800e3 || !ref)) { up = h.bnResult; src = 'binance'; }
        }
        if (up == null || (h.resSrc && RANK[h.resSrc] >= RANK[src])) continue;
        h.result = up === h.dir ? 'win' : 'loss'; h.resSrc = src; h.outcome = up;
        h.close = src === 'binance' ? h.bnClose : h.clClose ?? h.close; h.wOpen = src === 'binance' ? h.bnOpen : h.clOpen ?? h.wOpen;
        h.pnl = h.cost ? (h.result === 'win' ? 1 - h.cost : -h.cost) : null; // per share; cost includes the fee
        changed = true;
      }
      return changed;
    }

    function stats(demo, mode, since) {
      const done = st.history.filter(h => (h.result === 'win' || h.result === 'loss') && !!h.demo === !!demo && (!mode || (h.mode || 'standard') === mode) && (!since || h.t >= since));
      const by = {};
      for (const h of done) { const g = h.grade; by[g] = by[g] || { w: 0, n: 0 }; by[g].n++; if (h.result === 'win') by[g].w++; }
      const w = done.filter(h => h.result === 'win').length;
      // P&L for a fixed dollar stake per call: shares = stake / cost, a win pays $1 per share.
      const priced = done.filter(h => h.cost > 0);
      const pnlPerUsd = priced.reduce((s, h) => s + (h.result === 'win' ? 1 / h.cost - 1 : -1), 0);
      // Same calls, filled ~600 ms late (the delayed paper column).
      const lagged = priced.filter(h => h.lagCost > 0 && h.lagCost < 1);
      const lagPerUsd = lagged.reduce((s, h) => s + (h.result === 'win' ? 1 / h.lagCost - 1 : -1), 0);
      const avgCost = priced.length ? priced.reduce((s, h) => s + h.cost, 0) / priced.length : null;
      const avgEdge = priced.length ? priced.reduce((s, h) => s + (h.edge || 0), 0) / priced.length : null;
      const cmp = done.filter(h => h.bnResult != null && h.outcome != null && h.resSrc !== 'binance');
      const disagree = cmp.filter(h => h.bnResult !== h.outcome).length;
      const src = {}; for (const h of done) src[h.resSrc || 'binance'] = (src[h.resSrc || 'binance'] || 0) + 1;
      return { n: done.length, w, rate: done.length ? w / done.length : null, by, priced: priced.length, pnlPerUsd, roi: priced.length ? pnlPerUsd / priced.length : null, lagged: lagged.length, lagPerUsd, avgCost, avgEdge, cmp: cmp.length, disagree, src };
    }

    return { state: st, step, tick, resolve, stats, decay, issuePre };
  }

  root.ENGINE = { MODEL, MODES, GRADES, evaluate, applyEdge, decay, createManager, windowInfo, fmt, fmtClock };
})(typeof window !== 'undefined' ? window : globalThis);
