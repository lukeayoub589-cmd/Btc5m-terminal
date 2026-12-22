/* Market data: REST snapshots (1m/5m/15m/1h + order book), live WebSocket ticks,
 * server-clock sync, source failover, and an offline simulator for demo/preview.
 * Exposed as window.DATA.
 */
(function (root) {
  'use strict';

  const SOURCES = [
    { id: 'binance', name: 'Binance', rest: 'https://api.binance.com', ws: 'wss://stream.binance.com:9443/ws', kind: 'binance', sym: 'BTCUSDT' },
    { id: 'vision', name: 'Binance (data-api)', rest: 'https://data-api.binance.vision', ws: 'wss://data-stream.binance.vision/ws', kind: 'binance', sym: 'BTCUSDT' },
    { id: 'binanceus', name: 'Binance.US', rest: 'https://api.binance.us', ws: 'wss://stream.binance.us:9443/ws', kind: 'binance', sym: 'BTCUSDT' },
    { id: 'coinbase', name: 'Coinbase', rest: 'https://api.exchange.coinbase.com', ws: 'wss://ws-feed.exchange.coinbase.com', kind: 'coinbase', sym: 'BTC-USD' },
  ];
  const LIMITS = { '1m': 200, '5m': 300, '15m': 200, '1h': 120 };
  const GRAN = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600 };

  async function getJSON(url, ms = 4500) {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } finally { clearTimeout(to); }
  }

  // ---- source adapters -------------------------------------------------------
  const adapters = {
    binance: {
      async klines(src, tf, now) {
        const raw = await getJSON(`${src.rest}/api/v3/klines?symbol=${src.sym}&interval=${tf}&limit=${LIMITS[tf]}`);
        return raw.map(k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], bv: +k[9], closed: +k[6] < now }));
      },
      async book(src) {
        const b = await getJSON(`${src.rest}/api/v3/depth?symbol=${src.sym}&limit=100`, 3000);
        return bookImbalance(b.bids.map(x => [+x[0], +x[1]]), b.asks.map(x => [+x[0], +x[1]]));
      },
      async time(src) { const r = await getJSON(`${src.rest}/api/v3/time`, 2500); return +r.serverTime; },
      estimatedFlow: false,
    },
    coinbase: {
      async klines(src, tf, now) {
        const g = GRAN[tf];
        const raw = await getJSON(`${src.rest}/products/${src.sym}/candles?granularity=${g}`);
        // [time, low, high, open, close, volume], newest first
        return raw.slice(0, LIMITS[tf]).reverse().map(k => {
          const [t, l, h, o, c, v] = k.map(Number);
          const loc = h > l ? (c - l) / (h - l) : 0.5; // close location value as buy-pressure proxy
          return { t: t * 1000, o, h, l, c, v, bv: v * (0.2 + 0.6 * loc), closed: (t + g) * 1000 <= now };
        });
      },
      async book() { return null; },
      async time(src) { const r = await getJSON(`${src.rest}/time`, 2500); return Math.round(+r.epoch * 1000); },
      estimatedFlow: true,
    },
  };

  function bookImbalance(bids, asks) {
    if (!bids.length || !asks.length) return null;
    const mid = (bids[0][0] + asks[0][0]) / 2, band = mid * 0.0015;
    const b = bids.filter(x => x[0] >= mid - band).reduce((s, x) => s + x[1], 0);
    const a = asks.filter(x => x[0] <= mid + band).reduce((s, x) => s + x[1], 0);
    return { imbalance: b + a > 0 ? (b - a) / (b + a) : 0, bid: b, ask: a, mid };
  }

  function validate(c, tf, now) {
    if (!Array.isArray(c) || c.length < 60) throw new Error(`${tf}: too few candles`);
    for (let i = 1; i < c.length; i++) {
      const x = c[i];
      if (!(x.t > c[i - 1].t) || ![x.o, x.h, x.l, x.c, x.v].every(Number.isFinite) || x.h < x.l) throw new Error(`${tf}: bad candle`);
    }
    const lag = now - c[c.length - 1].t;
    if (lag > GRAN[tf] * 1000 * 2 + 60000) throw new Error(`${tf}: feed is behind`);
    return c;
  }

  // ---- feed controller -------------------------------------------------------
  function createFeed({ onTick, onStatus }) {
    let srcIdx = 0, offset = 0, lastSync = 0, ws = null, wsSrc = null, wsRetry = 0;
    let live = { price: null, t: 0 }, demo = null, failStreak = 0, sinceFallback = 0;
    const now = () => Date.now() + offset;

    async function syncClock(src) {
      if (Date.now() - lastSync < 60000) return;
      try {
        const t0 = Date.now(); const st = await adapters[src.kind].time(src); const t1 = Date.now();
        offset = st - (t0 + t1) / 2; lastSync = Date.now();
      } catch (e) { /* keep previous offset */ }
    }

    async function fromSource(src, primary) {
      const A = adapters[src.kind];
      if (primary) await syncClock(src); // don't spend the refresh budget syncing clocks on fallbacks
      const n = now();
      const [m1, m5, m15, h1, book] = await Promise.all([
        A.klines(src, '1m', n), A.klines(src, '5m', n), A.klines(src, '15m', n), A.klines(src, '1h', n),
        A.book(src).catch(() => null),
      ]);
      [['1m', m1], ['5m', m5], ['15m', m15], ['1h', h1]].forEach(([tf, c]) => validate(c, tf, n));
      // Prefer the live tick if it is newer than the REST snapshot.
      const restPx = m1[m1.length - 1].c;
      let price = restPx, priceTime = n;
      if (live.price && n - live.t < 5000 && wsSrc === src.id) { price = live.price; priceTime = live.t; }
      return { m1, m5, m15, h1, book, price, priceTime, source: src, estimatedFlow: A.estimatedFlow };
    }

    async function snapshot() {
      if (demo) return demo.snapshot(now());
      // Periodically retry the primary source after failing over.
      if (srcIdx > 0 && ++sinceFallback >= 240) { srcIdx = 0; sinceFallback = 0; } // geo-blocked primary: retry hourly, not every 5 min
      const errors = [];
      for (let k = 0; k < SOURCES.length; k++) {
        const idx = (srcIdx + k) % SOURCES.length;
        const src = SOURCES[idx];
        try {
          const d = await fromSource(src, k === 0);
          if (idx !== srcIdx) { srcIdx = idx; sinceFallback = 0; lastSync = 0; }
          failStreak = 0;
          ensureWs(src);
          onStatus && onStatus({ ok: true, source: src.name, kind: 'live', offset });
          return d;
        } catch (e) { errors.push(`${src.name}: ${e.message || e}`); }
      }
      failStreak++;
      onStatus && onStatus({ ok: false, kind: 'error', errors, failStreak });
      const err = new Error('All live sources failed'); err.errors = errors; err.failStreak = failStreak; throw err;
    }

    function ensureWs(src) {
      if (ws && wsSrc === src.id && ws.readyState <= 1) return;
      const old = ws; ws = null;
      try { old && old.close(); } catch (e) {}
      wsSrc = src.id;
      try {
        if (src.kind === 'binance') {
          ws = new WebSocket(`${src.ws}/${src.sym.toLowerCase()}@aggTrade`);
          let lastEmit = 0;
          ws.onmessage = m => {
            let x; try { x = JSON.parse(m.data); } catch (e) { return; } const p = +x.p;
            if (!Number.isFinite(p)) return;
            live = { price: p, t: now() };
            if (live.t - lastEmit > 250) { lastEmit = live.t; onTick && onTick(p, live.t); }
          };
        } else {
          ws = new WebSocket(src.ws);
          const sock = ws;
          ws.onopen = () => { try { sock.send(JSON.stringify({ type: 'subscribe', product_ids: [src.sym], channels: ['ticker'] })); } catch (e) {} };
          ws.onmessage = m => {
            let x; try { x = JSON.parse(m.data); } catch (e) { return; } if (x.type !== 'ticker') return;
            const p = +x.price; if (!Number.isFinite(p)) return;
            live = { price: p, t: now() }; onTick && onTick(p, live.t);
          };
        }
        const me = ws;
        const prevOpen = me.onopen;
        me.onopen = () => { wsRetry = 0; prevOpen && prevOpen(); };
        me.onclose = () => {
          if (demo || ws !== me) return; // replaced or demo mode: let it go
          ws = null;
          setTimeout(() => { if (!demo && !ws) ensureWs(SOURCES[srcIdx]); }, Math.min(30000, 1000 * 2 ** wsRetry++));
        };
        me.onerror = () => { try { me.close(); } catch (e) {} };
      } catch (e) { ws = null; }
    }

    function startDemo(reason) {
      if (demo) return;
      const old = ws; ws = null; wsSrc = null; offset = 0;
      try { old && old.close(); } catch (e) {}
      demo = createSim(Date.now());
      demo.reason = reason;
      demo.onTick = (p, t) => onTick && onTick(p, t);
      onStatus && onStatus({ ok: true, kind: 'demo', source: 'Simulated feed', reason });
    }
    function stopDemo() { if (demo) { demo.stop(); demo = null; } }

    return { snapshot, now, startDemo, stopDemo, isDemo: () => !!demo, sources: SOURCES };
  }

  // ---- simulator (demo / offline preview) -----------------------------------
  // Random walk with volatility clustering and drifting regimes, aggregated into 1m/5m/15m/1h.
  function createSim(start) {
    let seed = 1337 + (start % 1000);
    const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
    const gauss = () => { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    const MIN = 60000;
    let price = 97000, vol = 0.0007, drift = 0;
    const m1 = [];
    const t0 = Math.floor(start / MIN) * MIN - 7200 * MIN;
    const stepMinute = t => {
      if (rnd() < 0.02) drift = (rnd() - 0.5) * 0.0006;
      vol = Math.max(0.0003, Math.min(0.003, vol * (1 + 0.15 * gauss())));
      const o = price; let h = o, l = o, c = o;
      for (let s = 0; s < 6; s++) { c *= Math.exp(drift / 6 + vol / Math.sqrt(6) * gauss()); h = Math.max(h, c); l = Math.min(l, c); }
      price = c;
      const v = 20 + 400 * vol * 100 * (0.5 + rnd());
      const bv = v * Math.min(0.95, Math.max(0.05, 0.5 + 40 * (c - o) / o * 100 + 0.1 * gauss()));
      m1.push({ t, o, h, l, c, v, bv, closed: true });
    };
    for (let t = t0; t < Math.floor(start / MIN) * MIN; t += MIN) stepMinute(t);
    let cur = null;
    const ensureCur = n => {
      const t = Math.floor(n / MIN) * MIN;
      if (!cur || cur.t !== t) {
        if (cur) { cur.closed = true; m1.push(cur); }
        while (m1.length && m1[m1.length - 1].t + MIN < t) stepMinute(m1[m1.length - 1].t + MIN);
        cur = { t, o: price, h: price, l: price, c: price, v: 0, bv: 0, closed: false };
      }
    };
    const sim = { reason: '', onTick: null };
    const timer = setInterval(() => {
      const n = Date.now(); ensureCur(n);
      if (rnd() < 0.003) drift = (rnd() - 0.5) * 0.0006;
      const r = drift / 60 + vol / Math.sqrt(60) * gauss();
      price *= Math.exp(r);
      cur.c = price; cur.h = Math.max(cur.h, price); cur.l = Math.min(cur.l, price);
      const dv = 0.5 + rnd() * 3; cur.v += dv; cur.bv += dv * (r > 0 ? 0.65 : 0.35);
      sim.onTick && sim.onTick(price, n);
    }, 1000);
    const agg = (src, ms, n) => {
      const out = new Map();
      for (const x of src) {
        const t = Math.floor(x.t / ms) * ms;
        const a = out.get(t);
        if (!a) out.set(t, { t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v, bv: x.bv, closed: t + ms <= n });
        else { a.h = Math.max(a.h, x.h); a.l = Math.min(a.l, x.l); a.c = x.c; a.v += x.v; a.bv += x.bv; }
      }
      return [...out.values()];
    };
    sim.snapshot = n => {
      ensureCur(n);
      const all = [...m1.slice(-7200), { ...cur }];
      return {
        m1: all.slice(-200), m5: agg(all, 300000, n).slice(-300), m15: agg(all, 900000, n).slice(-200),
        h1: agg(all, 3600000, n).slice(-120), book: cur.v > 5 ? { imbalance: Math.max(-1, Math.min(1, (cur.bv / cur.v - 0.5) * 2)) } : null,
        price, priceTime: n, source: { name: 'Simulated feed', id: 'demo' }, estimatedFlow: false, demo: true,
      };
    };
    sim.stop = () => clearInterval(timer);
    return sim;
  }

  root.DATA = { createFeed, createSim, SOURCES, bookImbalance };
})(typeof window !== 'undefined' ? window : globalThis);
