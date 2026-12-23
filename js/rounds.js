/* BTC 15-minute market + recent round results (Dec 23 2026). Information only: no calls are made here.
 *
 *   ROUNDS.m15     -> { w, end, slug, ptb, up, dn, upBid, upAsk, dnBid, dnAsk, oneSided, t, err }
 *                     the current BTC 15m Up/Down market: price to beat (Chainlink, from Gamma once Polymarket
 *                     publishes it, about 30-60 s after the open) and UP/DOWN midpoints from the CLOB books.
 *   ROUNDS.results(kind) -> Map(windowStart -> 1 (UP won) | -1 (DOWN won)) for recent closed windows, kind '5m' | '15m'.
 *   ROUNDS.start(nowFn) / ROUNDS.stop()
 * Gamma is cached ~300 s by CloudFront, so every Gamma request carries a changing parameter.
 */
(function (root) {
  'use strict';
  const GAMMA = 'https://gamma-api.polymarket.com', CLOB = 'https://clob.polymarket.com';
  const SPAN = { '5m': 300e3, '15m': 900e3 };
  const num = v => { const x = typeof v === 'string' ? parseFloat(v) : v; return Number.isFinite(x) ? x : null; };
  const arr = v => { if (Array.isArray(v)) return v; try { return JSON.parse(v); } catch (e) { return null; } };
  async function getJSON(url, opt) {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 5000);
    try { const r = await fetch(url, { ...(opt || {}), signal: ctl.signal, cache: 'no-store' }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return await r.json(); }
    finally { clearTimeout(to); }
  }
  const slug = (kind, w) => `btc-updown-${kind}-${Math.floor(w / 1000)}`;
  async function events(slugs) {
    const q = slugs.map(s => `slug=${encodeURIComponent(s)}`).join('&');
    const d = await getJSON(`${GAMMA}/events?${q}&_=${Date.now()}`);
    return Array.isArray(d) ? d : [];
  }

  const m15 = { w: null, end: null, slug: null, ptb: null, up: null, dn: null, oneSided: false, t: null, err: null, tokens: null };
  const res = { '5m': new Map(), '15m': new Map() };
  let nowFn = () => Date.now(), timer = null, busy = false, lastMeta = 0, lastRes = 0;

  function sideOf(book) {
    const bids = (book && book.bids || []).map(x => +x.price).filter(Number.isFinite);
    const asks = (book && book.asks || []).map(x => +x.price).filter(Number.isFinite);
    const bid = bids.length ? Math.max(...bids) : null, ask = asks.length ? Math.min(...asks) : null;
    return { bid, ask, mid: bid != null && ask != null ? (bid + ask) / 2 : null };
  }

  async function tick() {
    if (busy || document.hidden) return;
    busy = true;
    try {
      const now = nowFn(), w = Math.floor(now / 900e3) * 900e3;
      if (m15.w !== w) Object.assign(m15, { w, end: w + 900e3, slug: slug('15m', w), ptb: null, up: null, dn: null, upBid: null, upAsk: null, dnBid: null, dnAsk: null, oneSided: false, tokens: null, t: null, err: null });
      // Market details: token ids, then the price to beat once it is published.
      if (!m15.tokens || (m15.ptb == null && now - lastMeta > 8000)) {
        lastMeta = now;
        const [e] = await events([m15.slug]);
        const m = e && e.markets && e.markets[0];
        if (m) {
          const outs = arr(m.outcomes) || [], ids = arr(m.clobTokenIds) || [];
          const iUp = outs.findIndex(o => /up/i.test(o)), iDn = outs.findIndex(o => /down/i.test(o));
          if (iUp >= 0 && iDn >= 0) m15.tokens = { up: ids[iUp], dn: ids[iDn] };
          const meta = e.eventMetadata || m.eventMetadata || {};
          m15.ptb = num(meta.priceToBeat);
        } else m15.err = 'no 15m market found';
      }
      if (m15.tokens) {
        const b = await getJSON(`${CLOB}/books`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([{ token_id: m15.tokens.up }, { token_id: m15.tokens.dn }]) });
        const byId = new Map((Array.isArray(b) ? b : []).map(x => [x.asset_id, x]));
        const u = sideOf(byId.get(m15.tokens.up)), d = sideOf(byId.get(m15.tokens.dn));
        // UP-equivalent midpoint from both books (the two books mirror each other).
        const ms = [u.mid, d.mid != null ? 1 - d.mid : null].filter(x => x != null);
        m15.up = ms.length ? ms.reduce((a, x) => a + x, 0) / ms.length : null;
        m15.dn = m15.up != null ? 1 - m15.up : null;
        m15.upBid = u.bid; m15.upAsk = u.ask; m15.dnBid = d.bid; m15.dnAsk = d.ask;
        m15.oneSided = (u.bid == null) !== (u.ask == null) || (d.bid == null) !== (d.ask == null);
        if (m15.up == null && m15.oneSided) m15.up = u.bid != null && u.bid >= 0.9 ? 0.995 : u.ask != null && u.ask <= 0.1 ? 0.005 : null;
        m15.t = nowFn(); m15.err = null;
      }
      // Results of recent rounds (every 60 s): last 8 five-minute and last 6 fifteen-minute windows.
      if (now - lastRes > 60000) {
        lastRes = now;
        const want = [];
        for (const [kind, n] of [['5m', 8], ['15m', 6]]) {
          const sp = SPAN[kind], cur = Math.floor(now / sp) * sp;
          for (let k = 1; k <= n; k++) { const w0 = cur - k * sp; if (!res[kind].has(w0)) want.push([kind, w0]); }
        }
        if (want.length) {
          const evs = await events(want.map(([k, w0]) => slug(k, w0)));
          for (const e of evs) {
            const m = e.markets && e.markets[0]; if (!m) continue;
            const mm = /btc-updown-(5m|15m)-(\d+)/.exec(e.slug || ''); if (!mm) continue;
            const outs = arr(m.outcomes) || [], px = (arr(m.outcomePrices) || []).map(Number);
            const iUp = outs.findIndex(o => /up/i.test(o));
            if (iUp < 0 || px.length < 2) continue;
            if (px[iUp] >= 0.99) res[mm[1]].set(+mm[2] * 1000, 1);
            else if (px[iUp] <= 0.01) res[mm[1]].set(+mm[2] * 1000, -1);
          }
          for (const kind of ['5m', '15m']) for (const k of res[kind].keys()) if (k < now - 6 * 3600e3) res[kind].delete(k);
        }
      }
    } catch (e) { m15.err = String(e.message || e); }
    finally { busy = false; }
  }
  function start(fn) { if (fn) nowFn = fn; if (!timer) { tick(); timer = setInterval(tick, 3000); } }
  function stop() { clearInterval(timer); timer = null; }
  root.ROUNDS = { m15, results: kind => res[kind], start, stop };
})(window);
