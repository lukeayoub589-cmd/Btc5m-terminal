/* Indicators and price-action primitives.
 * Candle shape: {t, o, h, l, c, v, bv, closed}
 *   t  = open time (ms), bv = taker-buy base volume (estimated when the feed lacks it)
 * Everything here is pure: no DOM, no network. Exposed as window.IND (and globalThis for tests).
 */
(function (root) {
  'use strict';

  const clamp = (x, a = -1, b = 1) => Math.max(a, Math.min(b, x));
  const last = (a, k = 1) => a[a.length - k];

  function ema(values, n) {
    const out = new Array(values.length);
    const k = 2 / (n + 1);
    let prev = values[0];
    for (let i = 0; i < values.length; i++) {
      prev = i === 0 ? values[0] : values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }

  // Wilder ATR; returns array aligned with candles.
  function atr(c, n = 14) {
    const out = new Array(c.length).fill(NaN);
    if (c.length < 2) return out;
    let a = 0;
    for (let i = 1; i < c.length; i++) {
      const tr = Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c));
      if (i <= n) { a += tr; if (i === n) { a /= n; out[i] = a; } }
      else { a = (a * (n - 1) + tr) / n; out[i] = a; }
    }
    // backfill so early indexes are usable
    const first = out.findIndex(x => !Number.isNaN(x));
    if (first > 0) for (let i = 0; i < first; i++) out[i] = out[first];
    if (first === -1) { const r = c.reduce((s, x) => s + (x.h - x.l), 0) / c.length; out.fill(r); }
    return out;
  }

  function rsi(closes, n = 14) {
    if (closes.length <= n) return 50;
    let g = 0, l = 0;
    for (let i = 1; i <= n; i++) { const d = closes[i] - closes[i - 1]; d > 0 ? g += d : l -= d; }
    g /= n; l /= n;
    for (let i = n + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      g = (g * (n - 1) + Math.max(d, 0)) / n;
      l = (l * (n - 1) + Math.max(-d, 0)) / n;
    }
    return l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }

  function stdev(a) {
    if (a.length < 2) return 0;
    const m = a.reduce((s, x) => s + x, 0) / a.length;
    return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
  }

  // Percentile rank of the last value of arr within arr (0..1).
  function pctRank(arr, v) {
    const xs = arr.filter(x => Number.isFinite(x));
    if (!xs.length) return 0.5;
    return xs.filter(x => x <= v).length / xs.length;
  }

  // Standard normal CDF (Abramowitz-Stegun 7.1.26).
  function normCdf(z) {
    const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
    return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
  }

  // Confirmed fractal pivots: needs `k` candles each side. Only closed candles are used.
  function pivots(c, k = 2) {
    const highs = [], lows = [];
    for (let i = k; i < c.length - k; i++) {
      let hi = true, lo = true;
      for (let j = 1; j <= k; j++) {
        if (!(c[i].h > c[i - j].h && c[i].h >= c[i + j].h)) hi = false;
        if (!(c[i].l < c[i - j].l && c[i].l <= c[i + j].l)) lo = false;
      }
      if (hi) highs.push({ i, p: c[i].h });
      if (lo) lows.push({ i, p: c[i].l });
    }
    return { highs, lows };
  }

  // Market structure from the last two confirmed swing highs/lows plus break of structure.
  // Returns -1..1
  function structure(c, k = 2) {
    const { highs, lows } = pivots(c, k);
    if (highs.length < 2 || lows.length < 2) return { bias: 0, bos: 0, highs, lows };
    const [h1, h2] = [highs[highs.length - 2], last(highs)];
    const [l1, l2] = [lows[lows.length - 2], last(lows)];
    let bias = 0;
    if (h2.p > h1.p && l2.p > l1.p) bias = 1;
    else if (h2.p < h1.p && l2.p < l1.p) bias = -1;
    else if (h2.p > h1.p || l2.p > l1.p) bias = 0.3 * (h2.p > h1.p ? 1 : 0) + 0.3 * (l2.p > l1.p ? 1 : 0) - 0.3 * (h2.p < h1.p ? 1 : 0) - 0.3 * (l2.p < l1.p ? 1 : 0);
    // Break of structure: latest close beyond the most recent swing.
    const px = last(c).c;
    let bos = 0;
    if (px > h2.p) bos = 1; else if (px < l2.p) bos = -1;
    return { bias: clamp(bias), bos, highs, lows, lastHigh: h2.p, lastLow: l2.p };
  }

  /* Order blocks.
   * Bullish OB = last down candle before a displacement up move that closes above that candle's high
   * within 3 candles, with combined body >= 1.2 x ATR. Invalidated (mitigated through) once any later
   * candle closes below its low. Bearish is the mirror. Returns most recent unbroken blocks.
   */
  function orderBlocks(c, a, lookback = 80) {
    const bull = [], bear = [];
    const start = Math.max(1, c.length - lookback);
    for (let i = start; i < c.length - 1; i++) {
      const x = c[i];
      const A = a[i] || a[a.length - 1];
      if (x.c < x.o) {
        // bullish candidate
        let move = 0, broke = false;
        for (let j = i + 1; j <= Math.min(i + 3, c.length - 1); j++) {
          move += c[j].c - c[j].o;
          if (c[j].c > x.h) broke = true;
        }
        if (broke && move >= 1.2 * A) bull.push({ i, lo: x.l, hi: x.h, t: x.t, tf: '' });
      } else if (x.c > x.o) {
        let move = 0, broke = false;
        for (let j = i + 1; j <= Math.min(i + 3, c.length - 1); j++) {
          move += c[j].o - c[j].c;
          if (c[j].c < x.l) broke = true;
        }
        if (broke && move >= 1.2 * A) bear.push({ i, lo: x.l, hi: x.h, t: x.t, tf: '' });
      }
    }
    const alive = (ob, side) => {
      for (let j = ob.i + 1; j < c.length; j++) {
        if (side > 0 && c[j].c < ob.lo) return false;
        if (side < 0 && c[j].c > ob.hi) return false;
      }
      return true;
    };
    const touches = (ob, side) => {
      let n = 0;
      for (let j = ob.i + 4; j < c.length; j++) {
        if (side > 0 && c[j].l <= ob.hi) n++;
        if (side < 0 && c[j].h >= ob.lo) n++;
      }
      return n;
    };
    const b = bull.filter(o => alive(o, 1)).map(o => ({ ...o, touches: touches(o, 1) })).slice(-3);
    const s = bear.filter(o => alive(o, -1)).map(o => ({ ...o, touches: touches(o, -1) })).slice(-3);
    return { bull: b, bear: s };
  }

  /* Fair value gaps (3-candle imbalance).
   * Bullish: c[i].l > c[i-2].h ; zone [c[i-2].h, c[i].l]. Considered dead once a close goes below lo.
   * fill = fraction already traded into.
   */
  function fvgs(c, a, lookback = 60, minAtr = 0.08) {
    const bull = [], bear = [];
    const start = Math.max(2, c.length - lookback);
    for (let i = start; i < c.length; i++) {
      const A = a[i] || a[a.length - 1];
      if (c[i].l > c[i - 2].h && c[i].l - c[i - 2].h >= minAtr * A) {
        const z = { i, lo: c[i - 2].h, hi: c[i].l, t: c[i - 1].t };
        let deepest = z.hi, dead = false;
        for (let j = i + 1; j < c.length; j++) { deepest = Math.min(deepest, c[j].l); if (c[j].c < z.lo) dead = true; }
        if (!dead) bull.push({ ...z, fill: clamp((z.hi - deepest) / (z.hi - z.lo), 0, 1) });
      }
      if (c[i].h < c[i - 2].l && c[i - 2].l - c[i].h >= minAtr * A) {
        const z = { i, lo: c[i].h, hi: c[i - 2].l, t: c[i - 1].t };
        let highest = z.lo, dead = false;
        for (let j = i + 1; j < c.length; j++) { highest = Math.max(highest, c[j].h); if (c[j].c > z.hi) dead = true; }
        if (!dead) bear.push({ ...z, fill: clamp((highest - z.lo) / (z.hi - z.lo), 0, 1) });
      }
    }
    return { bull: bull.slice(-4), bear: bear.slice(-4) };
  }

  /* Liquidity sweeps: within the last `recent` candles, a wick runs a prior confirmed swing
   * (formed within `lookback` bars before it) and the candle closes back on the other side.
   * Sell-side sweep (lows taken, close back above) => bullish. Returns most recent per side.
   */
  function sweeps(c, recent = 3, lookback = 30, k = 2) {
    const { highs, lows } = pivots(c, k);
    const out = { bull: null, bear: null };
    for (let i = c.length - 1; i >= Math.max(0, c.length - recent); i--) {
      const x = c[i];
      const age = c.length - 1 - i;
      if (!out.bull) {
        const lv = lows.filter(p => p.i >= i - lookback && p.i + k < i);
        // the most significant (lowest) untouched-before-i swing low that x wicked through
        const taken = lv.filter(p => x.l < p.p && x.c > p.p && !c.slice(p.i + 1, i).some(y => y.l < p.p));
        if (taken.length) {
          const lvl = Math.min(...taken.map(p => p.p));
          out.bull = { i, age, level: lvl, extreme: x.l, t: x.t };
        }
      }
      if (!out.bear) {
        const hv = highs.filter(p => p.i >= i - lookback && p.i + k < i);
        const taken = hv.filter(p => x.h > p.p && x.c < p.p && !c.slice(p.i + 1, i).some(y => y.h > p.p));
        if (taken.length) {
          const lvl = Math.max(...taken.map(p => p.p));
          out.bear = { i, age, level: lvl, extreme: x.h, t: x.t };
        }
      }
    }
    return out;
  }

  const api = { clamp, last, ema, atr, rsi, stdev, pctRank, normCdf, pivots, structure, orderBlocks, fvgs, sweeps };
  root.IND = api;
})(typeof window !== 'undefined' ? window : globalThis);
