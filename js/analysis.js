/* Analysis panels: live market odds, chart readings, timeframe agreement, market intelligence, risk watch and
 * liquidity walls. Information only: nothing here makes a call, sends an alert, places a trade or touches a wallet.
 *
 * API:
 *   const an = ANALYSIS.create(containerEl, opts);  an.render();  an.destroy();  an.readings
 *   opts (each a function, called on every render; any may return null):
 *     now()       page clock ms                      w5()       { start, end } current 5-minute window
 *     live()      latest Binance BTCUSDT price       chainlink() our Chainlink estimate (Polymarket settles on Chainlink)
 *     ptb5()      { v, src: 'chainlink'|'estimate' } this 5-minute window's price to beat (Chainlink scale)
 *     forecast()  { pUp, s, mu }  in-window model chance of UP at its last check (s = seconds into the window)
 *     odds5()     { up, dn, upBid, upAsk, dnBid, dnAsk, oneSided, t }  Polymarket 5m now (0..1)
 *     m15()       { w, end, ptb, up, dn, upBid, upAsk, dnBid, dnAsk, oneSided, t, err }  BTC 15m (js/rounds.js)
 *     walls()     { bid: {price, usd, pct} | null, ask: {...} | null } | null   Binance spot walls (js/depth.js)
 *     flow()      { buyUsd, sellUsd, t }  last 60 s of Binance trades by dollar value
 *     sig()       BTC 1-second log-return volatility from the model's last check
 *   The page calls render() about once a second; the module also renders after each candle fetch.
 *   an.readings: see the comment above compute() for its shape.
 *
 * Own data: Binance BTCUSDT klines 1m, 5m and 15m (120 each) from data-api.binance.vision every 10 s while the tab is
 * visible, plus 1-second klines (last 120 s) when sig() has nothing, to estimate volatility. Paused when hidden.
 * Uses window.IND (js/indicators.js) for EMA, RSI and ATR. All feed values are written with textContent.
 * Colour: white, grey and indigo only. Green, red and amber mean "buy call" on this page, so they are not used here.
 */
