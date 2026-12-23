/* In-window model (Dec 22 2026): one call per 5-minute window, checked every 10 s from 0:10 to 4:40.
 *
 * Logistic model on inputs the page has live, each measured before the check second:
 *   Polymarket's UP price (order-book mid, average of the last 10 s) and its change since 30-40 s earlier;
 *   BTC's move since the open in volatility units (Binance 1-second closes, 120 s volatility);
 *   BTC momentum over 5/15/30/60 s; Binance taker-buy share over 15/60 s; time left.
 * A call needs the model's chance for a side to beat Polymarket's price for it plus the taker fee by 15 points,
 * on a side Polymarket prices at 55-85c. Both were chosen for a person clicking 10-15 s after the alert.
 * Research and numbers: research/inwindow/ (README). Calls are logged in this browser only, under their own key,
 * with the ask at the call and the same order re-priced 600 ms later, and settled by Polymarket's official result.
 */
(function (root) {
  'use strict';
  const W = 300000;
  const KEY = 'btc5m.inwin.v1';
  const CHECKS = []; for (let s = 10; s <= 280; s += 10) CHECKS.push(s);
  // Coefficients: research/inwindow/inwin_model_ship.json (fit Oct 18-Dec 22 2026; checked once on Sep 20-Oct 17).
  const MODEL = {
    keys: ['lmu', 'z', 'm5', 'm15', 'm30', 'm60', 'tb15', 'tb60', 'dmu10', 'tf', 'lmu_tf', 'z_tf'],
    b0: 0.010808681582710268,
    w: [1.1360386624114251, 0.12820061786565304, 0.20971908600369363, 0.07773881239850099, 0.03162132870707844, 0.03449922648119087, 0.07652070270060159, -0.0209571318105214, -0.051148238802699496, -0.02936129982354775, -0.05630388695409915, -0.2951303128379625],
    margin: 0.15,          // model chance minus (Polymarket price + fee): room for the price to move while you click
    band: [0.55, 0.85],    // only the side Polymarket prices at 55-85c (cheap sides lost 8-30% at a 10-15 s delay)
    version: 'inwin-1',
  };
  const lg = p => Math.log(p / (1 - p));
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const feePer = (p, r) => r * p * (1 - p);

  // ---------------------------------------------------------------- storage (its own key; never touches other keys)
  const state = (() => { try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && Array.isArray(s.history)) return s; } catch (e) {} return { history: [], since: null }; })();
  if (!state.since) state.since = Date.now();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ history: state.history.slice(-3000), since: state.since })); } catch (e) {} };

  // ---------------------------------------------------------------- Polymarket mid history (per window)
  const mids = new Map(); // wStart -> [{t, mid}]
  function upMid(up, dn) {
    const m = [];
    if (up && up.bid != null && up.ask != null) m.push((up.bid + up.ask) / 2);
    if (dn && dn.bid != null && dn.ask != null) m.push(1 - (dn.bid + dn.ask) / 2);
    if (m.length) return m.reduce((a, b) => a + b, 0) / m.length;
    // A nearly settled market (99c / 1c) often has one side of the book empty. Use the one-sided quote only at those
    // extremes (no call is possible there), so the page says "all but settled" instead of "no Polymarket price".
    const one = [];
    if (up && up.ask == null && up.bid != null && up.bid >= 0.96) one.push((up.bid + 1) / 2);
    if (up && up.bid == null && up.ask != null && up.ask <= 0.04) one.push(up.ask / 2);
    if (dn && dn.ask == null && dn.bid != null && dn.bid >= 0.96) one.push(1 - (dn.bid + 1) / 2);
    if (dn && dn.bid == null && dn.ask != null && dn.ask <= 0.04) one.push(1 - dn.ask / 2);
    return one.length ? one.reduce((a, b) => a + b, 0) / one.length : null;
  }
  function addMid(wStart, up, dn, t) {
    const mid = upMid(up, dn); if (mid == null || !Number.isFinite(mid)) return;
    if (!mids.has(wStart)) mids.set(wStart, []);
    const a = mids.get(wStart); if (!a.length || t - a[a.length - 1].t >= 500) a.push({ t, mid });
    for (const k of mids.keys()) if (k < wStart - 2 * W) mids.delete(k);
  }
  function midAvg(wStart, a, b) { // mean of mids with t in [a, b)
    const xs = (mids.get(wStart) || []).filter(x => x.t >= a && x.t < b).map(x => x.mid);
    return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
  }

  // ---------------------------------------------------------------- Binance 1-second klines
  const HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
  let hostIdx = 0;
  async function klines(wStart) {
    let err;
    for (let i = 0; i < HOSTS.length; i++) {
      const h = HOSTS[(hostIdx + i) % HOSTS.length];
      try {
        const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 3500);
        const r = await fetch(`${h}/api/v3/klines?symbol=BTCUSDT&interval=1s&startTime=${wStart - 125000}&limit=1000`, { signal: ctl.signal, cache: 'no-store' });
        clearTimeout(to);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const k = await r.json(); if (!Array.isArray(k)) throw new Error('bad klines');
        hostIdx = (hostIdx + i) % HOSTS.length;
        return k.map(x => ({ r: Math.round((x[0] - wStart) / 1000), c: +x[4], v: +x[5], bv: +x[9] }));
      } catch (e) { err = e; }
    }
    throw err || new Error('klines failed');
  }

  // ---------------------------------------------------------------- features exactly as in research/inwindow/feats.py
  function features(k, wStart, s, now) {
    const bn = new Map(k.filter(x => x.r < s).map(x => [x.r, x]));
    if (!bn.has(-1)) return { err: 'no Binance price at the open' };
    const lastR = Math.max(...bn.keys());
    if (lastR < s - 3) return { err: `Binance 1 s data ${s - 1 - lastR} s behind` };
    const grid = new Map(); let last = null;
    for (let r = -120; r < s; r++) { if (bn.has(r)) last = bn.get(r).c; grid.set(r, last); }
    const pc = grid.get(s - 1), p0 = grid.get(-1);
    const rets = [];
    for (let r = s - 120; r < s; r++) { const a = grid.get(r), b = grid.get(r - 1); if (a && b) rets.push(Math.log(a / b)); }
    if (rets.length <= 60) return { err: 'not enough 1 s history' };
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const sig = Math.max(Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length), 1e-6);
    const T = 300 - s;
    const z = Math.log(pc / p0) / (sig * Math.sqrt(T));
    const mom = kk => { const b = grid.get(s - 1 - kk); return b ? Math.log(pc / b) / (sig * Math.sqrt(kk)) : 0; };
    const tb = kk => { let v = 0, b = 0; for (let r = s - kk; r < s; r++) { const x = bn.get(r); if (x) { v += x.v; b += x.bv; } } return v > 0 ? b / v - 0.5 : 0; };
    let mu = midAvg(wStart, wStart + (s - 10) * 1000, wStart + s * 1000);
    if (mu == null) return { err: 'no Polymarket price in the last 10 s' };
    mu = clamp(mu, 0.01, 0.99);
    const old = midAvg(wStart, wStart + (s - 40) * 1000, wStart + (s - 30) * 1000);
    const dmu = old == null ? 0 : mu - old;
    const tf = T / 300;
    const x = { lmu: lg(mu), z, m5: mom(5), m15: mom(15), m30: mom(30), m60: mom(60), tb15: tb(15), tb60: tb(60), dmu10: dmu * 10, tf, lmu_tf: lg(mu) * tf, z_tf: z * tf };
    const lin = MODEL.b0 + MODEL.keys.reduce((a, key, j) => a + MODEL.w[j] * x[key], 0);
    return { s, x, mu, pUp: 1 / (1 + Math.exp(-lin)), btc: pc, open: p0, sig, t: now };
  }

  // How often past calls actually won, by the model's chance at the call. Both test periods (Aug 20-Oct 17 2026,
  // 4,353 calls; research/inwindow/README.md). At a call the model runs about 6 points high: calls are picked
  // where it disagrees most with the market, and that's where it is most often wrong. Shown on the card only;
  // it doesn't change when the page calls or the max price.
  const PAST = [[0.80, 0.723, 1214], [0.85, 0.751, 1335], [0.90, 0.812, 1173], [1.01, 0.865, 631]];
  function pastWon(pSide) { const b = PAST.find(x => pSide < x[0]) || PAST[PAST.length - 1]; return { won: b[1], n: b[2] }; }

  // Highest price worth paying for a side: price + fee <= chance - 2 points.
  function maxPrice(pSide, r) {
    const T = pSide - 0.02; if (T <= 0) return null;
    if (!(r > 0)) return Math.min(0.99, T);
    const disc = (1 + r) ** 2 - 4 * r * T;
    return disc < 0 ? null : Math.min(0.99, ((1 + r) - Math.sqrt(disc)) / (2 * r));
  }

  // ---------------------------------------------------------------- decision
  // Returns {dir, pSide, mk, edge} if the check makes a call, otherwise null (with the reason in .why of the eval).
  function decide(ev, feeRate) {
    if (!ev || ev.err) return null;
    if (!(ev.mu > 0.02 && ev.mu < 0.98)) { ev.why = 'Polymarket has all but settled'; return null; }
    let best = null;
    for (const dir of [1, -1]) {
      const pSide = dir > 0 ? ev.pUp : 1 - ev.pUp, mk = dir > 0 ? ev.mu : 1 - ev.mu;
      const edge = pSide - (mk + feePer(mk, feeRate));
      if (!best || edge > best.edge) best = { dir, pSide, mk, edge, inBand: mk >= MODEL.band[0] && mk < MODEL.band[1] };
    }
    ev.best = best;
    return best.edge >= MODEL.margin && best.inBand ? best : null;
  }

  // ---------------------------------------------------------------- records
  function issue(rec) {
    if (state.history.some(h => h.w === rec.w && !h.demo === !rec.demo)) return null;
    const r = { id: `${rec.w}-${rec.s}`, result: null, pnl: null, model: MODEL.version, ...rec };
    state.history.push(r); save(); return r;
  }
  function forWindow(w, demo) { return state.history.find(h => h.w === w && !!h.demo === !!demo) || null; }
  // Unsettled calls are looked up for 3 days (Polymarket keeps results), so a page closed overnight loses none.
  const KEEP = 3 * 86400e3;
  async function settle(resultFn, now) {
    let changed = false;
    for (const h of state.history) {
      if (h.result != null || h.demo || now < h.w + W + 15000 || now > h.w + KEEP) continue;
      if (h.asked && now - h.asked < 30000) continue;
      h.asked = now;
      const m = await resultFn(h.w).catch(() => null);
      if (m && m.winner) {
        h.result = m.winner === h.dir ? 'win' : 'loss';
        const c = h.lagCost ?? h.cost;
        h.pnlPerDollar = h.result === 'win' ? 1 / c - 1 : -1;
        h.priced = h.lagCost != null ? '600ms' : 'at call';
        changed = true;
      }
    }
    for (const h of state.history) if (h.result == null && !h.demo && now > h.w + KEEP) { h.result = 'n/a'; changed = true; }
    if (changed) save();
    return changed;
  }
  const PAPER_TARGET = 200;

  // Extra views of the same record (no change to the calls or the count): P&L at the price ~12 s after the call
  // (hand speed), and P&L of only the calls whose price at the call was at or under the max price.
  function extra(s) {
    const at12 = s.filter(h => h.cost12 != null);
    const p12 = at12.reduce((a, h) => a + (h.result === 'win' ? 1 / h.cost12 - 1 : -1), 0);
    const inMax = s.filter(h => h.price != null && h.max != null && h.price <= h.max + 1e-9);
    return { n12: at12.length, pnl12: p12, nMax: inMax.length, winsMax: inMax.filter(h => h.result === 'win').length, pnlMax: inMax.reduce((a, h) => a + h.pnlPerDollar, 0) };
  }
  function stats() {
    const s = state.history.filter(h => !h.demo && (h.result === 'win' || h.result === 'loss'));
    const n = s.length, wins = s.filter(h => h.result === 'win').length;
    const pnl = s.reduce((a, h) => a + h.pnlPerDollar, 0); // per $1 a call
    const costs = s.map(h => h.lagCost ?? h.cost).filter(Number.isFinite);
    return { ...extra(s), rets: s.map(h => h.pnlPerDollar), n, wins, pnl, avgCost: costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : null, open: state.history.filter(h => !h.demo && h.result == null).length, target: PAPER_TARGET, since: state.since };
  }
  function csv() {
    const head = 'time_utc,window_utc,check_s,side,model_chance,polymarket_mid_side,ask,stake_price,fee,cost,price_600ms,cost_600ms,result,pnl_per_$1,model,price_12s,cost_12s,seconds_to_12s_price,at_or_under_max,book_ms_after_call,ms_to_600ms_book';
    const iso = t => new Date(t).toISOString();
    const rows = state.history.filter(h => !h.demo).map(h => [iso(h.t), iso(h.w), h.s, h.dir > 0 ? 'UP' : 'DOWN', h.pSide?.toFixed(4), h.mk?.toFixed(4), h.ask ?? '', h.price?.toFixed(4), h.fee?.toFixed(5), h.cost?.toFixed(4),
      h.lagPx != null ? h.lagPx.toFixed(4) : '', h.lagCost != null ? h.lagCost.toFixed(4) : '', h.result ?? 'pending', h.pnlPerDollar != null ? h.pnlPerDollar.toFixed(4) : '', h.model, h.px12 != null ? h.px12.toFixed(4) : '', h.cost12 != null ? h.cost12.toFixed(4) : '', h.d12 != null ? h.d12.toFixed(1) : '', h.price != null && h.max != null ? (h.price <= h.max + 1e-9 ? 'yes' : 'no') : '', h.bookMs ?? '', h.lagMs ?? ''].join(','));
    return [head, ...rows].join('\n');
  }

  root.INWIN = { MODEL, CHECKS, state, addMid, klines, features, decide, maxPrice, pastWon, issue, forWindow, settle, stats, csv, save, feePer, PAPER_TARGET };
})(window);
