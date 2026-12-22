/* Scalp trades on Polymarket shares: buy one side at the ask, sell it back at the bid before the window ends.
 * Plans are in share prices (cents), with taker fees on both legs, the spread and expected exit slippage.
 * Nothing here has been replay-tested (no public historical order books exist), so every scalp call is
 * paper only until the in-browser record says otherwise. Exposed as window.SCALP. */
(function (root) {
  'use strict';
  const P = root.POLY, I = root.IND;
  const KEY = 'btc5m.scalp.v1';
  const W = 300000;
  const RULES = {
    maxSpread: 0.03,        // skip if ask − bid is wider than 3¢
    minExitWindow: 45e3,    // need at least 45 s between the call and the exit-by time
    holdFor: 120e3,         // exit by 2 minutes after entry ...
    exitBeforeEnd: 30e3,    // ... and never later than 30 s before the window closes
    stopGap: 0.01,          // extra 1¢ assumed on stops (prices gap through them)
    maxStale: 10,           // seconds: book or trade older than this = data lost / no call
    perWindow: 2,           // at most 2 scalp calls per window
    disableAfter: 50,       // if the paper record is losing after this many trades, stop making calls
    minPx: 0.15, maxPx: 0.85, // only trade shares priced 15–85¢ (near-settled sides are lottery tickets, not scalps)
    maxTp: 0.15,            // take-profit at most 15¢ above the mid ...
    maxStop: 0.10,          // ... and the stop at most 10¢ below it, so a scalp stays a scalp
    minMove: 0.03,          // the expected move to the target must be at least 3¢ in share price
  };
  const fee = (p, f) => P.feePerShare(p, f);
  const floorC = x => Math.floor(x * 100 + 1e-9) / 100;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  const saved = load();
  const st = {
    trades: Array.isArray(saved.trades) ? saved.trades.slice(-500) : [],
    wallet: typeof saved.wallet === 'string' ? saved.wallet : '',
    walletInfo: null,
  };
  function save() { try { localStorage.setItem(KEY, JSON.stringify({ trades: st.trades.filter(t => !t.demo), wallet: st.wallet })); } catch (e) { /* full */ } }

  // Share fair value of `dir` (1 = Up) for a BTC price on Binance's scale, given the window's price to beat
  // (Chainlink), the Binance−Chainlink basis, per-second volatility, seconds left and the model's drift.
  function fairSide(dir, btc, ctx, secLeft) {
    if (!ctx.ptb || !(ctx.sigSec > 0)) return null;
    const z = Math.log((btc - (ctx.basis || 0)) / ctx.ptb) / (ctx.sigSec * Math.sqrt(Math.max(1, secLeft))) + (ctx.zShift || 0);
    const up = clamp(I.normCdf(z), 0.01, 0.99);
    return dir > 0 ? up : 1 - up;
  }

  // Highest ask that still leaves net reward ≥ net risk: a + fee(a) ≤ (exitTP + exitStop) / 2.
  function maxEntryFor(T, f) {
    const r = f ? f.rate : 0.05;
    if (!(T > 0)) return null;
    const disc = (1 + r) ** 2 - 4 * r * T;
    return disc < 0 ? null : Math.min(0.99, ((1 + r) - Math.sqrt(disc)) / (2 * r));
  }

  /* Build the best scalp plan for this moment, or { wait: reason }.
   * ctx: { now, win, ev, price, basis, ptb, sideBook(dir), tradeAge, bookAge, stake, demo } */
  function plan(ctx) {
    const { now, win, ev } = ctx;
    if (!ev || !ev.scalps || !ev.scalps.length) return { wait: 'No 1m setup right now (sweep, gap retest or block reaction)' };
    if (!ctx.ptb) return { wait: 'Price to beat not loaded yet' };
    if (!Number.isFinite(ctx.price)) return { wait: 'Waiting for the live BTC price' };
    if (!ctx.demo && (ctx.tradeAge > 5 || ctx.bookAge > 5)) return { wait: `Data too old for a scalp (trade ${ctx.tradeAge.toFixed(0)}s, book ${ctx.bookAge.toFixed(0)}s)` };
    const exitBy = Math.min(now + RULES.holdFor, win.end - RULES.exitBeforeEnd);
    if (exitBy - now < RULES.minExitWindow) return { wait: 'Not enough time left in this window to exit' };
    const ctxF = { ptb: ctx.ptb, basis: ctx.basis, sigSec: ev.sigSec, zShift: ev.zShift };
    let best = null, why = '';
    for (const s of ev.scalps) {
      const b = ctx.sideBook(s.dir);
      if (!b || b.ask == null || b.bid == null) { why = 'No order book for that side'; continue; }
      const spread = b.ask - b.bid;
      if (spread > RULES.maxSpread + 1e-9) { why = `Spread too wide (${(100 * spread).toFixed(0)}¢)`; continue; }
      if (b.ask < RULES.minPx || b.ask > RULES.maxPx) { why = `Side priced ${(100 * b.ask).toFixed(0)}¢: outside 15–85¢`; continue; }
      const a = P.fillPrice(b.asks, ctx.stake);
      if (a == null) { why = `Book too thin for $${ctx.stake}`; continue; }
      const shares = ctx.stake / a;
      const sp = P.sellPrice(b.bids, shares);
      if (sp == null) { why = `Not enough bids to sell ${shares.toFixed(0)} shares`; continue; }
      const slip = Math.max(0, b.bid - sp); // expected exit slippage for your size, from today's bid depth
      const mid = (b.ask + b.bid) / 2, half = spread / 2;
      const secNow = (win.end - now) / 1000, secExit = (win.end - exitBy) / 1000;
      const fNow = fairSide(s.dir, ctx.price, ctxF, secNow), fTgt = fairSide(s.dir, s.tgt, ctxF, secExit), fInv = fairSide(s.dir, s.inv, ctxF, secNow);
      if (fNow == null || fTgt == null || fInv == null) { why = 'Model not ready'; continue; }
      // Share prices: today's mid moved by how much our fair value moves (capped), read on the bid side.
      const dUp = fTgt - fNow, dDn = fNow - fInv;
      if (dUp < RULES.minMove) { why = 'Target too close in share price'; continue; }
      const tp = floorC(clamp(mid + Math.min(dUp, RULES.maxTp) - half, 0.01, 0.99));
      const stop = floorC(clamp(mid - Math.min(Math.max(dDn, 0.02), RULES.maxStop) - half, 0.01, 0.99));
      if (!(tp > a) || !(stop < b.bid)) { why = 'Target too close in share price'; continue; }
      const cost = a + fee(a, b.fee);
      const tpNet = tp - slip - fee(tp, b.fee);
      const stopFill = Math.max(0.01, stop - slip - RULES.stopGap);
      const stopNet = stopFill - fee(stopFill, b.fee);
      const netWin = tpNet - cost, netLoss = cost - stopNet;
      if (!(netLoss > 0)) { why = 'Stop leaves no risk: bad plan'; continue; }
      if (netWin < netLoss) { why = `Net reward ${(100 * netWin).toFixed(1)}¢ < net risk ${(100 * netLoss).toFixed(1)}¢ after fees`; continue; }
      const maxEntry = maxEntryFor((tpNet + stopNet) / 2, b.fee);
      if (maxEntry == null || a > maxEntry + 1e-9) { why = 'Entry above max'; continue; }
      const p = {
        dir: s.dir, kind: s.kind, why: s.why, aligned: s.aligned, against: ev.dir !== 0 && s.dir !== ev.dir,
        entry: a, ask: b.ask, bid: b.bid, spread, shares, fee: b.fee, cost, tp, stop, exitBy, invBtc: s.inv, tgtBtc: s.tgt,
        netWin, netLoss, be: netLoss / (netWin + netLoss), maxEntry: floorC(maxEntry), slip, token: b.token, slug: b.slug,
        wStart: win.start, t: now,
      };
      if (!best || (p.against < best.against) || (p.against === best.against && p.netWin / p.netLoss > best.netWin / best.netLoss)) best = p;
    }
    return best || { wait: why || 'No scalp passes the cost checks' };
  }

  const openTrades = () => st.trades.filter(t => t.status === 'open');
  const disabled = () => {
    const done = st.trades.filter(t => t.kind === 'paper' && t.status === 'closed' && !t.demo && !t.against);
    const pnl = done.reduce((s, t) => s + (t.pnl || 0), 0);
    return done.length >= RULES.disableAfter && pnl < 0 ? { n: done.length, pnl } : null;
  };

  // A new paper trade at the plan's fill (your stake walked through the asks) plus the taker fee.
  function issue(p, demo) {
    if (openTrades().some(t => t.kind === 'paper')) return null;
    if (st.trades.filter(t => t.wStart === p.wStart && t.kind === 'paper').length >= RULES.perWindow) return null;
    const t = {
      id: `s${p.t}`, kind: 'paper', demo: !!demo, t: p.t, wStart: p.wStart, dir: p.dir, against: p.against, setup: p.kind,
      plan: { ...p }, entry: { px: p.entry, ask: p.ask, fee: fee(p.entry, p.fee), shares: p.shares, t: p.t },
      sharesLeft: p.shares, exits: [], status: 'open', state: 'HOLD', alerts: {},
    };
    st.trades.push(t); save();
    return t;
  }

  // A real trade the user reports (or that the wallet shows). Never asks for keys: price and shares only.
  function addReal(base, avg, shares, src) {
    const ex = st.trades.find(t => t.kind === 'real' && t.callId === base.id && t.status === 'open');
    if (ex) { ex.entry = { ...ex.entry, px: avg, fee: fee(avg, base.plan.fee), shares, src }; ex.sharesLeft = Math.max(0, shares - ex.exits.reduce((s, x) => s + x.shares, 0)); save(); return ex; }
    const t = {
      id: `r${Date.now()}`, kind: 'real', callId: base.id, t: Date.now(), wStart: base.wStart, dir: base.dir, against: base.against, setup: base.setup,
      plan: { ...base.plan }, entry: { px: avg, fee: fee(avg, base.plan.fee), shares, t: Date.now(), src }, sharesLeft: shares, exits: [], status: 'open', state: 'HOLD', alerts: {},
    };
    st.trades.push(t); save();
    return t;
  }
  function recordExit(t, px, shares, reason, when) {
    shares = Math.min(shares, t.sharesLeft);
    if (!(shares > 0)) return;
    t.exits.push({ t: when, px, fee: fee(px, t.plan.fee), shares, reason });
    t.sharesLeft = Math.max(0, t.sharesLeft - shares);
    if (t.sharesLeft <= 1e-6) close(t, reason);
    save();
  }
  function close(t, reason) {
    t.status = 'closed'; t.endReason = reason;
    const inCost = t.entry.shares * (t.entry.px + t.entry.fee);
    const out = t.exits.reduce((s, x) => s + x.shares * (x.px - x.fee), 0);
    t.pnl = out - inCost; t.pnlPerShare = t.pnl / t.entry.shares;
  }

  /* Live tracker for every open trade. ctx: { now, price, sideBook(dir), tradeAge, bookAge, winEnd }.
   * Returns [{trade, state, sell, net, lost}] and fires onExit(trade, state) once per state change. */
  function track(ctx, onExit) {
    const out = [];
    for (const t of openTrades()) {
      const over = ctx.now >= ctx.winEnd(t.wStart);
      if (over && t.kind === 'paper') {
        // The page wasn't running at the exit time, so there is no real exit price: void it, never invent one.
        t.status = 'void'; t.endReason = 'no exit recorded (page not running at exit time)'; save(); continue;
      }
      const b = over ? null : ctx.sideBook(t.dir, t.wStart);
      const lost = !t.demo && (over || ctx.tradeAge > RULES.maxStale || ctx.bookAge > RULES.maxStale || !b);
      const sell = b ? P.sellPrice(b.bids, t.sharesLeft) ?? b.bid : null;
      const net = sell == null ? null : t.sharesLeft * (sell - fee(sell, t.plan.fee)) - t.sharesLeft * (t.entry.px + t.entry.fee);
      // No live BTC price yet (e.g. right after a reload) means no BTC-based stop, never a false one.
      const btcStop = Number.isFinite(ctx.price) && (t.dir > 0 ? ctx.price <= t.plan.invBtc : ctx.price >= t.plan.invBtc);
      let state = 'HOLD';
      if (sell != null && (sell <= t.plan.stop || btcStop)) state = 'STOP';
      else if (sell != null && sell >= t.plan.tp) state = 'TAKE PROFIT';
      else if (ctx.now >= t.plan.exitBy) state = 'TIME EXIT';
      if (ctx.now >= ctx.winEnd(t.wStart) - 5000 && state === 'HOLD') state = 'TIME EXIT';
      if (state !== t.state) { t.state = state; if (state !== 'HOLD' && !t.alerts[state]) { t.alerts[state] = 1; onExit && onExit(t, state); } save(); }
      // Paper trades exit automatically at the price actually available (never the stop level itself).
      if (t.kind === 'paper' && state !== 'HOLD' && sell != null && !lost) recordExit(t, sell, t.sharesLeft, state.toLowerCase(), ctx.now);
      out.push({ trade: t, state, sell, net, lost });
    }
    return out;
  }

  function stats(kind, against) {
    const T = st.trades.filter(t => t.kind === kind && t.status === 'closed' && !t.demo && (against == null || !!t.against === against));
    const wins = T.filter(t => t.pnl > 0), losses = T.filter(t => t.pnl <= 0);
    let streak = 0, worst = 0;
    for (const t of T) { if (t.pnl <= 0) { streak++; worst = Math.max(worst, streak); } else streak = 0; }
    const per = t => t.pnlPerShare || 0;
    return {
      n: T.length, rate: T.length ? wins.length / T.length : null,
      avgWin: wins.length ? wins.reduce((s, t) => s + per(t), 0) / wins.length : null,
      avgLoss: losses.length ? losses.reduce((s, t) => s + per(t), 0) / losses.length : null,
      pnl: T.reduce((s, t) => s + (t.pnl || 0), 0), worst,
    };
  }

  // ------------------------------------------------------------ wallet (public address only)
  const DATA = 'https://data-api.polymarket.com';
  const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(a || '');
  async function getJSON(u) { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }
  // Fills for one token since a time: shares bought/sold and average prices, from Polymarket's public activity feed.
  async function walletFills(token, sinceMs) {
    if (!isAddr(st.wallet)) return null;
    const t0 = Date.now();
    const j = await getJSON(`${DATA}/v2/activity?user=${st.wallet}&limit=100`);
    const rows = (j.data || []).filter(x => x.type === 'TRADE' && x.token_id === token && x.timestamp * 1000 >= sinceMs - 5000);
    const agg = side => { const R = rows.filter(x => x.side === side); const sh = R.reduce((s, x) => s + +x.size, 0); return { shares: sh, avg: sh ? R.reduce((s, x) => s + x.size * x.price, 0) / sh : null, last: R.length ? Math.max(...R.map(x => x.timestamp)) * 1000 : null }; };
    const newest = (j.data || []).length ? Math.max(...j.data.map(x => x.timestamp)) * 1000 : null;
    st.walletInfo = { t: t0, newest, ms: Date.now() - t0 };
    return { buy: agg('BUY'), sell: agg('SELL') };
  }
  async function walletPosition(token) {
    if (!isAddr(st.wallet)) return null;
    const j = await getJSON(`${DATA}/v2/positions?user=${st.wallet}&limit=200`);
    const p = (j.data || []).find(x => x.token_id === token);
    return p ? { size: +p.current_size, avg: +p.avg_price } : { size: 0, avg: null };
  }

  // ------------------------------------------------------------ order-book recorder (for a future replay test)
  // No public source keeps historical Polymarket order books, so the page records them itself while open:
  // top 10 levels of both sides on every book read, kept 3 days in this browser (IndexedDB), exportable.
  const rec = { db: null, n: 0, on: typeof indexedDB !== 'undefined' };
  if (rec.on) {
    const r = indexedDB.open('btc5m-books', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('books', { keyPath: 't' });
    r.onsuccess = () => { rec.db = r.result; count(); };
    r.onerror = () => { rec.on = false; };
  }
  function count() { if (!rec.db) return; const q = rec.db.transaction('books').objectStore('books').count(); q.onsuccess = () => { rec.n = q.result; }; }
  let lastRec = 0;
  function record(book, wStart, now) {
    if (!rec.db || !book || now - lastRec < 900) return;
    lastRec = now;
    const L = x => ({ a: (x.asks || []).slice(0, 10), b: (x.bids || []).slice(0, 10) });
    try { rec.db.transaction('books', 'readwrite').objectStore('books').put({ t: now, w: wStart, up: L(book.up), dn: L(book.dn) }); rec.n++; } catch (e) { /* quota */ }
    if (rec.n % 500 === 0) prune(now);
  }
  function prune(now) { try { rec.db.transaction('books', 'readwrite').objectStore('books').delete(IDBKeyRange.upperBound(now - 3 * 864e5)); count(); } catch (e) {} }
  function exportBooks() {
    return new Promise(res => {
      if (!rec.db) return res([]);
      const q = rec.db.transaction('books').objectStore('books').getAll();
      q.onsuccess = () => res(q.result || []); q.onerror = () => res([]);
    });
  }

  root.SCALP = { RULES, state: st, save, plan, issue, addReal, recordExit, close, track, stats, disabled, openTrades, fairSide, walletFills, walletPosition, isAddr, record, exportBooks, rec };
})(typeof window !== 'undefined' ? window : globalThis);
