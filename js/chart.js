/* Chart module (Dec 23 2026): Binance BTC/USDT candles with tools, for the BTC 5m page.
 * Information only. It never trades and never connects to a wallet.
 *
 *   const ch = CHART.create(containerEl, opts);
 *   opts: functions, each may return null/undefined; they are read on every redraw.
 *     now()      page clock in ms          live()     latest Binance price
 *     window()   {start, end} of the current 5-minute Polymarket window
 *     targets()  [{p, label, kind, explain}]  kind 'ptb5' | 'ptb15' | other
 *     forecast() {lo80, lo50, mid, hi50, hi80, tEnd} on the Binance scale
 *     calls()    [{t, dir: 1|-1, label}]       chips() [{text, explain}]
 *   ch.setTf('15s'|'30s'|'1m'|'3m'|'5m'|'15m'|'1h'); ch.redraw(); ch.destroy();
 *   ch.flow -> {buyUsd, sellUsd, t}: last 60 s of Binance trades by dollar value (null values until loaded).
 *
 * Candles: Binance REST klines (data-api.binance.vision, api.binance.com as fallback). 30s candles are built from
 * 1 s klines. Only the newest bars are refreshed, every 2 s, and not while the tab is hidden.
 * localStorage: 'btc5m.chart.v1' (timeframe, toggles, bar count) and 'btc5m.chartpen.v1' (pen strokes, saved in
 * time/price so they stay on the same candles when you zoom or pan). No other keys are touched.
 */
