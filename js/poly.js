/* Polymarket integration: the live BTC 5m Up/Down market (Gamma API), its order book (CLOB API),
 * taker fees, and the Chainlink BTC/USD numbers the market settles on. Gamma publishes those as
 * eventMetadata.priceToBeat (window open) and eventMetadata.finalPrice (window close); a window's
 * finalPrice is the next window's priceToBeat. (Polymarket's live Chainlink stream moved to PolyBolt in
 * late 2026 and now needs CLOB API keys, which don't belong in a public web page, so it isn't used.)
 * Everything runs in the browser against public, unauthenticated, CORS-enabled endpoints. Exposed as window.POLY.
 */
(function (root) {
  'use strict';
  const GAMMA = 'https://gamma-api.polymarket.com';
  const CLOB = 'https://clob.polymarket.com';
  const W = 300000;
  // BTC 5m/15m Up/Down markets: taker fee per share = rate × (p(1−p))^exponent, makers pay nothing.
  // Polymarket's fee docs give rate 0.05, exponent 1 (1.25¢ per share at 50¢). The market's own
  // feeSchedule from Gamma overrides this default whenever it is present.
  const DEFAULT_FEE = { rate: 0.05, exponent: 1 };

  const slugFor = wStart => `btc-updown-5m-${Math.floor(wStart / 1000)}`;
  const parseArr = v => { if (Array.isArray(v)) return v; try { return JSON.parse(v); } catch (e) { return null; } };
  const num = v => { const x = typeof v === 'string' ? parseFloat(v) : v; return Number.isFinite(x) ? x : null; };

  function feePerShare(p, fee) {
    const f = fee || DEFAULT_FEE;
    if (!(p > 0 && p < 1)) return 0;
    return f.rate * Math.pow(p * (1 - p), f.exponent || 1);
  }

  async function getJSON(url, ms = 4000) {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } finally { clearTimeout(to); }
  }

  // Normalise a Gamma market object into what the terminal needs.
  function parseMarket(m, ev) {
    if (!m) return null;
    const outcomes = parseArr(m.outcomes) || ['Up', 'Down'];
    const tokens = parseArr(m.clobTokenIds) || [];
    const prices = (parseArr(m.outcomePrices) || []).map(num);
    const iUp = Math.max(0, outcomes.findIndex(o => /^up$/i.test(o)));
    const iDn = iUp === 0 ? 1 : 0;
    const fs = m.feeSchedule || (ev && ev.feeSchedule) || null;
    const fee = fs && num(fs.rate) != null ? { rate: num(fs.rate), exponent: num(fs.exponent) || 1, source: 'market' } : { ...DEFAULT_FEE, source: 'default' };
    if (m.feesEnabled === false) { fee.rate = 0; fee.source = 'fees off'; }
    const meta = m.eventMetadata || (ev && ev.eventMetadata) || {};
    const ptb = num(meta.priceToBeat ?? m.priceToBeat);
    const fin = num(meta.finalPrice ?? m.finalPrice);
    // Resolved when outcome prices are pinned to 1/0.
    let winner = null;
    if (prices.length === 2 && (m.closed || m.umaResolutionStatus === 'resolved') && Math.max(prices[0], prices[1]) > 0.99) winner = prices[iUp] > 0.99 ? 1 : -1;
    return {
      id: m.id, slug: m.slug || (ev && ev.slug), question: m.question, tokenUp: tokens[iUp], tokenDn: tokens[iDn],
      lastUp: prices[iUp] ?? null, bestBid: num(m.bestBid), bestAsk: num(m.bestAsk), fee, priceToBeat: ptb, finalPrice: fin,
      closed: !!m.closed, acceptingOrders: m.acceptingOrders !== false, winner, minSize: num(m.orderMinSize),
    };
  }

  // Gamma sits behind a CDN that caches each URL for up to 5 minutes, which would hide the price to beat
  // and results for minutes after Polymarket publishes them. A changing parameter (5 s buckets) gets a fresh copy.
  const bust = () => `&_=${Math.floor(Date.now() / 5000)}`;
  async function fetchMarket(wStart) {
    const slug = slugFor(wStart);
    // /events?slug= returns the event with its markets; /markets?slug= is the fallback.
    try {
      const evs = await getJSON(`${GAMMA}/events?slug=${slug}${bust()}`);
      const ev = Array.isArray(evs) ? evs[0] : evs;
      if (ev && ev.markets && ev.markets.length) return parseMarket(ev.markets[0], ev);
    } catch (e) { /* try the markets endpoint */ }
    const ms = await getJSON(`${GAMMA}/markets?slug=${slug}${bust()}`);
    const m = Array.isArray(ms) ? ms[0] : ms;
    if (!m) throw new Error(`no market ${slug}`);
    return parseMarket(m);
  }

  function topOfBook(b) {
    const bids = (b.bids || []).map(x => [num(x.price), num(x.size)]).filter(x => x[0] != null).sort((a, c) => c[0] - a[0]);
    const asks = (b.asks || []).map(x => [num(x.price), num(x.size)]).filter(x => x[0] != null).sort((a, c) => a[0] - c[0]);
    return { bid: bids[0] ? bids[0][0] : null, bidSz: bids[0] ? bids[0][1] : 0, ask: asks[0] ? asks[0][0] : null, askSz: asks[0] ? asks[0][1] : 0, asks, bids };
  }
  // Average price for selling `shares` into the bid ladder (taker sell). null if the book is too thin.
  function sellPrice(bids, shares) {
    let left = shares, got = 0;
    for (const [p, s] of bids || []) { const take = Math.min(s, left); got += take * p; left -= take; if (left <= 1e-9) break; }
    return left <= 1e-6 && shares > 0 ? got / shares : null;
  }
  // Average price for buying `shares` from the ask ladder. null if too thin.
  function buySharesPrice(asks, shares) {
    let left = shares, cost = 0;
    for (const [p, s] of asks || []) { const take = Math.min(s, left); cost += take * p; left -= take; if (left <= 1e-9) break; }
    return left <= 1e-6 && shares > 0 ? cost / shares : null;
  }
  // Average fill price for `usd` dollars of taker buying, walking the ask ladder.
  function fillPrice(asks, usd) {
    let left = usd, cost = 0, sh = 0;
    for (const [p, s] of asks) { const take = Math.min(s, left / p); cost += take * p; sh += take; left -= take * p; if (left <= 1e-9) break; }
    return sh > 0 && left <= 1e-6 ? cost / sh : null;
  }

  /* Market tracker: keeps the current window's market and order book fresh. */
  function createMarket({ onUpdate, stake = () => 10 }) {
    const st = { wStart: null, market: null, book: null, err: null, t: 0, mt: 0, ok: false };
    const cache = new Map(); // wStart -> parsed market (for resolution lookups)
    let inflight = null;
    // One book request at a time. A caller that arrives while one is in flight gets that request's result.
    function refresh(now) {
      if (inflight) return inflight;
      inflight = doRefresh(now).finally(() => { inflight = null; });
      return inflight;
    }
    // A book whose request started at or after time t (st.t is the request's start time). Waits for a request
    // already in flight, then asks again if that one began before t. Used so a recorded price is never from a
    // book read before the call (or before the +600 ms mark).
    async function refreshAfter(t, nowFn) {
      if (inflight) await inflight;
      if (st.ok && st.t >= t) return st;
      return refresh(nowFn());
    }

    async function doRefresh(now) {
      try {
        const ws = Math.floor(now / W) * W;
        // Re-read the market every 15 s until Gamma publishes the price to beat for this window, and the
        // previous window until its finalPrice (= this window's open, on Chainlink) is out.
        const stalePtb = st.market && !st.market.priceToBeat && now - st.mt > 15000;
        if (st.wStart !== ws || !st.market || stalePtb) {
          if (st.wStart !== ws) { st.wStart = ws; st.market = null; st.book = null; }
          const prev = cache.get(ws - W);
          // On a window switch, use the market already loaded by the pre-open peek, so the panel switches instantly.
          const cached = !stalePtb && cache.get(ws);
          const [m] = await Promise.all([cached ? Promise.resolve(cached) : fetchMarket(ws), prev && (prev.finalPrice || prev.priceToBeat) ? null : fetchMarket(ws - W).then(p => cache.set(ws - W, p)).catch(() => null)]);
          st.mt = now;
          if (st.wStart === ws) { st.market = m; cache.set(ws, m); }
          for (const k of cache.keys()) if (k < ws - 4 * 3600e3) cache.delete(k);
        }
        const m = st.market;
        if (!m.tokenUp || !m.tokenDn) throw new Error('market has no CLOB tokens');
        const [bu, bd] = await Promise.all([getJSON(`${CLOB}/book?token_id=${m.tokenUp}`), getJSON(`${CLOB}/book?token_id=${m.tokenDn}`)]);
        const up = topOfBook(bu), dn = topOfBook(bd);
        for (const x of [up, dn]) { x.asks = x.asks.slice(0, 30); x.bids = x.bids.slice(0, 30); }
        const usd = stake();
        up.fill = fillPrice(up.asks, usd); dn.fill = fillPrice(dn.asks, usd);
        // Full ladders are kept (top 30 levels) for scalp exits, depth checks and the book recorder.
        st.book = { up, dn, t: now };
        st.err = null; st.ok = true; st.t = now;
      } catch (e) {
        st.err = e.message || String(e); st.ok = false;
      }
      try { onUpdate && onUpdate(st); } catch (e) { console.error(e); } // a render error must not break the book loop
      return st;
    }

    // Look up the official result of a finished window (null until Polymarket resolves it).
    async function result(wStart) {
      try { const m = await fetchMarket(wStart); cache.set(wStart, m); return m; } catch (e) { return null; }
    }

    // Quote for one side: what a taker pays now, the fee, and the all-in cost per share.
    function quote(dir) {
      if (!st.ok || !st.book || !st.market) return null;
      const s = dir > 0 ? st.book.up : st.book.dn;
      const p = s.fill ?? s.ask;
      if (p == null) return null;
      const fee = feePerShare(p, st.market.fee);
      return { price: p, ask: s.ask, bid: s.bid, fee, cost: p + fee, depth: s.askSz };
    }
    // Side book for scalps: ladders, fee schedule and age.
    function sideBook(dir) {
      if (!st.ok || !st.book || !st.market) return null;
      const s = dir > 0 ? st.book.up : st.book.dn;
      return { ...s, fee: st.market.fee, t: st.book.t, slug: st.market.slug, token: dir > 0 ? st.market.tokenUp : st.market.tokenDn };
    }

    // Quotes for a window that hasn't opened yet (the next market is listed before its open).
    async function peek(wStart) {
      let m = cache.get(wStart);
      if (!m) { m = await fetchMarket(wStart); cache.set(wStart, m); }
      if (!m.tokenUp || !m.tokenDn) return null;
      const [bu, bd] = await Promise.all([getJSON(`${CLOB}/book?token_id=${m.tokenUp}`, 2500), getJSON(`${CLOB}/book?token_id=${m.tokenDn}`, 2500)]);
      const mk = b => { const t = topOfBook(b); const f = fillPrice(t.asks, stake()), p = f ?? t.ask; return p == null ? null : { price: p, thin: f == null, ask: t.ask, bid: t.bid, fee: feePerShare(p, m.fee), cost: p + feePerShare(p, m.fee) }; };
      return { up: mk(bu), dn: mk(bd), slug: m.slug };
    }

    // Load recent finished windows in one request (for the rolling Binance−Chainlink basis).
    async function history(n = 20) {
      const w0 = Math.floor(Date.now() / W) * W;
      const q = Array.from({ length: n }, (_, k) => `&slug=${slugFor(w0 - (k + 1) * W)}`).join('');
      const evs = await getJSON(`${GAMMA}/events?limit=${n + 5}${q}${bust()}`, 6000);
      for (const ev of evs || []) { const m = parseMarket(ev.markets && ev.markets[0], ev); if (m && m.slug) cache.set(+m.slug.split('-').pop() * 1000, m); }
    }

    return { state: st, refresh, refreshAfter, result, quote, sideBook, peek, history, cache };
  }

  /* Simulated market for the demo feed: Up priced from the distance to the open plus noise and a spread. */
  function simQuote(pUpFair, dir, t) {
    const noise = 0.03 * Math.sin(t / 7000) + 0.02 * Math.sin(t / 2300);
    const mid = Math.min(0.97, Math.max(0.03, pUpFair + noise));
    const p = Math.min(0.99, (dir > 0 ? mid : 1 - mid) + 0.01);
    const fee = feePerShare(p, DEFAULT_FEE);
    return { price: p, ask: p, bid: p - 0.02, fee, cost: p + fee, depth: 500, sim: true };
  }

  root.POLY = { createMarket, feePerShare, slugFor, simQuote, DEFAULT_FEE, parseMarket, sellPrice, buySharesPrice, fillPrice };
})(typeof window !== 'undefined' ? window : globalThis);
