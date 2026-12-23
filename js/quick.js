/* Quick view (Dec 23 2026): the BTC 5m page on one phone screen, with a live comment box that can speak.
 * Alerts only. It never trades and never touches a wallet. Information, not advice.
 *
 *   const qv = QUICK.create(containerEl, opts);
 *   qv.render(); qv.muteFor(ms); qv.destroy(); qv.voiceOn (boolean, read/write)
 *   opts: functions, each may return null; every one is read again on each render (about once a second).
 *     now()      page clock ms                       btc()      { binance, chainlink }
 *     basis()    Binance minus Chainlink in $        call5()    our 5m call for this window (see the brief)
 *     ptb5()     { v, src }                          odds5()    { up, dn, upBid, upAsk, dnBid, dnAsk, oneSided, t }
 *     today5()   { calls, wins, losses, pnl, open }  rounds5()  [{ w, kind, dir, result, outcome }] newest first
 *     avgLock5() median seconds into the window      forecast() { pUp, s, lo80, lo50, mid, hi50, hi80 } (Chainlink)
 *     m15()      js/rounds.js ROUNDS.m15             rounds15() Map(windowStart -> 1 | -1)
 *     walls()    { bid: {price, usd, pct}, ask }     flow()     { buyUsd, sellUsd, t } last 60 s
 *
 * Own data: Binance BTCUSDT klines from data-api.binance.vision every 2 s while the tab is visible: 1m (always: the
 * comments read the 1-minute candle), the chart's timeframe, and 1 s (60 s buy/sell split when flow() is null, and the
 * live price when btc() is null). Nothing is fetched or spoken while document.hidden.
 *
 * Card rules. 5m card = OUR call, in the call colours (WAIT amber, UP green, DOWN red), no exit target ("Hold to
 * result": holding beat selling early in our tests). 15m card: we have no tested 15m rule, so it never shows a call
 * and uses no call colours. At 8:30, 9:30 and 10:30 into the 15m window it notes a side priced 75c or more as a
 * "favourite", with the test result of buying it (it lost).
 *
 * Live comments describe what happened; they never say buy or sell. Checked once a second, Binance prices:
 *   NEW CALL          call5() has an UP/DOWN call for a window not yet announced (not if the call is > 60 s old).
 *                     The only comment that mentions our call.
 *   5M / 15M LEAN     BTC beyond the previous 1-minute candle's low (high) for 3 s while also below (above) that
 *     · UNOFFICIAL    market's price to beat; first one per window, 0:05 to 30 s before the close (the rule that
 *                     was tested, Aug 14-Dec 22 2026). Shows "not our call" and the test result (it lost).
 *   RANGE WATCH       the same break held 2 s when no lean applies; says where BTC is against the 5m price to beat.
 *                     Once per side per minute; dropped if not said within 15 s of the break.
 *   NEAR TARGET       last 90 s of the 5m window and the price to beat inside forecast()'s 80% finish range (no
 *                     forecast: within 1.28 x 1 s volatility x sqrt(seconds left)). At most twice per window.
 *   ORDER BLOCK WATCH price inside a 1-minute order block (IND.orderBlocks); once per zone per 3 minutes.
 *   EXECUTED FLOW     buyers' (sellers') share of the last 60 s of traded dollars >= 65%, total >= $20K;
 *                     re-armed when the share falls back under 60%.
 *   PRICE MOVEMENT    the 1-minute candle (10 s+ old) lost (reclaimed) its open, held 2 s, after being at least
 *                     max(0.25 x ATR14, $3) on the other side.
 *   CANDLE RECOVERY / BTC moved max(0.4 x ATR14, $3) and half the candle's range off this minute's low (high), after
 *     PULLBACK        the low (high) was at least half that far from the open. Once per candle.
 *   FORMING CANDLE    45-58 s into the minute, within 15% of the range from the high (low) and at least
 *                     max(0.2 x ATR14, 35% of the range, $3) from the open. Once per candle.
 *   MARKET WATCH      nothing said for 25 s (rotating plain status lines).
 *   Pacing: 8 s between comments, the same type not again within 30 s, NEW CALL always wins (priority in the order
 *   above), and while a 1-minute break is being held (2-3 s) lower types wait so the break note is not delayed.
 *   The last 10 are kept (tap the box). ATR14 is on closed 1-minute candles.
 * Voice: speechSynthesis, off by default, one utterance at a time (anything queued is cancelled), silent while
 * muteFor() runs or the tab is hidden; a comment muted by muteFor() is spoken when the mute ends only if under 8 s old.
 * The toggle tap speaks "Voice on." (iPhone needs a tap before speech works).
 * localStorage: 'btc5m.quick.v1' only ({ voice, tf, wide, last3 }). Feed text is always written with textContent.
 */