(function (root) {
  'use strict';

  const KEY = 'btc5m.chart.v1', PEN_KEY = 'btc5m.chartpen.v1';
  const HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
  const TF = {
    '15s': { iv: 15e3, api: '1s' },
    '30s': { iv: 30e3, api: '1s' },
    '1m': { iv: 60e3, api: '1m' },
    '3m': { iv: 180e3, api: '3m' },
    '5m': { iv: 300e3, api: '5m' },
    '15m': { iv: 900e3, api: '15m' },
    '1h': { iv: 3600e3, api: '1h' },
  };
  const TF_LIST = Object.keys(TF);
  const ZOOMS = [12, 16, 20, 24, 30, 36, 44, 52, 60, 72, 90, 110, 140, 180];
  const HIST = 500;        // bars in the first load (all timeframes but 15s and 30s)
  const MAX_BARS = 2000;   // most bars kept per timeframe
  const RAW_REQ = 3;       // 1 s requests (1000 each) for the first 15s/30s load: 200/100 bars
  const RAW_CAP = 12000;   // most 1 s klines kept: 800 bars of 15s, 400 of 30s
  const isRaw = tf => TF[tf].api === '1s'; // 15s and 30s candles are built from 1 s klines
  const POLL_MS = 2000;
  const FRAME_MS = 250;    // live redraws at most ~4 a second
  const WARM = 300;        // bars of indicator warm-up before the first visible bar
  const FONT = 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  const COL = {
    up: '#22d3a0', down: '#ff5c7a',           // candles
    callUp: '#34d399', callDown: '#fb7185',   // our calls
    ink: '#f4f5f8', mute: '#a9afbd', dim: '#7d8496', accent: '#a5b4fc', violet: '#c4b5fd',
  };
  const MAPC = { long: '125,211,252', short: '240,171,252', longBg: '#38bdf8', longTx: '#04121c', shortBg: '#d946ef', shortTx: '#fdf4ff' }; // never call colours
  const TAG = {
    live: { bg: 'rgba(244,245,248,.96)', bd: 'rgba(244,245,248,.96)', lab: 'rgba(11,13,19,.62)', tx: '#0b0d13', ln: 'rgba(244,245,248,.3)' },
    ptb5: { bg: 'rgba(11,13,19,.94)', bd: 'rgba(244,245,248,.6)', lab: 'rgba(244,245,248,.72)', tx: '#f4f5f8', ln: 'rgba(244,245,248,.85)' },
    target: { bg: 'rgba(11,13,19,.94)', bd: 'rgba(165,180,252,.6)', lab: '#a5b4fc', tx: '#e0e7ff', ln: 'rgba(165,180,252,.85)' },
    level: { bg: 'rgba(11,13,19,.94)', bd: 'rgba(255,255,255,.22)', lab: '#a9afbd', tx: '#e7e9ef', ln: 'rgba(255,255,255,.4)' },
    ob: { bg: 'rgba(11,13,19,.94)', bd: 'rgba(196,181,253,.5)', lab: '#c4b5fd', tx: '#ede9fe', ln: 'rgba(196,181,253,.6)' },
  };

  // Plain-English explanations shown when something is tapped.
  const TXT = {
    live: ['BTC now', 'The latest BTC price. The candles are Binance BTC/USDT; once the page knows the usual gap to Chainlink (the price Polymarket settles on), every number on this chart is shown on Chainlink\u2019s scale, so it matches the price to beat.'],
    target: ['Price to beat', 'If BTC finishes the window at or above this line, UP wins; below it, DOWN wins.'],
    dist: ['Live distance to target', 'Our Chainlink estimate of BTC now minus this window\u2019s price to beat, the same number as on the call card. In the last minute it is the estimated 60-second average, which is what settles. Above means UP is ahead right now; it can still cross.'],
    odds: ['Polymarket odds', 'Polymarket\u2019s price for UP and DOWN (middle of the best bid and ask). The page has no tested 15-minute rule, so the 15-minute odds are information only.'],
    res: ['Resistance', 'The nearest recent swing high above the price. Price turned down there before; it may or may not do so again.'],
    sup: ['Support', 'The nearest recent swing low below the price. Buyers stepped in there before; it can still break.'],
    obBull: ['Bullish order block', 'The last falling candle before a strong move up. Price sometimes pauses or bounces when it comes back into this zone. Information, not a signal.'],
    obBear: ['Bearish order block', 'The last rising candle before a strong move down. Price sometimes stalls when it comes back up into this zone. Information, not a signal.'],
    doji: ['Doji', 'The open and close were almost the same, so neither side won this candle. It shows hesitation: information, not a signal.'],
    bullEng: ['Bull engulfing', 'A rising candle whose body covers the whole body of the falling candle before it. Buyers won this candle; it is information, not a signal.'],
    bearEng: ['Bear engulfing', 'A falling candle whose body covers the whole body of the rising candle before it. Sellers won this candle; it is information, not a signal.'],
    inside: ['Tight candle', 'This candle stayed inside the previous candle\'s high and low, so the market paused. It doesn\'t say which way the next move goes.'],
    hammer: ['Hammer', 'A candle with a long lower wick (at least twice its body) and little upper wick: sellers pushed down and buyers pushed it back. A chart reading, not a tested signal.'],
    breakout: ['Breakout', 'This candle closed above the highest high of the 20 candles before it. A reading, not a tested signal.'],
    breakdown: ['Breakdown', 'This candle closed below the lowest low of the 20 candles before it. A reading, not a tested signal.'],
    failedBo: ['Failed breakout', 'This candle went above the highest high of the 20 candles before it but closed back below that level. A reading, not a tested signal.'],
    failedBd: ['Failed breakdown', 'This candle went below the lowest low of the 20 candles before it but closed back above that level. A reading, not a tested signal.'],
    emaUp: ['EMA cross up', 'The fast average (EMA 9 of closes) crossed above the slower one (EMA 21) on this candle. A reading, not a tested signal.'],
    emaDn: ['EMA cross down', 'The fast average (EMA 9 of closes) crossed below the slower one (EMA 21) on this candle. A reading, not a tested signal.'],
    volx: ['Volume spike', 'This candle traded at least twice the average volume of the 20 candles before it. Big volume shows interest, not direction.'],
    swing: ['Swing point', 'A dot marks a swing high (a candle higher than the 3 on each side) or a swing low (lower than the 3 on each side). Support and resistance come from these.'],
    cone: ['Finish range', 'Where BTC may finish when this 5-minute window closes, from the page\'s forecast. About half of outcomes are expected inside the darker band and about 8 in 10 inside the lighter one. A forecast, not a call.'],
    flow: ['Buy / sell flow', 'Dollar value of Binance spot trades in the last 60 seconds, split by who paid up: buyers taking the ask or sellers hitting the bid. It shows who is pushing right now, not how the window will end.'],
    ema9: ['EMA 9', 'Average of the last 9 closes, weighted toward the newest. It follows the price closely.'],
    ema21: ['EMA 21', 'Average of the last 21 closes, weighted toward the newest. When EMA 9 is above it, recent prices are higher than older ones.'],
    vwap: ['VWAP 20', 'Average price of the last 20 candles, weighted by how much traded in each: roughly where most recent trading happened.'],
    bands: ['Bands 20 · 2σ', 'A 20-candle average with lines two standard deviations above and below. Wide bands mean a jumpy market, narrow bands a quiet one.'],
    rsi: ['RSI 14', 'Compares recent up moves with down moves on a 0 to 100 scale. Above 70 is a strong run up, below 30 a strong run down; neither means it must turn.'],
    macd: ['MACD 12/26/9', 'The gap between a 12- and a 26-candle average (line), its own 9-candle average (signal) and their difference (bars). It shows whether momentum is building or fading.'],
    win: ['5-minute window', 'Time left in the current Polymarket 5-minute window. The thin bar fills as the window runs out.'],
    vol: ['Volume', 'How much BTC traded in each candle on Binance. Taller bars mean busier candles.'],
    mapLong: ['LONG label (our copy, untested)', 'This candle closed above the last swing high (a high with 2 lower highs on each side, the swing size his settings show). It copies how the labels on Bucko\u2019s chart look: the rule matched all 10 labels seen in your recordings but also drew 4 he didn\u2019t, and it was worked out on those same 10, so it is a guess at his rule. He hides C grades and his 11 checks are not public, so there is no grade here and some of these may be ones he hides. His labels can appear and change while a candle forms; ours appear only when it closes and never change. Not tested for profit, not a call, no alert.'],
    mapShort: ['SHORT label (our copy, untested)', 'This candle closed below the last swing low (a low with 2 higher lows on each side, the swing size his settings show). It copies how the labels on Bucko\u2019s chart look: the rule matched all 10 labels seen in your recordings but also drew 4 extra LONGs, and it was worked out on those same 10, so it is a guess at his rule. He hides C grades and his 11 checks are not public, so there is no grade here. His labels can appear and change while a candle forms; ours appear only when it closes and never change. Not tested for profit, not a call, no alert.'],
    mapSup: ['Supply zone', 'A swing high (highest of 3 candles each side) that price then fell away from by at least one average candle range (ATR 14), the sizes his settings show. The box runs from the top of that candle\u2019s body to its high (our guess). Going up into it: if buyers are stronger price closes above it and the box goes; if not, price often turns down. Untested.'],
    mapDem: ['Demand zone', 'A swing low (lowest of 3 candles each side) that price then rose away from by at least one average candle range (ATR 14), the sizes his settings show. The box runs from that candle\u2019s low to the bottom of its body (our guess). Going down into it: if sellers are stronger price closes below it and the box goes; if not, price often bounces. Untested.'],
    mapGap: ['Price gap', 'Three candles where the 1st and 3rd don\u2019t overlap, by at least 0.12 of an average candle range (his setting): price moved so fast it left a gap. Price often comes back into gaps, but not always. Untested.'],
    mapRej: ['Rejection (REJ)', 'A candle whose wick was at least 55% of its whole range, on at least 1.5\u00d7 its usual volume (his settings): a lot traded there and price was pushed back. The box is that wick. It goes when a candle closes through it (our guess). Untested.'],
    mapBadge: ['VOL and READY / CHOP (our copy, untested)', 'VOL is the last closed candle\u2019s volume divided by the average of the 20 before it. CHOP when candle sizes (ATR 14) are in the lowest 20% of the last 100 candles, the setting his panel shows (we guess he measures ATR). EXPANDING when the last candle\u2019s range is at least 1.5\u00d7 the 20-candle average (his setting). Otherwise READY. His badge updates while a candle forms; ours at each close. Not tested for profit. The Signal map copies the look of Bucko\u2019s chart indicator; it is not his code and never changes our call.'],
  };
  const PAT_LABEL = { doji: 'Doji', bullEng: 'Bull engulfing', bearEng: 'Bear engulfing', inside: 'Tight candle', hammer: 'Hammer', breakout: 'Breakout', breakdown: 'Breakdown', failedBo: 'Failed breakout', failedBd: 'Failed breakdown', emaUp: 'EMA cross ↑', emaDn: 'EMA cross ↓', volx: 'Volume' };
  const PAT_BELOW = { bullEng: 1, hammer: 1, failedBd: 1, emaUp: 1, breakdown: 1 };

  const ICON_EXPAND = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_CLOSE = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  const ICON_PEN = '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5l3 3L6 13H3v-3z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';

  // ---------------------------------------------------------------- helpers
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const fin = x => typeof x === 'number' && Number.isFinite(x);
  const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  let SHIFT = 0; // set at the start of each draw from opts.shift()
  const fmtP = p => (fin(p) ? nf2.format(p - SHIFT) : '—');
  const pad2 = n => (n < 10 ? '0' : '') + n;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const hm = t => { if (root.TZFMT) return root.TZFMT.hm(t); const d = new Date(t); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
  const hms = t => { const d = new Date(t); return hm(t) + ':' + pad2(d.getSeconds()); };
  const md = t => { const d = new Date(t); return MON[d.getMonth()] + ' ' + d.getDate(); };
  function fmtUsd(v) {
    if (!fin(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (v / 1e6).toFixed(a >= 1e7 ? 1 : 2) + 'M';
    if (a >= 1e3) return '$' + (v / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'K';
    return '$' + v.toFixed(0);
  }
  function niceStep(r) { const p = 10 ** Math.floor(Math.log10(r)); const m = r / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }
  function rr(g, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    g.beginPath(); g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function fitText(g, s, w) {
    if (g.measureText(s).width <= w) return s;
    while (s.length > 1 && g.measureText(s + '…').width > w) s = s.slice(0, -1);
    return s + '…';
  }
  const lsGet = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } };

  // ---------------------------------------------------------------- Binance REST
  let hostIdx = 0; // shared: remember which host answered last
  function fetchT(url, outer) {
    const ac = new AbortController();
    const tm = setTimeout(() => ac.abort(), 8000);
    const onAbort = () => ac.abort();
    if (outer) outer.addEventListener('abort', onAbort);
    return fetch(url, { signal: ac.signal, cache: 'no-store' }).finally(() => {
      clearTimeout(tm); if (outer) outer.removeEventListener('abort', onAbort);
    });
  }
  const parseK = k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], qv: +k[7], tbq: +k[10] });
  async function klines(interval, params, signal) {
    let err = null;
    for (let a = 0; a < HOSTS.length; a++) {
      const h = (hostIdx + a) % HOSTS.length;
      try {
        const r = await fetchT(`${HOSTS[h]}/api/v3/klines?symbol=BTCUSDT&interval=${interval}${params}`, signal);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (!Array.isArray(j)) throw new Error('bad reply');
        hostIdx = h;
        return j.map(parseK).filter(k => fin(k.t) && fin(k.c));
      } catch (e) {
        if (signal && signal.aborted) throw e;
        err = e;
      }
    }
    throw err || new Error('no host');
  }
  // Sorted merge without duplicates (later arrays win on equal t).
  function joinSorted(parts) {
    const all = [].concat(...parts).sort((a, b) => a.t - b.t);
    const out = [];
    for (const k of all) { if (out.length && out[out.length - 1].t === k.t) out[out.length - 1] = k; else out.push(k); }
    return out;
  }
  // Replace bars with the same open time and append newer ones, in place.
  function mergeInto(arr, fresh, cap) {
    if (!fresh.length) return;
    const first = fresh[0].t;
    let i = arr.length - 1;
    while (i >= 0 && arr[i].t >= first) i--;
    arr.length = i + 1;
    for (const k of fresh) arr.push(k);
    if (arr.length > cap) arr.splice(0, arr.length - cap);
  }
  function agg(raw, iv) {
    const out = []; let cur = null;
    for (const k of raw) {
      const b = Math.floor(k.t / iv) * iv;
      if (!cur || cur.t !== b) { cur = { t: b, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v, qv: k.qv, tbq: k.tbq }; out.push(cur); }
      else {
        if (k.h > cur.h) cur.h = k.h;
        if (k.l < cur.l) cur.l = k.l;
        cur.c = k.c; cur.v += k.v; cur.qv += k.qv; cur.tbq += k.tbq;
      }
    }
    return out;
  }

  /* Signal map: our own copy of how the Bucko AI chart indicator looks (LONG/SHORT labels, supply/demand boxes,
   * price gaps, rejection boxes, a VOL + READY/CHOP/EXPANDING badge). Not his code. Sources:
   * bucko-study/notes.md (Luke's recordings) and bucko-study/lessons.md (his videos, settings panel v5.2, Nov 9 2026).
   * - Labels: a closed candle closes past the last swing high (LONG) or swing low (SHORT); swing = highest/lowest of
   *   2 candles each side (his panel: Swing Left/Right Bars 2/2). This matched all 10 labels seen in Luke's 15s
   *   recordings (Dec 24 2026) but also drew 4 extra LONGs, and it was worked out on those same 10. His panel's
   *   "min 4 bars between signals" and "anti-whipsaw 5 bars", read our way, removed only 1 extra and lost 1 real
   *   label (9 of 10), so they are not used. He hides C grades; his 11 checks are not public, so there is no grade.
   *   His labels appear and change while a candle forms; ours appear only at the close and never change.
   * - Numbers from his panel: zone pivot strength 3, supply/demand departure 1 ATR(14), FVG min 0.12 ATR,
   *   rejection wick 0.55 of the range with volume 1.5x its 20-candle average, chop = volatility in the lowest 20%
   *   of the last 100 candles, range expansion 1.5x the 20-candle average range.
   * - Our guesses: box edges (body to wick, 0.2-1 ATR thick), "volatility" = ATR(14), a box goes when a candle closes
   *   through it, how many boxes are drawn.
   * Nothing here is tested for profit. Display only: no calls, no alerts, no records, never feeds the call.
   * c = closed candles {t,o,h,l,c,v}; a = ATR(14) array aligned with c.
   */
  const MAP = { L: 2, R: 2, zK: 3, dep: 1, zMin: 0.2, zMax: 1, volN: 20, rejWick: 0.55, rejVol: 1.5, chopN: 100, chopPct: 20, expN: 20, exp: 1.5 };
  function signalMap(c, a) {
    const n = c.length, out = { labels: [], sup: [], dem: [], rejUp: [], rejDn: [], vol: NaN, atrPct: NaN, rangeX: NaN, state: null };
    if (n < MAP.zK * 2 + 2) return out;
    const AT = i => (Number.isFinite(a[i]) && a[i] > 0 ? a[i] : Math.max(1e-9, c[i].h - c[i].l));
    const vm = i => {
      if (i < MAP.volN) return NaN;
      let s = 0;
      for (let k = i - MAP.volN; k < i; k++) s += c[k].v || 0;
      return s > 0 ? (c[i].v || 0) / (s / MAP.volN) : NaN;
    };
    let ph = null, pl = null, sup = [], dem = [], rU = [], rD = [];
    for (let i = MAP.L + MAP.R; i < n; i++) {
      const cl = c[i].c;
      // a close through a box removes it
      sup = sup.filter(z => cl <= z.hi); dem = dem.filter(z => cl >= z.lo);
      rD = rD.filter(z => cl <= z.hi); rU = rU.filter(z => cl >= z.lo);
      // labels: swing 2/2 break at the close
      const j = i - MAP.R;
      let mh = -Infinity, ml = Infinity;
      for (let q = j - MAP.L; q <= j + MAP.R; q++) { if (c[q].h > mh) mh = c[q].h; if (c[q].l < ml) ml = c[q].l; }
      if (c[j].h === mh) ph = c[j].h;
      if (c[j].l === ml) pl = c[j].l;
      if (ph != null && cl > ph) { out.labels.push({ t: c[i].t, side: 1, lvl: ph, p: cl }); ph = null; }
      if (pl != null && cl < pl) { out.labels.push({ t: c[i].t, side: -1, lvl: pl, p: cl }); pl = null; }
      // supply / demand: swing of 3 each side that price left by at least 1 ATR
      const z = i - MAP.zK;
      if (z >= MAP.zK) {
        let zh = -Infinity, zl = Infinity, after = { h: -Infinity, l: Infinity };
        for (let q = z - MAP.zK; q <= z + MAP.zK; q++) { if (c[q].h > zh) zh = c[q].h; if (c[q].l < zl) zl = c[q].l; }
        for (let q = z + 1; q <= i; q++) { if (c[q].h > after.h) after.h = c[q].h; if (c[q].l < after.l) after.l = c[q].l; }
        const A = AT(z);
        if (c[z].h === zh && zh - after.l >= MAP.dep * A) {
          const lo = Math.max(Math.min(Math.max(c[z].o, c[z].c), zh - MAP.zMin * A), zh - MAP.zMax * A);
          if (cl <= zh) sup.push({ t: c[z].t, hi: zh, lo });
        }
        if (c[z].l === zl && after.h - zl >= MAP.dep * A) {
          const hi = Math.min(Math.max(Math.min(c[z].o, c[z].c), zl + MAP.zMin * A), zl + MAP.zMax * A);
          if (cl >= zl) dem.push({ t: c[z].t, hi, lo: zl });
        }
      }
      // rejection: long wick (55%+ of the range) on 1.5x volume; the box is the wick
      const rg = c[i].h - c[i].l, v = vm(i);
      if (rg > 0 && Number.isFinite(v) && v >= MAP.rejVol) {
        const up = c[i].h - Math.max(c[i].o, c[i].c), dn = Math.min(c[i].o, c[i].c) - c[i].l;
        if (up / rg >= MAP.rejWick) rD.push({ t: c[i].t, hi: c[i].h, lo: Math.max(c[i].o, c[i].c), vol: v });
        if (dn / rg >= MAP.rejWick) rU.push({ t: c[i].t, hi: Math.min(c[i].o, c[i].c), lo: c[i].l, vol: v });
      }
    }
    out.sup = sup.sort((x, y) => x.hi - y.hi);  // nearest above first
    out.dem = dem.sort((x, y) => y.lo - x.lo);  // nearest below first
    out.rejDn = rD.sort((x, y) => x.lo - y.lo);
    out.rejUp = rU.sort((x, y) => y.hi - x.hi);
    const L1 = n - 1;
    out.vol = vm(L1);
    if (L1 >= MAP.chopN) {
      const cur = AT(L1); let le = 0;
      for (let k = L1 - MAP.chopN + 1; k <= L1; k++) if (AT(k) <= cur) le++;
      out.atrPct = 100 * le / MAP.chopN;
    }
    if (L1 >= MAP.expN) {
      let s = 0;
      for (let k = L1 - MAP.expN; k < L1; k++) s += c[k].h - c[k].l;
      out.rangeX = s > 0 ? (c[L1].h - c[L1].l) / (s / MAP.expN) : NaN;
    }
    if (Number.isFinite(out.atrPct)) out.state = out.atrPct <= MAP.chopPct ? 'CHOP' : (out.rangeX >= MAP.exp ? 'EXPANDING' : 'READY');
    return out;
  }

  // ---------------------------------------------------------------- indicator maths (series)
  function emaS(src, n, from) {
    const out = new Float64Array(src.length).fill(NaN);
    const k = 2 / (n + 1);
    let prev = NaN, cnt = 0, sum = 0;
    for (let i = from || 0; i < src.length; i++) {
      const v = src[i];
      if (!fin(v)) continue;
      if (cnt < n) { sum += v; cnt++; if (cnt === n) { prev = sum / n; out[i] = prev; } continue; }
      prev = v * k + prev * (1 - k); out[i] = prev;
    }
    return out;
  }
  function indicators(cs, from) {
    const n = cs.length - from;
    const cl = new Float64Array(n);
    for (let i = 0; i < n; i++) cl[i] = cs[from + i].c;
    const e9 = emaS(cl, 9), e21 = emaS(cl, 21), e12 = emaS(cl, 12), e26 = emaS(cl, 26);
    const macd = new Float64Array(n).fill(NaN);
    for (let i = 0; i < n; i++) if (fin(e12[i]) && fin(e26[i])) macd[i] = e12[i] - e26[i];
    const sig = emaS(macd, 9);
    const hist = new Float64Array(n).fill(NaN);
    for (let i = 0; i < n; i++) if (fin(sig[i])) hist[i] = macd[i] - sig[i];
    const vwap = new Float64Array(n).fill(NaN), bbU = new Float64Array(n).fill(NaN), bbM = new Float64Array(n).fill(NaN), bbL = new Float64Array(n).fill(NaN);
    for (let i = 19; i < n; i++) {
      let pv = 0, vv = 0, s = 0;
      for (let j = i - 19; j <= i; j++) { const c = cs[from + j]; const tp = (c.h + c.l + c.c) / 3; pv += tp * c.v; vv += c.v; s += cl[j]; }
      if (vv > 0) vwap[i] = pv / vv;
      const m = s / 20; let q = 0;
      for (let j = i - 19; j <= i; j++) q += (cl[j] - m) ** 2;
      const sd = Math.sqrt(q / 20);
      bbM[i] = m; bbU[i] = m + 2 * sd; bbL[i] = m - 2 * sd;
    }
    const rsi = new Float64Array(n).fill(NaN);
    if (n > 15) {
      let g = 0, l = 0;
      for (let i = 1; i <= 14; i++) { const d = cl[i] - cl[i - 1]; if (d > 0) g += d; else l -= d; }
      g /= 14; l /= 14;
      rsi[14] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
      for (let i = 15; i < n; i++) {
        const d = cl[i] - cl[i - 1];
        g = (g * 13 + Math.max(d, 0)) / 14; l = (l * 13 + Math.max(-d, 0)) / 14;
        rsi[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
      }
    }
    return { from, e9, e21, vwap, bbU, bbM, bbL, rsi, macd, sig, hist };
  }
  // Candle patterns on closed candles. One tag per candle, in this order: engulfing, breakout / breakdown,
  // failed breakout / breakdown, hammer, EMA 9/21 cross, volume 2x+, doji, tight (inside) candle.
  function patterns(c, a) {
    const out = [], n = c.length, L = 20;
    const e9 = [], e21 = [];
    for (let i = 0; i < n; i++) {
      e9[i] = i ? e9[i - 1] + (2 / 10) * (c[i].c - e9[i - 1]) : c[i].c;
      e21[i] = i ? e21[i - 1] + (2 / 22) * (c[i].c - e21[i - 1]) : c[i].c;
    }
    for (let i = Math.max(1, n - 120); i < n; i++) {
      const x = c[i], p = c[i - 1], A = a[i] || a[a.length - 1] || 0;
      const rng = x.h - x.l, body = Math.abs(x.c - x.o), pb = Math.abs(p.c - p.o);
      let hh = -Infinity, ll = Infinity, vs = 0, vn = 0;
      for (let j = Math.max(0, i - L); j < i; j++) { if (c[j].h > hh) hh = c[j].h; if (c[j].l < ll) ll = c[j].l; if (c[j].v > 0) { vs += c[j].v; vn++; } }
      const full = i >= L, vAvg = vn ? vs / vn : 0;
      let k = null, label = null;
      if (p.c < p.o && x.c > x.o && x.c >= p.o && x.o <= p.c && body > pb && body >= 0.4 * A) k = 'bullEng';
      else if (p.c > p.o && x.c < x.o && x.c <= p.c && x.o >= p.o && body > pb && body >= 0.4 * A) k = 'bearEng';
      else if (full && x.c > hh) k = 'breakout';
      else if (full && x.c < ll) k = 'breakdown';
      else if (full && x.h > hh && x.c < hh) k = 'failedBo';
      else if (full && x.l < ll && x.c > ll) k = 'failedBd';
      else if (rng >= 0.5 * A && rng > 0 && Math.min(x.o, x.c) - x.l >= 2 * body && x.h - Math.max(x.o, x.c) <= 0.25 * rng) k = 'hammer';
      else if (i >= 21 && e9[i - 1] <= e21[i - 1] && e9[i] > e21[i]) k = 'emaUp';
      else if (i >= 21 && e9[i - 1] >= e21[i - 1] && e9[i] < e21[i]) k = 'emaDn';
      else if (vn >= 10 && vAvg > 0 && x.v >= 2 * vAvg) { k = 'volx'; label = `Volume ${(x.v / vAvg).toFixed(1)}x`; }
      else if (rng > 0 && body <= 0.1 * rng && rng >= 0.5 * A) k = 'doji';
      else if (x.h < p.h && x.l > p.l && p.h - p.l >= 0.5 * A) k = 'inside';
      if (k) out.push(label ? { t: x.t, k, label } : { t: x.t, k });
    }
    return out;
  }

  // ================================================================ instance
  function create(container, opts) {
    if (!container) throw new Error('CHART.create needs a container element');
    opts = opts || {};
    const call = f => { if (typeof f !== 'function') return null; try { return f(); } catch (e) { return null; } };
    const nowMs = () => { const t = call(opts.now); return fin(t) ? t : Date.now(); };

    const saved = lsGet(KEY) || {};
    const st = {
      tf: TF[saved.tf] ? saved.tf : '1m',
      tog: Object.assign({ targets: true, map: true, ind: false, ob: false, lvl: true, pat: false, vol: true }, saved.tog && typeof saved.tog === 'object' ? saved.tog : {}),
      bars: fin(saved.bars) ? clamp(saved.bars, ZOOMS[0], ZOOMS[ZOOMS.length - 1]) : null, // null = Fit
      tools: saved.tools === true, // switches folded away under "Chart tools" unless opened
      offset: 0,      // bars scrolled back from live (float)
      pen: false,
      full: false,
      cross: null,    // {x, y} in canvas px
    };
    let strokes = [];
    { const p = lsGet(PEN_KEY); if (Array.isArray(p)) strokes = p.filter(s => s && Array.isArray(s.p)).slice(-60); }

    // ---------------------------------------------------------------- DOM
    const el = document.createElement('div');
    el.className = 'ch-root';
    el.innerHTML = `
      <div class="ch-dist" role="button" tabindex="0" data-ex="dist"><span class="ch-dl">Live distance to target</span><b class="ch-dv">—</b><span class="ch-ds">—</span></div>
      <div class="ch-bar">
        <div class="ch-seg" role="group" aria-label="Candle size">${TF_LIST.map(t => `<button type="button" data-tf="${t}" aria-pressed="false">${t}</button>`).join('')}</div>
        <button type="button" class="ch-ib ch-close" aria-label="Close full-screen chart" title="Close (Esc)">${ICON_CLOSE}</button>
      </div>
      <div class="ch-row2">
        <span class="ch-zoom"><button type="button" data-z="-1" aria-label="Fewer bars (zoom in)">−</button><span class="ch-n">— bars</span><button type="button" data-z="1" aria-label="More bars (zoom out)">+</button><button type="button" class="ch-fit" title="Default zoom, back to live">Fit</button></span>
        <button type="button" class="ch-tb ch-toolsbtn" aria-expanded="false">Chart tools <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button type="button" class="ch-tb ch-expand" aria-label="Expand chart">Expand</button>
      </div>
      <div class="ch-tools" role="toolbar" aria-label="Chart tools" hidden>
        <button type="button" class="ch-t" data-tog="targets" aria-pressed="false">Targets</button>
        <button type="button" class="ch-t" data-tog="map" aria-pressed="false">Signal map</button>
        <button type="button" class="ch-t" data-tog="ind" aria-pressed="false">Indicators</button>
        <button type="button" class="ch-t" data-tog="ob" aria-pressed="false">Order blocks</button>
        <button type="button" class="ch-t" data-tog="lvl" aria-pressed="false">Levels</button>
        <button type="button" class="ch-t" data-tog="pat" aria-pressed="false">Patterns</button>
        <button type="button" class="ch-t ch-penbtn" aria-pressed="false">${ICON_PEN}<span>Pen</span></button>
        <button type="button" class="ch-t ch-clear" hidden>Clear</button>
      </div>
      <div class="ch-legend" hidden>
        <button type="button" data-ex="ema9"><i class="ch-sw" style="background:#a5b4fc"></i>EMA 9</button>
        <button type="button" data-ex="ema21"><i class="ch-sw" style="background:#c4b5fd"></i>EMA 21</button>
        <button type="button" data-ex="vwap"><i class="ch-sw ch-sw-d"></i>VWAP 20</button>
        <button type="button" data-ex="bands"><i class="ch-sw ch-sw-b"></i>Bands 20 · 2σ</button>
        <button type="button" data-ex="rsi">RSI 14</button>
        <button type="button" data-ex="macd">MACD 12/26/9</button>
      </div>
      <div class="ch-odds" role="button" tabindex="0" data-ex="odds"><span class="ch-odd" data-o="5"><em>Polymarket 5m</em><span class="ch-ou">—</span><span class="ch-od">—</span></span><span class="ch-odd" data-o="15"><em>Polymarket 15m</em><span class="ch-ou">—</span><span class="ch-od">—</span></span></div>
      <div class="ch-win" role="button" tabindex="0" data-ex="win"><span class="ch-win-l">BTC 5M CLOSES IN</span><b class="ch-win-t">—</b><span class="ch-win-bar"><i></i></span></div>
      <div class="ch-plot"><canvas role="img" aria-label="BTC candle chart, Binance prices"></canvas><button type="button" class="ch-live" hidden>Live ›</button></div>
      <div class="ch-flow" role="button" tabindex="0" data-ex="flow">
        <div class="ch-flow-top"><span class="ch-fb">Buy <b>—</b> · <em>—</em></span><span class="ch-ft">last 60 s</span><span class="ch-fs"><em>—</em> · <b>—</b> Sell</span></div>
        <div class="ch-flow-bar"><i></i><u></u></div>
        <div class="ch-flow-read">—</div>
      </div>
      <div class="ch-pop" role="status" hidden><b></b><p></p></div>`;
    container.appendChild(el);
    const $ = s => el.querySelector(s);
    const plot = $('.ch-plot'), cv = $('canvas'), g = cv.getContext('2d');
    const pop = $('.ch-pop'), popB = pop.querySelector('b'), popP = pop.querySelector('p');
    const nLbl = $('.ch-n'), liveBtn = $('.ch-live'), clearBtn = $('.ch-clear'), penBtn = $('.ch-penbtn');
    const winT = $('.ch-win-t'), winFill = $('.ch-win-bar i');
    const fBuyP = $('.ch-fb b'), fBuyU = $('.ch-fb em'), fSellP = $('.ch-fs b'), fSellU = $('.ch-fs em');
    const fTot = $('.ch-ft'), fFill = $('.ch-flow-bar i'), fMark = $('.ch-flow-bar u'), fRead = $('.ch-flow-read');

    // ---------------------------------------------------------------- state: data
    const data = {};      // tf -> { c: [], loading, older: 'idle'|'busy'|'done', retryAt }
    let raw = [];         // 1 s klines for 30s candles
    let status = 'loading', lastOk = 0, busy = false, destroyed = false, loadTok = 0;
    const ac = new AbortController();
    const api = { flow: { buyUsd: null, sellUsd: null, t: 0 } };

    function persist() { lsSet(KEY, { tf: st.tf, tog: st.tog, bars: st.bars, tools: st.tools }); }
    function savePen() { lsSet(PEN_KEY, strokes); }

    async function loadFull(tf) {
      const tok = ++loadTok;
      const d = data[tf] || (data[tf] = { c: [], older: 'idle' });
      d.loading = true;
      try {
        if (isRaw(tf)) {
          const start0 = Math.floor(nowMs() / 30e3) * 30e3 - (RAW_REQ * 1000 - 30) * 1000;
          const parts = await Promise.all(Array.from({ length: RAW_REQ }, (_, j) => klines('1s', `&startTime=${start0 + j * 1e6}&limit=1000`, ac.signal)));
          if (tok !== loadTok || destroyed) return;
          raw = joinSorted(parts);
          d.c = agg(raw, TF[tf].iv);
        } else {
          const ks = await klines(TF[tf].api, `&limit=${HIST}`, ac.signal);
          if (tok !== loadTok || destroyed) return;
          d.c = ks;
        }
        d.older = 'idle'; status = 'ok'; lastOk = Date.now(); cacheKey = '';
      } catch (e) {
        if (tok === loadTok) { status = 'error'; d.retryAt = Date.now() + 5000; }
      } finally {
        d.loading = false;
        if (!destroyed) redraw();
      }
    }

    async function refresh() {
      if (destroyed || busy || document.hidden) return;
      const tf = st.tf, d = data[tf];
      if (!d || (!d.c.length && !d.loading)) { if (!d || !d.retryAt || Date.now() >= d.retryAt) loadFull(tf); }
      busy = true;
      try {
        const jobs = [klines('1s', '&limit=65', ac.signal)];
        const wantTf = d && d.c.length && !d.loading && !isRaw(tf);
        if (wantTf) jobs.push(klines(TF[tf].api, '&limit=3', ac.signal));
        const res = await Promise.allSettled(jobs);
        if (destroyed) return;
        const k1 = res[0].status === 'fulfilled' ? res[0].value : null;
        if (k1 && k1.length) {
          const end = k1[k1.length - 1].t;
          let b = 0, s = 0;
          for (const k of k1) if (k.t > end - 60e3) { b += k.tbq; s += k.qv - k.tbq; }
          api.flow = { buyUsd: b, sellUsd: Math.max(0, s), t: nowMs() };
          lastOk = Date.now(); status = 'ok';
          if (isRaw(tf) && st.tf === tf && d && d.c.length && !d.loading) {
            if (!raw.length || k1[0].t > raw[raw.length - 1].t + 1000) loadFull(tf);
            else {
              mergeInto(raw, k1, RAW_CAP);
              while (raw.length && raw[0].t % 30e3 !== 0) raw.shift();
              d.c = agg(raw, TF[tf].iv);
            }
          }
        }
        if (wantTf && st.tf === tf) {
          const kt = res[1].status === 'fulfilled' ? res[1].value : null;
          if (kt && kt.length) {
            const c = d.c;
            if (kt[0].t > c[c.length - 1].t + TF[tf].iv) loadFull(tf);
            else mergeInto(c, kt, MAX_BARS);
            lastOk = Date.now(); status = 'ok';
          }
        }
      } finally {
        busy = false;
        if (!destroyed) redraw();
      }
    }

    function loadOlder() {
      const tf = st.tf, d = data[tf];
      if (!d || d.loading || d.older !== 'idle' || !d.c.length) return;
      if (isRaw(tf) ? raw.length >= RAW_CAP : d.c.length >= MAX_BARS) { d.older = 'done'; return; }
      d.older = 'busy';
      (async () => {
        try {
          if (isRaw(tf)) {
            const first = raw[0].t, start0 = first - RAW_REQ * 1e6;
            const parts = await Promise.all(Array.from({ length: RAW_REQ }, (_, j) => klines('1s', `&startTime=${start0 + j * 1e6}&endTime=${Math.min(start0 + (j + 1) * 1e6, first) - 1}&limit=1000`, ac.signal)));
            if (destroyed || !raw.length || raw[0].t !== first) { d.older = 'idle'; return; }
            const older = joinSorted(parts).filter(k => k.t < first);
            if (!older.length) { d.older = 'done'; return; }
            raw = older.concat(raw);
            while (raw.length && raw[0].t % 30e3 !== 0) raw.shift();
            d.c = agg(raw, TF[tf].iv);
          } else {
            const first = d.c[0].t;
            const ks = (await klines(TF[tf].api, `&endTime=${first - 1}&limit=${HIST}`, ac.signal)).filter(k => k.t < first);
            if (destroyed || !d.c.length || d.c[0].t !== first) { d.older = 'idle'; return; }
            if (!ks.length) { d.older = 'done'; return; }
            d.c = ks.concat(d.c);
          }
          d.older = 'idle'; cacheKey = '';
        } catch (e) {
          setTimeout(() => { if (d.older === 'busy') d.older = 'idle'; }, 5000);
          return;
        }
        redraw();
      })();
    }

    // ---------------------------------------------------------------- live candle
    function withLive(base, now, iv) {
      const cs = base.slice();
      const last = cs[cs.length - 1];
      const lv = call(opts.live);
      if (!fin(lv) || !last || Math.abs(lv / last.c - 1) > 0.05) return cs;
      const cur = Math.floor(now / iv) * iv;
      if (cur === last.t) cs[cs.length - 1] = Object.assign({}, last, { c: lv, h: Math.max(last.h, lv), l: Math.min(last.l, lv) });
      else if (cur === last.t + iv) cs.push({ t: cur, o: last.c, h: Math.max(last.c, lv), l: Math.min(last.c, lv), c: lv, v: 0, qv: 0, tbq: 0, synth: true });
      return cs;
    }

    // Swing levels, order blocks and patterns use closed candles only, so they are cached until a candle closes.
    let cacheKey = '', cache = null;
    function analytics(cs, closedN) {
      const lc = cs[closedN - 1];
      const key = st.tf + '|' + cs[0].t + '|' + closedN + '|' + (lc ? lc.t + ':' + lc.c + ':' + lc.h + ':' + lc.l : '');
      if (key === cacheKey && cache) return cache;
      const closed = cs.slice(0, closedN);
      const I = root.IND;
      const out = { ob: { bull: [], bear: [] }, highs: [], lows: [], pats: [], swings: [], map: null, gaps: { bull: [], bear: [] } };
      if (I && closed.length > 20) {
        try {
          const a = I.atr(closed);
          out.ob = I.orderBlocks(closed, a, Math.min(150, closed.length - 1));
          const pv = I.pivots(closed.slice(-200), 3);
          out.highs = pv.highs.map(x => x.p); out.lows = pv.lows.map(x => x.p);
          const off = Math.max(0, closed.length - 200);
          out.swings = pv.highs.map(x => ({ t: closed[off + x.i].t, p: x.p, hi: true })).concat(pv.lows.map(x => ({ t: closed[off + x.i].t, p: x.p, hi: false })));
          out.pats = patterns(closed, a);
          out.map = signalMap(closed, a);
          out.gaps = I.fvgs(closed, a, 120, 0.12);
        } catch (e) { /* leave empty */ }
      }
      cacheKey = key; cache = out;
      return out;
    }

    // ---------------------------------------------------------------- drawing
    const size = { w: 0, h: 0 };
    const hits = [];
    let map = null; // last draw's coordinate mapping, for pen and taps
    let lastAria = 0, lastTagW = '', nTxt = '';
    function addHit(x, y, w, h, z, title, text) { hits.push({ x, y, w, h, z, title, text }); }

    function msg(W, H, s) {
      g.font = `500 13px ${FONT}`; g.fillStyle = COL.dim; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(s, W / 2, H / 2); g.textAlign = 'left';
    }

    function draw() {
      if (destroyed) return;
      const now = nowMs();
      updWin(now);
      updFlow(now);
      const W = size.w, H = size.h;
      if (!W || !H) return;
      const dpr = Math.min(root.devicePixelRatio || 1, 2);
      const bw0 = Math.round(W * dpr), bh0 = Math.round(H * dpr);
      if (cv.width !== bw0 || cv.height !== bh0) { cv.width = bw0; cv.height = bh0; }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      g.textBaseline = 'alphabetic'; g.textAlign = 'left';
      hits.length = 0; map = null;

      const tf = st.tf, iv = TF[tf].iv, d = data[tf];
      if (!d || d.c.length < 2) {
        msg(W, H, status === 'error' ? 'Can’t reach Binance right now. Retrying…' : 'Loading Binance candles…');
        setN('— bars');
        return;
      }
      const cs = withLive(d.c, now, iv);
      const N = cs.length;
      let closedN = N;
      while (closedN > 0 && cs[closedN - 1].t + iv > now) closedN--;
      const A = analytics(cs, closedN);
      const lastC = cs[N - 1];

      // ---- layout
      const narrow = W < 520;
      const tagW = narrow ? 86 : 98;
      const axisH = 18;
      const ind = st.tog.ind;
      const subH = ind ? Math.round(clamp(H * 0.15, 44, 84)) : 0;
      const gapP = ind ? 6 : 0;
      const pTop = 0, pBot = H - axisH - (ind ? 2 * (subH + gapP) : 0);
      const plotL = 0, plotR = W - tagW, plotW = plotR - plotL;
      const lbPos = (tagW + 8) + '|' + (pBot - 34);
      if (lbPos !== lastTagW) { liveBtn.style.right = (tagW + 8) + 'px'; liveBtn.style.top = (pBot - 34) + 'px'; liveBtn.style.bottom = 'auto'; lastTagW = lbPos; }

      // ---- visible range
      const fitN = clamp(Math.round(plotW / 9.5), 20, 140);
      const bars = st.bars || fitN;
      setN(`${bars} bars`);
      const maxOff = Math.max(0, N - Math.min(bars, N) + Math.min(bars * 0.5, 20));
      st.offset = clamp(st.offset, 0, maxOff);
      const isLive = st.offset < 0.01;
      if (liveBtn.hidden !== isLive) liveBtn.hidden = isLive;
      const win = call(opts.window);
      const winOk = win && fin(win.start) && fin(win.end) && win.end > win.start;
      const short = isRaw(tf) || tf === '1m';
      { const sh = call(opts.shift); SHIFT = fin(sh) ? sh : 0; }
      const fcRaw = call(opts.forecast);
      const fc = fcRaw && ['lo80', 'lo50', 'mid', 'hi50', 'hi80'].every(k => fin(fcRaw[k])) && fcRaw.lo80 <= fcRaw.hi80 ? fcRaw : null;
      let fut = 0.6;
      if (isLive && short && winOk) fut = clamp((win.end - (lastC.t + iv)) / iv, 0, 12) + 1.1;
      else if (isLive && fc) fut = 0.6 + 18 / (plotW / bars);
      const bw = (plotW - 2) / (bars + fut);
      const rIdx = N - 1 - st.offset;
      const xBase = plotR - 2 - fut * bw;
      const xC = i => xBase - (rIdx - i + 0.5) * bw;
      const xLast = xC(N - 1);
      const xT = t => xLast + ((t - lastC.t) / iv - 0.5) * bw;
      const iMin = Math.max(0, Math.floor(rIdx - bars - 1)), iMax = Math.min(N - 1, Math.ceil(rIdx + 1));
      const body = Math.max(1, Math.min(bw * 0.64, 22));
      // Cone: from the right edge of the live candle to the window end. In the last stretch of a window the end
      // falls inside the live candle, so the cone keeps a small minimum width instead of vanishing.
      let coneX0 = 0, coneX1 = 0;
      if (isLive && short && fc) {
        coneX0 = xLast + body / 2 + 1;
        const xe = xT(fin(fc.tEnd) ? fc.tEnd : (winOk ? win.end : lastC.t + iv));
        coneX1 = Math.min(Math.max(xe, coneX0 + Math.max(16, bw)), plotR - 3);
      }
      if (iMin < 12 && !isLive) loadOlder();

      // ---- inputs from the page
      const targets = st.tog.targets ? (call(opts.targets) || []).filter(x => x && fin(x.p)) : [];
      const chips = (call(opts.chips) || []).filter(x => x && x.text);
      const calls = (call(opts.calls) || []).filter(x => x && fin(x.t));
      const livePx = lastC.c;
      let res = null, sup = null;
      if (st.tog.lvl) {
        for (const p of A.highs) if (p > livePx && (res == null || p < res)) res = p;
        for (const p of A.lows) if (p < livePx && (sup == null || p > sup)) sup = p;
      }
      const zones = [];
      if (st.tog.ob) {
        for (const z of A.ob.bull || []) zones.push({ lo: z.lo, hi: z.hi, t: z.t, side: 1 });
        for (const z of A.ob.bear || []) zones.push({ lo: z.lo, hi: z.hi, t: z.t, side: -1 });
      }
      const SM = st.tog.map && A.map ? A.map : null;
      const IN = ind ? indicators(cs, Math.max(0, iMin - WARM)) : null;
      const iv0 = IN ? IN.from : 0;

      // ---- chips layout (decides top headroom)
      g.font = `500 ${narrow ? 10.5 : 11}px ${FONT}`;
      const chipH = narrow ? 19 : 20, chipBoxes = [];
      {
        let cx = plotL + 6, cy = pTop + 5;
        for (const c of chips) {
          const txt = fitText(g, String(c.text), plotW - 34);
          const w = g.measureText(txt).width + 20;
          if (cx + w > plotR - 6 && cx > plotL + 6) { cx = plotL + 6; cy += chipH + 4; }
          chipBoxes.push({ x: cx, y: cy, w, txt, c });
          cx += w + 5;
        }
      }
      let head = chipBoxes.length ? chipBoxes[chipBoxes.length - 1].y + chipH + 6 : 10;
      // Signal map badge (top right): VOL multiple + READY/CHOP, with an "untested" caption under it
      let badge = null;
      if (SM && SM.state) {
        const t1 = 'VOL ' + (fin(SM.vol) ? SM.vol.toFixed(1) : '—') + '\u00d7', t2 = SM.state;
        g.font = `600 ${narrow ? 10 : 10.5}px ${FONT}`;
        const w1 = g.measureText(t1).width + 14, w2 = g.measureText(t2).width + 14, bwid = w1 + 4 + w2;
        let by = pTop + 5;
        const lastRow = chipBoxes.filter(b => b.y === (chipBoxes.length ? chipBoxes[chipBoxes.length - 1].y : -1));
        const rowEnd = lastRow.length ? Math.max(...lastRow.map(b => b.x + b.w)) : plotL;
        if (lastRow.length && rowEnd + 8 > plotR - 6 - bwid) by = lastRow[0].y + chipH + 4;
        else if (lastRow.length) by = lastRow[0].y;
        badge = { x: plotR - 6 - bwid, y: by, w1, w2, t1, t2, w: bwid };
        head = Math.max(head, by + chipH + 15);
      }

      // ---- price scale
      let hi = -Infinity, lo = Infinity, vMax = 0;
      for (let i = iMin; i <= iMax; i++) { const c = cs[i]; if (c.h > hi) hi = c.h; if (c.l < lo) lo = c.l; if (c.v > vMax) vMax = c.v; }
      if (IN) for (let i = iMin; i <= iMax; i++) { const u = IN.bbU[i - iv0], l = IN.bbL[i - iv0]; if (fin(u) && u > hi) hi = u; if (fin(l) && l < lo) lo = l; }
      if (!fin(hi) || !fin(lo)) { hi = livePx; lo = livePx; }
      const minSpan = livePx * 0.0003;
      if (hi - lo < minSpan) { const m = (hi + lo) / 2; hi = m + minSpan / 2; lo = m - minSpan / 2; }
      const span0 = hi - lo;
      const extend = (p, k) => { if (fin(p) && p < hi + span0 * k && p > lo - span0 * k) { if (p > hi) hi = p; if (p < lo) lo = p; } };
      for (const t of targets) extend(t.p, 1.0);
      if (isLive && fc) { extend(fc.hi80, 1.5); extend(fc.lo80, 1.5); }
      extend(res, 0.5); extend(sup, 0.5);
      const padP = (hi - lo) * 0.06; hi += padP; lo -= padP;
      const volH = Math.round((pBot - pTop) * 0.16);
      const yTop = pTop + head, yBot = pBot - Math.round(volH * 0.55) - 6;
      const yP = p => yTop + (hi - p) / (hi - lo) * (yBot - yTop);
      map = { xLast, tLast: lastC.t, bw, iv, yTop, yBot, hi, lo, pTop, pBot, plotL, plotR };

      // ---- grid + price labels (left, inside the plot)
      g.save();
      g.beginPath(); g.rect(plotL, pTop, plotW, pBot - pTop); g.clip();
      const step = niceStep((hi - lo) / (narrow ? 3 : 5));
      g.font = `500 9.5px ${FONT}`; g.fillStyle = 'rgba(169,175,189,.55)'; g.lineWidth = 1;
      for (let v = Math.ceil((lo - SHIFT) / step) * step; v <= hi - SHIFT; v += step) {
        const p = v + SHIFT, yy = Math.round(yP(p)) + 0.5;
        if (yy < pTop + 2 || yy > pBot - 2) continue;
        g.strokeStyle = 'rgba(255,255,255,.045)'; g.beginPath(); g.moveTo(plotL, yy); g.lineTo(plotR, yy); g.stroke();
        if (yy > head + 8) g.fillText(step >= 1 ? nf0.format(v) : fmtP(p), plotL + 5, yy - 3);
      }

      // ---- time axis step (also used for faint vertical lines)
      const tz = new Date(lastC.t).getTimezoneOffset() * 60000;
      const STEPS = [15e3, 30e3, 60e3, 120e3, 300e3, 600e3, 900e3, 1800e3, 3600e3, 7200e3, 10800e3, 21600e3, 43200e3, 86400e3, 172800e3, 604800e3];
      const minGap = narrow ? 62 : 76;
      let tStep = STEPS[STEPS.length - 1];
      for (const s of STEPS) if (s >= iv && (s / iv) * bw >= minGap) { tStep = s; break; }
      const tLabels = [];
      for (let i = iMin; i <= iMax; i++) {
        if ((cs[i].t - tz) % tStep !== 0) continue;
        const X = xC(i);
        if (X < plotL + 4 || X > plotR - 4) continue;
        tLabels.push({ X, t: cs[i].t });
        g.strokeStyle = 'rgba(255,255,255,.03)'; g.beginPath(); g.moveTo(Math.round(X) + 0.5, pTop); g.lineTo(Math.round(X) + 0.5, pBot); g.stroke();
      }

      // ---- current 5-minute window (30s and 1m)
      if (short && winOk) {
        const x1 = Math.max(plotL, xT(win.start)), x2 = Math.min(plotR, xT(win.end));
        if (x2 > x1) {
          g.fillStyle = 'rgba(165,180,252,.045)'; g.fillRect(x1, pTop, x2 - x1, pBot - pTop);
          if (xT(win.end) <= plotR) {
            const xe = Math.round(coneX1 > coneX0 ? coneX1 : xT(win.end)) + 0.5;
            g.strokeStyle = 'rgba(165,180,252,.35)'; g.setLineDash([2, 3]);
            g.beginPath(); g.moveTo(xe, pTop + head); g.lineTo(xe, pBot); g.stroke(); g.setLineDash([]);
          }
        }
      }

      // ---- Bollinger fill
      if (IN) {
        g.beginPath(); let started = false; const up = [];
        for (let i = iMin; i <= iMax; i++) {
          const u = IN.bbU[i - iv0], l = IN.bbL[i - iv0];
          if (!fin(u) || !fin(l)) continue;
          up.push([xC(i), yP(l)]);
          if (!started) { g.moveTo(xC(i), yP(u)); started = true; } else g.lineTo(xC(i), yP(u));
        }
        if (started) {
          for (let k = up.length - 1; k >= 0; k--) g.lineTo(up[k][0], up[k][1]);
          g.closePath(); g.fillStyle = 'rgba(203,213,225,.045)'; g.fill();
        }
      }

      // ---- order blocks
      const nearBull = zones.filter(z => z.side > 0 && z.lo < livePx).sort((a, b) => b.hi - a.hi)[0] || null;
      const nearBear = zones.filter(z => z.side < 0 && z.hi > livePx).sort((a, b) => a.lo - b.lo)[0] || null;
      const zoneLabels = [];
      for (const z of zones) {
        const x0 = Math.max(plotL, xT(z.t));
        if (x0 >= plotR - 4) continue;
        const y1 = yP(z.hi), y2 = yP(z.lo);
        if (y2 < pTop || y1 > pBot) continue;
        const bull = z.side > 0;
        g.fillStyle = bull ? 'rgba(129,140,248,.11)' : 'rgba(192,132,252,.10)';
        g.fillRect(x0, y1, plotR - x0, Math.max(1, y2 - y1));
        g.strokeStyle = bull ? 'rgba(129,140,248,.5)' : 'rgba(192,132,252,.45)';
        g.beginPath(); g.moveTo(x0, Math.round(y1) + 0.5); g.lineTo(plotR, Math.round(y1) + 0.5);
        g.moveTo(x0, Math.round(y2) + 0.5); g.lineTo(plotR, Math.round(y2) + 0.5); g.stroke();
        const T = TXT[bull ? 'obBull' : 'obBear'];
        const title = `${T[0]} ${fmtP(z.lo)}–${fmtP(z.hi)}`;
        const text = `${T[1]} Formed by the candle at ${tf === '1h' ? md(z.t) + ' ' : ''}${hm(z.t)}.`;
        addHit(x0, y1, plotR - x0, Math.max(6, y2 - y1), 1, title, text);
        zoneLabels.push({ x0, y1, y2, bull, title, text, short: narrow ? (bull ? 'Bullish OB' : 'Bearish OB') : T[0] });
      }

      // ---- signal map: supply / demand boxes and price gaps (our rules, untested)
      if (SM) {
        const box = (z, kind) => {
          const x0 = Math.max(plotL, xT(z.t));
          if (x0 >= plotR - 4) return;
          const y1 = Math.max(yP(z.hi), pTop + head - 4), y2 = Math.min(yP(z.lo), pBot);
          if (y2 <= y1) return; // outside the visible price range (kept off the chip row)
          const longSide = kind === 'dem' || kind === 'gapUp' || kind === 'rejUp';
          const rgb = longSide ? MAPC.long : MAPC.short, gap = kind === 'gapUp' || kind === 'gapDn', rej = kind === 'rejUp' || kind === 'rejDn';
          g.fillStyle = `rgba(${rgb},${gap ? .06 : .1})`;
          g.fillRect(x0, y1, plotR - x0, Math.max(1, y2 - y1));
          g.strokeStyle = `rgba(${rgb},${gap ? .35 : .5})`; g.lineWidth = 1;
          if (gap) g.setLineDash([3, 3]); else if (rej) g.setLineDash([1, 2]);
          g.beginPath(); g.moveTo(x0, Math.round(y1) + 0.5); g.lineTo(plotR, Math.round(y1) + 0.5);
          g.moveTo(x0, Math.round(y2) + 0.5); g.lineTo(plotR, Math.round(y2) + 0.5); g.stroke(); g.setLineDash([]);
          const T = TXT[gap ? 'mapGap' : rej ? 'mapRej' : kind === 'dem' ? 'mapDem' : 'mapSup'];
          const nm = gap ? (longSide ? 'Gap up' : 'Gap down') : rej ? 'REJ' : (kind === 'dem' ? 'Demand' : 'Supply');
          const title = `${gap ? nm : T[0]} ${fmtP(z.lo)}\u2013${fmtP(z.hi)}`;
          const text = `${T[1]} ${gap ? 'Middle candle' : rej ? 'Candle' : 'Swing candle'} at ${tf === '1h' ? md(z.t) + ' ' : ''}${isRaw(tf) ? hms(z.t) : hm(z.t)}${rej && fin(z.vol) ? `, volume ${z.vol.toFixed(1)}\u00d7 average` : ''}.`;
          addHit(x0, y1, plotR - x0, Math.max(6, y2 - y1), 1, title, text);
          zoneLabels.push({ x0, y1, y2, bull: longSide, title, text, short: nm, col: `rgb(${rgb})` });
        };
        const nZ = narrow ? 2 : 4, nG = narrow ? 1 : 2, nR = narrow ? 1 : 2; // his panel: 4 zones per type; fewer on a phone
        for (const z of SM.sup.slice(0, nZ)) box(z, 'sup');
        for (const z of SM.dem.slice(0, nZ)) box(z, 'dem');
        for (const z of (A.gaps.bull || []).filter(z => z.lo < livePx).sort((a, b) => b.hi - a.hi).slice(0, nG)) box(z, 'gapUp');
        for (const z of (A.gaps.bear || []).filter(z => z.hi > livePx).sort((a, b) => a.lo - b.lo).slice(0, nG)) box(z, 'gapDn');
        for (const z of SM.rejUp.slice(0, nR)) box(z, 'rejUp');
        for (const z of SM.rejDn.slice(0, nR)) box(z, 'rejDn');
      }

      // ---- volume
      if (st.tog.vol !== false && vMax > 0) {
        const vb = Math.max(1, bw * 0.62);
        for (let i = iMin; i <= iMax; i++) {
          const c = cs[i]; if (!(c.v > 0)) continue;
          const h = Math.max(1, (c.v / vMax) * volH), X = xC(i);
          g.fillStyle = i === N - 1 ? 'rgba(200,205,220,.26)' : 'rgba(200,205,220,.15)';
          g.fillRect(X - vb / 2, pBot - h, vb, h);
        }
      }

      // ---- swing dots (with Levels): grey, never call colours
      if (st.tog.pat && A.swings && A.swings.length) {
        g.fillStyle = 'rgba(220,224,236,.55)';
        for (const sw of A.swings) {
          const i = idxOf(cs, sw.t); if (i < iMin || i > iMax) continue;
          const X = xC(i), Y = sw.hi ? yP(sw.p) - 5 : yP(sw.p) + 5;
          if (Y < pTop || Y > pBot) continue;
          g.beginPath(); g.arc(X, Y, 2, 0, Math.PI * 2); g.fill();
          addHit(X - 5, Y - 5, 10, 10, 1, TXT.swing[0], `${TXT.swing[1]} ${sw.hi ? 'Swing high' : 'Swing low'} at ${fmtP(sw.p)}.`);
        }
      }

      // ---- candles
      for (let i = iMin; i <= iMax; i++) {
        const c = cs[i], X = xC(i);
        if (X < plotL - bw || X > plotR + bw) continue;
        const col = c.c >= c.o ? COL.up : COL.down;
        const open = c.t + iv > now;
        g.globalAlpha = open ? 0.85 : 1;
        g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
        const xr = Math.round(X) + 0.5;
        g.beginPath(); g.moveTo(xr, yP(c.h)); g.lineTo(xr, yP(c.l)); g.stroke();
        const top = yP(Math.max(c.o, c.c)), bh = Math.max(1, Math.abs(yP(c.o) - yP(c.c)));
        g.fillRect(Math.round(X - body / 2), top, Math.max(1, Math.round(body)), bh);
      }
      g.globalAlpha = 1;

      // ---- indicator lines
      const series = (arr, col, w, dash) => {
        g.beginPath(); let on = false;
        for (let i = iMin; i <= iMax; i++) {
          const v = arr[i - iv0];
          if (!fin(v)) { on = false; continue; }
          const X = xC(i), Y = yP(v);
          if (on) g.lineTo(X, Y); else { g.moveTo(X, Y); on = true; }
        }
        g.strokeStyle = col; g.lineWidth = w; g.setLineDash(dash || []); g.stroke(); g.setLineDash([]);
      };
      if (IN) {
        series(IN.bbU, 'rgba(203,213,225,.32)', 1);
        series(IN.bbL, 'rgba(203,213,225,.32)', 1);
        series(IN.vwap, 'rgba(244,245,248,.7)', 1.2, [4, 3]);
        series(IN.e21, COL.violet, 1.4);
        series(IN.e9, COL.accent, 1.4);
      }

      // ---- horizontal lines: live, targets, levels
      const hline = (p, col, w, dash) => {
        const yy = yP(p); if (yy < pTop || yy > pBot) return;
        g.strokeStyle = col; g.lineWidth = w; g.setLineDash(dash);
        g.beginPath(); g.moveTo(plotL, Math.round(yy) + 0.5); g.lineTo(plotR, Math.round(yy) + 0.5); g.stroke(); g.setLineDash([]);
      };
      if (isLive) hline(livePx, TAG.live.ln, 1, [1, 3]);
      if (res != null) hline(res, TAG.level.ln, 1, [2, 4]);
      if (sup != null) hline(sup, TAG.level.ln, 1, [2, 4]);
      for (const t of targets) {
        const k = t.kind === 'ptb5' ? 'ptb5' : 'target';
        hline(t.p, TAG[k].ln, k === 'ptb5' ? 1.3 : 1.2, k === 'ptb5' ? [] : [6, 4]);
      }

      // ---- forecast: cone on 30s/1m, a small range bar on larger timeframes
      if (isLive && fc) {
        const T = TXT.cone;
        const text = `${T[1]} Darker band ${fmtP(fc.lo50)}–${fmtP(fc.hi50)}, lighter ${fmtP(fc.lo80)}–${fmtP(fc.hi80)}.`;
        if (short) {
          const x0 = coneX0, x1 = coneX1;
          if (x1 > x0 + 4) {
            const p0 = livePx, K = 24;
            const band = (hiK, loK, fill) => {
              g.beginPath();
              for (let k = 0; k <= K; k++) { const f = k / K, s = Math.sqrt(f), cen = p0 + (fc.mid - p0) * f; const X = x0 + f * (x1 - x0), Y = yP(cen + (fc[hiK] - fc.mid) * s); if (k) g.lineTo(X, Y); else g.moveTo(X, Y); }
              for (let k = K; k >= 0; k--) { const f = k / K, s = Math.sqrt(f), cen = p0 + (fc.mid - p0) * f; g.lineTo(x0 + f * (x1 - x0), yP(cen - (fc.mid - fc[loK]) * s)); }
              g.closePath(); g.fillStyle = fill; g.fill();
            };
            const grd = g.createLinearGradient(x0, 0, x1, 0);
            grd.addColorStop(0, 'rgba(129,140,248,.05)'); grd.addColorStop(1, 'rgba(129,140,248,.2)');
            band('hi80', 'lo80', grd);
            const grd2 = g.createLinearGradient(x0, 0, x1, 0);
            grd2.addColorStop(0, 'rgba(129,140,248,.12)'); grd2.addColorStop(1, 'rgba(129,140,248,.38)');
            band('hi50', 'lo50', grd2);
            g.strokeStyle = 'rgba(199,210,254,.85)'; g.lineWidth = 1.2; g.setLineDash([3, 3]);
            g.beginPath(); g.moveTo(x0, yP(p0)); g.lineTo(x1, yP(fc.mid)); g.stroke(); g.setLineDash([]);
            g.strokeStyle = 'rgba(165,180,252,.55)'; g.lineWidth = 1;
            g.beginPath(); g.moveTo(Math.round(x1) + 0.5, yP(fc.hi80)); g.lineTo(Math.round(x1) + 0.5, yP(fc.lo80)); g.stroke();
            g.font = `600 9.5px ${FONT}`;
            const lw = g.measureText('finish range').width;
            const lx = clamp(x1 - lw - 2, plotL + 4, plotR - lw - 4), ly = clamp(yP(fc.hi80) - 6, pTop + head + 8, pBot - 4);
            const yA = yP(fc.hi80), yB = yP(fc.lo80);
            addHit(x0, Math.min(yA, ly - 10), x1 - x0, Math.max(yB, ly) - Math.min(yA, ly - 10), 2, T[0], text);
          }
        } else {
          const bx = plotR - 11, bwid = 6;
          const yA = yP(fc.hi80), yB = yP(fc.lo80), y5a = yP(fc.hi50), y5b = yP(fc.lo50), ym = yP(fc.mid);
          rr(g, bx, yA, bwid, Math.max(2, yB - yA), 3); g.fillStyle = 'rgba(129,140,248,.22)'; g.fill();
          rr(g, bx, y5a, bwid, Math.max(2, y5b - y5a), 3); g.fillStyle = 'rgba(129,140,248,.55)'; g.fill();
          g.fillStyle = 'rgba(224,231,255,.95)'; g.fillRect(bx - 2, Math.round(ym) - 0.5, bwid + 4, 1.5);
          addHit(bx - 8, yA - 4, bwid + 16, Math.max(8, yB - yA) + 8, 3, T[0], text);
        }
      }

      // ---- order block labels (after candles so they stay readable)
      const placed = [];
      const overlaps = r => placed.some(q => r.x < q.x + q.w && r.x + r.w > q.x && r.y < q.y + q.h && r.y + r.h > q.y);
      g.font = `600 9.5px ${FONT}`;
      for (const z of zoneLabels) {
        const txt = fitText(g, z.short, plotR - z.x0 - 12);
        const w = g.measureText(txt).width + 10, h = 15;
        let ly = z.y2 - z.y1 >= 17 ? z.y1 + 2 : (z.bull ? z.y2 + 2 : z.y1 - h - 2);
        const r = { x: Math.max(plotL + 4, z.x0 + 3), y: clamp(ly, pTop + head, pBot - h), w, h };
        if (overlaps(r)) continue;
        placed.push(r);
        rr(g, r.x, r.y, r.w, r.h, 4); g.fillStyle = 'rgba(14,15,24,.82)'; g.fill();
        g.fillStyle = z.col || (z.bull ? '#c7d2fe' : '#e9d5ff'); g.fillText(txt, r.x + 5, r.y + 10.5);
        addHit(r.x, r.y, r.w, r.h, 3, z.title, z.text);
      }

      // ---- patterns
      if (st.tog.pat && A.pats.length) {
        const vis = A.pats.filter(p => { const i = idxOf(cs, p.t); return i >= iMin && i <= iMax && xC(i) > plotL + 4 && xC(i) < plotR - 4; });
        const maxTags = narrow ? 3 : 5;
        g.font = `600 9.5px ${FONT}`;
        for (const p of vis.slice(-maxTags).reverse()) {
          const i = idxOf(cs, p.t), c = cs[i], X = xC(i);
          const txt = p.label || PAT_LABEL[p.k], w = g.measureText(txt).width + 10, h = 15;
          const below = !!PAT_BELOW[p.k];
          let y0 = below ? yP(c.l) + 7 : yP(c.h) - 7 - h, r = null;
          for (let tr = 0; tr < 3; tr++) {
            const cand = { x: clamp(X - w / 2, plotL + 2, plotR - w - 2), y: y0 + (below ? 1 : -1) * tr * (h + 3), w, h };
            if (cand.y < pTop + head || cand.y + h > pBot) break;
            if (!overlaps(cand)) { r = cand; break; }
          }
          if (!r) continue;
          placed.push(r);
          g.strokeStyle = 'rgba(255,255,255,.25)'; g.lineWidth = 1;
          g.beginPath(); g.moveTo(Math.round(X) + 0.5, below ? r.y : r.y + h); g.lineTo(Math.round(X) + 0.5, below ? yP(c.l) + 2 : yP(c.h) - 2); g.stroke();
          rr(g, r.x, r.y, r.w, r.h, 4); g.fillStyle = 'rgba(14,15,24,.86)'; g.fill();
          g.strokeStyle = 'rgba(255,255,255,.2)'; g.stroke();
          g.fillStyle = '#dfe2ea'; g.fillText(txt, r.x + 5, r.y + 10.5);
          addHit(r.x, r.y, r.w, r.h, 3, TXT[p.k][0], `${TXT[p.k][1]} Candle at ${tf === '1h' ? md(c.t) + ' ' : ''}${isRaw(tf) ? hms(c.t) : hm(c.t)}.`);
        }
      }

      // ---- our calls
      for (const k of calls) {
        let i = idxOf(cs, k.t);
        if (i < 0) continue;
        if (i < iMin || i > iMax) continue;
        const c = cs[i], X = xC(i), up = k.dir > 0;
        const col = up ? COL.callUp : COL.callDown;
        const txt = String(k.label || (up ? 'UP' : 'DOWN'));
        g.font = `700 10px ${FONT}`;
        const w = g.measureText(txt).width + 12, h = 16;
        const tip = up ? yP(c.l) + 4 : yP(c.h) - 4;
        let ry = up ? tip + 7 : tip - 7 - h;
        let r = { x: clamp(X - w / 2, plotL + 2, plotR - w - 2), y: clamp(ry, pTop + head, pBot - h), w, h };
        for (let tr = 0; tr < 3 && overlaps(r); tr++) r = Object.assign({}, r, { y: clamp(r.y + (up ? h + 3 : -(h + 3)), pTop + head, pBot - h) });
        placed.push(r);
        g.fillStyle = col;
        g.beginPath();
        if (up) { g.moveTo(X, tip); g.lineTo(X - 4, tip + 6); g.lineTo(X + 4, tip + 6); }
        else { g.moveTo(X, tip); g.lineTo(X - 4, tip - 6); g.lineTo(X + 4, tip - 6); }
        g.closePath(); g.fill();
        rr(g, r.x, r.y, r.w, r.h, 5); g.fillStyle = up ? 'rgba(6,40,30,.92)' : 'rgba(48,10,20,.92)'; g.fill();
        g.strokeStyle = col; g.lineWidth = 1; g.stroke();
        g.fillStyle = col; g.fillText(txt, r.x + 6, r.y + 11.5);
        addHit(r.x, Math.min(r.y, tip), r.w, h + 8, 3, `Our call: ${txt}`, `This page made this call at ${hms(k.t)}. The page only sends alerts; it never places trades.`);
      }

      // ---- signal map labels (our copy of the look; untested; never a call)
      if (SM && SM.labels.length) {
        const vis = SM.labels.filter(l => { const i = idxOf(cs, l.t); return i >= iMin && i <= iMax && cs[i].t === l.t && xC(i) > plotL + 4 && xC(i) < plotR - 4; });
        g.font = `700 9.5px ${FONT}`;
        for (const l of vis.slice(-(narrow ? 6 : 10)).reverse()) {
          const i = idxOf(cs, l.t), c = cs[i], X = xC(i), up = l.side > 0;
          const txt = up ? 'LONG' : 'SHORT', w = g.measureText(txt).width + 18, h = 15;
          const tip = up ? yP(c.l) + 3 : yP(c.h) - 3;
          let r = null;
          for (let tr = 0; tr < 3; tr++) {
            const yy = up ? tip + 6 + tr * (h + 3) : tip - 6 - h - tr * (h + 3);
            const cand = { x: clamp(X - w / 2, plotL + 2, plotR - w - 2), y: yy, w, h };
            if (cand.y < pTop + head || cand.y + h > pBot) break;
            if (!overlaps(cand)) { r = cand; break; }
          }
          if (!r) continue;
          placed.push(r);
          g.globalAlpha = 0.95;
          const bg = up ? MAPC.longBg : MAPC.shortBg;
          const edge = up ? r.y : r.y + h, xp = clamp(X, r.x + 4, r.x + r.w - 4);
          g.strokeStyle = bg; g.lineWidth = 1;
          g.beginPath(); g.moveTo(Math.round(X) + 0.5, tip); g.lineTo(Math.round(X) + 0.5, edge + (up ? -4 : 4)); g.stroke();
          g.fillStyle = bg; g.beginPath();
          if (up) { g.moveTo(xp, edge - 5); g.lineTo(xp - 4, edge + 1); g.lineTo(xp + 4, edge + 1); }
          else { g.moveTo(xp, edge + 5); g.lineTo(xp - 4, edge - 1); g.lineTo(xp + 4, edge - 1); }
          g.closePath(); g.fill();
          rr(g, r.x, r.y, r.w, r.h, 3); g.fill();
          g.fillStyle = up ? MAPC.longTx : MAPC.shortTx;
          const ax = r.x + 6, ay = r.y + h / 2;
          g.beginPath();
          if (up) { g.moveTo(ax, ay - 3); g.lineTo(ax - 3, ay + 2.5); g.lineTo(ax + 3, ay + 2.5); }
          else { g.moveTo(ax, ay + 3); g.lineTo(ax - 3, ay - 2.5); g.lineTo(ax + 3, ay - 2.5); }
          g.closePath(); g.fill();
          g.fillText(txt, r.x + 12, r.y + 10.8);
          g.globalAlpha = 1;
          const T = TXT[up ? 'mapLong' : 'mapShort'];
          addHit(r.x, Math.min(r.y, tip), r.w, h + 8, 3, T[0], `${T[1]} Candle at ${tf === '1h' ? md(c.t) + ' ' : ''}${isRaw(tf) ? hms(c.t) : hm(c.t)}: close ${fmtP(l.p)}, swing ${fmtP(l.lvl)}.`);
        }
      }

      // ---- pen strokes
      if (strokes.length || curStroke) {
        g.lineWidth = 2; g.lineJoin = 'round'; g.lineCap = 'round'; g.strokeStyle = 'rgba(199,210,254,.95)';
        for (const s of curStroke ? strokes.concat([curStroke]) : strokes) {
          g.beginPath();
          s.p.forEach((q, k) => { const X = xT(q[0]), Y = yP(q[1]); if (k) g.lineTo(X, Y); else g.moveTo(X, Y); });
          if (s.p.length === 1) { const X = xT(s.p[0][0]), Y = yP(s.p[0][1]); g.lineTo(X + 0.1, Y); }
          g.stroke();
        }
        g.lineCap = 'butt';
      }

      // ---- chips
      if (chipBoxes.length && !st.cross) {
        g.font = `500 ${narrow ? 10.5 : 11}px ${FONT}`;
        for (const b of chipBoxes) {
          rr(g, b.x, b.y, b.w, chipH, chipH / 2); g.fillStyle = 'rgba(13,15,23,.86)'; g.fill();
          g.strokeStyle = 'rgba(255,255,255,.13)'; g.lineWidth = 1; g.stroke();
          const cc = b.c.col === 'up' ? '#34d399' : b.c.col === 'down' ? '#fb7185' : b.c.col === 'wait' ? '#fbbf24' : null;
          g.fillStyle = cc || COL.accent; g.beginPath(); g.arc(b.x + 8, b.y + chipH / 2, 2.2, 0, Math.PI * 2); g.fill();
          g.fillStyle = cc || '#d9dce5'; g.fillText(b.txt, b.x + 14, b.y + chipH / 2 + 3.8);
          addHit(b.x, b.y, b.w, chipH, 3, String(b.c.text), String(b.c.explain || ''));
        }
      }

      // ---- signal map badge
      if (badge && !st.cross) {
        g.font = `600 ${narrow ? 10 : 10.5}px ${FONT}`;
        const b = badge;
        rr(g, b.x, b.y, b.w1, chipH, 5); g.fillStyle = 'rgba(13,15,23,.86)'; g.fill();
        g.strokeStyle = 'rgba(255,255,255,.16)'; g.lineWidth = 1; g.stroke();
        g.fillStyle = '#d9dce5'; g.fillText(b.t1, b.x + 7, b.y + chipH / 2 + 3.8);
        const x2 = b.x + b.w1 + 4, chop = b.t2 === 'CHOP', exp = b.t2 === 'EXPANDING';
        rr(g, x2, b.y, b.w2, chipH, 5); g.fillStyle = chop ? 'rgba(40,42,52,.9)' : exp ? 'rgba(67,56,202,.55)' : 'rgba(30,41,82,.92)'; g.fill();
        g.strokeStyle = chop ? 'rgba(169,175,189,.45)' : exp ? 'rgba(199,210,254,.9)' : 'rgba(165,180,252,.7)'; g.stroke();
        g.fillStyle = chop ? '#a9afbd' : '#e0e7ff'; g.fillText(b.t2, x2 + 7, b.y + chipH / 2 + 3.8);
        g.font = `500 9px ${FONT}`; g.fillStyle = 'rgba(169,175,189,.7)'; g.textAlign = 'right';
        g.fillText('Signal map \u00b7 untested', b.x + b.w, b.y + chipH + 10);
        g.textAlign = 'left';
        const T = TXT.mapBadge;
        addHit(b.x, b.y, b.w, chipH + 12, 3, T[0], `${T[1]} Now: candle size in the lowest ${fin(SM.atrPct) ? Math.round(SM.atrPct) : '—'}% of the last 100, last candle ${fin(SM.rangeX) ? SM.rangeX.toFixed(1) : '—'}\u00d7 the usual range, VOL ${fin(SM.vol) ? SM.vol.toFixed(2) : '—'}\u00d7.`);
      }

      // ---- feed state
      if (Date.now() - lastOk > 20000 && lastOk) {
        g.font = `500 10px ${FONT}`; g.fillStyle = 'rgba(196,161,255,.9)';
        g.fillText('Binance not updating · retrying', plotL + 6, pBot - volH - 6);
      }
      g.restore();

      // ---- RSI and MACD panes
      if (IN) {
        const panes = [{ top: pBot + gapP, key: 'rsi' }, { top: pBot + gapP + subH + gapP, key: 'macd' }];
        for (const P of panes) {
          const top = P.top, bot = top + subH;
          g.strokeStyle = 'rgba(255,255,255,.06)'; g.lineWidth = 1;
          g.beginPath(); g.moveTo(plotL, top - gapP / 2 + 0.5); g.lineTo(W, top - gapP / 2 + 0.5); g.stroke();
          g.save(); g.beginPath(); g.rect(plotL, top, plotW, subH); g.clip();
          let label, val;
          if (P.key === 'rsi') {
            const yR = v => top + 3 + (100 - v) / 100 * (subH - 6);
            g.fillStyle = 'rgba(165,180,252,.05)'; g.fillRect(plotL, yR(70), plotW, yR(30) - yR(70));
            for (const lv of [30, 70]) { g.strokeStyle = 'rgba(255,255,255,.12)'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(plotL, Math.round(yR(lv)) + 0.5); g.lineTo(plotR, Math.round(yR(lv)) + 0.5); g.stroke(); }
            g.setLineDash([]);
            g.beginPath(); let on = false;
            for (let i = iMin; i <= iMax; i++) { const v = IN.rsi[i - iv0]; if (!fin(v)) { on = false; continue; } if (on) g.lineTo(xC(i), yR(v)); else { g.moveTo(xC(i), yR(v)); on = true; } }
            g.strokeStyle = COL.violet; g.lineWidth = 1.4; g.stroke();
            val = IN.rsi[Math.min(iMax, N - 1) - iv0];
            label = 'RSI 14';
            g.font = `500 9px ${FONT}`; g.fillStyle = 'rgba(169,175,189,.6)';
            g.fillText('70', plotR + 5, yR(70) + 3); g.fillText('30', plotR + 5, yR(30) + 3);
          } else {
            let m = 0;
            for (let i = iMin; i <= iMax; i++) { for (const a of [IN.macd, IN.sig, IN.hist]) { const v = a[i - iv0]; if (fin(v)) m = Math.max(m, Math.abs(v)); } }
            m = m || 1;
            const yM = v => top + subH / 2 - (v / m) * (subH / 2 - 4);
            g.strokeStyle = 'rgba(255,255,255,.1)'; g.beginPath(); g.moveTo(plotL, Math.round(yM(0)) + 0.5); g.lineTo(plotR, Math.round(yM(0)) + 0.5); g.stroke();
            const hb = Math.max(1, bw * 0.55);
            for (let i = iMin; i <= iMax; i++) {
              const v = IN.hist[i - iv0]; if (!fin(v)) continue;
              g.fillStyle = v >= 0 ? 'rgba(165,180,252,.5)' : 'rgba(255,255,255,.2)';
              const y0 = yM(0), y1 = yM(v);
              g.fillRect(xC(i) - hb / 2, Math.min(y0, y1), hb, Math.max(1, Math.abs(y1 - y0)));
            }
            const ln = (arr, col) => { g.beginPath(); let on = false; for (let i = iMin; i <= iMax; i++) { const v = arr[i - iv0]; if (!fin(v)) { on = false; continue; } if (on) g.lineTo(xC(i), yM(v)); else { g.moveTo(xC(i), yM(v)); on = true; } } g.strokeStyle = col; g.lineWidth = 1.3; g.stroke(); };
            ln(IN.macd, '#e0e7ff'); ln(IN.sig, COL.violet);
            val = IN.macd[Math.min(iMax, N - 1) - iv0];
            label = 'MACD 12/26/9';
          }
          g.restore();
          g.font = `600 10px ${FONT}`;
          const s1 = label, s2 = fin(val) ? val.toFixed(P.key === 'rsi' ? 1 : 2) : '—';
          const w1 = g.measureText(s1 + '  ').width, w2 = g.measureText(s2).width;
          rr(g, plotL + 4, top + 3, w1 + w2 + 10, 15, 4); g.fillStyle = 'rgba(13,15,23,.8)'; g.fill();
          g.fillStyle = COL.mute; g.fillText(s1, plotL + 9, top + 14);
          g.fillStyle = COL.ink; g.fillText(s2, plotL + 9 + w1, top + 14);
          addHit(plotL + 4, top + 3, w1 + w2 + 10, 15, 3, TXT[P.key][0], TXT[P.key][1]);
        }
      }

      // ---- time axis
      g.font = `500 10px ${FONT}`; g.fillStyle = 'rgba(169,175,189,.75)'; g.textAlign = 'center';
      let lastX = -1e9;
      for (const L of tLabels) {
        const lt = L.t - tz;
        const s = (lt % 86400e3 === 0 && tStep >= 3600e3) ? md(L.t) : tStep < 60e3 ? hms(L.t) : hm(L.t);
        const w = g.measureText(s).width;
        if (L.X - w / 2 < lastX + 8 || L.X - w / 2 < 2 || L.X + w / 2 > plotR) continue;
        g.fillText(s, L.X, H - 5);
        lastX = L.X + w / 2;
      }
      g.textAlign = 'left';

      // ---- right-side tags, stacked so they never overlap
      const tags = [];
      const dist = p => (fin(livePx) ? ` Live price is $${nf2.format(Math.abs(livePx - p))} ${livePx >= p ? 'above' : 'below'} it.` : '');
      tags.push({ p: livePx, kind: 'live', label: isLive ? (SHIFT ? 'BTC est.' : 'BTC') : 'Last', pri: 10, title: TXT.live[0], text: TXT.live[1] });
      for (const t of targets) {
        const k = t.kind === 'ptb5' ? 'ptb5' : 'target';
        const lab = t.kind === 'ptb5' ? '5m price to beat' : t.kind === 'ptb15' ? '15m price to beat' : String(t.label || 'Target');
        tags.push({ p: t.p, kind: k, label: lab, pri: k === 'ptb5' ? 9 : 8, title: String(t.label || lab) + ' ' + fmtP(t.p), text: String(t.explain || TXT.target[1]) + dist(t.p) });
      }
      if (res != null) tags.push({ p: res, kind: 'level', label: 'Resistance', pri: 6, title: `${TXT.res[0]} ${fmtP(res)}`, text: TXT.res[1] + dist(res) });
      if (sup != null) tags.push({ p: sup, kind: 'level', label: 'Support', pri: 6, title: `${TXT.sup[0]} ${fmtP(sup)}`, text: TXT.sup[1] + dist(sup) });
      if (nearBear) tags.push({ p: nearBear.lo, kind: 'ob', label: 'Bear OB low', pri: 4, title: `${TXT.obBear[0]} ${fmtP(nearBear.lo)}–${fmtP(nearBear.hi)}`, text: TXT.obBear[1] + ' The tag marks its lower edge.' });
      if (nearBull) tags.push({ p: nearBull.hi, kind: 'ob', label: 'Bull OB high', pri: 4, title: `${TXT.obBull[0]} ${fmtP(nearBull.lo)}–${fmtP(nearBull.hi)}`, text: TXT.obBull[1] + ' The tag marks its upper edge.' });
      const avail = pBot - pTop - 4;
      let mode = 2, th = 26, tg = 3;
      if (tags.length * (th + tg) > avail) { mode = 1; th = 17; tg = 2; }
      tags.sort((a, b) => b.pri - a.pri);
      while (tags.length * (th + tg) > avail && tags.length > 1) tags.pop();
      for (const t of tags) {
        const yy = yP(t.p);
        t.y = yy; t.off = yy < pTop + 2 ? -1 : yy > pBot - 2 ? 1 : 0;
        t.want = clamp(yy, pTop + 2 + th / 2, pBot - 2 - th / 2);
      }
      stack(tags, pTop + 2, pBot - 2, th, tg);
      const tx = plotR + 6, tw = W - tx - 2;
      for (const t of tags) {
        const S = TAG[t.kind];
        if (!t.off) {
          g.strokeStyle = S.ln; g.lineWidth = 1; g.setLineDash([]);
          g.beginPath(); g.moveTo(plotR, t.y); g.lineTo(plotR + 2, t.y); g.lineTo(tx, t.ty); g.stroke();
        }
        const top = t.ty - th / 2;
        rr(g, tx + 0.5, top + 0.5, tw - 1, th - 1, 6);
        g.fillStyle = S.bg; g.fill(); g.strokeStyle = S.bd; g.lineWidth = 1; g.stroke();
        const arrow = t.off < 0 ? '▲ ' : t.off > 0 ? '▼ ' : '';
        if (mode === 2) {
          { const lab = arrow + t.label; for (const fs of [9.5, 8.5, 8]) { g.font = `500 ${fs}px ${FONT}`; if (g.measureText(lab).width <= tw - 12) break; } g.fillStyle = S.lab; g.fillText(fitText(g, lab, tw - 12), tx + 6, top + 10.5); }
          g.font = `600 ${narrow ? 10.5 : 11}px ${FONT}`; g.fillStyle = S.tx; g.fillText(fitText(g, fmtP(t.p), tw - 10), tx + 6, top + 21.5);
        } else {
          g.fillStyle = S.ln; g.fillRect(tx + 3, top + 4, 2, th - 8);
          g.font = `600 10px ${FONT}`; g.fillStyle = S.tx; g.fillText(fitText(g, arrow + fmtP(t.p), tw - 12), tx + 8, top + 12);
        }
        addHit(tx, top, tw, th, 3, t.title, t.text);
      }

      // ---- crosshair
      if (st.cross && !st.pen) {
        const cx = clamp(st.cross.x, plotL, plotR), cyy = st.cross.y;
        const i = clamp(Math.round(N - 1 + (cx - xLast) / bw), iMin, iMax), c = cs[i], X = Math.round(xC(i)) + 0.5;
        g.strokeStyle = 'rgba(244,245,248,.35)'; g.lineWidth = 1; g.setLineDash([3, 3]);
        g.beginPath(); g.moveTo(X, pTop); g.lineTo(X, H - axisH); g.stroke();
        if (cyy > pTop && cyy < pBot) {
          g.beginPath(); g.moveTo(plotL, Math.round(cyy) + 0.5); g.lineTo(plotR, Math.round(cyy) + 0.5); g.stroke();
        }
        g.setLineDash([]);
        if (cyy > pTop && cyy < pBot) {
          const p = hi - (cyy - yTop) / (yBot - yTop) * (hi - lo);
          rr(g, tx + 0.5, cyy - 9, tw - 1, 18, 6); g.fillStyle = 'rgba(99,102,241,.95)'; g.fill();
          g.font = `600 10.5px ${FONT}`; g.fillStyle = '#fff'; g.fillText(fitText(g, fmtP(p), tw - 10), tx + 6, cyy + 4);
        }
        const tl = isRaw(tf) ? hms(c.t) : tf === '1h' ? md(c.t) + ' ' + hm(c.t) : hm(c.t);
        g.font = `600 10px ${FONT}`;
        const tlw = g.measureText(tl).width + 12;
        rr(g, clamp(X - tlw / 2, 1, plotR - tlw), H - axisH + 1, tlw, axisH - 2, 5); g.fillStyle = 'rgba(99,102,241,.95)'; g.fill();
        g.fillStyle = '#fff'; g.textAlign = 'center'; g.fillText(tl, clamp(X, tlw / 2 + 1, plotR - tlw / 2), H - 5); g.textAlign = 'left';
        const vtxt = c.synth ? 'Vol —' : `Vol ${c.v >= 10 ? c.v.toFixed(1) : c.v.toFixed(2)} BTC · ${fmtUsd(c.qv)}`;
        const lines = narrow
          ? [[tl, vtxt], [`O ${fmtP(c.o)}`, `H ${fmtP(c.h)}`], [`L ${fmtP(c.l)}`, `C ${fmtP(c.c)}`]]
          : [[tl, vtxt], [`O ${fmtP(c.o)}`, `H ${fmtP(c.h)}`, `L ${fmtP(c.l)}`, `C ${fmtP(c.c)}`]];
        g.font = `500 10.5px ${FONT}`;
        const lw = Math.max(...lines.map(l => g.measureText(l.join('   ')).width)) + 16, lh = lines.length * 15 + 8;
        const bx = X < (plotL + plotR) / 2 ? plotR - lw - 6 : plotL + 6, by = pTop + 6;
        rr(g, bx, by, lw, lh, 8); g.fillStyle = 'rgba(13,15,23,.92)'; g.fill(); g.strokeStyle = 'rgba(255,255,255,.12)'; g.stroke();
        lines.forEach((l, k) => {
          let xx = bx + 8;
          l.forEach((s, j) => { g.fillStyle = k === 0 && j === 0 ? COL.ink : k === 0 ? COL.mute : '#dfe2ea'; g.fillText(s, xx, by + 16 + k * 15); xx += g.measureText(s + '   ').width; });
        });
      }

      if (Date.now() - lastAria > 5000) { lastAria = Date.now(); cv.setAttribute('aria-label', `BTC ${tf} candles on Binance, last price ${fmtP(livePx)}`); }
    }

    function idxOf(cs, t) { // last candle with open time <= t
      let lo = 0, hi = cs.length - 1, ans = -1;
      if (!cs.length || t < cs[0].t) return -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (cs[m].t <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
      return ans;
    }

    // Spread overlapping tags into stacked groups centred on their true prices.
    function stack(items, top, bottom, h, gap) {
      items.sort((a, b) => a.want - b.want);
      const slot = h + gap;
      let cl = items.map(it => ({ items: [it], mean: it.want }));
      for (let guard = 0; guard < 50; guard++) {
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

    // ---------------------------------------------------------------- window bar and flow bar (DOM, only on change)
    let wTxt = '', wF = -1, wLate = null;
    let dTxt = '', oTxt = '';
    function updTop() {
      const d = call(opts.dist);
      let dv = '\u2014', ds = 'Waiting for the price to beat', dir = '';
      if (d && fin(d.v) && fin(d.ptb)) {
        const a = Math.abs(d.v);
        dv = a < 0.5 ? 'At the target' : `$${a >= 100 ? nf0.format(a) : a.toFixed(2)} ${d.v > 0 ? 'above' : 'below'} target`;
        ds = `Price to beat ${nf2.format(d.ptb)}${d.est ? ' (est.)' : ''}${d.avg ? ' \u00b7 60 s average' : ''} \u00b7 ${a < 0.5 ? 'too close to call' : d.v > 0 ? 'UP is ahead' : 'DOWN is ahead'}`;
        dir = a < 0.5 ? '' : d.v > 0 ? 'up' : 'down';
      } else if (d && d.loading) ds = 'Loading the Chainlink estimate\u2026';
      const k = dv + '|' + ds;
      if (k !== dTxt) { dTxt = k; $('.ch-dv').textContent = dv; $('.ch-ds').textContent = ds; $('.ch-dist').dataset.dir = dir; }
      const o = call(opts.odds) || {};
      const pc = x => fin(x) ? (x > 0.99 ? '>99%' : x < 0.01 ? '<1%' : (100 * x).toFixed(1).replace(/\.0$/, '') + '%') : '\u2014';
      const ok = `${pc(o.u5)}|${pc(o.d5)}|${pc(o.u15)}|${pc(o.d15)}`;
      if (ok !== oTxt) {
        oTxt = ok;
        const set = (m, u, dn) => { const e = el.querySelector(`.ch-odd[data-o="${m}"]`); e.querySelector('.ch-ou').textContent = '\u2191 ' + pc(u); e.querySelector('.ch-od').textContent = '\u2193 ' + pc(dn); };
        set('5', o.u5, o.d5); set('15', o.u15, o.d15);
      }
    }
    function updWin(now) {
      updTop();
      const w = call(opts.window);
      let txt = '—', f = 0;
      if (w && fin(w.start) && fin(w.end) && w.end > w.start) {
        const s = Math.ceil(Math.max(0, w.end - now) / 1000);
        txt = Math.floor(s / 60) + ':' + pad2(s % 60);
        f = clamp((now - w.start) / (w.end - w.start), 0, 1);
      }
      if (txt !== wTxt) { winT.textContent = txt; wTxt = txt; }
      if (Math.abs(f - wF) > 0.0005) { winFill.style.transform = `scaleX(${f.toFixed(4)})`; wF = f; }
      // last 30 s: the bar turns white and thicker (amber means WAIT on this page)
      const late = f > 0 && f < 1 && w && w.end - now <= 30000;
      if (late !== wLate) { winT.parentNode.classList.toggle('ch-win-late', late); wLate = late; }
    }
    let fKey = '';
    function updFlow(now) {
      const f = api.flow;
      const ok = f && fin(f.buyUsd) && fin(f.sellUsd) && Date.now() - lastOk < 30000;
      const tot = ok ? f.buyUsd + f.sellUsd : 0;
      const share = ok && tot > 0 ? f.buyUsd / tot : null;
      const key = ok ? `${Math.round(f.buyUsd)}|${Math.round(f.sellUsd)}` : 'none';
      if (key === fKey) return;
      fKey = key;
      if (share == null) {
        fBuyP.textContent = '—'; fSellP.textContent = '—'; fBuyU.textContent = '—'; fSellU.textContent = '—';
        fTot.textContent = 'last 60 s'; fFill.style.transform = 'scaleX(0)'; fMark.style.transform = 'translateX(50%)'; fMark.style.opacity = '0';
        fRead.textContent = ok ? 'No Binance trades in the last 60 s.' : (status === 'error' ? 'Binance trades unavailable right now.' : '—');
        return;
      }
      const bp = Math.round(share * 100);
      fBuyP.textContent = bp + '%'; fSellP.textContent = (100 - bp) + '%';
      fBuyU.textContent = fmtUsd(f.buyUsd); fSellU.textContent = fmtUsd(f.sellUsd);
      fTot.textContent = `${fmtUsd(tot)} · last 60 s`;
      fFill.style.transform = `scaleX(${share.toFixed(4)})`;
      fMark.style.transform = `translateX(${(share * 100).toFixed(2)}%)`; fMark.style.opacity = '1';
      fRead.textContent = share >= 0.55 ? 'Buyers lead the last 60 s of Binance trades by value.'
        : share <= 0.45 ? 'Sellers lead the last 60 s of Binance trades by value.'
          : 'Buyers and sellers are about even over the last 60 s of Binance trades.';
    }
    function setN(s) { if (s !== nTxt) { nLbl.textContent = s; nTxt = s; } }

    // ---------------------------------------------------------------- redraw scheduling
    let lastDraw = 0, tmr = 0, raf = 0;
    function frame() { raf = 0; lastDraw = performance.now(); draw(); }
    function redraw() {
      if (destroyed || tmr || raf) return;
      const wait = Math.max(0, FRAME_MS - (performance.now() - lastDraw));
      tmr = setTimeout(() => { tmr = 0; raf = requestAnimationFrame(frame); }, wait);
    }
    function redrawNow() { // interactive: next animation frame
      if (destroyed || raf) return;
      if (tmr) { clearTimeout(tmr); tmr = 0; }
      raf = requestAnimationFrame(frame);
    }

    // ---------------------------------------------------------------- popover
    let popOpen = false, popSrc = null, lastPopClose = 0, lastPopSrc = null;
    // ax: anchor centre x; aTop/aBot: anchor top and bottom (all relative to the module root).
    function showPop(title, text, ax, aTop, aBot, src) {
      popB.textContent = title || ''; popP.textContent = text || '';
      popP.hidden = !text;
      pop.hidden = false;
      const rw = el.clientWidth, rh = el.clientHeight, pw = pop.offsetWidth, ph = pop.offsetHeight;
      const left = clamp(ax - pw / 2, 4, Math.max(4, rw - pw - 4));
      let top = aBot + 8;
      if (top + ph > rh - 2 && aTop - 8 - ph >= 0) top = aTop - 8 - ph;
      pop.style.left = Math.round(left) + 'px'; pop.style.top = Math.round(top) + 'px';
      popOpen = true; popSrc = src || null;
    }
    function hidePop() { if (!popOpen) return; pop.hidden = true; popOpen = false; lastPopClose = performance.now(); lastPopSrc = popSrc; popSrc = null; }
    function onDocDown(e) { if (popOpen && !pop.contains(e.target)) hidePop(); }
    function exPop(key, node) {
      if (performance.now() - lastPopClose < 400 && lastPopSrc === node) return; // second tap on the same thing closes it
      const T = TXT[key]; if (!T) return;
      let text = T[1];
      if (key === 'flow' && api.flow && fin(api.flow.buyUsd)) text += ` Now: buy ${fmtUsd(api.flow.buyUsd)}, sell ${fmtUsd(api.flow.sellUsd)}, from Binance 1-second candles.`;
      const r = node.getBoundingClientRect(), rr0 = el.getBoundingClientRect();
      showPop(T[0], text, r.left - rr0.left + r.width / 2, r.top - rr0.top, r.bottom - rr0.top, node);
    }

    // ---------------------------------------------------------------- pointer: pan, crosshair, taps, pen
    let drag = null, lpTimer = 0, lastTap = { t: 0, x: 0, y: 0 }, curStroke = null;
    const hitTest = (x, y) => {
      let best = null;
      for (const h of hits) {
        const pd = h.z >= 3 ? 6 : 0;
        if (x >= h.x - pd && x <= h.x + h.w + pd && y >= h.y - pd && y <= h.y + h.h + pd && (!best || h.z > best.z)) best = h;
      }
      return best;
    };
    function toTP(x, y) {
      const m = map; if (!m) return null;
      const t = m.tLast + ((x - m.xLast) / m.bw + 0.5) * m.iv;
      const p = m.hi - (y - m.yTop) / (m.yBot - m.yTop) * (m.hi - m.lo);
      return [Math.round(t), Math.round(p * 100) / 100];
    }
    function onDown(e) {
      if (e.button > 0) return;
      const x = e.offsetX, y = e.offsetY;
      if (st.pen) {
        if (!map || y > map.pBot || x > map.plotR) return;
        const q = toTP(x, y); if (!q) return;
        curStroke = { p: [q], lx: x, ly: y };
        drag = { id: e.pointerId, mode: 'pen' };
        try { cv.setPointerCapture(e.pointerId); } catch (er) { /* ignore */ }
        e.preventDefault(); redrawNow();
        return;
      }
      drag = { id: e.pointerId, type: e.pointerType, x0: x, y0: y, mode: 'pending', off0: st.offset };
      if (e.pointerType !== 'mouse') {
        clearTimeout(lpTimer);
        lpTimer = setTimeout(() => { if (drag && drag.mode === 'pending') { drag.mode = 'cross'; st.cross = { x, y }; hidePop(); redrawNow(); } }, 420);
      }
    }
    function onMove(e) {
      const x = e.offsetX, y = e.offsetY;
      if (!drag) { if (e.pointerType === 'mouse' && !st.pen) { st.cross = { x, y }; redrawNow(); } return; }
      if (drag.id !== e.pointerId) return;
      if (drag.mode === 'pen') {
        if (!curStroke || Math.hypot(x - curStroke.lx, y - curStroke.ly) < 3 || curStroke.p.length >= 600) return;
        const q = toTP(x, clamp(y, 0, map ? map.pBot : y)); if (!q) return;
        curStroke.p.push(q); curStroke.lx = x; curStroke.ly = y; redrawNow();
        return;
      }
      const dx = x - drag.x0, dy = y - drag.y0;
      if (drag.mode === 'pending') {
        if (Math.abs(dx) > 6 && Math.abs(dx) >= Math.abs(dy)) {
          drag.mode = 'pan'; drag.x0 = x; clearTimeout(lpTimer);
          try { cv.setPointerCapture(e.pointerId); } catch (er) { /* ignore */ }
          if (drag.type === 'mouse') st.cross = null;
        } else if (Math.abs(dy) > 8) {
          clearTimeout(lpTimer);
          if (drag.type !== 'mouse') { drag = null; return; } // vertical swipe: let the page scroll
        }
      }
      if (drag.mode === 'pan' && map) {
        st.offset = Math.max(0, drag.off0 + (x - drag.x0) / map.bw);
        if (st.offset < 0.3) st.offset = 0;
        redrawNow();
      } else if (drag.mode === 'cross') { st.cross = { x, y }; redrawNow(); }
    }
    function onUp(e) {
      clearTimeout(lpTimer);
      if (!drag || drag.id !== e.pointerId) return;
      const d = drag; drag = null;
      if (d.mode === 'pen') {
        if (curStroke && curStroke.p.length) { strokes.push({ p: curStroke.p }); if (strokes.length > 60) strokes.shift(); savePen(); }
        curStroke = null; syncControls(); redrawNow();
        return;
      }
      if (d.mode === 'pending') tap(e.offsetX, e.offsetY, d.type);
    }
    function onCancel(e) {
      clearTimeout(lpTimer);
      if (drag && drag.id === e.pointerId) {
        if (drag.mode === 'pen' && curStroke && curStroke.p.length > 1) { strokes.push({ p: curStroke.p }); savePen(); syncControls(); }
        curStroke = null; drag = null; redrawNow();
      }
    }
    function onLeave(e) { if (e.pointerType === 'mouse' && !drag && st.cross) { st.cross = null; redrawNow(); } }
    function tap(x, y, type) {
      const t = performance.now();
      const dbl = t - lastTap.t < 330 && Math.hypot(x - lastTap.x, y - lastTap.y) < 30;
      lastTap = { t: dbl ? 0 : t, x, y };
      if (dbl) { goLive(); return; }
      const h = hitTest(x, y);
      if (h) {
        if (t - lastPopClose < 400 && lastPopSrc === h.title) return;
        st.cross = null;
        showPop(h.title, h.text, plot.offsetLeft + h.x + h.w / 2, plot.offsetTop + h.y, plot.offsetTop + h.y + h.h, h.title);
        redrawNow();
        return;
      }
      if (t - lastPopClose < 400) return; // this tap only closed a popover
      if (type !== 'mouse') { st.cross = st.cross ? null : { x, y }; redrawNow(); }
    }
    function onTouchMove(e) { if (drag && (drag.mode === 'cross' || drag.mode === 'pen' || drag.mode === 'pan') && e.cancelable) e.preventDefault(); }

    function goLive() { st.offset = 0; st.cross = null; redrawNow(); }

    // ---------------------------------------------------------------- controls
    function syncControls() {
      el.querySelectorAll('[data-tf]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tf === st.tf)));
      el.querySelectorAll('[data-tog]').forEach(b => b.setAttribute('aria-pressed', String(!!st.tog[b.dataset.tog])));
      penBtn.setAttribute('aria-pressed', String(st.pen));
      clearBtn.hidden = !(st.pen || strokes.length);
      clearBtn.disabled = !strokes.length;
      $('.ch-legend').hidden = !st.tog.ind || !st.tools;
      $('.ch-tools').hidden = !st.tools;
      $('.ch-toolsbtn').setAttribute('aria-expanded', String(!!st.tools));
      el.classList.toggle('ch-ind', !!st.tog.ind);
      el.classList.toggle('ch-pen', st.pen);
    }
    function setTf(tf) {
      if (!TF[tf]) return;
      const changed = tf !== st.tf;
      if (!changed && data[tf] && (data[tf].c.length || data[tf].loading)) { syncControls(); return; }
      st.tf = tf; st.offset = 0; st.cross = null; hidePop();
      if (changed) { cacheKey = ''; persist(); }
      syncControls();
      const d = data[tf];
      if (!d || (!d.c.length && !d.loading)) loadFull(tf);
      else if (!d.loading) setTimeout(refresh, 0);
      redrawNow();
    }
    function zoom(dir) {
      const cur = st.bars || (map ? Math.round((map.plotR - map.plotL) / 9.5) : 40);
      let next;
      if (dir < 0) next = [...ZOOMS].reverse().find(z => z < cur) || ZOOMS[0];
      else next = ZOOMS.find(z => z > cur) || ZOOMS[ZOOMS.length - 1];
      st.bars = next; persist(); redrawNow();
    }
    let placeholder = null, prevOverflow = '';
    function setFull(on) {
      if (on === st.full) return;
      st.full = on; hidePop();
      if (on) {
        placeholder = document.createComment('chart');
        el.parentNode.insertBefore(placeholder, el);
        document.body.appendChild(el);
        el.classList.add('ch-full');
        prevOverflow = document.documentElement.style.overflow;
        document.documentElement.style.overflow = 'hidden';
        $('.ch-close').focus();
      } else {
        el.classList.remove('ch-full');
        if (placeholder && placeholder.parentNode) { placeholder.parentNode.insertBefore(el, placeholder); placeholder.remove(); }
        else container.appendChild(el);
        placeholder = null;
        document.documentElement.style.overflow = prevOverflow;
        $('.ch-expand').focus();
      }
      redrawNow();
    }

    el.addEventListener('click', e => {
      const b = e.target.closest('button, [data-ex]');
      if (!b || !el.contains(b)) return;
      if (b.dataset.tf) setTf(b.dataset.tf);
      else if (b.dataset.tog) { const k = b.dataset.tog; st.tog[k] = !st.tog[k]; persist(); syncControls(); redrawNow(); }
      else if (b.dataset.z) zoom(+b.dataset.z);
      else if (b.classList.contains('ch-fit')) { st.bars = null; st.offset = 0; persist(); redrawNow(); }
      else if (b === penBtn) { st.pen = !st.pen; st.cross = null; syncControls(); redrawNow(); }
      else if (b === clearBtn) { strokes = []; savePen(); syncControls(); redrawNow(); }
      else if (b.classList.contains('ch-toolsbtn')) { st.tools = !st.tools; persist(); syncControls(); }
      else if (b.classList.contains('ch-expand')) setFull(true);
      else if (b.classList.contains('ch-close')) setFull(false);
      else if (b === liveBtn) goLive();
      else if (b.dataset.ex) exPop(b.dataset.ex, b);
    });
    el.addEventListener('keydown', e => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset && e.target.dataset.ex && e.target.tagName !== 'BUTTON') { e.preventDefault(); exPop(e.target.dataset.ex, e.target); }
    });
    function onKey(e) {
      if (e.key !== 'Escape') return;
      if (popOpen) { hidePop(); return; }
      if (st.full) setFull(false);
    }
    function onVis() { if (!document.hidden) { refresh(); redraw(); } }

    cv.addEventListener('pointerdown', onDown);
    cv.addEventListener('pointermove', onMove);
    cv.addEventListener('pointerup', onUp);
    cv.addEventListener('pointercancel', onCancel);
    cv.addEventListener('pointerleave', onLeave);
    cv.addEventListener('touchmove', onTouchMove, { passive: false });
    cv.addEventListener('contextmenu', e => e.preventDefault());
    document.addEventListener('pointerdown', onDocDown, true);
    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onVis);

    const ro = new ResizeObserver(entries => {
      for (const en of entries) {
        const r = en.contentRect;
        size.w = Math.round(r.width); size.h = Math.round(r.height);
      }
      redrawNow();
    });
    ro.observe(plot);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (!destroyed) redraw(); });

    const poll = setInterval(refresh, POLL_MS);
    const tick = setInterval(redraw, 500);
    syncControls();
    loadFull(st.tf);
    refresh();

    function destroy() {
      if (destroyed) return;
      if (st.full) setFull(false);
      destroyed = true;
      ac.abort();
      clearInterval(poll); clearInterval(tick); clearTimeout(tmr); clearTimeout(lpTimer);
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      document.removeEventListener('pointerdown', onDocDown, true);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVis);
      el.remove();
    }

    api.setTf = setTf;
    api.redraw = redraw;
    api.destroy = destroy;
    Object.defineProperty(api, 'tf', { get: () => st.tf });
    // Read-only snapshot for tests: tappable regions (canvas px) and the current view.
    api._debug = () => ({ hits: hits.map(h => ({ x: h.x, y: h.y, w: h.w, h: h.h, z: h.z, title: h.title })), bars: map ? Math.round((map.plotR - map.plotL) / map.bw) : null, offset: st.offset, tf: st.tf, n: data[st.tf] ? data[st.tf].c.length : 0, raw: raw.length, status, full: st.full, pen: st.pen, strokes: strokes.length, cross: !!st.cross });
    return api;
  }

  root.CHART = { create, version: 'chart-1', signalMap };
})(typeof window !== 'undefined' ? window : globalThis);
