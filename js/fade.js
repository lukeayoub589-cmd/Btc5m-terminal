/* Before-open call ("fade", Dec 22 2026): 2 minutes, then 1 minute, before each window opens, a model on Binance
 * 1-minute bars leans against BTC's recent move. Model, coefficients and tests: research/preopen_fade/ (built in the
 * comparison thread, trained on Binance history Jan 2025-Jul 2026 only, checked once on the untouched
 * Sep 20-Oct 17 2026 hold-out: 424 calls, 57.1% won, +5.6% after fees buying 12 s or more after the signal).
 * Rule: at open-120 s, lead-2 model, call if |P(up) - 50%| >= 4.5 points; otherwise at open-60 s, lead-1 model,
 * call if >= 5 points. Worth taking only while ask + fee is below the model's chance for that side.
 * Calls are logged under their own key with the ask at the call and 600 ms later, settled by Polymarket's result.
 */
(function (root) {
  'use strict';
  const W = 300000, KEY = 'btc5m.fade.v1';
  const MODEL = {
    version: 'fade-1',
    rule: [{ lead: 2, edge: 0.045 }, { lead: 1, edge: 0.05 }],
    leads: {"2": {"mean": [0.00183782, -0.00572017, -0.00265287, -0.00336771, -0.0035477, -0.00242608, 0.00436166, -0.00050381, -0.00029091, 0.00109752, -0.01531516, -0.01514648], "sd": [0.99962197, 1.04042197, 1.00475484, 0.98628512, 0.97132673, 0.93725957, 0.89589737, 0.25203134, 0.28222047, 0.45790842, 0.16147532, 0.12172782], "b": [-0.00751272, -0.01357136, 0.03348855, -0.03469447, -0.02113352, 0.0017664, -0.03429568, -0.02272422, 0.00849816, -0.0038566, -0.00100776, 0.00932196, -0.02413585]}, "1": {"mean": [0.00120193, -0.00242799, -0.00262829, -0.00334721, -0.00354313, -0.00250278, 0.00424113, -0.0004814, -9.482e-05, 0.00104865, -0.01535397, -0.01516319], "sd": [0.96989697, 1.01230379, 1.00729038, 0.98907928, 0.97320077, 0.93882276, 0.89654281, 0.25307825, 0.28240465, 0.45842682, 0.16171529, 0.12175672], "b": [-0.00751421, -0.01639686, 0.00734611, -0.02033015, -0.01627651, 0.00244878, -0.03321133, -0.02682479, 0.00221312, -0.01040634, -0.00458528, 0.02220709, -0.0322952]}},
  };

  const state = (() => { try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && Array.isArray(s.history)) return s; } catch (e) {} return { history: [], since: null }; })();
  if (!state.since) state.since = Date.now();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ history: state.history.slice(-3000), since: state.since })); } catch (e) {} };

  const HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
  async function getK(host, end, limit) {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 5000);
    try {
      const r = await fetch(`${host}/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=${limit}&endTime=${end}`, { signal: ctl.signal, cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const k = await r.json(); if (!Array.isArray(k)) throw new Error('bad klines'); return k;
    } finally { clearTimeout(to); }
  }
  // 1-minute bars, the last one closing exactly at `closeMs` (1,500 bars: the model needs 1,441).
  // Asks for one bar more than needed: the newest (still open) bar must start at `closeMs`, which proves the bar
  // ending there is final on Binance's side. That open bar is then dropped.
  async function bars(closeMs) {
    let err;
    for (const h of HOSTS) {
      try {
        const a = await getK(h, closeMs + 59999, 1000);
        if (!a.length || +a[a.length - 1][0] !== closeMs) throw new Error('last 1-minute bar not closed yet');
        a.pop();
        const b = await getK(h, +a[0][0] - 1, 500);
        const K = [...b, ...a];
        if (+K[K.length - 1][0] !== closeMs - 60000) throw new Error('1-minute bars out of line');
        return K;
      } catch (e) { err = e; }
    }
    throw err || new Error('1-minute bars failed');
  }
  // Features and P(up), exactly as fade_reference.mjs / fit2.py.
  function predict(K, m) {
    const n = K.length - 1, C = K.map(k => +k[4]), V = K.map(k => +k[5]), B = K.map(k => +k[9]);
    if (n < 1441) return null;
    const lr = (a, b) => Math.log(C[a] / C[b]);
    const vol = h => { let s = 0; for (let j = n - h + 1; j <= n; j++) s += lr(j, j - 1) ** 2; return Math.sqrt(s / h); };
    const s = Math.max(vol(60), 1e-6), sd = vol(1440), cl = x => Math.max(-4, Math.min(4, x));
    const z = [1, 3, 5, 10, 15, 30, 60].map(h => cl(lr(n, n - h) / (s * Math.sqrt(h))));
    const ex = x => Math.sign(x) * Math.max(Math.abs(x) - 1.5, 0);
    const tb = h => { let v = 0, b = 0; for (let j = n - h + 1; j <= n; j++) { v += V[j]; b += B[j]; } return b / Math.max(v, 1e-9) - 0.5; };
    const x = [...z, ex(z[3]), ex(z[2]), z[3] * Math.log(s / sd), tb(5), tb(15)];
    let e = m.b[0]; x.forEach((v, k) => { e += (v - m.mean[k]) / m.sd[k] * m.b[k + 1]; });
    return { x, pUp: 1 / (1 + Math.exp(-e)), z10: z[3], z5: z[2] };
  }
  // Highest price worth paying: price + fee < model chance for the side.
  // The call for one lead: side, model chance, and the safety rail from the comparison work (real Polymarket bets
  // placed with a big last-10-minute move lost 5-8% after fees): never call in the direction of a move of 1x normal
  // size or more. On the Sep 20-Oct 17 hold-out the model never did (0 of 424 calls), so the tested result is unchanged.
  function decide(pr, lead) {
    const r = MODEL.rule.find(x => x.lead === lead); if (!pr || !r) return null;
    const dir = pr.pUp >= 0.5 ? 1 : -1, pSide = dir > 0 ? pr.pUp : 1 - pr.pUp;
    const out = { lead, dir, pSide, need: 0.5 + r.edge, z10: pr.z10 };
    out.call = pSide - 0.5 >= r.edge - 1e-12 && !(dir * pr.z10 >= 1);
    out.withMove = dir * pr.z10 >= 1;
    return out;
  }
  function maxPrice(pSide, r) {
    const T = pSide; if (!(r > 0)) return Math.min(0.99, T);
    const disc = (1 + r) ** 2 - 4 * r * T;
    return disc < 0 ? null : Math.min(0.99, ((1 + r) - Math.sqrt(disc)) / (2 * r));
  }
  function issue(rec) {
    if (state.history.some(h => h.w === rec.w)) return null;
    const r = { id: `${rec.w}-${rec.lead}`, result: null, model: MODEL.version, day: weekend(rec.w) ? 'weekend' : 'weekday', ...rec };
    state.history.push(r); save(); return r;
  }
  const forWindow = w => state.history.find(h => h.w === w) || null;
  // Unsettled calls are looked up for 3 days (Polymarket keeps results), so a page closed overnight loses none.
  const KEEP = 3 * 86400e3;
  async function settle(resultFn, now) {
    let changed = false;
    for (const h of state.history) {
      if (h.result != null || now < h.w + W + 15000 || now > h.w + KEEP) continue;
      if (h.asked && now - h.asked < 30000) continue;
      h.asked = now;
      const m = await resultFn(h.w).catch(() => null);
      if (m && m.winner) {
        h.result = m.winner === h.dir ? 'win' : 'loss';
        const c = h.lagCost ?? h.cost;
        h.pnlPerDollar = c == null ? null : h.result === 'win' ? 1 / c - 1 : -1;
        changed = true;
      }
    }
    for (const h of state.history) if (h.result == null && now > h.w + KEEP) { h.result = 'n/a'; changed = true; }
    if (changed) save();
    return changed;
  }
  // Extra views of the same record (no change to the calls or the count): P&L at the price ~12 s after the call
  // (hand speed), and P&L of only the calls whose price at the call was at or under the max price.
  function extra(s) {
    const at12 = s.filter(h => h.cost12 != null);
    const p12 = at12.reduce((a, h) => a + (h.result === 'win' ? 1 / h.cost12 - 1 : -1), 0);
    const inMax = s.filter(h => h.price != null && h.max != null && h.price <= h.max + 1e-9);
    return { n12: at12.length, pnl12: p12, nMax: inMax.length, winsMax: inMax.filter(h => h.result === 'win').length, pnlMax: inMax.reduce((a, h) => a + h.pnlPerDollar, 0) };
  }
  // Saturday or Sunday in UTC (the window's open). Logged so weekend and weekday records can be read separately.
  const weekend = w => { const d = new Date(w).getUTCDay(); return d === 0 || d === 6; };
  function stats(only) {
    const s = state.history.filter(h => (h.result === 'win' || h.result === 'loss') && h.pnlPerDollar != null && (only == null || weekend(h.w) === (only === 'weekend')));
    const costs = s.map(h => h.lagCost ?? h.cost);
    return { ...extra(s), rets: s.map(h => h.pnlPerDollar), n: s.length, wins: s.filter(h => h.result === 'win').length, pnl: s.reduce((a, h) => a + h.pnlPerDollar, 0), avgCost: costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : null, open: state.history.filter(h => h.result == null).length, target: 200, since: state.since };
  }
  function csv() {
    const iso = t => new Date(t).toISOString();
    return ['time_utc,window_utc,minutes_before_open,side,model_chance,max_price,ask,stake_price,fee,cost,price_600ms,cost_600ms,result,pnl_per_$1,model,day_utc,price_12s,cost_12s,seconds_to_12s_price,at_or_under_max',
      ...state.history.map(h => [iso(h.t), iso(h.w), h.lead, h.dir > 0 ? 'UP' : 'DOWN', h.pSide?.toFixed(4), h.max?.toFixed(4), h.ask ?? '', h.price?.toFixed(4) ?? '', h.fee?.toFixed(5) ?? '', h.cost?.toFixed(4) ?? '',
        h.lagPx != null ? h.lagPx.toFixed(4) : '', h.lagCost != null ? h.lagCost.toFixed(4) : '', h.result ?? 'pending', h.pnlPerDollar != null ? h.pnlPerDollar.toFixed(4) : '', h.model, weekend(h.w) ? 'weekend' : 'weekday', h.px12 != null ? h.px12.toFixed(4) : '', h.cost12 != null ? h.cost12.toFixed(4) : '', h.d12 != null ? h.d12.toFixed(1) : '', h.price != null && h.max != null ? (h.price <= h.max + 1e-9 ? 'yes' : 'no') : ''].join(','))].join('\n');
  }
  root.FADE = { MODEL, weekend, state, save, bars, predict, decide, maxPrice, issue, forWindow, settle, stats, csv };
})(window);