(function (root) {
  'use strict';

  const KEY = 'btc5m.quick.v1';
  const HOST = 'https://data-api.binance.vision';
  const TF = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3 };
  const TF_WORD = { '1m': '1-minute', '5m': '5-minute', '15m': '15-minute', '1h': '1-hour' };
  const HIST = 150, KEEP_BARS = 400, BARS = 20, WIDE_BARS = 60;
  const POLL_MS = 2000, TICK_MS = 1000;
  const GAP_MS = 8000, SAME_MS = 30000, IDLE_MS = 25000, KEEP = 10;
  const RANGE_HOLD = 2000, LEAN_HOLD = 3000, BREAK_STALE = 15000;
  const FLOW_HI = 0.65, FLOW_LO = 0.35, FLOW_REARM = 0.60, FLOW_MIN_USD = 20000;
  const FAV_TIMES = [510, 570, 630], FAV_MIN = 0.75;
  const FONT = 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const COL = { up: '#22d3a0', down: '#ff5c7a', ink: '#f4f5f8', mute: '#a9afbd', dim: '#7d8496', accent: '#a5b4fc' };
  const DASH = '\u2014', MINUS = '\u2212', NDASH = '\u2013';

  const LEAN_STATS = 'Leans like this lost money in past tests: 5m \u22121.0% per bet (36,895 bets), 15m \u22121.1% (12,454), Aug 14\u2013Dec 22 2026, bought 12 s later, 5% fee.';
  const FAV_STATS = 'Buying the 75\u00a2+ favourite at these times lost 1.0% per bet in past tests (11,962 bets, Aug 14\u2013Dec 22 2026, price 12 s later, 5% fee). Not a call.';

  // ------------------------------------------------------------------ formatting
  const fin = x => typeof x === 'number' && Number.isFinite(x);
  const num = x => { const v = typeof x === 'string' ? parseFloat(x) : x; return fin(v) ? v : null; };
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const usd2 = v => fin(v) ? (v < 0 ? MINUS : '') + '$' + nf2.format(Math.abs(v)) : DASH;
  const usd0 = v => fin(v) ? (v < 0 ? MINUS : '') + '$' + nf0.format(Math.abs(v)) : DASH;
  const amt = v => !fin(v) ? DASH : Math.abs(v) >= 10 ? '$' + nf0.format(Math.abs(v)) : '$' + Math.abs(v).toFixed(2); // size of a move, no sign
  const sgnUsd = v => !fin(v) ? DASH : (v >= 0 ? '+' : MINUS) + '$' + nf2.format(Math.abs(v));
  const big = v => !fin(v) ? DASH : v >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? '$' + (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? '$' + (v / 1e3).toFixed(1) + 'K' : '$' + v.toFixed(0);
  const pct1 = p => fin(p) ? (p * 100).toFixed(1) + '%' : DASH;
  const pct0 = p => fin(p) ? Math.round(p * 100) + '%' : DASH;
  const cents = p => fin(p) ? String(+(p * 100).toFixed(1)) + '\u00a2' : DASH;
  const mmss = s => { if (!fin(s)) return DASH; s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const two = n => String(n).padStart(2, '0');
  const hm = t => { if (root.TZFMT) return root.TZFMT.hm(t); const d = new Date(t); return two(d.getHours()) + ':' + two(d.getMinutes()); };
  const hms = t => { const d = new Date(t); return hm(t) + ':' + two(d.getSeconds()); };

  function load() { try { const o = JSON.parse(root.localStorage.getItem(KEY)); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; } }
  function save(o) { try { root.localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) { /* storage blocked or full */ } }

  /* Two candles in words. Our own simple rules on a closed candle's shape (range = high - low):
   *  wick on both ends >= 40% of the range -> "Wicks both ways"
   *  top wick >= 45% (closed well below its high) -> "Fell from high"
   *  bottom wick >= 45% (long lower wick) -> "Low rejected"
   *  body <= 15% of the range -> "Nearly flat"
   *  close within the top / bottom 15% of the range -> "Closed near high" / "Closed near low"
   *  otherwise "Finished higher" / "Finished lower". */
  function candleWord(k) {
    if (!k || !fin(k.h) || !fin(k.l)) return DASH;
    const R = k.h - k.l;
    if (!(R > 0)) return 'Did not move';
    const upW = (k.h - Math.max(k.o, k.c)) / R, loW = (Math.min(k.o, k.c) - k.l) / R;
    const body = Math.abs(k.c - k.o) / R, pos = (k.c - k.l) / R;
    if (upW >= 0.4 && loW >= 0.4) return 'Wicks both ways';
    if (upW >= 0.45) return 'Fell from high';
    if (loW >= 0.45) return 'Low rejected';
    if (body <= 0.15) return 'Nearly flat';
    if (pos >= 0.85 && k.c > k.o) return 'Closed near high';
    if (pos <= 0.15 && k.c < k.o) return 'Closed near low';
    return k.c > k.o ? 'Finished higher' : 'Finished lower';
  }

  const TEMPLATE = `
<div class="qv-top">
  <div class="qv-px" role="button" tabindex="0" data-qx="price">
    <div class="qv-lbl"><i class="qv-dot" data-k="dot"></i>Bitcoin · Binance spot</div>
    <div class="qv-big num" data-k="px">—</div>
    <div class="qv-sub num" data-k="cl">Chainlink est. —</div>
  </div>
  <div class="qv-cond" role="button" tabindex="0" data-qx="cond" data-k="condBox" data-dir="0">
    <div class="qv-lbl">Market condition · 1m <span class="qv-carr" data-k="condArr"></span></div>
    <div class="qv-condv" data-k="cond">—</div>
    <div class="qv-sub num" data-k="condSub">—</div>
  </div>
</div>
<div class="qv-cards">
  <section class="qv-card qv-c5" data-k="c5" data-state="wait" aria-label="5 minute market: our call">
    <div class="qv-ch"><span class="qv-ct">Our 5-minute call</span><span class="qv-pill">Unproven</span><span class="qv-left num" role="button" tabindex="0" data-qx="left5" data-k="left5">—</span></div>
    <div class="qv-wrow">
      <span class="qv-word" role="button" tabindex="0" data-qx="word5" data-k="word5">WAIT</span>
      <span class="qv-st" role="button" tabindex="0" data-qx="state5" data-k="st5">—</span>
    </div>
    <div class="qv-stsub" role="button" tabindex="0" data-qx="state5" data-k="st5b">—</div>
    <p class="qv-plain" role="button" tabindex="0" data-qx="word5" data-k="plain5">Loading…</p>
    <div class="qv-mx" data-k="mx5" hidden>
      <div role="button" tabindex="0" data-qx="callpx"><span>Most to pay</span><b class="num" data-k="max5">—</b></div>
      <div role="button" tabindex="0" data-qx="callpx"><span>Price now</span><b class="num" data-k="now5">—</b></div>
    </div>
    <div class="qv-rows">
      <div class="qv-r" role="button" tabindex="0" data-qx="ptb5"><span>5m target</span><b class="num" data-k="ptb5">—</b></div>
      <div class="qv-r" role="button" tabindex="0" data-qx="dist5"><span>Distance</span><b class="num" data-k="dist5">—</b></div>
      <div class="qv-r" role="button" tabindex="0" data-qx="odds5"><span>Odds</span><b class="num qv-odds" data-k="odds5b"><i>↑</i><span data-k="up5">—</span> <i>↓</i><span data-k="dn5">—</span><em data-k="os5"></em></b></div>
      <div class="qv-r" role="button" tabindex="0" data-qx="callpx"><span>Call</span><b class="num" data-k="callpx">—</b></div>
      <div class="qv-r" role="button" tabindex="0" data-qx="hold"><span>Exit</span><b>Hold to result</b></div>
    </div>
    <div class="qv-note" role="button" tabindex="0" data-qx="today"><span class="qv-nl">Today <em class="qv-unp">Unproven</em><span class="qv-open" data-k="open5"></span></span><span class="qv-nv num" data-k="today5">—</span></div>
    <div class="qv-strip" role="button" tabindex="0" data-qx="strip5"><span class="qv-no">New → Old</span><span class="qv-chips" data-k="strip5"></span></div>
  </section>
  <section class="qv-card qv-c15" aria-label="15 minute market: odds only">
    <div class="qv-ch"><span class="qv-ct">15 Minute</span><span class="qv-pill">Info</span><span class="qv-left num" role="button" tabindex="0" data-qx="left15" data-k="left15">—</span></div>
    <div class="qv-wrow">
      <span class="qv-word qv-w15" role="button" tabindex="0" data-qx="head15">No call</span>
      <span class="qv-st qv-st15" role="button" tabindex="0" data-qx="head15">Odds only</span>
    </div>
    <div class="qv-stsub num" role="button" tabindex="0" data-qx="win15" data-k="win15">—</div>
    <div class="qv-rows">
      <div class="qv-r" role="button" tabindex="0" data-qx="ptb15"><span>15m target</span><b class="num" data-k="ptb15">—</b></div>
      <div class="qv-r" role="button" tabindex="0" data-qx="dist15"><span>Distance</span><b class="num" data-k="dist15">—</b></div>
      <div class="qv-r" role="button" tabindex="0" data-qx="odds15"><span>Odds</span><b class="num qv-odds" data-k="odds15b"><i>↑</i><span data-k="up15">—</span> <i>↓</i><span data-k="dn15">—</span><em data-k="os15"></em></b></div>
      <div class="qv-r" role="button" tabindex="0" data-qx="asks15"><span>Buy price</span><b class="num"><i>↑</i><span data-k="ua15">—</span> <i>↓</i><span data-k="da15">—</span></b></div>
    </div>
    <div class="qv-note qv-n15" role="button" tabindex="0" data-qx="note15" data-k="n15box"><span class="qv-nl" data-k="note15a">No tested 15m rule</span><span class="qv-nv" data-k="note15">odds only</span></div>
    <div class="qv-strip" role="button" tabindex="0" data-qx="strip15"><span class="qv-no">New → Old</span><span class="qv-chips" data-k="strip15"></span></div>
  </section>
</div>
<section class="qv-say" data-k="say" data-type="idle" aria-label="Live comments">
  <div class="qv-say-ico" data-k="sayIco" role="button" tabindex="0" data-qx="sayinfo" aria-label="About live comments"><svg viewBox="0 0 24 24" width="18" height="18"><rect x="3.5" y="9" width="3" height="6" rx="1.5"/><rect x="10.5" y="4.5" width="3" height="15" rx="1.5"/><rect x="17.5" y="7.5" width="3" height="9" rx="1.5"/></svg></div>
  <div class="qv-say-main">
    <div class="qv-say-top">
      <span class="qv-say-h" data-k="sayH">Market watch</span><span class="qv-say-age num" data-k="sayAge"></span>
      <span class="qv-say-btns">
        <button type="button" class="qv-voice" data-k="voice" aria-pressed="false"><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" fill="currentColor"/><path class="qv-vw" d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><span class="qv-vlong" data-k="voiceT">Voice off</span><span class="qv-vshort" data-k="voiceS" aria-hidden="true">Off</span></button>
        <button type="button" class="qv-replay" data-k="replay" aria-label="Replay last comment" title="Replay last comment"><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M5 12a7 7 0 1 0 2.1-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M4.5 4.5v4h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      </span>
    </div>
    <div class="qv-say-body" role="button" tabindex="0" aria-expanded="false" data-k="sayMain" aria-label="Live comment. Tap to see the last 10."><p class="qv-say-x" data-k="sayX" aria-live="polite">Loading live data…</p></div>
    <p class="qv-say-n" data-k="sayN" hidden><span>Unofficial · not our call · lost money in past tests</span> <span class="qv-i" role="button" tabindex="0" data-qx="lean" aria-label="Lean test results">i</span></p>
    <ol class="qv-hist" data-k="hist" hidden></ol>
  </div>
</section>
<section class="qv-chart" aria-label="BTC candles">
  <div class="qv-chh">
    <span class="qv-cht" data-k="chT">1m candles</span>
    <span class="qv-seg" role="group" aria-label="Timeframe"><button type="button" data-tf="1m">1m</button><button type="button" data-tf="5m">5m</button><button type="button" data-tf="15m">15m</button><button type="button" data-tf="1h">1h</button></span>
    <button type="button" class="qv-btn" data-k="wide" aria-pressed="false">Wider view</button>
    <button type="button" class="qv-btn" data-k="last3" aria-pressed="false">Last 3</button>
  </div>
  <div class="qv-lv">
    <span role="button" tabindex="0" data-qx="sup"><i class="qv-tfl" data-k="supL">1m</i> support <b class="num" data-k="sup">—</b></span>
    <span role="button" tabindex="0" data-qx="res">resistance <b class="num" data-k="res">—</b></span>
    <span role="button" tabindex="0" data-qx="vwap">VWAP <b class="num" data-k="vwap">—</b></span>
  </div>
  <div class="qv-obrow"><span class="qv-ob" role="button" tabindex="0" data-qx="ob" data-k="ob" data-side="0">—</span><span class="qv-cdn num" role="button" tabindex="0" data-qx="cdn" data-k="cdn"></span></div>
  <div class="qv-cv" data-k="cvBox"><canvas data-k="cv" role="img" aria-label="BTC candles"></canvas></div>
  <div class="qv-cw">
    <span role="button" tabindex="0" data-qx="cw1">Previous<span class="qv-long"> candle</span>: <b data-k="cw1">—</b></span>
    <span role="button" tabindex="0" data-qx="cw2">Latest closed<span class="qv-long"> candle</span>: <b data-k="cw2">—</b></span>
  </div>
  <div class="qv-flow" role="button" tabindex="0" data-qx="flow" aria-label="Buy and sell flow, last 60 seconds">
  <div class="qv-flt"><span class="num">Buy <b data-k="fbP">—</b> · <span data-k="fbU">—</span></span><span class="qv-flm num" data-k="fT">— total</span><span class="num"><span data-k="fsU">—</span> · <b data-k="fsP">—</b> Sell</span></div>
  <div class="qv-flb"><i data-k="fBar"></i><u></u></div>
</div>
</section>

<div class="qv-walls">
  <div class="qv-wall" role="button" tabindex="0" data-qx="bidw"><span>Bid wall</span><b class="num" data-k="bidw">—</b></div>
  <div class="qv-wall" role="button" tabindex="0" data-qx="askw"><span>Ask wall</span><b class="num" data-k="askw">—</b></div>
</div>
<footer class="qv-foot"><span>Bitcoin spot · market settlement is separate</span><span><b class="num" data-k="clock">—</b> · Not financial advice</span></footer>
<div class="qv-tip" role="dialog" aria-modal="false" data-k="tip" hidden><b data-k="tipT"></b><p data-k="tipX"></p><button type="button" class="qv-tipc" data-k="tipC" aria-label="Close">×</button></div>`;

  // ------------------------------------------------------------------ the view
  function create(container, opts) {
    if (!container || !container.appendChild) throw new Error('QUICK.create needs a container element');
    opts = opts || {};
    const call = f => { if (typeof f !== 'function') return null; try { const v = f(); return v === undefined ? null : v; } catch (e) { return null; } };
    const nowMs = () => { const v = num(call(opts.now)); return v != null ? v : Date.now(); };

    const saved = load();
    const st = { voice: saved.voice === true, tf: TF[saved.tf] ? saved.tf : '1m', wide: saved.wide === true, last3: saved.last3 === true };
    const persist = () => save({ voice: st.voice, tf: st.tf, wide: st.wide, last3: st.last3 });

    const rootEl = document.createElement('div');
    rootEl.className = 'qv';
    rootEl.setAttribute('role', 'region');
    rootEl.setAttribute('aria-label', 'Quick view');
    rootEl.innerHTML = TEMPLATE;
    container.appendChild(rootEl);
    const E = {};
    rootEl.querySelectorAll('[data-k]').forEach(n => { E[n.dataset.k] = n; });
    const cv = E.cv, g = cv.getContext('2d');

    // ---------------------------------------------------------------- DOM writes only on change
    const cache = new Map();
    function set(k, v) { const s = v == null ? DASH : String(v); if (cache.get(k) !== s) { cache.set(k, s); if (E[k]) E[k].textContent = s; } }
    function attr(k, name, v) { const ck = k + '@' + name, s = v == null ? null : String(v); if (cache.get(ck) === s) return; cache.set(ck, s); if (!E[k]) return; if (s == null) E[k].removeAttribute(name); else E[k].setAttribute(name, s); }
    function show(k, on) { const ck = k + '@show'; if (cache.get(ck) === on) return; cache.set(ck, on); if (E[k]) E[k].hidden = !on; }
    function chips(k, items) {
      const sig = items.map(x => x.text + '|' + x.cls + '|' + x.title).join('~');
      if (cache.get(k + '@chips') === sig) return;
      cache.set(k + '@chips', sig);
      const box = E[k]; box.textContent = '';
      if (!items.length) { const s = document.createElement('span'); s.className = 'qv-chip qv-chip-none'; s.textContent = DASH; box.appendChild(s); return; }
      for (const it of items) { const s = document.createElement('span'); s.className = 'qv-chip ' + it.cls; s.textContent = it.text; if (it.title) s.title = it.title; box.appendChild(s); }
    }

    // ---------------------------------------------------------------- Binance data
    const mk = () => ({ c: [], full: false, err: false, polledAt: 0 });
    const data = { '1m': mk(), '5m': mk(), '15m': mk(), '1h': mk() };
    let k1s = [], k1sAt = 0, busy = false, destroyed = false, lastOkAt = 0;
    const ac = typeof AbortController === 'function' ? new AbortController() : null;

    async function klines(iv, limit) {
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const to = setTimeout(() => ctl && ctl.abort(), 6000);
      const onAbort = () => ctl && ctl.abort();
      if (ac) ac.signal.addEventListener('abort', onAbort);
      try {
        const r = await fetch(`${HOST}/api/v3/klines?symbol=BTCUSDT&interval=${iv}&limit=${limit}`, { signal: ctl ? ctl.signal : undefined, cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!Array.isArray(j)) throw new Error('bad reply');
        return j.map(k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], qv: +k[7], tbq: +k[10] }))
          .filter(k => fin(k.t) && fin(k.o) && fin(k.h) && fin(k.l) && fin(k.c));
      } finally {
        clearTimeout(to);
        if (ac) ac.signal.removeEventListener('abort', onAbort);
      }
    }
    function merge(d, ks, iv) {
      if (!ks.length) return;
      const a = d.c;
      if (!a.length || ks[0].t > a[a.length - 1].t + iv) { d.full = false; return; } // gap (tab was hidden): reload in full
      for (const k of ks) {
        let i = a.length - 1;
        while (i >= 0 && a[i].t > k.t) i--;
        if (i >= 0 && a[i].t === k.t) a[i] = k; else a.splice(i + 1, 0, k);
      }
      if (a.length > KEEP_BARS) a.splice(0, a.length - KEEP_BARS);
    }
    async function pollTf(tf) {
      const d = data[tf];
      try {
        const ks = await klines(tf, d.full ? 3 : HIST);
        if (destroyed) return;
        if (d.full) merge(d, ks, TF[tf]); else { d.c = ks.slice(-KEEP_BARS); d.full = ks.length > 0; }
        d.err = false; d.polledAt = nowMs(); lastOkAt = Date.now();
      } catch (e) { d.err = true; }
    }
    async function poll() {
      if (destroyed || busy || document.hidden) return;
      busy = true;
      try {
        const jobs = [pollTf('1m')];
        if (st.tf !== '1m') jobs.push(pollTf(st.tf));
        jobs.push(klines('1s', 65).then(ks => { if (!destroyed && ks.length) { k1s = ks; k1sAt = Date.now(); lastOkAt = Date.now(); } }, () => {}));
        await Promise.all(jobs);
      } finally { busy = false; }
    }

    function liveCandles(tf, now, live) {
      const d = data[tf], iv = TF[tf];
      if (!d.c.length) return [];
      const cs = d.c.slice();
      if (!fin(live)) return cs;
      const last = cs[cs.length - 1], T = Math.floor(now / iv) * iv;
      if (last.t === T) cs[cs.length - 1] = Object.assign({}, last, { c: live, h: Math.max(last.h, live), l: Math.min(last.l, live) });
      else if (last.t === T - iv) cs.push({ t: T, o: last.c, h: Math.max(last.c, live), l: Math.min(last.c, live), c: live, v: 0, qv: 0, tbq: 0, synth: true });
      return cs;
    }

    // Levels per timeframe, recomputed only when a candle closes or the last closed one changes.
    const acache = {};
    function analyze(tf, cs, now, live) {
      const iv = TF[tf];
      let n = cs.length;
      while (n > 0 && cs[n - 1].t + iv > now) n--;
      const lc = cs[n - 1];
      const key = n + '|' + (lc ? lc.t + ':' + lc.c + ':' + lc.h + ':' + lc.l : '');
      let a = acache[tf];
      if (!a || a.key !== key) {
        const closed = cs.slice(0, n);
        a = { key, closed, atr: null, highs: [], lows: [], zones: [] };
        const I = root.IND;
        if (I && closed.length > 20) {
          try {
            const at = I.atr(closed, 14);
            a.atr = at[at.length - 1];
            const pv = I.pivots(closed.slice(-120), 3);
            a.highs = pv.highs.map(x => x.p); a.lows = pv.lows.map(x => x.p);
            const ob = I.orderBlocks(closed, at, Math.min(100, closed.length - 1));
            for (const z of ob.bull || []) a.zones.push({ lo: z.lo, hi: z.hi, t: z.t, side: 1 });
            for (const z of ob.bear || []) a.zones.push({ lo: z.lo, hi: z.hi, t: z.t, side: -1 });
          } catch (e) { /* leave empty */ }
        }
        if (!fin(a.atr) && closed.length >= 2) { const xs = closed.slice(-14); a.atr = xs.reduce((s, k) => s + (k.h - k.l), 0) / xs.length; }
        acache[tf] = a;
      }
      const out = { closed: a.closed, atr: a.atr, sup: null, res: null, vwap: null, obNear: null, obIn: null };
      if (fin(live)) {
        for (const p of a.highs) if (p > live && (out.res == null || p < out.res)) out.res = p;
        for (const p of a.lows) if (p < live && (out.sup == null || p > out.sup)) out.sup = p;
        let best = null, bd = Infinity;
        for (const z of a.zones) {
          const d = live > z.hi ? live - z.hi : live < z.lo ? z.lo - live : 0;
          if (d < bd) { bd = d; best = z; }
          if (d === 0) out.obIn = z;
        }
        if (best && fin(a.atr) && bd <= 1.5 * a.atr) out.obNear = best;
      }
      const last20 = cs.slice(-20);
      let pv = 0, vv = 0;
      for (const k of last20) { const v = fin(k.v) ? k.v : 0; pv += (k.h + k.l + k.c) / 3 * v; vv += v; }
      if (vv > 0) out.vwap = pv / vv;
      return out;
    }

    function getFlow() {
      const f = call(opts.flow);
      if (f && fin(f.buyUsd) && fin(f.sellUsd) && f.buyUsd + f.sellUsd > 0) return { buy: f.buyUsd, sell: Math.max(0, f.sellUsd), src: 'page' };
      if (k1s.length >= 30 && Date.now() - k1sAt < 10000) {
        const end = k1s[k1s.length - 1].t;
        let b = 0, s = 0;
        for (const k of k1s) if (k.t > end - 60e3 && fin(k.tbq) && fin(k.qv)) { b += k.tbq; s += k.qv - k.tbq; }
        if (b + s > 0) return { buy: b, sell: Math.max(0, s), src: 'own' };
      }
      return null;
    }
    function sigma1s() {
      if (k1s.length < 30 || Date.now() - k1sAt > 10000) return null;
      const xs = k1s.slice(-61), r = [];
      for (let i = 1; i < xs.length; i++) r.push(xs[i].c - xs[i - 1].c);
      const m = r.reduce((s, x) => s + x, 0) / r.length;
      return Math.sqrt(r.reduce((s, x) => s + (x - m) * (x - m), 0) / Math.max(1, r.length - 1));
    }

    // Per-second price samples (for "BTC moved $x in that minute").
    const hist = [];
    function pushHist(t, p) {
      if (!fin(p)) return;
      if (hist.length && t - hist[hist.length - 1].t < 400) hist[hist.length - 1] = { t, p }; else hist.push({ t, p });
      while (hist.length && hist[0].t < t - 130e3) hist.shift();
    }
    function priceAgo(t, ms) { let best = null; for (const h of hist) { if (h.t <= t - ms) best = h; else break; } return best && t - ms - best.t < 5000 ? best.p : null; }

    // ---------------------------------------------------------------- model: everything a render needs
    let M = null;
    function model() {
      const now = nowMs();
      const b = call(opts.btc) || {};
      const k1 = k1s.length && Date.now() - k1sAt < 15000 ? k1s[k1s.length - 1] : null;
      const bin = num(b.binance), chl = num(b.chainlink), bt = num(b.t);
      // Use the newer of the page's price (its time bt) and our own last 1-second candle (it ends at k1.t + 1 s).
      const ownNewer = k1 && (bin == null || (bt != null && k1.t + 1000 > bt + 1500));
      const live = ownNewer ? k1.c : bin;
      const liveSrc = ownNewer ? 'own' : bin != null ? 'page' : null;
      let basis = num(call(opts.basis));
      if (basis == null && bin != null && chl != null) basis = bin - chl;
      const chain = liveSrc === 'page' && chl != null ? chl : (live != null && basis != null ? live - basis : chl);
      const priceAt = liveSrc === 'own' ? k1sAt : liveSrc === 'page' ? (bt != null ? bt : Date.now()) : 0;
      const d5 = call(opts.dist5);

      const c5r = call(opts.call5);
      // a call5() reply about an earlier window (more than 3 s past its end) is stale: show it as unavailable
      const c5 = c5r && typeof c5r === 'object' && !(fin(c5r.start) && now - c5r.start >= 303e3) ? c5r : null;
      const c5ok = !!c5;
      let w5 = Math.floor(now / 300e3) * 300e3;
      if (c5ok && fin(c5.start) && now - c5.start >= 0 && now - c5.start < 300e3) w5 = c5.start;
      const p5 = call(opts.ptb5);
      const ptb5 = p5 ? num(p5.v) : null;
      const m15r = call(opts.m15);
      let w15 = Math.floor(now / 900e3) * 900e3;
      if (m15r && fin(m15r.w) && now - m15r.w >= 0 && now - m15r.w < 900e3) w15 = m15r.w;
      const m15 = m15r && m15r.w === w15 ? m15r : null;  // a reply about an older window is not shown
      const ptb15 = m15 ? num(m15.ptb) : null;
      const fcr = call(opts.forecast);
      const fc = fcr && fin(fcr.lo80) && fin(fcr.hi80) && fin(fcr.lo50) && fin(fcr.hi50) ? fcr : null;

      const cs1 = liveCandles('1m', now, live);
      const a1 = cs1.length ? analyze('1m', cs1, now, live) : null;
      const cs = st.tf === '1m' ? cs1 : liveCandles(st.tf, now, live);
      const A = cs.length ? (st.tf === '1m' ? a1 : analyze(st.tf, cs, now, live)) : null;
      const T1 = Math.floor(now / 60e3) * 60e3;
      let cur1m = null, prev1m = null;
      for (let i = cs1.length - 1; i >= 0 && i >= cs1.length - 3; i--) {
        if (cs1[i].t === T1) cur1m = cs1[i];
        else if (cs1[i].t === T1 - 60e3) prev1m = cs1[i];
      }
      return {
        now, live, liveSrc, priceAt, d5: d5 && fin(num(d5.v)) ? d5 : null, chain, chainSrc: liveSrc === 'page' && chl != null ? 'page' : chain != null ? 'derived' : null, basis,
        c5: c5ok ? c5 : null, w5, el5: (now - w5) / 1000, ptb5, ptb5src: p5 ? p5.src : null,
        odds: call(opts.odds5), today: call(opts.today5), r5: call(opts.rounds5), avg: num(call(opts.avgLock5)), fc,
        m15, w15, el15: (now - w15) / 1000, ptb15, r15: call(opts.rounds15), walls: call(opts.walls), flow: getFlow(),
        cs, A, cs1, a1, cur1m, prev1m, T1, atr1: a1 && fin(a1.atr) ? a1.atr : null, sig: sigma1s(),
        t5B: ptb5 != null && basis != null ? ptb5 + basis : null, t15B: ptb15 != null && basis != null ? ptb15 + basis : null,
        fcB: fc && basis != null ? { lo80: fc.lo80 + basis, lo50: fc.lo50 + basis, mid: fin(fc.mid) ? fc.mid + basis : null, hi50: fc.hi50 + basis, hi80: fc.hi80 + basis } : null,
      };
    }

    // ---------------------------------------------------------------- top row
    function condition(m) {
      const f = m.flow, k = m.cur1m;
      const share = f ? f.buy / (f.buy + f.sell) : null;
      const mv = k && fin(m.live) ? m.live - k.o : null;
      if (share == null && mv == null) return null;
      let dir = 0;
      if (share != null) {
        if (share >= 0.60) dir = 1; else if (share <= 0.40) dir = -1;
        else if (share >= 0.55 && mv != null && mv >= 0) dir = 1;
        else if (share <= 0.45 && mv != null && mv <= 0) dir = -1;
      } else if (m.atr1 && mv != null) {
        if (mv >= 0.3 * m.atr1) dir = 1; else if (mv <= -0.3 * m.atr1) dir = -1;
      }
      return { dir, share, mv, word: dir > 0 ? 'Buyer pressure' : dir < 0 ? 'Seller pressure' : 'Balanced' };
    }
    function paintTop(m) {
      set('px', usd2(m.live));
      set('cl', 'Chainlink est. ' + usd2(m.chain));
      const fresh = m.priceAt > 0 && Date.now() - m.priceAt < 10000;
      attr('dot', 'data-live', fin(m.live) && fresh ? '1' : '0');
      const c = condition(m);
      set('cond', c ? c.word : DASH);
      attr('condBox', 'data-dir', c ? c.dir : 0);
      set('condArr', m.cur1m && fin(m.live) ? (m.live >= m.cur1m.o ? '↑' : '↓') : '');
      const parts = [];
      if (c && c.share != null) parts.push(`Buy ${pct0(c.share)}`);
      if (c && c.mv != null) parts.push(`1m ${sgnUsd(c.mv)}`);
      set('condSub', parts.length ? parts.join(' · ') : DASH);
    }

    // ---------------------------------------------------------------- 5m card (our call)
    function callInfo(m) {
      const c = m.c5;
      if (!c) return null;
      const dir = c.dir === 1 || c.word === 'UP' ? 1 : c.dir === -1 || c.word === 'DOWN' ? -1 : 0;
      let at = num(c.calledAt);
      if (at == null && fin(c.t) && fin(c.start)) at = (c.t - c.start) / 1000;
      const tCall = fin(c.t) ? c.t : at != null && fin(c.start) ? c.start + at * 1000 : null;
      return { dir, word: dir > 0 ? 'UP' : dir < 0 ? 'DOWN' : 'WAIT', at, tCall, state: c.state, price: num(c.price), max: num(c.max), start: fin(c.start) ? c.start : m.w5 };
    }
    function paintCard5(m) {
      const ci = callInfo(m);
      const left = 300 - m.el5;
      set('left5', `${mmss(Math.max(0, left))} left`);
      const word = ci ? ci.word : DASH;   // no call feed: no word (WAIT would claim our rule said wait)
      set('word5', word);
      attr('c5', 'data-state', word === 'UP' ? 'up' : word === 'DOWN' ? 'down' : ci ? 'wait' : 'none');
      let s1 = DASH, s2 = 'Call feed unavailable';
      if (ci) {
        if (ci.dir) {
          s1 = ci.tCall != null ? `Called ${mmss((m.now - ci.tCall) / 1000)} ago` : 'Called';
          s2 = 'Locked: one call per window';
        } else if (ci.state === 'done' || m.el5 > 280) { s1 = 'Done'; s2 = 'No call this round'; }
        else if (ci.state === 'waiting' || m.el5 < 10) { s1 = 'Opening'; s2 = m.avg != null ? `From 0:10 · avg. lock ${mmss(m.avg)}` : 'Checks start at 0:10'; }
        else { s1 = 'Checking'; s2 = m.avg != null ? `Avg. lock ${mmss(m.avg)} · checks to 4:40` : 'Checks 0:10–4:40'; }
      }
      set('st5', s1); set('st5b', s2);
      set('ptb5', m.ptb5 != null ? usd2(m.ptb5) + (m.ptb5src === 'estimate' ? ' est.' : '') : DASH);
      set('dist5', m.d5 ? (m.d5.avg ? 'avg ' : '') + distTxt(num(m.d5.v)) : m.chain != null && m.ptb5 != null ? distTxt(m.chain - m.ptb5) : DASH);
      paintOdds('up5', 'dn5', 'os5', 'odds5b', m.odds, m.now);
      const askNow = ci && ci.dir && m.odds && typeof m.odds === 'object' && (!fin(m.odds.t) || m.now - m.odds.t < 15000) ? num(ci.dir > 0 ? m.odds.upAsk : m.odds.dnAsk) : null;
      const over = !!(ci && ci.dir && ci.max != null && askNow != null && askNow > ci.max + 1e-9 && left > 0);
      set('callpx', ci && ci.dir ? (over ? `${cents(askNow)}, over max: skip` : `@ ${cents(ci.price)}` + (ci.max != null ? ` · max ${cents(ci.max)}` : '')) : DASH);
      attr('callpx', 'data-over', over ? '1' : null);
      // Plain words for the simple Quick view: what to do now, the most to pay and the price now.
      let plain;
      if (!ci) plain = 'Call feed unavailable. Don\u2019t act on this screen.';
      else if (ci.dir) plain = over ? `${ci.word} now costs ${cents(askNow)}, more than the ${cents(ci.max)} limit. Skip it.`
        : `Our pick for this window is ${ci.word}. Pay ${ci.max != null ? cents(ci.max) + ' or less' : 'no more than the max'}, then hold to the end. Paper only for now.`;
      else if (ci.state === 'done' || m.el5 > 280) plain = 'No call this window. Do nothing.';
      else if (ci.state === 'waiting' || m.el5 < 10) plain = 'The window just opened. Checks start in a few seconds. Do nothing yet.';
      else plain = 'No call yet. Do nothing. It keeps checking until 0:20 is left.';
      set('plain5', plain);
      attr('mx5', 'hidden', ci && ci.dir ? null : '');
      set('max5', ci && ci.dir && ci.max != null ? cents(ci.max) : DASH);
      set('now5', askNow != null ? cents(askNow) : DASH);
      attr('now5', 'data-over', over ? '1' : null);
      const t = m.today;
      if (!t || typeof t !== 'object') { set('today5', DASH); set('open5', ''); }
      else {
        const w = num(t.wins) || 0, l = num(t.losses) || 0, calls = num(t.calls) || 0, open = num(t.open) || 0;
        if (!calls && !w && !l && !open) set('today5', 'No calls yet');
        else { const sk = num(t.stake) || 1; set('today5', `${w}W · ${l}L` + (fin(num(t.pnl)) && (w + l) ? ` · ${sgnUsd(num(t.pnl) * sk)}` : '')); }
        set('open5', open ? `${open} open` : '');
      }
      const r = Array.isArray(m.r5) ? m.r5.slice(0, 8) : [];
      chips('strip5', r.filter(x => x && typeof x === 'object').map(x => {
        const when = fin(x.w) ? hm(x.w) + ' window: ' : '';
        const out = x.outcome === 1 ? 'finished UP' : x.outcome === -1 ? 'finished DOWN' : 'result not in yet';
        if (x.kind !== 'call') return { text: 'Pass', cls: 'qv-chip-pass', title: `${when}no call, ${out}` };
        const d = x.dir === 1 ? 'UP' : x.dir === -1 ? 'DOWN' : '?';
        const res = x.result === 'win' ? ' ✓' : x.result === 'loss' ? ' ✗' : ' …';
        return { text: d + res, cls: x.result === 'win' ? 'qv-chip-win' : x.result === 'loss' ? 'qv-chip-loss' : 'qv-chip-open', title: `${when}our call ${d}, ${x.result === 'win' ? 'won' : x.result === 'loss' ? 'lost' : 'waiting for the result'}` };
      }));
    }
    // Midpoints; a one-sided book (common near the end of a window) only gives a bound such as "UP ≥99%".
    function paintOdds(kUp, kDn, kOs, kB, q, now) {
      q = q && typeof q === 'object' ? q : null;
      const up = q ? num(q.up) : null, dn = q ? num(q.dn) : null;
      let os = '';
      if (q && q.oneSided && (up == null || dn == null)) {
        const ub = num(q.upBid), ua = num(q.upAsk), db = num(q.dnBid), da = num(q.dnAsk);
        if (ub != null && ua == null) os = `UP \u2265${pct1(ub)}`;
        else if (ua != null && ub == null) os = `UP \u2264${pct1(ua)}`;
        else if (db != null && da == null) os = `DOWN \u2265${pct1(db)}`;
        else if (da != null && db == null) os = `DOWN \u2264${pct1(da)}`;
        else os = 'one-sided book';
      }
      set(kUp, pct1(up)); set(kDn, pct1(dn)); set(kOs, os);
      attr(kB, 'data-os', os ? '1' : null);
      attr(kB, 'data-stale', q && fin(q.t) && now - q.t > 15000 ? '1' : null);
    }
    function distTxt(d) { return !fin(d) ? DASH : `${amt(d)} ${d >= 0 ? 'above' : 'below'}`; }

    // ---------------------------------------------------------------- 15m card (odds only, never a call)
    const fav = { w: null, checked: {}, hit: null };
    function favCheck(m) {
      if (fav.w !== m.w15) { fav.w = m.w15; fav.checked = {}; fav.hit = null; }
      const q = m.m15;
      for (const T of FAV_TIMES) {
        if (fav.checked[T] || m.el15 < T || m.el15 >= T + 6) continue;   // a check is only valid in the 6 s after its time
        fav.checked[T] = true;
        if (fav.hit || !q || !fin(q.t) || m.now - q.t > 10000) continue;
        const up = num(q.up), dn = num(q.dn);
        if (up != null && up >= FAV_MIN) fav.hit = { side: 'UP', p: up, at: T };
        else if (dn != null && dn >= FAV_MIN) fav.hit = { side: 'DOWN', p: dn, at: T };
      }
    }
    function paintCard15(m) {
      favCheck(m);
      const q = m.m15;
      set('left15', mmss(900 - m.el15));
      set('ptb15', usd2(m.ptb15));
      set('dist15', m.chain != null && m.ptb15 != null ? distTxt(m.chain - m.ptb15) : DASH);
      paintOdds('up15', 'dn15', 'os15', 'odds15b', q, m.now);
      set('ua15', cents(q ? num(q.upAsk) : null)); set('da15', cents(q ? num(q.dnAsk) : null));
      set('win15', `Window ${hm(m.w15)}–${hm(m.w15 + 900e3)}`);
      set('note15a', fav.hit ? `At ${mmss(fav.hit.at)} · lost in tests · not a call` : 'No tested 15m rule');
      set('note15', fav.hit ? `Favourite: ${fav.hit.side} ${cents(fav.hit.p)}` : 'Odds only');
      attr('n15box', 'data-fav', fav.hit ? '1' : null);
      const r = m.r15;
      let items = [];
      if (r && typeof r.entries === 'function') {
        items = [...r.entries()].filter(([w, v]) => fin(+w) && (v === 1 || v === -1) && +w < m.w15).sort((a, b) => b[0] - a[0]).slice(0, 8)
          .map(([w, v]) => ({ text: v === 1 ? '▲' : '▼', cls: 'qv-chip-out', title: `${hm(+w)} window finished ${v === 1 ? 'UP' : 'DOWN'}` }));
      }
      chips('strip15', items);
    }

    // ---------------------------------------------------------------- chart block (DOM part)
    function paintChartText(m) {
      const tf = st.tf, A = m.A;
      set('chT', st.last3 ? `${tf} · last 3` : `${tf} candles`);
      set('supL', tf);
      set('sup', A ? usd0(A.sup) : DASH); set('res', A ? usd0(A.res) : DASH); set('vwap', A ? usd0(A.vwap) : DASH);
      const ob = A && A.obNear;
      set('ob', ob ? `${ob.side < 0 ? 'Bearish' : 'Bullish'} order block · ${tf} ${usd0(ob.lo)}–${usd0(ob.hi)}` : `No ${tf} order block near`);
      attr('ob', 'data-side', ob ? ob.side : 0);
      const iv = TF[tf];
      set('cdn', m.cs.length ? `Candle closes in ${mmss((Math.floor(m.now / iv) * iv + iv - m.now) / 1000)}` : '');
      const cl = A ? A.closed : [];
      set('cw1', cl.length >= 2 ? candleWord(cl[cl.length - 2]) : DASH);
      set('cw2', cl.length >= 1 ? candleWord(cl[cl.length - 1]) : DASH);
    }

    // ---------------------------------------------------------------- chart canvas
    const cvSize = { w: 0, h: 0 };
    const hits = [];
    function rr(x, y, w, h, r) {
      r = Math.min(r, w / 2, h / 2);
      g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
      g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
    }
    function fitText(s, w) { if (g.measureText(s).width <= w) return s; while (s.length > 1 && g.measureText(s + '…').width > w) s = s.slice(0, -1); return s + '…'; }
    function msg(W, H, s) { g.font = `500 12px ${FONT}`; g.fillStyle = COL.dim; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, W / 2, H / 2); g.textAlign = 'left'; g.textBaseline = 'alphabetic'; }
    // Spread overlapping tags into stacked groups centred on their true prices.
    function stack(items, top, bottom, h, gap) {
      items.sort((a, b) => a.want - b.want);
      const slot = h + gap;
      const cl = items.map(it => ({ items: [it], mean: it.want }));
      for (let guard = 0; guard < 60; guard++) {
        for (const c of cl) { c.size = c.items.length * slot - gap; c.top = clamp(c.mean - c.size / 2, top, bottom - c.size); }
        let merged = false;
        for (let i = 1; i < cl.length; i++) {
          const a = cl[i - 1], b = cl[i];
          if (a.top + a.size + gap > b.top) {
            a.items = a.items.concat(b.items);
            a.mean = a.items.reduce((s, x) => s + x.want, 0) / a.items.length;
            cl.splice(i, 1); merged = true; break;
          }
        }
        if (!merged) break;
      }
      for (const c of cl) c.items.forEach((it, k) => { it.ty = c.top + k * slot + h / 2; });
    }
    const TAG = {
      live: { bg: 'rgba(244,245,248,.96)', bd: 'rgba(244,245,248,.96)', lab: 'rgba(11,13,19,.6)', tx: '#0b0d13', ln: 'rgba(244,245,248,.45)' },
      ptb5: { bg: 'rgba(12,14,21,.95)', bd: 'rgba(244,245,248,.62)', lab: 'rgba(244,245,248,.72)', tx: '#f4f5f8', ln: 'rgba(244,245,248,.8)' },
      ptb15: { bg: 'rgba(12,14,21,.95)', bd: 'rgba(165,180,252,.7)', lab: '#a5b4fc', tx: '#e0e7ff', ln: 'rgba(165,180,252,.9)' },
      lvl: { bg: 'rgba(12,14,21,.95)', bd: 'rgba(255,255,255,.2)', lab: '#a9afbd', tx: '#e7e9ef', ln: 'rgba(255,255,255,.36)' },
    };

    function drawChart(m) {
      const W = cvSize.w, H = cvSize.h;
      if (!W || !H) return;
      const dpr = Math.min(root.devicePixelRatio || 1, 2);
      const bw0 = Math.round(W * dpr), bh0 = Math.round(H * dpr);
      if (cv.width !== bw0 || cv.height !== bh0) { cv.width = bw0; cv.height = bh0; }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      hits.length = 0;
      const cs = m.cs, tf = st.tf, iv = TF[tf], A = m.A || {};
      if (cs.length < 3) { msg(W, H, data[tf].err ? 'Binance candles unavailable right now' : 'Loading candles…'); return; }
      const narrow = W < 460;
      const tagW = narrow ? 86 : 96, axisH = 15;
      const pTop = 3, pBot = H - axisH - 1;
      const plotL = 0, plotR = W - tagW - 4;
      const fcB = m.fcB;
      const bandW = fcB ? 7 : 0, xEnd = plotR - (fcB ? bandW + 7 : 4);
      let vis, xC, body;
      if (st.last3) {
        vis = cs.slice(-3);
        const slot = (xEnd - plotL) / 3;
        xC = i => plotL + slot * (i + 0.5);
        body = Math.min(slot * 0.44, 52);
      } else {
        const n = st.wide ? WIDE_BARS : BARS;
        vis = cs.slice(-n);
        const bw = (xEnd - plotL) / n;
        xC = i => xEnd - (vis.length - i - 0.5) * bw;
        body = Math.max(1, Math.min(bw * 0.62, 14));
      }
      // ---- price range: candles and live price, then lines that are not too far away
      let lo = Infinity, hi = -Infinity;
      for (const k of vis) { if (k.l < lo) lo = k.l; if (k.h > hi) hi = k.h; }
      if (fin(m.live)) { lo = Math.min(lo, m.live); hi = Math.max(hi, m.live); }
      const minSpan = Math.max(1, (fin(m.live) ? m.live : hi) * 0.00015);
      if (hi - lo < minSpan) { const md = (hi + lo) / 2; lo = md - minSpan / 2; hi = md + minSpan / 2; }
      const span = hi - lo, reach = span * 1.5, lo0 = lo, hi0 = hi;
      const near = q => fin(q) && q >= lo0 - reach && q <= hi0 + reach;
      const L = [];
      if (fin(m.t5B)) L.push({ p: m.t5B, kind: 'ptb5', label: '5m target (spot)', short: '5m', pri: 9, help: 'ptb5', fmt: usd2 });
      if (fin(m.t15B)) L.push({ p: m.t15B, kind: 'ptb15', label: '15m target (spot)', short: '15m', pri: 8, help: 'ptb15', fmt: usd2 });
      if (fin(A.res)) L.push({ p: A.res, kind: 'lvl', label: `${tf} resist.`, short: 'R', pri: 6, help: 'res', fmt: usd0 });
      if (fin(A.sup)) L.push({ p: A.sup, kind: 'lvl', label: `${tf} support`, short: 'S', pri: 6, help: 'sup', fmt: usd0 });
      for (const l of L) { l.off = !near(l.p); if (!l.off) { lo = Math.min(lo, l.p); hi = Math.max(hi, l.p); } }
      const ob = A.obNear && near(A.obNear.lo) && near(A.obNear.hi) ? A.obNear : null;
      if (ob) { lo = Math.min(lo, ob.lo); hi = Math.max(hi, ob.hi); }
      if (fcB) { const a = Math.max(fcB.lo80, lo0 - reach), b = Math.min(fcB.hi80, hi0 + reach); if (a < b) { lo = Math.min(lo, a); hi = Math.max(hi, b); } }
      const pad = (hi - lo) * 0.07; lo -= pad; hi += pad;
      const yP = q => pTop + (hi - q) / (hi - lo) * (pBot - pTop);

      // ---- grid
      g.strokeStyle = 'rgba(255,255,255,.045)'; g.lineWidth = 1; g.setLineDash([]);
      for (let k = 1; k <= 3; k++) { const y = Math.round(pTop + (pBot - pTop) * k / 4) + 0.5; g.beginPath(); g.moveTo(plotL, y); g.lineTo(plotR, y); g.stroke(); }

      // ---- order block band (its label is drawn after the candles, on a backdrop)
      let obLabel = null;
      if (ob) {
        const y1 = Math.max(pTop, yP(ob.hi)), y2 = Math.min(pBot, yP(ob.lo));
        let x0 = plotL;
        if (!st.last3) { const i = vis.findIndex(k => k.t === ob.t); if (i >= 0) x0 = Math.max(plotL, xC(i) - body / 2 - 1); }
        const bear = ob.side < 0, hgt = Math.max(2, y2 - y1);
        g.fillStyle = bear ? 'rgba(192,132,252,.13)' : 'rgba(129,140,248,.14)';
        g.fillRect(x0, y1, plotR - x0, hgt);
        g.strokeStyle = bear ? 'rgba(192,132,252,.5)' : 'rgba(129,140,248,.55)';
        g.beginPath(); g.moveTo(x0, Math.round(y1) + 0.5); g.lineTo(plotR, Math.round(y1) + 0.5); g.moveTo(x0, Math.round(y2) - 0.5); g.lineTo(plotR, Math.round(y2) - 0.5); g.stroke();
        g.font = `600 8.5px ${FONT}`;
        // label inside the band; a shorter one when the band is narrow; else left of the band
        const full = bear ? 'BEARISH ORDER BLOCK' : 'BULLISH ORDER BLOCK', short = bear ? 'BEAR OB' : 'BULL OB';
        const ly = hgt >= 12 ? y1 + hgt / 2 + 3 : (y1 - 4 > pTop + 8 ? y1 - 4 : y2 + 10);
        let lab = null, lx = 0;
        if (plotR - x0 > g.measureText(full).width + 10) { lab = full; lx = plotR - g.measureText(full).width - 6; }
        else if (plotR - x0 > g.measureText(short).width + 8) { lab = short; lx = plotR - g.measureText(short).width - 5; }
        else if (x0 - plotL > g.measureText(short).width + 8) { lab = short; lx = x0 - g.measureText(short).width - 5; }
        if (lab) obLabel = { lab, lx, ly, col: bear ? '#dccbff' : '#c7d2fe' };
        hits.push({ x: x0, y: y1 - 3, w: plotR - x0, h: hgt + 6, z: 1, key: 'ob' });
      }

      // ---- level and target lines
      for (const l of L) {
        if (l.off) continue;
        const y = Math.round(yP(l.p)) + 0.5;
        if (l.kind === 'ptb5') { g.strokeStyle = 'rgba(244,245,248,.78)'; g.lineWidth = 1.2; g.setLineDash([]); }
        else if (l.kind === 'ptb15') { g.strokeStyle = 'rgba(165,180,252,.9)'; g.lineWidth = 1.2; g.setLineDash([2, 3]); }
        else { g.strokeStyle = 'rgba(255,255,255,.3)'; g.lineWidth = 1; g.setLineDash([5, 4]); }
        g.beginPath(); g.moveTo(plotL, y); g.lineTo(plotR, y); g.stroke();
        hits.push({ x: plotL, y: y - 4, w: plotR - plotL, h: 8, z: 2, key: l.help });
      }
      g.setLineDash([]);

      // ---- candles
      vis.forEach((k, i) => {
        const x = Math.round(xC(i)) + 0.5, up = k.c >= k.o, col = up ? COL.up : COL.down;
        const forming = k.t + iv > m.now;
        const yh = yP(k.h), yl = yP(k.l), yo = yP(k.o), yc = yP(k.c);
        g.strokeStyle = col; g.lineWidth = st.last3 ? 1.5 : 1;
        g.beginPath(); g.moveTo(x, yh); g.lineTo(x, yl); g.stroke();
        const top = Math.min(yo, yc), h = Math.max(1, Math.abs(yc - yo));
        g.globalAlpha = forming ? 0.55 : 0.95;
        if (st.last3) { rr(x - body / 2, top, body, h, 3); g.fillStyle = col; g.fill(); }
        else { g.fillStyle = col; g.fillRect(Math.round(x - body / 2), top, Math.max(1, Math.round(body)), h); }
        g.globalAlpha = 1;
        if (forming) { g.strokeStyle = col; g.lineWidth = 1; g.strokeRect(Math.round(x - body / 2) + 0.5, Math.round(top) + 0.5, Math.max(1, Math.round(body) - 1), Math.max(1, Math.round(h) - 1)); }
        const hw = Math.max(body / 2 + 2, 6);
        hits.push({ x: x - hw, y: yh - 3, w: hw * 2, h: yl - yh + 6, z: 0, key: 'candle', k, label: st.last3 ? ['Previous', 'Latest closed', 'Forming'][i + 3 - vis.length] : null, forming });
      });

      if (obLabel) {
        g.font = `600 8.5px ${FONT}`;
        const w = g.measureText(obLabel.lab).width;
        rr(obLabel.lx - 3, obLabel.ly - 8.5, w + 6, 11.5, 3); g.fillStyle = 'rgba(12,14,21,.82)'; g.fill();
        g.fillStyle = obLabel.col; g.fillText(obLabel.lab, obLabel.lx, obLabel.ly);
      }

      // ---- live price line
      if (fin(m.live)) {
        const y = Math.round(yP(m.live)) + 0.5;
        g.strokeStyle = 'rgba(244,245,248,.38)'; g.lineWidth = 1; g.setLineDash([2, 3]);
        g.beginPath(); g.moveTo(xC(vis.length - 1) + body / 2 + 2, y); g.lineTo(plotR, y); g.stroke(); g.setLineDash([]);
      }

      // ---- finish range (forecast for this 5m window), small indigo band at the right edge
      if (fcB) {
        const x = plotR - bandW - 2;
        const c80a = clamp(yP(fcB.hi80), pTop, pBot), c80b = clamp(yP(fcB.lo80), pTop, pBot);
        const c50a = clamp(yP(fcB.hi50), pTop, pBot), c50b = clamp(yP(fcB.lo50), pTop, pBot);
        if (c80b - c80a > 0.5) { rr(x, c80a, bandW, c80b - c80a, 3); g.fillStyle = 'rgba(129,140,248,.24)'; g.fill(); }
        if (c50b - c50a > 0.5) { rr(x, c50a, bandW, c50b - c50a, 3); g.fillStyle = 'rgba(129,140,248,.55)'; g.fill(); }
        if (fin(fcB.mid)) { const ym = yP(fcB.mid); if (ym > pTop && ym < pBot) { g.fillStyle = '#e0e7ff'; g.fillRect(x - 1, Math.round(ym) - 0.5, bandW + 2, 1.5); } }
        hits.push({ x: x - 6, y: c80a - 3, w: bandW + 12, h: c80b - c80a + 6, z: 3, key: 'range' });
      }

      // ---- right-side tags, stacked so they never overlap, with short leader lines
      const tags = [];
      if (fin(m.live)) tags.push({ p: m.live, kind: 'live', label: 'BTC', short: 'BTC', pri: 10, help: 'price', fmt: usd0 });
      for (const l of L) tags.push(l);
      const avail = pBot - pTop;
      let twoLine = true, th = 24, tg = 3, compact = false;
      if (tags.length * (th + tg) > avail) { th = 21; tg = 2; compact = true; }
      if (tags.length * (th + tg) > avail) { twoLine = false; th = 15; tg = 2; }
      tags.sort((a, b) => b.pri - a.pri);
      while (tags.length * (th + tg) > avail && tags.length > 1) tags.pop();
      for (const t of tags) {
        t.y = yP(t.p);
        t.edge = t.off ? (t.p > hi ? -1 : 1) : 0;
        t.want = clamp(t.y, pTop + th / 2, pBot - th / 2);
      }
      stack(tags, pTop, pBot, th, tg);
      const tx = plotR + 4, tw = W - tx - 1;
      for (const t of tags) {
        const S = TAG[t.kind];
        if (!t.edge) {
          g.strokeStyle = S.ln; g.lineWidth = 1;
          g.beginPath(); g.moveTo(plotR - 1, t.y); g.lineTo(plotR + 1, t.y); g.lineTo(tx, t.ty); g.stroke();
        }
        const top = t.ty - th / 2;
        rr(tx + 0.5, top + 0.5, tw - 1, th - 1, 5);
        g.fillStyle = S.bg; g.fill(); g.strokeStyle = S.bd; g.lineWidth = 1; g.stroke();
        const arrow = t.edge < 0 ? '▲ ' : t.edge > 0 ? '▼ ' : '';
        if (twoLine) {
          { const lab = arrow + t.label.toUpperCase(); let fs = compact ? 7.5 : 8.5; g.font = `600 ${fs}px ${FONT}`; if (g.measureText(lab).width > tw - 10) { fs -= 1; g.font = `600 ${fs}px ${FONT}`; } g.fillStyle = S.lab; g.fillText(fitText(lab, tw - 10), tx + 5, top + (compact ? 8.5 : 10)); }
          g.font = `600 ${narrow || compact ? 10 : 10.5}px ${FONT}`; g.fillStyle = S.tx; g.fillText(fitText(t.fmt(t.p), tw - 9), tx + 5, top + (compact ? 18 : 20.5));
        } else {
          g.font = `600 9.5px ${FONT}`; g.fillStyle = S.tx; g.fillText(fitText(arrow + t.short + ' ' + usd0(t.p), tw - 9), tx + 5, top + 11);
        }
        hits.push({ x: tx, y: top, w: tw, h: th, z: 4, key: t.help });
      }

      // ---- time axis or the Last 3 names
      g.font = `500 9px ${FONT}`; g.fillStyle = COL.dim; g.textAlign = 'center';
      if (st.last3) {
        const names = ['PREVIOUS', 'LATEST CLOSE', 'FORMING'];
        vis.forEach((k, i) => { const nm = names[i + 3 - vis.length]; g.fillStyle = i === vis.length - 1 ? COL.mute : COL.dim; g.fillText(nm, clamp(xC(i), 30, plotR - 30), H - 4); });
      } else {
        const n = vis.length, step = Math.max(1, Math.round(n / 4));
        for (let i = n - 1 - Math.floor(step / 2); i >= 0; i -= step) {
          const x = xC(i);
          if (x < 16 || x > plotR - 14) continue;
          g.fillText(hm(vis[i].t), x, H - 4);
        }
      }
      g.textAlign = 'left';
      const ariaTxt = `BTC ${tf} candles on Binance, last price ${usd0(m.live)}`;
      if (cache.get('cv@aria') !== ariaTxt) { cache.set('cv@aria', ariaTxt); cv.setAttribute('aria-label', ariaTxt); }
    }

    // ---------------------------------------------------------------- flow bar and walls
    function paintFlow(m) {
      const f = m.flow;
      if (!f) { set('fbP', DASH); set('fbU', DASH); set('fsP', DASH); set('fsU', DASH); set('fT', 'Last 60 s'); E.fBar.style.width = '50%'; attr('fBar', 'data-none', '1'); return; }
      const tot = f.buy + f.sell, sh = f.buy / tot;
      set('fbP', pct0(sh)); set('fsP', pct0(1 - sh)); set('fbU', big(f.buy)); set('fsU', big(f.sell));
      set('fT', `${big(tot)} total · 60 s`);
      const w = (sh * 100).toFixed(1) + '%';
      if (cache.get('fBar@w') !== w) { cache.set('fBar@w', w); E.fBar.style.width = w; }
      attr('fBar', 'data-none', null);
    }
    function wallTxt(x) { return x && fin(num(x.usd)) && fin(num(x.price)) ? `${big(num(x.usd))} at ${usd0(num(x.price))}` : DASH; }
    function paintWalls(m) {
      const w = m.walls && typeof m.walls === 'object' ? m.walls : null;
      set('bidw', wallTxt(w && w.bid)); set('askw', wallTxt(w && w.ask));
      set('clock', hms(m.now));
    }

    // ---------------------------------------------------------------- live comments
    const cm = {
      list: [], lastAt: -Infinity, lastType: {}, callSeen: null, lean5: null, lean15: null,
      brk: { T: null, dn: null, up: null, done: {} }, pm: { T: null, side: 0, since: 0 },
      once: new Set(), flowArm: { buy: true, sell: true }, obSeen: new Map(), idleIx: 0,
    };
    const onceDo = k => cm.once.has(k);
    function leanMarkets(m, dir) {
      const out = [];
      if (m.chain == null) return out;
      if (m.ptb5 != null && m.el5 >= 5 && m.el5 <= 270 && cm.lean5 !== m.w5) { const d = m.chain - m.ptb5; if (d * dir > 0) out.push({ mk: '5m', d }); }
      if (m.ptb15 != null && m.el15 >= 5 && m.el15 <= 870 && cm.lean15 !== m.w15) { const d = m.chain - m.ptb15; if (d * dir > 0) out.push({ mk: '15m', d }); }
      return out;
    }
    // Distance to the 5m target as the card shows it: in the last minute the page's 60 s settlement average.
    function dist5(m) { return m.d5 ? num(m.d5.v) : m.chain != null && m.ptb5 != null ? m.chain - m.ptb5 : null; }
    function rel5(m) {
      const d = dist5(m);
      if (d == null) return ' The 5m target isn\u2019t known yet.';
      if (Math.abs(d) < 0.5) return ' It is right at the 5m target.';
      return ` It is ${amt(d)} ${d > 0 ? 'above' : 'below'} the 5m target.`;
    }
    function detect(m) {
      const now = m.now, p = m.live, out = [];
      // NEW CALL: only from call5(). A call more than 60 s old (for example when the page opens) is not new.
      const ci = callInfo(m);
      if (ci && ci.dir && cm.callSeen !== ci.start) {
        if (ci.tCall != null && now - ci.tCall > 60000) cm.callSeen = ci.start;
        else {
          const txt = `Our in-window rule called ${ci.word} at ${mmss(ci.at)}` + (ci.price != null ? ` at ${cents(ci.price)}.` : '.') + (ci.max != null ? ` Most it allows: ${cents(ci.max)}. Hold to result.` : ' Hold to result.');
          out.push({ type: 'call', pri: 100, head: 'New call', text: txt, done: () => { cm.callSeen = ci.start; } });
        }
      }
      // CALL REMINDER: once, 60-90 s after our call while the window is open, where things stand now.
      if (ci && ci.dir && ci.tCall != null && cm.remSeen !== ci.start && now - ci.tCall >= 60000 && now - ci.tCall < 90000 && m.el5 < 290) {
        const ask = m.odds && typeof m.odds === 'object' ? num(ci.dir > 0 ? m.odds.upAsk : m.odds.dnAsk) : null;
        const dd = m.d5 ? num(m.d5.v) : m.chain != null && m.ptb5 != null ? m.chain - m.ptb5 : null;
        const where = dd == null ? 'the 5m target isn\u2019t known yet' : Math.abs(dd) < 0.5 ? 'BTC is right at the 5m target' : `BTC is ${amt(dd)} ${dd > 0 ? 'above' : 'below'} the 5m target`;
        out.push({ type: 'remind', pri: 95, head: 'Call reminder', text: `Our ${ci.word} call from ${mmss(ci.at)}: ${where}${ask != null ? `, and Polymarket asks ${cents(ask)} for ${ci.word}` : ''}. ${mmss(300 - m.el5)} left.${ci.max != null && ask != null && ask > ci.max ? ' The price is over the max now: skip if you haven\u2019t bought.' : ''}`, done: () => { cm.remSeen = ci.start; } });
      }
      // BEFORE-OPEN CALL: announced once per window it is for.
      const pc = call(opts.pre5);
      if (pc && (pc.dir === 1 || pc.dir === -1) && fin(pc.w) && cm.preSeen !== pc.w && (!fin(pc.t) || now - pc.t < 90000)) {
        const pw = pc.dir > 0 ? 'UP' : 'DOWN';
        out.push({ type: 'precall', pri: 99, head: 'Before-open call', text: `Our before-open rule calls ${pw} for the ${hm(pc.w)} window${fin(pc.lead) ? `, made ${pc.lead}:00 before the open` : ''}.${fin(num(pc.max)) ? ` Most it allows: ${cents(num(pc.max))}.` : ''} Unproven. Hold to result.`, done: () => { cm.preSeen = pc.w; } });
      }
      if (!fin(p)) return out;
      const k = m.cur1m, atr = m.atr1 || 0;

      // RANGE WATCH and 5M / 15M LEAN: BTC beyond the previous 1-minute candle's low (high).
      if (cm.brk.T !== m.T1) cm.brk = { T: m.T1, dn: null, up: null, done: {} };
      const prev = m.prev1m;
      cm.reserve = false;
      if (prev && data['1m'].polledAt >= m.T1 + 300) {
        cm.brk.dn = p < prev.l ? (cm.brk.dn || now) : null;
        cm.brk.up = p > prev.h ? (cm.brk.up || now) : null;
        for (const dir of [-1, 1]) {
          const since = dir < 0 ? cm.brk.dn : cm.brk.up;
          if (since == null || cm.brk.done[dir]) continue;
          const hold = now - since;
          if (hold >= BREAK_STALE) continue;
          const lvl = dir < 0 ? prev.l : prev.h, side = dir < 0 ? 'below' : 'above', what = dir < 0 ? 'low' : 'high';
          const lean = leanMarkets(m, dir);
          if (lean.length) {
            if (hold < LEAN_HOLD) { cm.reserve = true; continue; }   // keep the slot free while the hold builds
            const both = lean.length === 2, word = dir < 0 ? 'DOWN' : 'UP';
            const head = both ? '5m / 15m lean · unofficial' : `${lean[0].mk} lean · unofficial`;
            const txt = both
              ? `BTC held ${side} the last 1-minute ${what} (${usd0(lvl)}) for 3 s, ${amt(lean[0].d)} ${side} the 5m and ${amt(lean[1].d)} ${side} the 15m target. Both lean ${word} for now.`
              : `BTC held ${side} the last 1-minute ${what} (${usd0(lvl)}) for 3 s, ${amt(lean[0].d)} ${side} the ${lean[0].mk} price to beat. The ${lean[0].mk} round leans ${word} for now.`;
            out.push({ type: 'lean', pri: 90, head, text: txt, note: true, speech: 'Unofficial lean, not our call. ' + txt,
              done: () => { cm.brk.done[dir] = true; for (const l of lean) { if (l.mk === '5m') cm.lean5 = m.w5; else cm.lean15 = m.w15; } } });
          } else if (hold < RANGE_HOLD) cm.reserve = true;
          else {
            const txt = `BTC just broke the last 1-minute ${what} (${usd0(lvl)}) and held 2 s.` + rel5(m);
            out.push({ type: 'range', pri: 80, head: 'Range watch', text: txt, done: () => { cm.brk.done[dir] = true; } });
          }
        }
      }

      // NEAR TARGET: last 90 s of the 5m window, the price to beat inside the finish range (or a typical move).
      const left5 = 300 - m.el5;
      if (dist5(m) != null && m.ptb5 != null && left5 > 1 && left5 <= 90) {
        const d = dist5(m);
        let near = false;
        if (m.fc) near = m.ptb5 >= m.fc.lo80 && m.ptb5 <= m.fc.hi80;
        else if (fin(m.sig) && m.sig > 0) near = Math.abs(d) <= 1.28 * m.sig * Math.sqrt(left5);
        const key = 'near' + m.w5 + (left5 > 30 ? 'a' : 'b');
        if (near && !onceDo(key)) {
          out.push({ type: 'near', pri: 70, head: 'Near target', text: `${mmss(left5)} left and BTC is only ${amt(d)} ${d >= 0 ? 'above' : 'below'} the 5m target${m.d5 && m.d5.avg ? ' (60 s average, what settles)' : ''}, within a typical move. It could finish either side.`, done: () => cm.once.add(key) });
        }
      }

      // ORDER BLOCK WATCH: price inside a 1-minute order block (once per zone per 3 minutes).
      const z = m.a1 && m.a1.obIn;
      if (z) {
        const zk = z.side + ':' + z.t;
        if (!(cm.obSeen.get(zk) > now - 180000)) {
          const bear = z.side < 0;
          out.push({ type: 'ob', pri: 60, head: 'Order block watch', text: `BTC is inside a 1-minute ${bear ? 'bearish' : 'bullish'} order block (${usd0(z.lo)}–${usd0(z.hi)}), where a sharp ${bear ? 'drop' : 'rise'} began.`, done: () => cm.obSeen.set(zk, now) });
        }
      }

      // EXECUTED FLOW: buyers (sellers) took 65%+ of the last 60 s of traded dollars. Re-armed below 60%.
      const f = m.flow;
      if (f) {
        const tot = f.buy + f.sell, sh = f.buy / tot;
        if (sh < FLOW_REARM) cm.flowArm.buy = true;
        if (sh > 1 - FLOW_REARM) cm.flowArm.sell = true;
        if (tot >= FLOW_MIN_USD && (sh >= FLOW_HI && cm.flowArm.buy || sh <= FLOW_LO && cm.flowArm.sell)) {
          const buyers = sh >= FLOW_HI, p60 = priceAgo(now, 60e3);
          const mv = p60 != null ? p - p60 : null;
          const mvTxt = mv == null ? '' : Math.abs(mv) < 1 ? ' BTC is about where it was a minute ago.' : ` BTC is ${mv > 0 ? 'up' : 'down'} ${amt(mv)} in that time.`;
          out.push({ type: 'flow', pri: 50, head: 'Executed flow', text: `${buyers ? 'Buyers' : 'Sellers'} took ${pct0(buyers ? sh : 1 - sh)} of the ${big(tot)} traded on Binance in the last 60 s.` + mvTxt, done: () => { if (buyers) cm.flowArm.buy = false; else cm.flowArm.sell = false; } });
        }
      }

      if (k) {
        const age = now - k.t, rng = k.h - k.l;
        // PRICE MOVEMENT: the 1-minute candle lost (reclaimed) its open after being clearly above (below) it; held 2 s.
        if (cm.pm.T !== k.t) cm.pm = { T: k.t, side: 0, since: now };
        const side = p > k.o ? 1 : p < k.o ? -1 : 0;
        if (side !== cm.pm.side) { cm.pm.side = side; cm.pm.since = now; }
        const thrOpen = Math.max(0.25 * atr, 3);
        if (age >= 10000 && side !== 0 && now - cm.pm.since >= 2000) {
          if (side < 0 && k.h - k.o >= thrOpen && !onceDo('lost' + k.t)) out.push({ type: 'move', pri: 40, head: 'Price movement', text: `The 1-minute candle lost its open at ${usd0(k.o)}. It had been up ${amt(k.h - k.o)}; BTC is now ${amt(k.o - p)} below it.`, done: () => cm.once.add('lost' + k.t) });
          if (side > 0 && k.o - k.l >= thrOpen && !onceDo('back' + k.t)) out.push({ type: 'move', pri: 40, head: 'Price movement', text: `The 1-minute candle reclaimed its open at ${usd0(k.o)} after being down ${amt(k.o - k.l)}. BTC is now ${amt(p - k.o)} above it.`, done: () => cm.once.add('back' + k.t) });
        }
        // CANDLE RECOVERY / PULLBACK: moved well off this minute's low (high).
        const off = Math.max(0.4 * atr, 3);
        if (age >= 8000 && rng > 0) {
          const rel = Math.abs(p - k.o) < 0.5 ? 'right at the open' : `${amt(p - k.o)} ${p > k.o ? 'above' : 'below'} the open`;
          if (k.o - k.l >= off / 2 && p - k.l >= off && p - k.l >= 0.5 * rng && !onceDo('rec' + k.t)) out.push({ type: 'recovery', pri: 35, head: 'Candle recovery', text: `Buyers lifted BTC ${amt(p - k.l)} off this minute\u2019s low (${usd0(k.l)}). It is now ${rel}.`, done: () => cm.once.add('rec' + k.t) });
          if (k.h - k.o >= off / 2 && k.h - p >= off && k.h - p >= 0.5 * rng && !onceDo('pull' + k.t)) out.push({ type: 'pullback', pri: 35, head: 'Candle pullback', text: `BTC slipped ${amt(k.h - p)} from this minute\u2019s high (${usd0(k.h)}). It is now ${rel}.`, done: () => cm.once.add('pull' + k.t) });
        }
        // FORMING CANDLE: late in the minute, close to its high (low).
        const sec = age / 1000;
        if (sec >= 45 && sec <= 58 && rng >= Math.max(0.3 * atr, 3) && !onceDo('form' + k.t)) {
          const lft = Math.round(60 - sec);
          const minMove = Math.max(0.2 * atr, 0.35 * rng, 3);
          if (p - k.o >= minMove && k.h - p <= 0.15 * rng) out.push({ type: 'forming', pri: 30, head: 'Forming candle', text: `With ${lft} seconds left, the 1-minute candle is near its high, ${amt(p - k.o)} above its open.`, until: k.t + 60e3, stale: `With ${lft} seconds to go, the ${hm(k.t)} candle was near its high, ${amt(p - k.o)} above its open. That candle has closed.`, done: () => cm.once.add('form' + k.t) });
          else if (k.o - p >= minMove && p - k.l <= 0.15 * rng) out.push({ type: 'forming', pri: 30, head: 'Forming candle', text: `With ${lft} seconds left, the 1-minute candle is near its low, ${amt(k.o - p)} below its open.`, until: k.t + 60e3, stale: `With ${lft} seconds to go, the ${hm(k.t)} candle was near its low, ${amt(k.o - p)} below its open. That candle has closed.`, done: () => cm.once.add('form' + k.t) });
        }
      }

      // MARKET WATCH: nothing said for 25 s.
      if (now - cm.lastAt >= IDLE_MS) out.push({ type: 'idle', pri: 1, head: 'Market watch', text: idleText(m) });
      if (cm.once.size > 300) cm.once.clear();
      return out;
    }
    function idleText(m) {
      const opts2 = [];
      if (dist5(m) != null) { const d = dist5(m); opts2.push(`No new break. BTC is ${amt(d)} ${d >= 0 ? 'above' : 'below'} the 5m target${m.d5 && m.d5.avg ? ' (60 s average)' : ''} with ${mmss(300 - m.el5)} left.`); }
      if (m.prev1m) opts2.push(`Watching the last 1-minute range: high ${usd0(m.prev1m.h)}, low ${usd0(m.prev1m.l)}. A hold beyond either gets a note.`);
      if (m.flow) { const sh = m.flow.buy / (m.flow.buy + m.flow.sell); opts2.push(`Last 60 seconds: buyers ${pct0(sh)}, sellers ${pct0(1 - sh)} of ${big(m.flow.buy + m.flow.sell)} traded.` + (sh >= 0.45 && sh <= 0.55 ? ' No clear side.' : sh > 0.55 ? ' Buyers took more.' : ' Sellers took more.')); }
      opts2.push('Watching for our next call or a clear move.');
      const s = opts2[cm.idleIx % opts2.length];
      cm.idleIx++;
      return s;
    }
    function runComments(m) {
      const cands = detect(m).sort((a, b) => b.pri - a.pri);
      for (const c of cands) {
        if (c.type !== 'call' && c.type !== 'precall') {
          if (m.now - cm.lastAt < GAP_MS) break;
          if (cm.reserve && c.pri < 80) break;   // a 1-minute break is being held: don't take its slot
          if (cm.lastType[c.type] != null && m.now - cm.lastType[c.type] < SAME_MS) continue;
        }
        emit(c, m);
        break;
      }
      // a muted comment is spoken once the mute ends, if it is still fresh
      if (pending && Date.now() >= muteUntil) { const pd = pending; pending = null; if (Date.now() - pd.at < 8000) voiceSay(pd.text, false); }
    }
    function emit(c, m) {
      const item = { type: c.type, head: c.head, text: c.text, note: !!c.note, t: m.now, until: c.until || null, stale: c.stale || null };
      cm.list.unshift(item);
      if (cm.list.length > KEEP) cm.list.length = KEEP;
      cm.lastAt = m.now; cm.lastType[c.type] = m.now;
      if (c.done) c.done();
      item.speech = c.speech || c.text;
      voiceSay(item.speech, false);
      paintSay(m, true);
    }
    function ago(ms) { const s = Math.max(0, Math.round(ms / 1000)); return s < 3 ? 'now' : s < 60 ? `${s} s ago` : `${Math.floor(s / 60)} min ago`; }
    function paintSay(m, changed) {
      const it = cm.list[0];
      if (it) {
        set('sayH', it.head); set('sayX', it.until && it.stale && m.now >= it.until ? it.stale : it.text); attr('say', 'data-type', it.type);
        set('sayAge', ago(m.now - it.t)); show('sayN', it.note);
      }
      if (changed && !E.hist.hidden) paintHist(m);
    }
    function paintHist(m) {
      const ol = E.hist; ol.textContent = '';
      const items = cm.list.slice(1);
      if (!items.length) { const li = document.createElement('li'); li.className = 'qv-h-none'; li.textContent = 'Earlier comments will show here (the last 10 are kept).'; ol.appendChild(li); return; }
      for (const it of items) {
        const li = document.createElement('li');
        const h = document.createElement('b'); h.textContent = `${hms(it.t)} · ${it.head}`;
        const p = document.createElement('span'); p.textContent = it.text + (it.note ? ' (Unofficial, not our call; leans like this lost money in past tests.)' : '');
        li.appendChild(h); li.appendChild(p); ol.appendChild(li);
      }
    }
    function toggleHist() {
      const open = E.hist.hidden;
      E.hist.hidden = !open;
      E.sayMain.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) paintHist(M || model());
    }

    // ---------------------------------------------------------------- voice
    const synth = root.speechSynthesis && typeof root.SpeechSynthesisUtterance === 'function' ? root.speechSynthesis : null;
    let muteUntil = 0, pending = null, speaking = false, unlocked = false;
    // Written shorthand that speech engines read badly.
    const spoken = t => String(t)
      .replace(/\b(\d+) s\b/g, '$1 seconds').replace(/\b15m\b/g, '15-minute').replace(/\b5m\b/g, '5-minute').replace(/\b1m\b/g, '1-minute')
      .replace(/(\$[\d,.]+)\u2013(\$[\d,.]+)/g, '$1 to $2').replace(/\u2265/g, 'at least ').replace(/\u2264/g, 'at most ').replace(/ \u00b7 /g, ', ');
    function speakNow(text, silent) {
      if (!synth || !text) return false;
      try {
        if (synth.speaking || synth.pending) synth.cancel();   // never more than one utterance; drop anything queued
        const u = new root.SpeechSynthesisUtterance(silent ? text : spoken(text));
        if (silent) u.volume = 0;
        u.lang = 'en-US'; u.rate = 1.04; u.pitch = 1;
        u.onstart = () => { speaking = true; attr('sayIco', 'data-speaking', '1'); };
        u.onend = u.onerror = () => { speaking = false; attr('sayIco', 'data-speaking', null); };
        synth.speak(u);
        return true;
      } catch (e) { return false; }
    }
    function voiceSay(text, force) {
      if (!synth || !text || destroyed) return;
      if (!force && !st.voice) return;
      if (document.hidden) return;
      if (Date.now() < muteUntil) { if (!force) pending = { text, at: Date.now() }; return; }
      speakNow(text);
    }
    function paintVoice() {
      E.voice.setAttribute('aria-pressed', st.voice ? 'true' : 'false');
      set('voiceT', !synth ? 'No voice' : st.voice ? 'Voice on' : 'Voice off');
      set('voiceS', !synth ? 'n/a' : st.voice ? 'On' : 'Off');
      E.voice.setAttribute('aria-label', !synth ? 'Voice not available in this browser' : st.voice ? 'Voice on (tap to turn off)' : 'Voice off (tap to turn on)');
      if (!synth) { E.voice.disabled = true; E.voice.title = 'This browser can\u2019t speak'; E.replay.disabled = true; }
    }
    function setVoice(on, fromTap) {
      st.voice = !!on && !!synth;
      persist(); paintVoice();
      if (!synth) return;
      if (st.voice && fromTap && Date.now() >= muteUntil && !document.hidden) { speakNow('Voice on.'); unlocked = true; }   // the tap unlocks speech on iPhone
      if (!st.voice) { try { synth.cancel(); } catch (e) { /* ignore */ } pending = null; }
    }

    // ---------------------------------------------------------------- explanations (tap)
    const tipState = { key: null };
    function helpFor(key, extra) {
      const m = M || model();
      const tf = st.tf, A = m.A || {};
      const ci = callInfo(m);
      const H = {
        price: ['Bitcoin price', `Live BTC/USDT on Binance spot${m.liveSrc === 'own' ? ' (last 1-second candle)' : ''}. Polymarket settles on Chainlink\u2019s BTC/USD price, which usually sits a few dollars away, so distances on the cards use our Chainlink estimate${m.chain != null ? ` (${usd2(m.chain)} now)` : ''}. Market settlement is separate from this number.`],
        cond: ['Market condition · 1m', `From the last 60 s of Binance trades and the forming 1-minute candle. Buyer pressure: buyers took 60% or more of the traded dollars, or 55% or more while the candle is at or above its open. Seller pressure is the mirror. Otherwise Balanced. It describes the last minute, not how the window will end.`],
        left5: ['Time left', 'Time until this 5-minute Polymarket window closes and settles. The next window starts straight away.'],
        left15: ['Time left', 'Time until this 15-minute Polymarket window closes and settles.'],
        word5: ['Our 5m call', 'Our own in-window rule for this 5-minute window. WAIT means no call (yet). It checks every 10 s from 0:10 to 4:40 and makes at most one call per window; after that it is locked. Unproven: the 200-call paper count is still running. In past tests it lost about 1.6% a call when bought 12 s after the call (16,423 calls, Feb 12\u2013Aug 13 2026, 5% fee).'],
        state5: ['Call state', !ci ? 'Our call feed is not available right now, so nothing is shown.' : ci.dir ? `Our rule called ${ci.word} ${ci.at != null ? mmss(ci.at) + ' into the window' : ''}. One call per window: it will not change or flip before the result.` : m.el5 > 280 || ci.state === 'done' ? 'The last check (4:40) passed without a call, so this round is a Pass.' : m.el5 < 10 ? 'The window just opened. The first check is at 0:10.' : 'Checks run every 10 s from 0:10 to 4:40. If none passes, the round is a Pass.'],
        ptb5: ['5m price to beat', `Chainlink BTC/USD at the start of this window${m.ptb5src === 'estimate' ? ' (our estimate: Polymarket has not published it yet)' : ''}: ${usd2(m.ptb5)}. UP wins if Chainlink finishes at or above it, DOWN if below.${m.basis != null && m.t5B != null ? ` The chart is Binance spot, so its \u201c5m target (spot)\u201d line is this price plus the Binance\u2013Chainlink gap (${sgnUsd(m.basis)}) = ${usd2(m.t5B)}, to line up with the candles. The official number is the one on this card.` : ''}`],
        dist5: ['Distance to the 5m target', m.d5 && m.d5.avg ? `In the last minute Polymarket settles on the average of Chainlink\u2019s price over the final 60 s, so this is our estimate of that average (seconds already in, plus the price now for the rest) minus the price to beat: ${sgnUsd(num(m.d5.v))}. Above means UP is ahead; it can still cross.` : `Our Chainlink estimate now minus the 5m price to beat: ${dist5(m) != null ? sgnUsd(dist5(m)) : DASH}. Above means BTC is on the UP side right now; it can still cross.`],
        odds5: ['Polymarket odds (5m)', `Midpoints of the best bid and ask for UP and DOWN in this window: roughly the market\u2019s chance. Buying costs the ask plus a fee: UP ask ${cents(m.odds && num(m.odds.upAsk))}, DOWN ask ${cents(m.odds && num(m.odds.dnAsk))}.${m.odds && m.odds.oneSided ? ' The book is one-sided right now, so the midpoint is rough.' : ''}`],
        callpx: ['Call price', ci && ci.dir ? `The ask for ${ci.word} when our rule called: ${cents(ci.price)} per share (a share pays $1 if it wins).${ci.max != null ? ` Max ${cents(ci.max)} is the most the rule allows; above it the call is not worth taking.` : ''}` : 'When our rule calls, this shows the price per share at the call and the most the rule allows ("max").'],
        hold: ['Hold to result', 'No exit target. In our tests, holding a called share to the result made more than selling early, so there is no take-profit price here.'],
        avg5: ['Avg. lock', `The usual time into the window when our calls came (median of the saved calls): ${mmss(m.avg)}.`],
        today: ['Today · Unproven', (() => { const t = m.today; if (!t) return 'Our call record is not available right now.'; return `Our 5m calls since local midnight: ${num(t.wins) || 0} won, ${num(t.losses) || 0} lost${num(t.open) ? `, ${num(t.open)} waiting for the result` : ''}. P&L (the dollar figure) is the total at $${nf0.format(num(t.stake) || 1)} a call, after polymarket.com\u2019s 5% fee, at the price about 600 ms after the call (the record\u2019s price), whatever fee Settings shows. Unproven: far too few calls to know. In past tests this rule lost about 1.6% a call when bought 12 s after the call (16,423 calls, Feb 12\u2013Aug 13 2026, 5% fee).`; })()],
        strip5: ['Last 5m rounds', 'Newest on the left. Pass = our rule made no call. UP ✓ / DOWN ✓ = our call won, ✗ = it lost, … = waiting for the result. From this browser\u2019s saved calls.'],
        head15: ['15 minute: odds only', 'We have no tested rule for the 15-minute market, so this card never shows a call. It shows the price to beat, distance, Polymarket odds and time left.'],
        ptb15: ['15m price to beat', `Chainlink BTC/USD at the start of this 15-minute window, as Polymarket publishes it (about 30\u201360 s after the open): ${usd2(m.ptb15)}. UP wins if Chainlink finishes at or above it.`],
        dist15: ['Distance to the 15m target', `Our Chainlink estimate now minus the 15m price to beat: ${m.chain != null && m.ptb15 != null ? sgnUsd(m.chain - m.ptb15) : DASH}.`],
        odds15: ['Polymarket odds (15m)', `Midpoints of the best bid and ask for UP and DOWN in this 15-minute window.${m.m15 && m.m15.oneSided ? ' The book is one-sided right now.' : ''}${m.m15 && m.m15.err ? ' Feed problem: ' + String(m.m15.err).slice(0, 80) + '.' : ''} Odds only: no call.`],
        asks15: ['Buy price', 'Best ask for each side: what one share costs before the fee. A share pays $1 if that side wins.'],
        win15: ['Window', 'Start and end of this 15-minute window, in your local time.'],
        note15: fav.hit ? ['Favourite (not a call)', `At ${mmss(fav.hit.at)} into the window, ${fav.hit.side} was priced ${cents(fav.hit.p)} (midpoint). ` + FAV_STATS] : ['No tested 15m rule', 'We have not found a 15-minute rule that made money after fees, so this card shows odds only. At 8:30, 9:30 and 10:30 into the window it notes a side priced 75\u00a2 or more. ' + FAV_STATS],
        strip15: ['Last 15m results', '▲ = the window finished UP, ▼ = it finished DOWN, newest on the left. Polymarket\u2019s official results. These are outcomes, not calls.'],
        sup: [`${tf} support`, `The nearest swing low below the price on ${tf} candles (a low with 3 higher lows on each side): ${usd0(A.sup)}. Buyers stepped in there before; it can still break.`],
        res: [`${tf} resistance`, `The nearest swing high above the price on ${tf} candles (a high with 3 lower highs on each side): ${usd0(A.res)}. Price turned down there before; it may or may not again.`],
        vwap: [`${tf} VWAP 20`, `Average price of the last 20 ${tf} candles, weighted by how much traded in each: ${usd0(A.vwap)}. Roughly where most recent trading happened.`],
        ob: A.obNear ? [`${A.obNear.side < 0 ? 'Bearish' : 'Bullish'} order block · ${tf}`, `${A.obNear.side < 0 ? 'The last rising candle before a sharp drop' : 'The last falling candle before a sharp rise'} (${usd0(A.obNear.lo)}\u2013${usd0(A.obNear.hi)}). Price sometimes ${A.obNear.side < 0 ? 'stalls' : 'pauses or bounces'} when it comes back into this zone. Information, not a signal.`] : ['Order block', `No ${tf} order block within about 1.5 typical candles of the price. An order block is the last opposite candle before a sharp move; price sometimes reacts when it returns there.`],
        cdn: ['Candle countdown', `Time until the current ${tf} candle closes.`],
        cw1: ['Previous candle', cwText(A.closed, 2)],
        cw2: ['Latest closed candle', cwText(A.closed, 1)],
        flow: ['Buy / sell flow · last 60 s', `Dollar value of Binance BTC/USDT trades in the last 60 seconds, split by who paid up: buyers taking the ask or sellers hitting the bid${m.flow && m.flow.src === 'own' ? ' (from Binance 1-second candles)' : ''}. It shows who is pushing right now, not how the window will end.`],
        bidw: ['Bid wall', wallHelp(m.walls && m.walls.bid, 'buy', 'below')],
        askw: ['Ask wall', wallHelp(m.walls && m.walls.ask, 'sell', 'above')],
        lean: ['Unofficial lean', 'Not our call. A lean is noted when BTC holds beyond the last 1-minute low (or high) for 3 seconds while already on that side of the price to beat, once per window, from 0:05 to 30 s before the close. ' + LEAN_STATS],
        sayinfo: ['Live comments', 'Plain notes on what just happened on Binance BTC: breaks of the last 1-minute high or low, who traded more in the last 60 s, moves off the 1-minute open, high or low, order-block zones, and a near-target note in the last 90 s. They describe; they are not calls. Only \u201cNew call\u201d comes from our rule. Tap the comment to see the last 10. Voice is off until you turn it on, and it stays quiet while a call alert sounds.'],
        range: ['Finish range', m.fc ? `Where BTC may finish when this 5-minute window closes, from the page\u2019s forecast: about half of outcomes inside the darker part (${usd0(m.fc.lo50)}\u2013${usd0(m.fc.hi50)} on Chainlink), about 8 in 10 inside the whole band (${usd0(m.fc.lo80)}\u2013${usd0(m.fc.hi80)}). Drawn on the Binance scale. A forecast, not a call.` : 'No forecast right now.'],
      };
      if (key === 'candle' && extra) {
        const k = extra.k, closed = !extra.forming;
        return [`${extra.label ? extra.label + ' · ' : ''}${tf} candle ${hm(k.t)}`, `Open ${usd2(k.o)}, high ${usd2(k.h)}, low ${usd2(k.l)}, ${closed ? 'close' : 'now'} ${usd2(k.c)} (${sgnUsd(k.c - k.o)}).` + (closed ? ` In words: ${candleWord(k)}.` : ' Still forming.')];
      }
      return H[key] || null;
    }
    function cwText(closed, back) {
      const k = closed && closed[closed.length - back];
      const rules = 'Rules: Fell from high = the top 45%+ of its range is wick (closed well below its high); Low rejected = the bottom 45%+ is wick; Closed near high / low = within 15% of that end; Nearly flat = body under 15% of the range; otherwise Finished higher / lower.';
      if (!k) return 'Not enough candles yet. ' + rules;
      return `${st.tf} candle at ${hm(k.t)}: open ${usd0(k.o)}, high ${usd0(k.h)}, low ${usd0(k.l)}, close ${usd0(k.c)}. ${rules}`;
    }
    function wallHelp(x, side, where) {
      if (!x || !fin(num(x.usd))) return `No wall data right now. A wall is a large resting ${side} order on Binance spot, ${where} the price.`;
      const pc = num(x.pct);
      return `The largest resting ${side} order near the price on Binance spot: ${big(num(x.usd))} at ${usd0(num(x.price))}${pc != null ? `, ${Math.abs(pc).toFixed(2)}% ${where} the price` : ''}. Walls can be pulled at any time.`;
    }
    function openTip(content, rect, key) {
      if (!content) return;
      if (tipState.key === key && key && !E.tip.hidden) { closeTip(); return; }
      tipState.key = key;
      E.tipT.textContent = content[0]; E.tipX.textContent = content[1];
      E.tip.hidden = false;
      const rr0 = rootEl.getBoundingClientRect();
      const tw = E.tip.offsetWidth, th = E.tip.offsetHeight;
      const left = clamp(rect.left - rr0.left, 6, Math.max(6, rr0.width - tw - 6));
      let top = rect.bottom - rr0.top + 6;
      if (top + th > rr0.height - 4 && rect.top - rr0.top - th - 6 >= 4) top = rect.top - rr0.top - th - 6;
      E.tip.style.left = left + 'px'; E.tip.style.top = Math.max(4, top) + 'px';
    }
    function closeTip() { if (!E.tip.hidden) { E.tip.hidden = true; } tipState.key = null; }

    // ---------------------------------------------------------------- events
    function setTf(tf) {
      if (!TF[tf] || tf === st.tf) return;
      st.tf = tf; persist(); syncBtns();
      if (!data[tf].full && !busy) pollTf(tf).then(() => render());
      render();
    }
    function syncBtns() {
      rootEl.querySelectorAll('[data-tf]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tf === st.tf ? 'true' : 'false'));
      E.wide.setAttribute('aria-pressed', st.wide && !st.last3 ? 'true' : 'false');
      E.wide.textContent = st.wide && !st.last3 ? 'Reset view' : 'Wider view';
      E.last3.setAttribute('aria-pressed', st.last3 ? 'true' : 'false');
    }
    function canvasTap(e) {
      const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      let best = null;
      for (const h of hits) if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h && (!best || h.z > best.z)) best = h;
      if (!best) { closeTip(); return; }
      const content = helpFor(best.key, best);
      openTip(content, { left: Math.max(r.left, e.clientX - 40), top: e.clientY - 12, bottom: e.clientY + 12 }, 'cv:' + best.key + (best.k ? best.k.t : ''));
    }
    function onClick(e) {
      const t = e.target;
      if (!(t instanceof Element)) return;
      // Voice saved as on: iPhone still needs one tap before it will speak, so the first tap anywhere here unlocks it
      // with a silent utterance (not the voice button itself, which speaks "Voice on." / turns it off).
      if (st.voice && !unlocked && synth && !t.closest('[data-k="voice"]') && Date.now() >= muteUntil) { speakNow(' ', true); unlocked = true; }
      if (t.closest('.qv-tip')) { if (t.closest('.qv-tipc')) closeTip(); return; }
      if (t === cv) { canvasTap(e); return; }
      const tfb = t.closest('[data-tf]');
      if (tfb) { setTf(tfb.dataset.tf); return; }
      if (t.closest('[data-k="wide"]')) { st.wide = st.last3 ? true : !st.wide; st.last3 = false; persist(); syncBtns(); render(); return; }
      if (t.closest('[data-k="last3"]')) { st.last3 = !st.last3; persist(); syncBtns(); render(); return; }
      if (t.closest('[data-k="voice"]')) { setVoice(!st.voice, true); return; }
      if (t.closest('[data-k="replay"]')) { const it = cm.list[0]; if (it) voiceSay(it.speech || it.text, true); return; }
      const q = t.closest('[data-qx]');
      if (q) { openTip(helpFor(q.dataset.qx), q.getBoundingClientRect(), q.dataset.qx); return; }
      if (t.closest('.qv-say')) { closeTip(); toggleHist(); return; }
      closeTip();
    }
    function onKey(e) {
      if (e.key === 'Escape') { closeTip(); return; }
      if ((e.key === 'Enter' || e.key === ' ') && e.target instanceof Element && e.target.getAttribute('role') === 'button') { e.preventDefault(); e.target.click(); }
    }
    function onDocClick(e) { if (!rootEl.contains(e.target)) closeTip(); }
    function onVis() {
      if (document.hidden) { if (synth) { try { synth.cancel(); } catch (e) { /* ignore */ } } pending = null; return; }
      poll(); render();
    }
    rootEl.addEventListener('click', onClick);
    rootEl.addEventListener('keydown', onKey);
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('visibilitychange', onVis);
    let ro = null;
    const measure = () => { const r = E.cvBox.getBoundingClientRect(); cvSize.w = Math.floor(r.width); cvSize.h = Math.floor(r.height); };
    if (typeof ResizeObserver === 'function') { ro = new ResizeObserver(() => { measure(); if (M) drawChart(M); }); ro.observe(E.cvBox); }
    else root.addEventListener('resize', measure);
    measure();

    // ---------------------------------------------------------------- render loop
    function render() {
      if (destroyed || document.hidden) return;
      try {
        const m = model();
        M = m;
        pushHist(m.now, m.live);
        paintTop(m); paintCard5(m); paintCard15(m); paintChartText(m); paintFlow(m); paintWalls(m);
        if (!cvSize.w) measure();
        drawChart(m);
        runComments(m);
        paintSay(m, false);
        if (!cm.list.length) { set('sayH', 'Market watch'); set('sayX', fin(m.live) ? 'Watching for our next call or a clear move.' : 'Loading live data…'); }
      } catch (e) {
        if (root.console) console.error('QUICK render', e);
      }
    }
    syncBtns(); paintVoice();
    const tick = setInterval(render, TICK_MS);
    const pollT = setInterval(poll, POLL_MS);
    poll().then(() => render());
    render();

    const api = {
      render,
      muteFor(ms) {
        const v = num(ms);
        if (v == null || v <= 0) return;
        muteUntil = Math.max(muteUntil, Date.now() + v);
        if (synth) { try { synth.cancel(); } catch (e) { /* ignore */ } }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        clearInterval(tick); clearInterval(pollT);
        if (ac) ac.abort();
        if (ro) ro.disconnect(); else root.removeEventListener('resize', measure);
        rootEl.removeEventListener('click', onClick);
        rootEl.removeEventListener('keydown', onKey);
        document.removeEventListener('click', onDocClick, true);
        document.removeEventListener('visibilitychange', onVis);
        if (synth && speaking) { try { synth.cancel(); } catch (e) { /* ignore */ } }
        rootEl.remove();
      },
    };
    Object.defineProperty(api, 'voiceOn', { enumerable: true, get: () => st.voice, set: v => setVoice(!!v, false) });
    return api;
  }

  root.QUICK = { create, candleWord };
})(window);