(function (root) {
  'use strict';
  const doc = root.document;
  const KLINES = 'https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&limit=120&interval=';
  const FETCH_MS = 10000;        // candle refresh while visible
  const K_STALE_MS = 90000;      // candles older than this are treated as missing
  const FLOW_STALE_MS = 30000;   // flow older than this is treated as missing
  const LIVE_S = 10, OLD_S = 60; // odds age labels: Live / Slow / Old
  const FLOW_LEAD = 0.55;        // buyers' share of 60 s dollar volume >= this: Buyers lead; <= 1 - this: Sellers lead
  const EMA_FLAT_ATR = 0.1;      // |EMA 9 - EMA 21| under this x ATR 14 (1m): Flat
  const RSI_HI = 60, RSI_LO = 40;
  const FC_STEP = 3;             // forecast trend: change of 3 points or more for the favoured side
  const FC_SPAN = 20, FC_TOL = 5;// compare the latest check with the one about 20 s earlier (15 to 25 s)
  const FC_STALE_S = 25;         // latest check older than this: no recent check
  const VOL_N = 20;              // 5m volume: average of the previous 20 candles
  const MULT_MAX = 4;            // risk bar scale: 0 to 4 typical moves
  const DASH = '\u2014';
  const KALSHI = 'Kalshi: not shown. It has no 5-minute BTC market, and its feed wasn\u2019t tested here.';

  const HELP = {
    odds: ['Live market odds', 'What Polymarket\u2019s order books say right now. Each percentage is the midpoint between the best bid and the best ask, so read it as the market\u2019s chance for that side. Buying costs the ask plus a fee, so a little more. The thin bar shows the same split: indigo for UP, grey for DOWN.'],
    p5: ['Polymarket 5m', 'The BTC Up or Down market for the 5-minute window running now. This is the market the page\u2019s calls are about.'],
    p15: ['Polymarket 15m', 'The BTC Up or Down market for the 15-minute window running now. Shown for information: the page makes no calls on it.'],
    age: ['How fresh', 'How long ago these prices were read. Live is 10 seconds or less. Slow is up to a minute. Older than that, treat them as out of date.'],
    spread: ['Spread', 'The gap between the best price someone will sell UP at (ask) and the best price someone will pay (bid), in cents. A wide spread makes getting in and out expensive, and makes the midpoint a rougher guide.'],
    oneside: ['One side only', 'Near the end of a window, a market that looks decided often has orders on one side of the book only, for example buyers of UP at 99\u00a2 and nobody selling. There is no midpoint then, so the page shows the limit the book does give, such as \u226599%.'],
    kalshi: ['Kalshi', 'Kalshi is another US prediction market. It doesn\u2019t run a 5-minute BTC market like the one this page follows, so there is nothing to put beside these windows. The page we compared with showed a Kalshi price for 15-minute windows, but reading Kalshi from this page hasn\u2019t been tested, so no number is shown rather than an unchecked one.'],
    readings: ['Chart readings', 'Simple readings of the Binance chart, shown for context. The forecast is not built from them, and none of them has been tested as a signal. They can all point one way while the forecast points the other: the page we compared with showed a 92% DOWN finish estimate next to four readings pointing UP.'],
    target: ['Price vs 5m target', 'How far our Chainlink estimate of BTC is from this window\u2019s price to beat (Polymarket settles on Chainlink). Near means closer than one typical move for the time left, the same rule as Risk watch.'],
    flow: ['60 s flow', 'Dollar value of Binance trades in the last 60 seconds where the buyer took the ask, against those where the seller hit the bid. Buyers lead at 55% or more on the buy side, Sellers lead at 45% or less, Balanced in between.'],
    ema: ['1m EMA 9 vs 21', 'Two moving averages of closed 1-minute candles: a fast one (9) and a slower one (21). Rising when the fast one is above the slow one by more than a tenth of a typical 1-minute candle (ATR 14), Falling when it is below by as much, Flat otherwise.'],
    rsi: ['1m RSI 14, closed', 'Relative strength of the last 14 closed 1-minute candles, on a 0 to 100 scale. Above 60 reads Strong, below 40 Weak, Neutral in between. It describes the recent candles; it isn\u2019t a signal.'],
    fctrend: ['Forecast trend, 20 s', 'How the in-window model\u2019s chance for the side it favours changed from its check about 20 seconds earlier. Up 3 points or more: Strengthening. Down 3 or more: Weakening. Otherwise Steady. Collecting until this page has seen two checks about 20 s apart in this window.'],
    tf: ['Timeframe agreement', 'Each chart (1-minute, 5-minute, 15-minute, closed candles) reads Up when its close is above its EMA 21 and its EMA 9 is above its EMA 21, Down when both are below, Mixed otherwise. Information only. A similar \u201ceverything agrees\u201d check (price, buyers, EMA and RSI all on the leading side) was tested on 15-minute calls in the Dec 23 2026 comparison study: \u22120.8% after fees with it and \u22120.8% without it, so it added nothing. This exact timeframe rule has not been tested.'],
    intel: ['Market intelligence', 'A few plain numbers about Binance BTC to read beside the odds.'],
    trend: ['1m trend', 'From the 1-minute EMAs, closed candles: Up when EMA 9 is above EMA 21 by more than a tenth of a typical candle, Down when below by as much, Flat otherwise. The small line is the gap between the two.'],
    rsiv: ['Closed RSI', 'RSI 14 of closed 1-minute candles. 50 is neutral; above 70 or below 30 means the recent candles moved mostly one way.'],
    vol: ['5m volume', 'Dollar volume of the last closed 5-minute candle against the average of the 20 before it, so 1.0\u00d7 is normal. The small line is this window\u2019s candle so far against the same average: early in a window it is naturally low.'],
    risk: ['Risk watch', 'How far BTC is from the price to beat, measured against how much BTC usually moves in the time that is left. It reads prices only. It is not a forecast.'],
    typical: ['Typical moves', 'Distance to the price to beat divided by a typical move for the time left. Under 1\u00d7 counts as near: the side that\u2019s ahead can still change. The bar runs from 0 to 4 typical moves, with a mark at 1\u00d7.'],
    dist: ['Distance', 'Our Chainlink estimate of BTC minus this window\u2019s price to beat. Positive means above. Polymarket settles on Chainlink, not on Binance.'],
    left: ['Time to close', 'Time until this 5-minute window closes and the market settles.'],
    spreadUp: ['Polymarket UP spread', 'Best ask minus best bid for UP in this 5-minute market, in cents.'],
    typmove: ['Typical move', 'BTC\u2019s recent 1-second volatility \u00d7 price \u00d7 \u221a(seconds left). It shrinks as the close nears. The volatility comes from the model\u2019s last check, or, before the first check, from the last 120 one-second Binance candles.'],
    behind: ['Polymarket\u2019s price for the side that\u2019s behind', 'The midpoint Polymarket gives the side that is losing right now: DOWN when BTC is above the price to beat, UP when below. It is the market\u2019s own price for a turnaround, not our model\u2019s, and it hasn\u2019t been tested as a signal.'],
    walls: ['Liquidity walls', 'The biggest groups of resting orders near the price on Binance spot: buyers below the price (bid wall) and sellers above it (ask wall). Big orders can slow a move, but they can be pulled at any moment, so this is information only.'],
    bidwall: ['Bid wall', 'Dollar size of the largest group of resting buy orders below the price, where it sits, and how far below the middle of the book.'],
    askwall: ['Ask wall', 'Dollar size of the largest group of resting sell orders above the price, where it sits, and how far above the middle of the book.'],
    src: ['Data', 'Candles: Binance BTCUSDT 1m, 5m and 15m, refreshed every 10 seconds while this tab is open. Odds: Polymarket order books. Walls and flow: Binance spot. Nothing here is a call.'],
  };

  // ------------------------------------------------------------------ small helpers
  const num = v => { const x = typeof v === 'string' ? parseFloat(v) : v; return typeof x === 'number' && Number.isFinite(x) ? x : null; };
  const safe = fn => { try { return typeof fn === 'function' ? fn() : null; } catch (e) { return null; } };
  const last = a => a[a.length - 1];
  const usd = (v, dp = 2) => `$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
  const signed = (v, dp = 2) => `${v >= 0 ? '+' : '\u2212'}\u2060${usd(v, dp)}`; // word joiner: never break between sign and $
  function big(v) {
    const a = Math.abs(v);
    if (a >= 1e9) return `$${(a / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `$${(a / 1e6).toFixed(2)}M`;
    if (a >= 1e3) return `$${(a / 1e3).toFixed(1)}K`;
    return `$${a.toFixed(0)}`;
  }
  const pct1 = p => `${(p * 100).toFixed(1)}%`;
  const pctTrim = p => { const x = Math.round(p * 1000) / 10; return `${Number.isInteger(x) ? x.toFixed(0) : x.toFixed(1)}%`; };
  const cents = x => { const c = Math.round(x * 1000) / 10; return `${Number.isInteger(c) ? c.toFixed(0) : c.toFixed(1)}\u00a2`; };
  function clock(sec) {
    const s = Math.max(0, Math.floor(sec)), m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, '0')}`;
  }
  function ageTxt(sec) {
    if (sec == null) return DASH;
    const s = Math.max(0, Math.round(sec));
    if (s <= LIVE_S) return `Live \u00b7 ${s} s`;
    if (s <= OLD_S) return `Slow \u00b7 ${s} s`;
    return `Old \u00b7 ${Math.round(s / 60)} min`;
  }
  function stdev(a) {
    if (a.length < 2) return null;
    const m = a.reduce((s, x) => s + x, 0) / a.length;
    return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1));
  }
  async function getJSON(url, ms) {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } finally { clearTimeout(to); }
  }
  const parseK = rows => (Array.isArray(rows) ? rows : []).map(r => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5], T: +r[6], qv: +r[7] }))
    .filter(k => Number.isFinite(k.t) && Number.isFinite(k.c) && k.c > 0);

  /* One side of a Polymarket market: midpoint, or the limit the book gives when it has one side only. */
  function quote(o, side) {
    if (!o) return null;
    const U = side === 'up';
    let mid = num(U ? o.up : o.dn);
    if (mid == null) { const other = num(U ? o.dn : o.up); if (other != null) mid = 1 - other; }
    const bid = num(U ? o.upBid : o.dnBid), ask = num(U ? o.upAsk : o.dnAsk);
    const lop = (bid == null) !== (ask == null);
    if (lop && (o.oneSided || mid == null)) return bid != null ? { v: bid, txt: `\u2265${pctTrim(bid)}`, bound: true } : { v: ask, txt: `\u2264${pctTrim(ask)}`, bound: true };
    if (mid != null) return { v: mid, txt: pct1(mid), bound: false };
    return null;
  }
  function market(o, now, end) {
    if (!o) return null;
    const up = quote(o, 'up'), dn = quote(o, 'dn');
    const upBid = num(o.upBid), upAsk = num(o.upAsk), dnBid = num(o.dnBid), dnAsk = num(o.dnAsk);
    const spread = upBid != null && upAsk != null ? Math.max(0, upAsk - upBid) : null;
    const t = num(o.t);
    let oneNote = null;
    if (o.oneSided) {
      const bits = [];
      if ((upBid == null) !== (upAsk == null)) bits.push(upBid != null ? `UP bid ${cents(upBid)}, no ask` : `UP ask ${cents(upAsk)}, no bid`);
      if ((dnBid == null) !== (dnAsk == null)) bits.push(dnBid != null ? `DOWN bid ${cents(dnBid)}, no ask` : `DOWN ask ${cents(dnAsk)}, no bid`);
      oneNote = bits.join(' \u00b7 ') || null;
    }
    return {
      up: up ? up.v : null, dn: dn ? dn.v : null, upTxt: up ? up.txt : DASH, dnTxt: dn ? dn.txt : DASH,
      upBid, upAsk, dnBid, dnAsk, spread, oneSided: !!o.oneSided, oneNote,
      ageS: t != null && now != null ? Math.max(0, (now - t) / 1000) : null,
      secsLeft: end != null && now != null ? Math.max(0, (end - now) / 1000) : null,
      err: o.err || null,
    };
  }

  // ------------------------------------------------------------------ chart maths (closed candles)
  const IND = () => root.IND || null;
  function emaPair(closed) {
    const I = IND();
    if (!I || !closed || closed.length < 30) return null;
    const cs = closed.map(k => k.c);
    const e9 = last(I.ema(cs, 9)), e21 = last(I.ema(cs, 21));
    return Number.isFinite(e9) && Number.isFinite(e21) ? { e9, e21, close: last(cs) } : null;
  }
  function tfLean(closed) {
    const p = emaPair(closed);
    if (!p) return null;
    if (p.close > p.e21 && p.e9 > p.e21) return 'up';
    if (p.close < p.e21 && p.e9 < p.e21) return 'down';
    return 'mixed';
  }
  function vol1s(k1s) {
    const r = [];
    for (let i = 1; i < k1s.length; i++) {
      const dt = (k1s[i].t - k1s[i - 1].t) / 1000;
      if (dt > 0) r.push(Math.log(k1s[i].c / k1s[i - 1].c) / Math.sqrt(dt));
    }
    if (r.length < 30) return null;
    const s = stdev(r);
    return s != null && s > 0 ? s : null;
  }

  // ------------------------------------------------------------------ the panels
  const LIST = [
    ['target', 'Price vs 5m target'],
    ['flow', '60 s flow'],
    ['ema', '1m EMA 9 vs 21'],
    ['rsi', '1m RSI 14, closed'],
    ['fctrend', 'Forecast trend, 20 s'],
  ];
  function template() {
    const tip = (key, label, cls = '') => `<button type="button" class="an-tip${cls ? ' ' + cls : ''}" data-an-help="${key}" aria-expanded="false">${label}</button>`;
    const title = (key, label) => `<h3 class="an-title">${tip(key, label, 'an-ttl')}</h3>`;
    const mkt = (m, label) => `
      <div class="an-mkt" data-m="${m}">
        <div class="an-mkt-top">${tip(m, label, 'an-mname')}<span class="an-left" data-k="${m}-left">${DASH}</span></div>
        <div class="an-split">
          <span class="an-side"><small>UP</small> <b data-k="${m}-up">${DASH}</b></span>
          <span class="an-side an-side-dn"><small>DOWN</small> <b data-k="${m}-dn">${DASH}</b></span>
        </div>
        <div class="an-sbar" data-k="${m}-sbar"><i data-k="${m}-bar"></i></div>
        <div class="an-mkt-foot">${tip('age', DASH, 'an-age')}<span class="an-dot" aria-hidden="true">\u00b7</span>${tip('spread', DASH, 'an-spr')}</div>
      </div>`;
    const box = (key, label, k, extra = '') => `<div class="an-box${extra}">${tip(key, label, 'an-bl')}<b class="an-bv" data-k="${k}">${DASH}</b><small class="an-bs" data-k="${k}-s"></small></div>`;
    return `
      <div class="an-grid">
        <section class="an-card an-odds">
          <div class="an-hd">${title('odds', 'Live market odds')}<span class="an-meta">Polymarket midpoints</span></div>
          ${mkt('p5', 'Polymarket 5m')}
          ${mkt('p15', 'Polymarket 15m')}
          ${tip('kalshi', KALSHI, 'an-kalshi')}
        </section>
        <section class="an-card an-read">
          <div class="an-hd">${title('readings', 'Chart readings')}</div>
          <p class="an-note">Chart readings for context. They are not the reasons for the forecast and not tested signals.</p>
          <ul class="an-list">${LIST.map(([k, l]) => `
            <li class="an-row" data-r="${k}">${tip(k, l, 'an-lbl')}<span class="an-val" data-k="r-${k}-v">${DASH}</span><span class="an-st" data-k="r-${k}-s">${DASH}</span></li>`).join('')}
          </ul>
        </section>
        <section class="an-card an-risk">
          <div class="an-hd">${title('risk', 'Risk watch')}<span class="an-meta" data-k="rk-meta">BTC 5m</span></div>
          <p class="an-rhead" data-k="rk-head">${DASH}</p>
          <div class="an-mult">${tip('typical', DASH, 'an-multv')}<span class="an-mbar" aria-hidden="true"><i data-k="rk-mbar"></i><em></em></span></div>
          <div class="an-boxes an-b2">
            ${box('dist', 'Distance', 'rk-dist')}
            ${box('left', 'Time to close', 'rk-left')}
            ${box('spreadUp', 'Polymarket UP spread', 'rk-spread')}
            ${box('typmove', 'Typical move', 'rk-typ')}
            <div class="an-box an-wide an-behind">${tip('behind', 'Polymarket\u2019s price for the side that\u2019s behind', 'an-bl')}<b class="an-bv" data-k="rk-behind">${DASH}</b></div>
          </div>
        </section>
        <section class="an-card an-tf">
          <div class="an-hd">${title('tf', 'Timeframe agreement')}<span class="an-badge" data-k="tf-head">${DASH}</span></div>
          <div class="an-tfs">${['1m', '5m', '15m'].map(x => `<div class="an-tfc"><span class="an-tfl">${x}</span><b data-k="tf-${x}">${DASH}</b></div>`).join('')}</div>
          <p class="an-foot">Closed candles: close and EMA 9 against EMA 21</p>
        </section>
        <section class="an-card an-intel">
          <div class="an-hd">${title('intel', 'Market intelligence')}<span class="an-meta">Binance BTC</span></div>
          <div class="an-boxes an-b3">
            ${box('trend', '1m trend', 'mi-trend')}
            ${box('rsiv', 'Closed RSI', 'mi-rsi')}
            ${box('vol', '5m volume', 'mi-vol')}
          </div>
        </section>
        <section class="an-card an-walls">
          <div class="an-hd">${title('walls', 'Liquidity walls')}<span class="an-meta">Binance spot</span></div>
          <div class="an-boxes an-b2">
            ${box('bidwall', 'Bid wall', 'wb')}
            ${box('askwall', 'Ask wall', 'wa')}
          </div>
        </section>
      </div>
      <p class="an-src">${tip('src', 'Data', 'an-srcl')}<span data-k="src">Loading Binance candles\u2026</span></p>
      <div class="an-pop" role="tooltip" hidden><b class="an-pop-h"></b><span class="an-pop-t"></span></div>`;
  }

  // ------------------------------------------------------------------ create
  function create(container, opts) {
    opts = opts || {};
    const el = doc.createElement('div');
    el.className = 'an-root';
    el.innerHTML = template();
    container.appendChild(el);

    const K = {};
    el.querySelectorAll('[data-k]').forEach(n => { K[n.dataset.k] = n; });
    const prev = new Map();
    const setText = (k, v) => { const n = K[k]; if (!n) return; const s = v == null ? '' : String(v); if (prev.get(n) !== s) { prev.set(n, s); n.textContent = s; } };
    const setTextEl = (n, v) => { if (!n) return; const s = v == null ? '' : String(v); if (prev.get(n) !== s) { prev.set(n, s); n.textContent = s; } };

    const kl = { '1m': null, '5m': null, '15m': null, '1s': null };
    const kAt = { '1m': 0, '5m': 0, '15m': 0, '1s': 0 };
    let kErr = null, busy = false, lastFetch = 0, timer = null, dead = false, needOwnVol = true, ownVol = null;
    let fcMem = [], fcWin = null, popTrig = null;
    const api = { readings: null, render, destroy };

    // ---------------------------------------------------------------- data
    async function fetchAll() {
      if (busy || dead || doc.hidden) return;
      busy = true; lastFetch = Date.now();
      const ivs = ['1m', '5m', '15m'].concat(needOwnVol ? ['1s'] : []);
      const errs = [];
      await Promise.all(ivs.map(async iv => {
        try {
          const rows = parseK(await getJSON(KLINES + iv, 6000));
          if (rows.length) { kl[iv] = rows; kAt[iv] = Date.now(); }
          else errs.push(`${iv}: empty`);
        } catch (e) { errs.push(`${iv}: ${e.name === 'AbortError' ? 'timeout' : e.message || e}`); }
      }));
      if (kl['1s'] && Date.now() - kAt['1s'] < K_STALE_MS) {
        const now = num(safe(opts.now)) ?? Date.now();
        ownVol = vol1s(kl['1s'].filter(k => k.T < now).slice(-120));
      }
      kErr = errs.length ? errs.join('; ') : null;
      busy = false;
      if (!dead) render();
    }
    function onTimer() { if (!doc.hidden) fetchAll(); }
    function onVis() { if (!doc.hidden && Date.now() - lastFetch >= FETCH_MS) fetchAll(); }
    const fresh = iv => kl[iv] && Date.now() - kAt[iv] < K_STALE_MS ? kl[iv] : null;

    /* an.readings shape (numbers raw: prices in $, odds and spreads 0..1, times in seconds; null when missing):
     * { t, secsLeft,
     *   odds: { p5: Mkt | null, p15: Mkt | null }
     *         Mkt = { up, dn, upTxt, dnTxt, upBid, upAsk, dnBid, dnAsk, spread, oneSided, oneNote, ageS, secsLeft, err }
     *   target:  { price, ptb, src, dist, state: 'above'|'below'|'near'|null }
     *   flow:    { buyUsd, sellUsd, buyShare, state: 'buyers'|'balanced'|'sellers'|null }
     *   ema1m:   { ema9, ema21, gap, band, state: 'rising'|'flat'|'falling'|null }
     *   rsi1m:   { value, state: 'strong'|'neutral'|'weak'|null }
     *   fcTrend: { state: 'strengthening'|'steady'|'weakening'|'collecting'|'stale'|null, side, p, pThen, delta, s, sThen }
     *   tf:      { m1, m5, m15: 'up'|'down'|'mixed'|null, headline: 'all-up'|'all-down'|'partial'|'split'|'all-mixed'|null }
     *   volume5m:{ lastUsd, avgUsd, ratio, nowUsd, nowRatio, nowS }
     *   risk:    { typical, sigma, sigmaSrc: 'model'|'binance-1s'|null, multiple, near, headline, secsLeft, spreadUp,
     *              behind: { side: 'UP'|'DOWN', v, txt } | null }
     *   walls:   { bid: {price, usd, pct} | null, ask: {...} | null } | null
     *   candles: { '1m', '5m', '15m': age in s | null, err } }
     */
    function compute() {
      const now = num(safe(opts.now)) ?? Date.now();
      const w = safe(opts.w5);
      const wStart = w ? num(w.start) : null, wEnd = w ? num(w.end) : null;
      const secsLeft = wEnd != null ? Math.max(0, (wEnd - now) / 1000) : null;
      const sIn = wStart != null ? (now - wStart) / 1000 : null;
      const live = num(safe(opts.live)), cl = num(safe(opts.chainlink));
      const ptbO = safe(opts.ptb5), ptb = ptbO ? num(ptbO.v) : null;
      const o5 = safe(opts.odds5), m15 = safe(opts.m15);
      const R = { t: now, secsLeft };

      // odds
      const p5 = market(o5, now, wEnd);
      const p15 = market(m15, now, m15 ? num(m15.end) : null);
      R.odds = { p5, p15 };

      // volatility and typical move
      const sm = num(safe(opts.sig));
      needOwnVol = !(sm != null && sm > 0);
      const sigma = !needOwnVol ? sm : ownVol;
      const sigmaSrc = !needOwnVol ? 'model' : ownVol != null ? 'binance-1s' : null;
      const px = cl ?? live;
      const typical = sigma != null && px != null && secsLeft != null && secsLeft >= 1 ? sigma * px * Math.sqrt(secsLeft) : null;

      // price vs target (both on Chainlink's scale)
      // In the last 60 s the page passes its settlement-average distance (what Polymarket settles on), so every panel agrees.
      const d5 = safe(opts.dist5), avgD = d5 && num(d5.v) != null && d5.avg;
      const dist = avgD ? num(d5.v) : cl != null && ptb != null ? cl - ptb : null;
      let tState = null;
      if (dist != null) tState = typical != null ? (Math.abs(dist) < typical ? 'near' : dist > 0 ? 'above' : 'below') : dist > 0 ? 'above' : dist < 0 ? 'below' : 'near';
      R.target = { price: cl, ptb, src: ptbO && ptbO.src || null, dist, avg: !!avgD, state: tState };

      // flow
      const f = safe(opts.flow);
      const fb = f ? num(f.buyUsd) : null, fs = f ? num(f.sellUsd) : null, ft = f ? num(f.t) : null;
      const fOk = fb != null && fs != null && fb + fs > 0 && (ft == null || now - ft < FLOW_STALE_MS);
      const share = fOk ? fb / (fb + fs) : null;
      R.flow = { buyUsd: fOk ? fb : null, sellUsd: fOk ? fs : null, buyShare: share, state: share == null ? null : share >= FLOW_LEAD ? 'buyers' : share <= 1 - FLOW_LEAD ? 'sellers' : 'balanced' };

      // candles
      const closedOf = iv => { const a = fresh(iv); return a ? a.filter(k => k.T < now) : null; };
      const c1 = closedOf('1m'), c5 = closedOf('5m'), c15 = closedOf('15m');
      const I = IND();
      R.ema1m = { ema9: null, ema21: null, gap: null, band: null, state: null };
      const ep = emaPair(c1);
      if (ep && I) {
        const atr = last(I.atr(c1, 14));
        const band = Number.isFinite(atr) ? EMA_FLAT_ATR * atr : null;
        const gap = ep.e9 - ep.e21;
        R.ema1m = { ema9: ep.e9, ema21: ep.e21, gap, band, state: band == null ? null : gap > band ? 'rising' : gap < -band ? 'falling' : 'flat' };
      }
      R.rsi1m = { value: null, state: null };
      if (I && c1 && c1.length > 15) {
        const v = I.rsi(c1.map(k => k.c), 14);
        if (Number.isFinite(v)) R.rsi1m = { value: v, state: v > RSI_HI ? 'strong' : v < RSI_LO ? 'weak' : 'neutral' };
      }

      // forecast trend: remember each check of this window
      const fc = safe(opts.forecast);
      if (wStart !== fcWin) { fcMem = []; fcWin = wStart; }
      const fp = fc ? num(fc.pUp) : null, fsec = fc ? num(fc.s) : null;
      if (fp != null && fsec != null && wStart != null && !(sIn != null && fsec > sIn + 2)) { // a check from the future belongs to the last window
        const L0 = last(fcMem);
        if (!L0 || L0.s !== fsec) { fcMem.push({ s: fsec, p: fp }); fcMem.sort((a, b) => a.s - b.s); if (fcMem.length > 40) fcMem.shift(); }
        else L0.p = fp;
      }
      R.fcTrend = { state: null, side: null, p: null, pThen: null, delta: null, s: null, sThen: null };
      if (fcMem.length) {
        const L = last(fcMem);
        const side = L.p >= 0.5 ? 'UP' : 'DOWN';
        R.fcTrend = { ...R.fcTrend, side, p: L.p, s: L.s };
        if (sIn != null && sIn - L.s > FC_STALE_S) R.fcTrend.state = 'stale';
        else {
          const want = L.s - FC_SPAN;
          const cands = fcMem.filter(e => e.s >= want - FC_TOL && e.s <= want + FC_TOL);
          if (!cands.length) R.fcTrend.state = 'collecting';
          else {
            const E = cands.reduce((a, e) => Math.abs(e.s - want) < Math.abs(a.s - want) ? e : a);
            const d = (side === 'UP' ? L.p - E.p : E.p - L.p) * 100;
            Object.assign(R.fcTrend, { pThen: E.p, sThen: E.s, delta: d, state: d >= FC_STEP ? 'strengthening' : d <= -FC_STEP ? 'weakening' : 'steady' });
          }
        }
      }

      // timeframe agreement
      const m1 = tfLean(c1), m5 = tfLean(c5), m15l = tfLean(c15);
      let headline = null;
      const leans = [m1, m5, m15l];
      if (leans.every(x => x != null)) {
        const up = leans.filter(x => x === 'up').length, dn = leans.filter(x => x === 'down').length;
        headline = up === 3 ? 'all-up' : dn === 3 ? 'all-down' : up && dn ? 'split' : up || dn ? 'partial' : 'all-mixed';
      }
      R.tf = { m1, m5, m15: m15l, headline };

      // 5m volume
      R.volume5m = { lastUsd: null, avgUsd: null, ratio: null, nowUsd: null, nowRatio: null, nowS: null };
      if (c5 && c5.length >= VOL_N + 1) {
        const lastC = last(c5), prev = c5.slice(-(VOL_N + 1), -1);
        const avg = prev.reduce((s, k) => s + k.qv, 0) / prev.length;
        if (avg > 0) {
          R.volume5m.lastUsd = lastC.qv; R.volume5m.avgUsd = avg; R.volume5m.ratio = lastC.qv / avg;
          const all5 = fresh('5m'), form = all5 && last(all5);
          const avgNow = c5.slice(-VOL_N).reduce((s, k) => s + k.qv, 0) / VOL_N;
          if (form && form.T >= now && avgNow > 0) {
            R.volume5m.nowUsd = form.qv; R.volume5m.nowRatio = form.qv / avgNow; R.volume5m.nowS = Math.max(0, (now - form.t) / 1000);
          }
        }
      }

      // risk watch
      const multiple = dist != null && typical != null && typical > 0 ? Math.abs(dist) / typical : null;
      const near = multiple != null ? multiple < 1 : null;
      let behind = null;
      if (dist != null && dist !== 0 && o5) {
        const side = dist > 0 ? 'DOWN' : 'UP', q = quote(o5, dist > 0 ? 'dn' : 'up');
        behind = { side, v: q ? q.v : null, txt: q ? q.txt : DASH };
      }
      let rh = null;
      if (secsLeft != null && secsLeft < 1) rh = 'Window closing';
      else if (dist != null) rh = near ? 'Near the price to beat' : dist > 0 ? 'BTC above the price to beat' : dist < 0 ? 'BTC below the price to beat' : 'At the price to beat';
      R.risk = { typical, sigma, sigmaSrc, multiple, near, headline: rh, secsLeft, spreadUp: p5 ? p5.spread : null, behind };

      // walls
      const wl = safe(opts.walls);
      const pickW = x => x && num(x.usd) != null && num(x.price) != null ? { price: num(x.price), usd: num(x.usd), pct: num(x.pct) } : null;
      R.walls = wl ? { bid: pickW(wl.bid), ask: pickW(wl.ask) } : null;

      const ageOf = iv => kAt[iv] ? Math.max(0, (Date.now() - kAt[iv]) / 1000) : null;
      R.candles = { '1m': ageOf('1m'), '5m': ageOf('5m'), '15m': ageOf('15m'), err: kErr };
      return R;
    }

    // ---------------------------------------------------------------- render
    const WORD = {
      target: { above: '\u2191 Above', below: '\u2193 Below', near: '\u2248 Near' },
      flow: { buyers: '\u2191 Buyers lead', balanced: '\u2248 Balanced', sellers: '\u2193 Sellers lead' },
      ema: { rising: '\u2197 Rising', flat: '\u2192 Flat', falling: '\u2198 Falling' },
      rsi: { strong: 'Strong', neutral: 'Neutral', weak: 'Weak' },
      fctrend: { strengthening: 'Strengthening', steady: 'Steady', weakening: 'Weakening', collecting: 'Collecting', stale: 'No recent check' },
      tf: { up: '\u2191 Up', down: '\u2193 Down', mixed: 'Mixed' },
      head: { 'all-up': 'All up', 'all-down': 'All down', partial: 'Partial', split: 'Split', 'all-mixed': 'All mixed' },
    };
    function setRow(k, val, state, word) {
      setText(`r-${k}-v`, val);
      setText(`r-${k}-s`, state ? word[state] : DASH);
      const n = K[`r-${k}-s`];
      if (n) { n.classList.toggle('an-st-none', !state); n.classList.toggle('an-st-hi', state === 'near'); }
    }
    function renderMkt(m, q, label) {
      const card = el.querySelector(`.an-mkt[data-m="${m}"]`);
      const foot = card.querySelector('.an-mkt-foot');
      const ageB = foot.querySelector('.an-age'), sprB = foot.querySelector('.an-spr');
      setText(`${m}-up`, q ? q.upTxt : DASH);
      setText(`${m}-dn`, q ? q.dnTxt : DASH);
      setText(`${m}-left`, q && q.secsLeft != null ? `${clock(q.secsLeft)} left` : DASH);
      const bar = K[`${m}-bar`];
      const upv = q ? (q.up != null ? q.up : q.dn != null ? 1 - q.dn : null) : null;
      bar.style.width = `${upv == null ? 50 : Math.max(0, Math.min(100, upv * 100)).toFixed(1)}%`;
      K[`${m}-sbar`].classList.toggle('an-sbar-none', upv == null);
      setTextEl(ageB, q && q.ageS != null ? ageTxt(q.ageS) : q && q.err ? 'Unavailable' : DASH);
      ageB.classList.toggle('an-dim', !q || q.ageS == null || q.ageS > LIVE_S);
      if (q && q.oneSided) { setTextEl(sprB, 'One side only'); sprB.dataset.anHelp = 'oneside'; sprB.title = q.oneNote || ''; }
      else { setTextEl(sprB, q && q.spread != null ? `Spread ${cents(q.spread)}` : 'Spread \u2014'); sprB.dataset.anHelp = 'spread'; sprB.title = ''; }
      sprB.classList.toggle('an-hi', !!(q && q.oneSided));
      card.classList.toggle('an-stale', !q || q.ageS == null || q.ageS > OLD_S);
      card.title = q && q.err ? `${label}: ${q.err}` : '';
    }
    function render() {
      if (dead) return;
      let R;
      try { R = compute(); } catch (e) { console.error('analysis', e); return; }
      api.readings = R;

      // 1. odds
      renderMkt('p5', R.odds.p5, 'Polymarket 5m');
      renderMkt('p15', R.odds.p15, 'Polymarket 15m');

      // 2. chart readings
      const T = R.target;
      setRow('target', T.dist != null ? `${signed(T.dist)}${T.src === 'estimate' ? ' (target est.)' : ''}` : DASH, T.state, WORD.target);
      const F = R.flow;
      setRow('flow', F.buyShare != null ? `${Math.round(F.buyShare * 100)}% buys \u00b7 ${big(F.buyUsd + F.sellUsd)}` : DASH, F.state, WORD.flow);
      const E = R.ema1m;
      setRow('ema', E.gap != null ? `EMA 9 ${E.gap >= 0 ? 'above' : 'below'} by ${usd(E.gap)}` : DASH, E.state, WORD.ema);
      const S = R.rsi1m;
      setRow('rsi', S.value != null ? S.value.toFixed(1) : DASH, S.state, WORD.rsi);
      const FT = R.fcTrend;
      let ftv = DASH;
      if (FT.p != null) {
        const sp = FT.side === 'UP' ? FT.p : 1 - FT.p;
        ftv = FT.state === 'stale' ? `Last check ${clock(FT.s)}` : FT.pThen != null
          ? `${FT.side} ${pct1(sp)} \u00b7 ${FT.delta >= 0 ? '+' : '\u2212'}${Math.abs(FT.delta).toFixed(1)} pts`
          : `${FT.side} ${pct1(sp)}`;
      }
      setRow('fctrend', ftv, FT.state, WORD.fctrend);

      // 3. risk watch
      const RK = R.risk, riskCard = el.querySelector('.an-risk');
      setText('rk-head', RK.headline || 'Waiting for the price to beat');
      riskCard.classList.toggle('an-near', RK.near === true && !(RK.secsLeft != null && RK.secsLeft < 1));
      const multB = el.querySelector('.an-multv');
      setTextEl(multB, RK.multiple != null ? `${RK.multiple.toFixed(1)}\u00d7 a typical move` : `Typical moves ${DASH}`);
      K['rk-mbar'].style.width = `${RK.multiple != null ? (Math.min(RK.multiple, MULT_MAX) / MULT_MAX * 100).toFixed(1) : 0}%`;
      setText('rk-dist', T.dist != null ? signed(T.dist) : DASH);
      setText('rk-dist-s', T.ptb != null ? `${T.avg ? '60 s avg · ' : ''}to beat ${usd(T.ptb)}${T.src === 'estimate' ? ' (est.)' : ''}` : '');
      setText('rk-left', R.secsLeft != null ? clock(R.secsLeft) : DASH);
      setText('rk-left-s', R.secsLeft != null ? 'BTC 5m window' : '');
      setText('rk-spread', RK.spreadUp != null ? cents(RK.spreadUp) : R.odds.p5 && R.odds.p5.oneSided ? 'One side' : DASH);
      setText('rk-spread-s', RK.spreadUp != null ? 'ask minus bid' : R.odds.p5 && R.odds.p5.oneSided ? 'no midpoint' : '');
      setText('rk-typ', RK.typical != null ? usd(RK.typical, RK.typical < 10 ? 2 : 0) : DASH);
      setText('rk-typ-s', RK.typical == null ? '' : RK.sigmaSrc === 'model' ? 'model\u2019s volatility' : RK.sigmaSrc === 'binance-1s' ? 'Binance, last 120 s' : '');
      setText('rk-behind', RK.behind ? `${RK.behind.side} ${RK.behind.txt}` : DASH);

      // 4. timeframe agreement
      setText('tf-head', R.tf.headline ? WORD.head[R.tf.headline] : DASH);
      setText('tf-1m', R.tf.m1 ? WORD.tf[R.tf.m1] : DASH);
      setText('tf-5m', R.tf.m5 ? WORD.tf[R.tf.m5] : DASH);
      setText('tf-15m', R.tf.m15 ? WORD.tf[R.tf.m15] : DASH);

      // 5. market intelligence
      const tr = { rising: 'Up', falling: 'Down', flat: 'Flat' };
      setText('mi-trend', E.state ? tr[E.state] : DASH);
      setText('mi-trend-s', E.gap != null ? `gap\u00a0${signed(E.gap)}` : '');
      setText('mi-rsi', S.value != null ? S.value.toFixed(1) : DASH);
      setText('mi-rsi-s', S.value != null ? '1m, RSI 14' : '');
      const V = R.volume5m;
      setText('mi-vol', V.ratio != null ? `${V.ratio.toFixed(1)}\u00d7` : DASH);
      setText('mi-vol-s', V.ratio != null ? `average${V.nowRatio != null ? ` \u00b7 now\u00a0${V.nowRatio.toFixed(1)}\u00d7 at\u00a0${clock(V.nowS)}` : ''}` : '');

      // 6. walls
      const wall = (k, w, dir) => {
        setText(k, w ? big(w.usd) : 'Unavailable');
        setText(`${k}-s`, w ? `${usd(w.price)}${w.pct != null ? ` \u00b7 ${Math.abs(w.pct).toFixed(2)}% ${dir} mid` : ''}` : '');
        K[k].classList.toggle('an-na', !w);
      };
      wall('wb', R.walls && R.walls.bid, 'below');
      wall('wa', R.walls && R.walls.ask, 'above');

      // source line
      const a1 = R.candles['1m'];
      setText('src', a1 == null ? (kErr ? `Binance candles unavailable (${kErr}). Retrying every 10 s.` : 'Loading Binance candles\u2026')
        : `Binance candles ${Math.round(a1)} s old${kErr ? ` \u00b7 last problem: ${kErr}` : ''} \u00b7 information only, not a call`);
    }

    // ---------------------------------------------------------------- explanations
    const pop = el.querySelector('.an-pop');
    function closePop() {
      pop.hidden = true;
      if (popTrig) popTrig.setAttribute('aria-expanded', 'false');
      popTrig = null;
    }
    function openPop(trig) {
      const h = HELP[trig.dataset.anHelp];
      if (!h) return;
      if (popTrig === trig) { closePop(); return; }
      closePop();
      pop.querySelector('.an-pop-h').textContent = h[0];
      pop.querySelector('.an-pop-t').textContent = h[1];
      pop.style.left = '0px'; pop.style.top = '0px'; pop.hidden = false;
      const rr = el.getBoundingClientRect(), br = trig.getBoundingClientRect();
      const pw = pop.offsetWidth, ph = pop.offsetHeight;
      const left = Math.max(4, Math.min(br.left - rr.left, rr.width - pw - 4));
      const vh = root.innerHeight || doc.documentElement.clientHeight;
      const above = br.bottom + ph + 10 > vh && br.top - ph - 10 > 0;
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(above ? br.top - rr.top - ph - 6 : br.bottom - rr.top + 6)}px`;
      popTrig = trig; trig.setAttribute('aria-expanded', 'true');
    }
    function onClick(e) {
      const trig = e.target.closest('[data-an-help]');
      if (trig && el.contains(trig)) { e.preventDefault(); openPop(trig); return; }
      if (popTrig) closePop(); // a tap anywhere else, the explanation itself included, closes it
    }
    function onDocClick(e) { if (popTrig && !el.contains(e.target)) closePop(); }
    function onKey(e) { if (e.key === 'Escape' && popTrig) { const t = popTrig; closePop(); t.focus(); } }

    // ---------------------------------------------------------------- lifecycle
    function destroy() {
      if (dead) return;
      dead = true;
      clearInterval(timer); timer = null;
      doc.removeEventListener('visibilitychange', onVis);
      doc.removeEventListener('click', onDocClick, true);
      doc.removeEventListener('keydown', onKey);
      root.removeEventListener('resize', closePop);
      el.removeEventListener('click', onClick);
      el.remove();
    }

    el.addEventListener('click', onClick);
    doc.addEventListener('click', onDocClick, true);
    doc.addEventListener('keydown', onKey);
    doc.addEventListener('visibilitychange', onVis);
    root.addEventListener('resize', closePop);
    render();
    fetchAll();
    timer = setInterval(onTimer, FETCH_MS);
    return api;
  }

  root.ANALYSIS = { create };
})(window);
