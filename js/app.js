/* App controller: 15-second evaluation loop aligned to the clock, live ticks, mode toggle,
 * persistence, demo fallback, and wiring between DATA, ENGINE and UI. */
(function () {
  'use strict';
  const E = window.ENGINE, U = window.UI, D = window.DATA, P = window.POLY;
  const $ = id => document.getElementById(id);
  const REFRESH = 15000;
  const KEY = 'btc5m.terminal.v1';

  const store = {
    load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } },
    save(o) { try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) { /* storage unavailable */ } },
  };
  const saved = store.load();
  const app = {
    mode: saved.mode === 'scalp' ? 'scalp' : 'standard',
    tf: ['m1', 'm5', 'm15'].includes(saved.tf) ? saved.tf : 'm5',
    data: null, ev: null, nextAt: 0, busy: false, demoCycles: 0, livePx: null, dayOpen: null, lastErr: null,
    minEdge: Number.isFinite(+saved.minEdge) ? +saved.minEdge : 1, stake: +saved.stake > 0 ? +saved.stake : 10, alerts: !!saved.alerts,
  };
  $('minEdge').value = app.minEdge; $('stake').value = app.stake;
  const mgr = E.createManager({ history: saved.history || [], active: saved.active && saved.active.status === 'live' ? saved.active : null });
  setTimeout(() => { updateCalib(); U.renderHistory(mgr); }, 0);
  // Simulated signals are never saved, so they can't pollute live stats after a reload.
  const persist = () => { const a = mgr.state.active; store.save({ mode: app.mode, tf: app.tf, history: mgr.state.history.filter(h => !h.demo), active: a && !a.demo ? a : null, mktUp: $('mktUp').value, minEdge: app.minEdge, stake: app.stake, alerts: app.alerts }); };
  if (saved.mktUp) $('mktUp').value = saved.mktUp;

  const feed = D.createFeed({
    onTick(p, t) {
      app.livePx = p; app.tickAt = Date.now();
      renderPrice();
      if (mgr.tick(p, t)) { U.toast(`Signal invalidated: price through ${U.px(mgr.state.active.inv)}`, 'down'); persist(); renderAll(); }
    },
    onStatus(s) {
      const dot = $('feedDot'), txt = $('feedTxt');
      if (s.kind === 'live') { dot.className = 'dot live'; txt.textContent = `${s.source} · live`; $('errBanner').classList.remove('show'); }
      else if (s.kind === 'demo') { dot.className = 'dot demo'; txt.textContent = 'Simulated feed'; $('demoBanner').classList.add('show'); $('errBanner').classList.remove('show'); }
      else { dot.className = 'dot err'; txt.textContent = 'Feed error, retrying'; }
    },
  });

  // ---------------------------------------------------------------- Polymarket odds + Chainlink settlement price
  const market = P.createMarket({ stake: () => app.stake, onUpdate: () => renderMarket() });

  // Chainlink numbers come from Polymarket itself: the window's priceToBeat, or the previous window's finalPrice.
  // Price to beat, best source first:
  //  1. official: Polymarket's published priceToBeat (or the previous window's finalPrice) from Gamma;
  //     usually out 1-5 minutes after the open.
  //  2. polymarket: polymarket.com's own live endpoint (what its page shows at the open). It sends no CORS
  //     header, so browsers on other sites normally can't read it; tried once, then skipped.
  //  3. estimate: Chainlink's price to beat is a 60 s TWAP ending at the open. Binance 1 s closes averaged
  //     over the same 60 s, minus the rolling median gap between that average and the official value over
  //     the last 20 windows. Checked on 40 recent windows: median error $1.8, 90% within $3.4, max $6.2.
  function refOpen(wStart) {
    const m = market.cache.get(wStart), pv = market.cache.get(wStart - 300000);
    if (m && m.priceToBeat) return { v: m.priceToBeat, src: 'chainlink', err: 0 };
    if (pv && pv.finalPrice) return { v: pv.finalPrice, src: 'chainlink', err: 0 };
    const lv = app.pmLive.get(wStart);
    if (lv) return { v: lv, src: 'polymarket', err: 0 };
    const tw = app.twap.get(wStart), rb = twapBasis();
    if (tw && rb) return { v: tw - rb.med, src: 'estimate', err: Math.max(5, 2 * rb.mad) };
    return null;
  }
  app.twap = new Map(); app.pmLive = new Map(); app.pmLiveOff = false;
  const BN_REST = 'https://data-api.binance.vision/api/v3/klines';
  async function loadTwap(w) {
    if (app.twap.has(w) || Date.now() < w) return;
    const r = await fetch(`${BN_REST}?symbol=BTCUSDT&interval=1s&startTime=${w - 60000}&endTime=${w - 1}&limit=60`);
    const k = await r.json();
    if (Array.isArray(k) && k.length >= 30) app.twap.set(w, k.reduce((s, x) => s + +x[4], 0) / k.length);
  }
  async function loadPmLive(w) {
    if (app.pmLiveOff || app.pmLive.has(w)) return;
    const iso = t => new Date(t).toISOString().replace('.000Z', 'Z');
    try {
      const r = await fetch(`https://polymarket.com/api/crypto/crypto-price?symbol=BTC&eventStartTime=${iso(w)}&variant=fiveminute&endDate=${iso(w + 300000)}&twapEnabled=true&twapLookbackSeconds=60`);
      const j = await r.json();
      if (Number.isFinite(j.openPrice) && j.openPrice > 1000) app.pmLive.set(w, j.openPrice);
    } catch (e) { app.pmLiveOff = true; }
  }
  // Rolling gap between the Binance 60 s average before each open and the official price to beat.
  function twapBasis() {
    const xs = [];
    for (const [w, tw] of app.twap) {
      const m = market.cache.get(w), pv = market.cache.get(w - 300000);
      const p = (m && m.priceToBeat) || (pv && pv.finalPrice);
      if (p) xs.push([w, tw - p]);
    }
    xs.sort((a, b) => b[0] - a[0]);
    const v = xs.slice(0, 20).map(x => x[1]);
    if (v.length < 5) return null;
    const med = a => { const s = [...a].sort((x, y) => x - y), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
    const m = med(v);
    return { med: m, mad: med(v.map(x => Math.abs(x - m))), n: v.length };
  }
  // Live Chainlink isn't public any more, so the settlement price is estimated as Binance minus the
  // Binance−Chainlink basis measured at this window's open.
  function buildRef(d, now) {
    if (feed.isDemo()) return null;
    const w = E.windowInfo(now).start, r = refOpen(w);
    const c5 = d.m5.find(x => x.t === w);
    app.ptb = r ? { w, ...r } : null;
    if (!r || !c5) return null;
    // Estimated Chainlink now = Binance now − basis. One window's basis is a single noisy sample (Chainlink
    // updates on deviation, so its open can lag), so use the rolling median when 5+ windows are known.
    app.basisNow = c5.o - r.v;
    const rb = rollingBasis();
    app.basis = rb && rb.n >= 5 ? rb.med : app.basisNow;
    return { open: r.v, price: d.price - app.basis, src: r.src, err: r.err };
  }
  const settleRef = {
    official: w => { const m = market.cache.get(w); return m && m.winner ? m.winner : null; },
    chainlink: w => {
      const r = refOpen(w), m = market.cache.get(w), nx = market.cache.get(w + 300000);
      const close = (m && m.finalPrice) || (nx && nx.priceToBeat) || null;
      return r && r.src === 'chainlink' && close ? { open: r.v, close } : null; // never settle on an estimate
    },
  };

  // Quotes for both sides. Live order book first, then the manual UP price, then (simulator only) a synthetic book.
  function quotes(ev, now) {
    if (feed.isDemo()) {
      if (!ev || ev.pUp == null) return null;
      const fair = 0.5 + (ev.pUp - 0.5) * 0.5; // the simulated market only half-prices our signal
      return { up: { ...P.simQuote(fair, 1, now), src: 'sim' }, dn: { ...P.simQuote(fair, -1, now), src: 'sim' } };
    }
    const st = market.state;
    if (st.ok && now - st.t < 20000) {
      const up = market.quote(1), dn = market.quote(-1);
      if (up || dn) return { up: up && { ...up, src: 'live' }, dn: dn && { ...dn, src: 'live' } };
    }
    const v = parseFloat($('mktUp').value);
    if (Number.isFinite(v) && v > 0 && v < 100) {
      const mk = p => ({ price: p, fee: P.feePerShare(p), cost: p + P.feePerShare(p), src: 'manual' });
      return { up: mk(v / 100), dn: mk(1 - v / 100) };
    }
    return null;
  }
  function evaluate(d, now) {
    const rb = rollingBasis();
    d.calib = app.calib.k; d.basisMad = rb ? rb.mad : 0;
    const ev = E.evaluate(d, app.mode, now);
    const q = quotes(ev, now);
    E.applyEdge(ev, q ? (ev.dir > 0 ? q.up : q.dn) : null, Math.max(0.5, app.minEdge) / 100);
    // Data-age gate: no new call if the last Binance trade or Polymarket book is more than 10 s old.
    if (!feed.isDemo()) {
      const ages = feedAges(now);
      const ok = ages.trade < 10 && ages.book < 10;
      ev.gates.push({ id: 'feeds', label: 'Price and odds fresh', ok, detail: `trade ${fmtAge(ages.trade)} · book ${fmtAge(ages.book)}` });
      const ptbOk = ev.window.openSrc !== 'binance';
      ev.gates.push({ id: 'ptb', label: 'Price to beat known', ok: ptbOk, detail: ptbOk ? ev.window.openSrc : 'loading Polymarket data' });
      ev.blocked = ev.gates.filter(g => !g.ok);
      ev.actionable = ev.actionable && ok && ptbOk;
      ev.bias = ev.actionable ? (ev.dir > 0 ? 'UP' : 'DOWN') : 'NEUTRAL';
    }
    return ev;
  }
  const fmtAge = s => !Number.isFinite(s) ? '—' : s < 10 ? `${s.toFixed(1)}s` : `${Math.round(s)}s`;
  function feedAges(now) {
    return { trade: app.tickAt ? (Date.now() - app.tickAt) / 1000 : Infinity, book: market.state.ok && market.state.t ? (now - market.state.t) / 1000 : Infinity };
  }

  // Rolling Binance−Chainlink basis: median (and median abs deviation) of Binance 5m open − Polymarket's
  // priceToBeat over the last 20 windows that have both.
  function rollingBasis() {
    if (!app.data || feed.isDemo()) return null;
    const xs = [];
    for (const [w, m] of market.cache) {
      if (!m || !m.priceToBeat) continue;
      const c = app.data.m5.find(x => x.t === w);
      if (c) xs.push([w, c.o - m.priceToBeat]);
    }
    xs.sort((a, b) => b[0] - a[0]);
    const v = xs.slice(0, 20).map(x => x[1]);
    if (v.length < 3) return null;
    const med = a => { const s = [...a].sort((x, y) => x - y), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
    const m = med(v);
    return { med: m, mad: med(v.map(x => Math.abs(x - m))), n: v.length };
  }

  // Adaptive calibration: blend the held-out multiplier (1.8×) with what the last 80 settled live calls
  // imply, weighted by sample size (n / (n + 60)), and hard-bounded to 1.4–2.2×.
  app.calib = { k: 1.8, n: 0, h: null };
  function updateCalib() {
    const S = mgr.state.history.filter(h => !h.demo && (h.result === 'win' || h.result === 'loss') && h.mEdge > 0).slice(-80);
    const n = S.length;
    if (n < 10) { app.calib = { k: 1.8, n, h: n ? S.filter(h => h.result === 'win').length / n : null }; return; }
    const h = S.filter(x => x.result === 'win').length / n, me = S.reduce((a, x) => a + x.mEdge, 0) / n;
    const kObs = (h - 0.5) / Math.max(me, 0.01), wt = n / (n + 60);
    app.calib = { k: Math.min(2.2, Math.max(1.4, 1.8 * (1 - wt) + kObs * wt)), n, h };
    window.APP_CALIB = app.calib;
  }
  function renderMarket() {
    const now = feed.now();
    const ev = app.ev && app.ev.window.start === E.windowInfo(now).start ? app.ev : null;
    const q = quotes(ev, now);
    const st = market.state;
    let status;
    if (feed.isDemo()) status = { kind: 'warn', text: 'simulated odds' };
    else if (st.ok && now - st.t < 20000) status = { kind: 'live', text: `live · ${Math.max(0, Math.round((now - st.t) / 1000))}s` };
    else if (q) status = { kind: 'warn', text: 'manual price' };
    else if (st.err) status = { kind: 'err', text: 'odds unavailable' };
    else status = { kind: 'warn', text: 'connecting…' };
    U.renderMarket(ev ? ev.pUp : null, q, status, app.minEdge / 100, st.market && st.market.slug);
    const m = st.market;
    const parts = [];
    if (ev && ev.window.openSrc === 'estimate') parts.push(`Price to beat estimated (official not published yet): Binance 60 s average before the open − typical gap, ±$${Math.round(ev.window.openErr)}`);
    if (ev && ev.window.openSrc === 'polymarket') parts.push('Price to beat from polymarket.com live');
    if (ev && ev.window.openSrc === 'chainlink' && app.basis != null) parts.push(`Chainlink open from Polymarket · Binance ${app.basisNow >= 0 ? '+' : '−'}$${Math.abs(app.basisNow).toFixed(0)} vs Chainlink at this open`);
    const rb = rollingBasis();
    if (rb) parts.push(`Basis (median of ${rb.n}) ${rb.med >= 0 ? '+' : '−'}$${Math.abs(rb.med).toFixed(0)} ± $${rb.mad.toFixed(0)} · ${rb.mad < 8 ? 'stable' : rb.mad < 20 ? 'moderate' : 'unstable, price-to-beat filter widened'}`);
    else if (!feed.isDemo()) parts.push('Chainlink open not published yet: using Binance open');
    if (m) parts.push(`fee ${m.fee.rate}×(p(1−p))${m.fee.exponent !== 1 ? '^' + m.fee.exponent : ''}${m.fee.source === 'default' ? ' (default)' : ''}`);
    if (st.err && !feed.isDemo()) parts.push(`odds error: ${st.err}`);
    $('pmFoot').textContent = parts.join(' · ') || 'Prices are what a taker pays for your stake, plus the taker fee. Edge = calibrated win chance − cost.';
  }

  // Ask Polymarket for official results of finished windows (once a minute per window, up to 3 hours back).
  const lastAsk = new Map();
  function fetchResults(now) {
    if (feed.isDemo()) return;
    const want = new Set(mgr.state.history.filter(h => !h.demo && h.resSrc !== 'polymarket' && h.result !== 'n/a' && now > h.wStart + 315000 && now < h.wStart + 3 * 3600e3).map(h => h.wStart));
    for (const w of want) {
      if (now - (lastAsk.get(w) || 0) < 60000) continue;
      lastAsk.set(w, now);
      market.result(w).then(() => {
        if (mgr.resolve(app.data && app.data.m5, feed.now(), settleRef)) { persist(); U.renderHistory(mgr); }
      });
    }
  }

  // ---------------------------------------------------------------- alerts (A/A+ calls in the first 45 s)
  let actx = null;
  // Alert tone: a synthesized bird "tweet", two quick chirps that sweep down in pitch, like the classic
  // phone tweet tone. It's generated in the browser, with no audio file. The same tone plays for UP and DOWN.
  function beep() {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      const chirp = (t, f0, f1, len) => {
        const o = actx.createOscillator(), g = actx.createGain(), vib = actx.createOscillator(), vg = actx.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + len);
        vib.frequency.value = 38; vg.gain.value = 140; vib.connect(vg); vg.connect(o.frequency); // warble
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.3, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
        o.connect(g); g.connect(actx.destination);
        o.start(t); vib.start(t); o.stop(t + len + 0.01); vib.stop(t + len + 0.01);
      };
      const t = actx.currentTime + 0.02;
      chirp(t, 4200, 2600, 0.07); chirp(t + 0.09, 4600, 2800, 0.08);
      chirp(t + 0.30, 4200, 2600, 0.07); chirp(t + 0.39, 4600, 2800, 0.09);
    } catch (e) { /* audio blocked */ }
  }
  function fireAlert(s) {
    if (!app.alerts || !(s.grade === 'A+' || s.grade === 'A') || s.elapsed > 45) return;
    const side = s.dir > 0 ? 'UP' : 'DOWN';
    beep();
    try { navigator.vibrate && navigator.vibrate([120, 60, 120]); } catch (e) {}
    const body = `Grade ${s.grade} · ${s.conf}% · ${s.cost ? `pay ${(100 * s.cost).toFixed(1)}¢, edge +${(100 * s.edge).toFixed(1)}¢` : 'no odds'} · ${Math.max(0, 45 - s.elapsed)}s of entry window left${s.demo ? ' (simulated)' : ''}`;
    try { if ('Notification' in window && Notification.permission === 'granted') { const n = new Notification(`BTC 5m: ${side}`, { body, tag: 'btc5m', renotify: true }); n.onclick = () => { window.focus(); n.close(); }; setTimeout(() => n.close(), 45000); } } catch (e) {}
    const t0 = document.title; document.title = `● ${side} ${s.grade}`; setTimeout(() => { document.title = t0; }, 45000);
  }
  function renderAlertBtn() { $('alertBtn').setAttribute('aria-pressed', String(app.alerts)); $('alertTxt').textContent = app.alerts ? 'Alerts on' : 'Alerts off'; }
  $('alertBtn').addEventListener('click', async () => {
    app.alerts = !app.alerts; renderAlertBtn(); persist();
    if (!app.alerts) return;
    beep(); // also unlocks audio on this user gesture
    if ('Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch (e) {} }
    const np = 'Notification' in window ? Notification.permission : 'unsupported';
    U.toast(np === 'granted' ? 'Alerts on: sound + browser notification for A/A+ calls in the first 45s' : 'Alerts on: sound only (browser notifications are blocked)');
  });
  renderAlertBtn();

  // ---------------------------------------------------------------- render helpers
  let prevPx = null;
  function renderPrice() {
    const p = app.livePx ?? (app.data && app.data.price);
    if (p == null) return;
    const el = $('px');
    el.textContent = p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (prevPx != null && p !== prevPx) el.style.color = p > prevPx ? 'var(--up)' : 'var(--down)';
    prevPx = p;
    const rb = feed.isDemo() ? null : rollingBasis();
    const b = feed.isDemo() ? null : (rb && rb.n >= 5 ? rb.med : app.basis ?? latestBasis());
    $('pxCl').textContent = b == null ? '' : `≈ ${U.px(p - b)} on Polymarket (Chainlink)`;
    clearTimeout(renderPrice._t); renderPrice._t = setTimeout(() => { el.style.color = ''; }, 500);
    if (app.ev) {
      const open = app.ev.window.start === E.windowInfo(feed.now()).start ? (app.ev.window.bnOpen ?? app.ev.window.open) : null; // header shows Binance vs Binance open
      const c = $('pxChg');
      if (open) { const d = p - open; c.textContent = `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)} vs open`; c.className = 'chg ' + (d >= 0 ? 'up' : 'down'); }
      else c.textContent = '';
    }
  }

  function renderAll() {
    const now = feed.now();
    U.renderSignal(app.ev, mgr, now);
    U.renderWindow(app.ev, app.mode, now, app.livePx);
    if (app.ev) { U.renderGates(app.ev); U.renderFactors(app.ev); U.renderScalps(app.ev); }
    U.renderHistory(mgr);
    renderMarket();
    drawChart();
  }
  function drawChart() { U.drawChart($('chart'), app.data, app.ev, app.tf, app.livePx, mgr.state.active); }

  // ---------------------------------------------------------------- evaluation loop
  async function cycle(manual) {
    if (app.busy) return;
    app.busy = true; $('refreshBtn').classList.add('busy');
    try {
      // While on the simulator, quietly probe the live feed every 4th cycle and switch back if it answers.
      if (feed.isDemo() && !manual && ++app.demoCycles % 4 === 0 && location.hash !== '#demo') {
        feed.stopDemo();
        try { await feed.snapshot(); $('demoBanner').classList.remove('show'); if (mgr.state.active && mgr.state.active.demo) mgr.state.active = null; }
        catch (err) { feed.startDemo('live sources unreachable'); }
      }
      // Candles and the Polymarket book are fetched together; the book has 3.5 s before we go on without it.
      const mk = feed.isDemo() ? null : Promise.race([market.refresh(feed.now()), new Promise(r => setTimeout(r, 3500))]);
      const d = await feed.snapshot();
      await mk;
      // At the open, the price-to-beat estimate needs the 60 s average that just closed: wait up to 2 s for it.
      if (!d.demo) { const w0 = E.windowInfo(feed.now()).start; if (!app.twap.has(w0)) await Promise.race([loadTwap(w0).catch(() => {}), new Promise(r => setTimeout(r, 2000))]); }
      const now = feed.now();
      if (app.livePx && !d.demo && now - d.priceTime < 5000) d.price = app.livePx;
      if (!d.demo && (!app.tickAt || Date.now() - app.tickAt > 2000)) app.tickAt = Date.now(); // REST price is fresh too
      d.ref = buildRef(d, now);
      app.data = d;
      app.ev = evaluate(d, now);
      const events = mgr.step(app.ev, now);
      if (mgr.resolve(d.m5, now, d.demo ? null : settleRef)) updateCalib();
      fetchResults(now);
      if (events.includes('issued')) {
        const s = mgr.state.active;
        U.toast(`${s.dir > 0 ? 'UP' : 'DOWN'} · grade ${s.grade} · ${s.conf}%${s.cost ? ` · pay ${(100 * s.cost).toFixed(1)}¢ (edge +${(100 * s.edge).toFixed(1)}¢)` : ''} · invalidates ${U.px(s.inv)}`, s.dir > 0 ? 'up' : 'down');
        fireAlert(s);
        // Second paper fill: re-read the book ~600 ms later, as if your order arrived with that delay.
        if (!s.demo) setTimeout(() => market.refresh(feed.now()).then(() => { const q = market.quote(s.dir); if (q) { s.lagCost = q.cost; persist(); U.renderHistory(mgr); } }), 600);
      } else if (events.includes('invalidated')) U.toast(`Signal invalidated: ${mgr.state.active.endReason}`, 'down');
      persist();
      app.lastErr = null;
      renderAll(); renderPrice();
      const card = $('signalCard'); card.classList.remove('pulse'); void card.offsetWidth; card.classList.add('pulse');
    } catch (e) {
      app.lastErr = e;
      console.warn('[cycle]', e.errors || e);
      if ((e.failStreak >= 2 || !app.data) && !feed.isDemo()) {
        feed.startDemo('live sources unreachable');
        app.busy = false;
        await cycle();
        return;
      }
      if (!feed.isDemo()) {
        $('errTxt').textContent = `Live data failed (${(e.errors || [e.message]).slice(0, 2).join('; ')}). Retrying on the next tick; the signal is held as stale.`;
        $('errBanner').classList.add('show');
      }
      if (app.ev) renderAll();
    } finally {
      app.busy = false; $('refreshBtn').classList.remove('busy');
      schedule();
    }
  }

  // Align evaluations to :00, :15, :30, :45 of exchange time so every client agrees on the window.
  let timer = null;
  function schedule() {
    clearTimeout(timer);
    const now = feed.now();
    // Every 15 s normally; every 5 s during the first 50 s of a window (when calls can fire) and the first
    // check of a window runs 1.2 s after the open, once the last pre-open second of Binance data is out.
    const w = E.windowInfo(now), step = w.elapsed < 50 && !feed.isDemo() ? 5000 : REFRESH;
    let next = Math.ceil((now + 500) / step) * step + 250;
    if (next >= w.end) next = w.end + 1200;
    app.nextAt = next; app.step = step;
    timer = setTimeout(cycle, app.nextAt - now);
  }

  // 1-second UI clock: refresh ring, window countdown, confidence decay.
  setInterval(() => {
    const now = feed.now();
    const left = Math.max(0, app.nextAt - now);
    $('refreshTxt').textContent = `${Math.ceil(left / 1000)}s`;
    $('refreshArc').style.strokeDashoffset = String(62.83 * (1 - left / (app.step || REFRESH)));
    U.renderSignal(app.ev, mgr, now);
    U.renderWindow(app.ev, app.mode, now, app.livePx);
    // Expire/close the active signal on the clock too, not only on refresh.
    const a = mgr.state.active;
    if (a && a.status === 'live') {
      const dk = E.decay((now - a.t) / 1000, a.mode);
      if (dk.phase === 'expired' || now >= a.wStart + 300000) { a.status = 'expired'; a.endT = now; a.endReason = dk.phase === 'expired' ? 'decayed' : 'window closed'; persist(); U.renderHistory(mgr); }
    }
  }, 1000);
  setInterval(drawChart, 2000);

  // ---------------------------------------------------------------- action panel (what to do right now)
  // Highest price worth paying: p + fee(p) = win chance − min edge, with fee = r·p·(1−p).
  function maxPrice(pWin, r) {
    const T = pWin - app.minEdge / 100;
    if (T <= 0) return null;
    if (!(r > 0)) return Math.min(0.99, T);
    const disc = (1 + r) ** 2 - 4 * r * T;
    return disc < 0 ? null : Math.min(0.99, ((1 + r) - Math.sqrt(disc)) / (2 * r));
  }
  const cents = x => x == null ? '—' : `${(100 * x).toFixed(0)}¢`;
  function renderAction() {
    const now = feed.now(), w = E.windowInfo(now), card = $('actionCard');
    const r = market.state.market ? market.state.market.fee.rate : P.DEFAULT_FEE.rate;
    const link = slug => { $('actBtn').href = slug ? `https://polymarket.com/event/${slug}` : 'https://polymarket.com/crypto/5M'; };
    let kind = 'wait', verb = 'WAIT', sub = '', max = null, nowTxt = '';
    const a = mgr.state.active;
    const live = a && a.status === 'live' && a.wStart === w.start ? a : null;
    const pv0 = app.preview && app.preview.w === w.end && w.remaining <= 40 ? app.preview.ev : null;
    const pv = app.readyLock && app.readyLock.w === w.end && w.remaining <= 40 ? app.readyLock.ev : pv0;
    // Through the open: keep the pre-open call and its max price on screen until the first evaluation of the new window lands.
    const carry = app.readyLock && app.readyLock.w === w.start && w.elapsed <= 45 && !(app.ev && app.ev.window.start === w.start && app.ev.t >= w.start) ? app.readyLock.ev : null;
    if (live) {
      const side = live.dir > 0 ? 'UP' : 'DOWN';
      const ev = app.ev && app.ev.window.start === w.start ? app.ev : null;
      const pWin = ev && ev.pUp != null ? (live.dir > 0 ? ev.pUp : 1 - ev.pUp) : live.pWin;
      max = pWin != null ? maxPrice(pWin, r) : null;
      const q = feed.isDemo() ? null : market.quote(live.dir);
      const px = q ? q.price : live.mktPx;
      nowTxt = px != null ? `now ${cents(px)}` : '';
      if (max != null && px != null && px > max) { kind = 'wait'; verb = `${side}: TOO LATE`; sub = `The price ran past what the edge is worth (${cents(px)} vs max ${cents(max)}). Don't chase it. Wait for the next window.`; }
      else { kind = live.dir > 0 ? 'buy-up' : 'buy-down'; verb = `BUY ${side}`; sub = `Grade ${live.grade} call for the ${new Date(w.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} window. Hold to the result; it settles in ${E.fmtClock(Math.ceil(w.remaining))}. Invalidated if BTC trades through ${U.px(live.inv)}.`; }
      link(market.state.market && market.state.market.slug);
    } else if (carry && carry.dir !== 0 && ['A+', 'A', 'B'].includes(carry.grade)) {
      // The window just opened: the market already switched; keep the pre-open call's max price up while the
      // first evaluation of the new window runs (it confirms or drops the call within a few seconds).
      const side = carry.dir > 0 ? 'UP' : 'DOWN';
      max = maxPrice(carry.pWinOpen, r);
      const q = feed.isDemo() ? null : market.quote(carry.dir);
      nowTxt = q ? `now ${cents(q.price)}` : '';
      const late = q && max != null && q.price > max;
      kind = late ? 'wait' : (carry.dir > 0 ? 'buy-up' : 'buy-down');
      verb = late ? `${side}: TOO LATE` : `OPEN: ${side}`;
      sub = late ? `The window opened and ${side} already costs more than the edge is worth. Don't chase it.` : `Window open ${Math.floor(w.elapsed)}s. Provisional grade ${carry.grade} from the pre-open read; confirming on live data now. Buy only at or below the max price.`;
      link(market.state.market && market.state.market.slug);
    } else if (pv && pv.dir !== 0 && ['A+', 'A', 'B'].includes(pv.grade)) {
      const side = pv.dir > 0 ? 'UP' : 'DOWN';
      max = maxPrice(pv.pWinOpen, r);
      const nq = app.nextQ && app.nextQ.w === w.end ? (pv.dir > 0 ? app.nextQ.up : app.nextQ.dn) : null;
      nowTxt = nq ? `now ${cents(nq.price)}` : '';
      const ok = nq && max != null && nq.price <= max;
      const pricey = nq && max != null && nq.price > max;
      kind = pricey ? 'wait' : 'ready'; verb = pricey ? `${side}: ALREADY PRICED IN` : `GET READY: ${side}`;
      sub = `Provisional grade ${pv.grade}${pv.held ? ' (signal softened slightly, still same side)' : ''} for the next window, which opens in ${Math.ceil(w.remaining)}s. ${ok ? `${side} is cheap enough right now, so you can buy before the open.` : pricey ? `The market already charges ${cents(nq.price)}, above the ${cents(max)} the edge is worth. Skip unless it drops back.` : 'Buy only at or below the max price.'} The price usually jumps within seconds of the open.`;
      link(app.nextQ && app.nextQ.slug);
    } else {
      const toNext = Math.max(0, w.remaining - 40);
      const why = app.ev && app.ev.window.start === w.start
        ? (w.elapsed > 45 ? 'Entries for this window are closed.' : app.ev.blocked.length ? `Blocked: ${app.ev.blocked.map(g => `${g.label.toLowerCase()}${g.detail ? ` (${g.detail})` : ''}`).join('; ')}.` : `Grade ${app.ev.grade} is too weak.`)
        : 'Evaluating…';
      sub = pv ? `${why} The next window (opens in ${Math.ceil(w.remaining)}s) looks weak: ${pv.dir === 0 ? 'no lean' : `${pv.dir > 0 ? 'UP' : 'DOWN'} grade ${pv.grade}`}. Likely no trade.`
        : `${why} Next look in ${E.fmtClock(Math.ceil(toNext))}: the call for the next window shows here 40 seconds before it opens.`;
      link(market.state.market && market.state.market.slug);
    }
    card.dataset.kind = kind;
    $('actVerb').textContent = verb; $('actSub').textContent = sub;
    $('actMaxLbl').textContent = max != null ? 'Pay up to' : 'Max price';
    $('actMax').textContent = cents(max); $('actNow').textContent = nowTxt;
    // Green while the ask is 2¢+ under the max price, amber within 2¢ of it, red above it.
    const nowPx = parseFloat((nowTxt.match(/[\d.]+/) || [])[0]) / 100;
    $('actMax').className = 'num ' + (max == null || !Number.isFinite(nowPx) ? '' : nowPx <= max - 0.02 ? 'ok' : nowPx <= max ? 'near' : 'over');
    // Pressure: taker buy share over the last 5 minutes (incl. the forming minute) and book imbalance.
    const d = app.data;
    if (d && d.m1 && d.m1.length > 5) {
      const k = d.m1.slice(-5), v = k.reduce((s, x) => s + x.v, 0), b = k.reduce((s, x) => s + x.bv, 0);
      const buy = v > 0 ? b / v : 0.5;
      $('pBuy').style.width = `${(100 * buy).toFixed(0)}%`;
      $('pTxt').textContent = `Buyers ${(100 * buy).toFixed(0)}% · sellers ${(100 - 100 * buy).toFixed(0)}%${d.book && Number.isFinite(d.book.imbalance) ? ` · book ${d.book.imbalance >= 0 ? '+' : '−'}${Math.abs(100 * d.book.imbalance).toFixed(0)}%` : ''}${d.estimatedFlow ? ' (est.)' : ''}`;
    }
  }
  setInterval(renderAction, 500);
  // Fast clock: the countdown and refresh ring tick 4× a second so they never trail the real time by up
  // to a second (a plain 1 s timer drifts and gets throttled on phones).
  setInterval(() => {
    const now = feed.now(), w = E.windowInfo(now);
    $('winLeft').textContent = E.fmtClock(Math.ceil(w.remaining - 0.05));
    if (app.lastWs !== w.start) { app.lastWs = w.start; if (!feed.isDemo()) market.refresh(now).then(renderMarket); }
    // Header: in the last 30 s, a compact countdown with the provisional next call and edge left at the current price.
    const hn = $('hdrNext'), pv = app.readyLock && app.readyLock.w === w.end ? app.readyLock.ev : null;
    if (pv && w.remaining <= 30 && pv.dir !== 0 && ['A+', 'A', 'B'].includes(pv.grade)) {
      const nq = app.nextQ && app.nextQ.w === w.end ? (pv.dir > 0 ? app.nextQ.up : app.nextQ.dn) : null;
      const e = nq ? pv.pWinOpen - nq.cost : null;
      hn.hidden = false; hn.className = 'hdr-next ' + (pv.dir > 0 ? 'up' : 'down');
      hn.textContent = `Next ${pv.dir > 0 ? 'UP' : 'DOWN'} ${pv.grade} · ${E.fmtClock(Math.ceil(w.remaining))}${e != null ? ` · edge ${e >= 0 ? '+' : '−'}${Math.abs(100 * e).toFixed(1)}¢` : ''}`;
    } else hn.hidden = true;
    if (!feed.isDemo()) {
      const a = feedAges(now), el = $('ages');
      el.hidden = false;
      el.textContent = `trade ${fmtAge(a.trade)} · book ${fmtAge(a.book)}`;
      el.className = 'ages num ' + (a.trade >= 10 || a.book >= 10 ? 'down' : a.trade >= 4 || a.book >= 6 ? 'amber' : 'mute');
    } else $('ages').hidden = true;
    $('refreshTxt').textContent = `${Math.ceil(Math.max(0, app.nextAt - now) / 1000)}s`;
  }, 250);

  // Next-window preview: in the last 20 s of a window, run the model as if the current minute had just
  // closed at the live price. The edge is priced in within the first minute of the new window, so this
  // gives you the likely call before it opens. A heads-up chime plays for a provisional A/A+.
  // Paper test of those pre-open calls at real asks (see preopen.js).
  const preopen = window.PREOPEN.create({ peek: w => market.peek(w), result: w => market.result(w), now: () => feed.now(), onChange: renderPreopen });
  function renderPreopen() {
    const s = preopen.stats(app.mode), f = x => x.n ? `${x.n} filled, ${x.wins} won, P&L ${x.pnl >= 0 ? '+' : '−'}$${Math.abs(x.pnl * 10).toFixed(2)} at $10 a call` : 'none filled yet';
    $('preTxt').textContent = `Pre-open paper test (${app.mode === 'scalp' ? 'Scalp' : 'Standard'}, ${s.late.n < window.PREOPEN.CALLS ? 'unproven' : 'sample complete'}): ${s.late.n}/${window.PREOPEN.CALLS} calls. ${s.logged} logged, ${s.settled} settled. At the real ask: ${f(s.first)}. 600 ms later: ${f(s.late)}.`;
  }
  $('preCsv').addEventListener('click', async () => { try { await navigator.clipboard.writeText(preopen.csv()); U.toast('Pre-open test copied as CSV'); } catch (e) { U.toast('Clipboard blocked by the browser'); } });
  setInterval(() => preopen.settle(), 60e3); setTimeout(() => preopen.settle(), 8000);
  let warned = 0;
  setInterval(() => {
    const el = $('nextPrev'), now = feed.now(), w = E.windowInfo(now);
    if (!app.data || w.remaining > 40) { el.hidden = true; return; }
    const d = app.data, m1 = d.m1.map(x => ({ ...x })), lc = m1[m1.length - 1], px = app.livePx ?? d.price;
    if (!lc || lc.t !== w.end - 60000) { el.hidden = true; return; }
    lc.closed = true; lc.c = px; lc.h = Math.max(lc.h, px); lc.l = Math.min(lc.l, px);
    let ev; try { ev = E.evaluate({ ...d, m1, price: px, ref: null }, app.mode, w.end); } catch (e) { el.hidden = true; return; }
    el.hidden = false;
    app.preview = { w: w.end, ev };
    // Sticky GET READY: once a B-or-better call shows, keep it (and its max price) until the lean flips or
    // fades below C, so a grade wobbling between B and C in the last seconds doesn't make the panel flicker.
    const strong = ev.dir !== 0 && ['A+', 'A', 'B'].includes(ev.grade);
    const L = app.readyLock && app.readyLock.w === w.end ? app.readyLock : null;
    if (strong && !feed.isDemo() && Date.now() - (app.tickAt || 0) < 5000) preopen.signal(w.end, ev, app.mode, app.minEdge, app.stake);
    if (strong) app.readyLock = { w: w.end, ev };
    else if (L && (ev.dir !== L.ev.dir || !['A+', 'A', 'B', 'C'].includes(ev.grade))) app.readyLock = null;
    else if (L) app.readyLock = { w: w.end, ev: { ...ev, grade: L.ev.grade, held: true } };
    const side = ev.dir > 0 ? 'UP' : ev.dir < 0 ? 'DOWN' : 'FLAT';
    const hi = ev.grade === 'A+' || ev.grade === 'A';
    el.className = 'preview ' + (ev.dir > 0 && ['A+', 'A', 'B'].includes(ev.grade) ? 'up' : ev.dir < 0 && ['A+', 'A', 'B'].includes(ev.grade) ? 'down' : 'mute');
    let odds = '';
    const nq = app.nextQ && app.nextQ.w === w.end && now - app.nextQ.t < 8000 ? app.nextQ : null;
    if (ev.dir !== 0 && nq) {
      const q = ev.dir > 0 ? nq.up : nq.dn;
      if (q) { const e = ev.pWinOpen - q.cost; odds = ` · buy ${side} now ${(100 * q.price).toFixed(0)}¢ → edge ${e >= 0 ? '+' : '−'}${Math.abs(100 * e).toFixed(1)}¢`; }
    }
    el.textContent = `Next window in ${Math.ceil(w.remaining)}s: ${side} · grade ${ev.grade} · ~${Math.round(100 * ev.pWinOpen)}%${odds} (provisional)`;
    if (!feed.isDemo() && !app.peeking && (!nq || now - nq.t > 2000)) {
      app.peeking = true;
      market.peek(w.end).then(q => { if (q) app.nextQ = { ...q, w: w.end, t: feed.now() }; }).catch(() => {}).finally(() => { app.peeking = false; });
    }
    if (hi && app.alerts && w.remaining <= 10 && warned !== w.end) { warned = w.end; beep(); }
  }, 1000);
  // Keep the odds panel live between evaluations (book every 5 s while the tab is visible).
  setInterval(() => { if (!feed.isDemo() && !document.hidden) market.refresh(feed.now()); else renderMarket(); }, 2000);

  // Price fallback: if the trade stream is silent for 4 s (blocked on some mobile networks), poll the
  // last price over REST every 2 s so the header never sits on a stale number.
  setInterval(async () => {
    if (feed.isDemo() || document.hidden || Date.now() - (app.tickAt || 0) < 4000) return;
    const src = (app.data && app.data.source && app.data.source.rest) || 'https://data-api.binance.vision';
    try {
      const r = await fetch(`${src}/api/v3/ticker/price?symbol=BTCUSDT`, { cache: 'no-store' });
      const j = await r.json(); const p = +j.price;
      if (Number.isFinite(p)) { app.livePx = p; app.tickAt = Date.now(); renderPrice(); if (mgr.tick(p, feed.now())) { persist(); renderAll(); } }
    } catch (e) { /* next try in 2 s */ }
  }, 2000);

  // Binance−Chainlink basis from the latest window whose Chainlink open Polymarket has published,
  // so the header can show the price on Polymarket's own scale.
  function latestBasis() {
    if (!app.data) return null;
    let best = null;
    for (const [w, m] of market.cache) {
      if (!m || !m.priceToBeat || (best && w <= best.w)) continue;
      const c = app.data.m5.find(x => x.t === w);
      if (c) best = { w, b: c.o - m.priceToBeat };
    }
    return best && feed.now() - best.w < 3600e3 ? best.b : null;
  }

  // ---------------------------------------------------------------- controls
  function setMode(m) {
    app.mode = m;
    document.querySelectorAll('.bar .seg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
    persist(); renderPreopen();
    if (app.data) { app.ev = evaluate(app.data, feed.now()); renderAll(); }
  }
  document.querySelectorAll('.bar .seg button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  document.querySelectorAll('#tfSeg button').forEach(b => b.addEventListener('click', () => {
    app.tf = b.dataset.tf;
    document.querySelectorAll('#tfSeg button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    persist(); drawChart();
  }));
  $('refreshBtn').addEventListener('click', () => cycle(true));
  const reEval = () => { if (app.data) { app.ev = evaluate(app.data, feed.now()); U.renderGates(app.ev); U.renderSignal(app.ev, mgr, feed.now()); } renderMarket(); persist(); };
  $('mktUp').addEventListener('input', reEval);
  $('minEdge').addEventListener('input', () => { const v = parseFloat($('minEdge').value); app.minEdge = Number.isFinite(v) ? Math.max(0, Math.min(20, v)) : 1; reEval(); });
  $('stake').addEventListener('input', () => { const v = parseFloat($('stake').value); if (v > 0) { app.stake = v; persist(); U.renderHistory(mgr); } });
  $('retryLive').addEventListener('click', () => { feed.stopDemo(); if (mgr.state.active && mgr.state.active.demo) mgr.state.active = null; $('demoBanner').classList.remove('show'); $('feedTxt').textContent = 'Connecting…'; app.livePx = null; cycle(true); });
  let armed = 0;
  $('clearHist').addEventListener('click', e => {
    if (Date.now() - armed > 3000) { armed = Date.now(); e.target.textContent = 'Tap again to clear'; setTimeout(() => { e.target.textContent = 'Clear'; }, 3000); return; }
    mgr.state.history = mgr.state.active && mgr.state.active.status === 'live' ? [mgr.state.active] : [];
    e.target.textContent = 'Clear'; armed = 0; persist(); U.renderHistory(mgr);
  });
  $('copyCsv').addEventListener('click', async () => {
    const rows = [['time', 'window', 'mode', 'call', 'grade', 'conf', 'entry_btc', 'open', 'open_src', 'invalidation', 'target', 'status', 'p_win', 'market_px', 'fee', 'cost', 'edge', 'odds_src', 'result', 'settled_by', 'binance_said', 'pnl_per_share']]
      .concat(mgr.state.history.map(h => [new Date(h.t).toISOString(), new Date(h.wStart).toISOString(), h.mode, h.dir > 0 ? 'UP' : 'DOWN', h.grade, h.conf, h.price, h.open, h.openSrc || '', h.inv, h.tgt, h.status,
        h.pWin != null ? h.pWin.toFixed(4) : '', h.mktPx ?? '', h.fee != null ? h.fee.toFixed(5) : '', h.cost != null ? h.cost.toFixed(4) : '', h.edge != null ? h.edge.toFixed(4) : '', h.oddsSrc || '',
        h.result || 'pending', h.resSrc || '', h.bnResult == null ? '' : h.bnResult > 0 ? 'UP' : 'DOWN', h.pnl != null ? h.pnl.toFixed(4) : '']));
    const csv = rows.map(r => r.join(',')).join('\n');
    try { await navigator.clipboard.writeText(csv); U.toast('History copied as CSV'); } catch (err) { U.toast('Clipboard blocked by the browser'); }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) cycle(true); });
  window.addEventListener('claude:export', e => e.detail && e.detail.setRows && e.detail.setRows('#histTbl', mgr.state.history.map(h => ({ Time: new Date(h.t).toLocaleString(), Call: h.dir > 0 ? 'UP' : 'DOWN', Grade: h.grade, Confidence: h.conf + '%', Entry: h.price, Invalidation: h.inv, Status: h.status, Result: h.result || 'pending' }))));
  const ro = new ResizeObserver(drawChart); ro.observe($('chart'));

  // ---------------------------------------------------------------- auto-update
  // Every 60 s, check whether a newer version has been published. If so, reload: right away when no call is
  // live, otherwise after the entry window (history and settings are kept in localStorage).
  const BUILD = (document.querySelector('meta[name="build"]') || {}).content || '0';
  let pendingUpdate = false;
  async function checkUpdate() {
    if (location.protocol === 'file:') return;
    try {
      const r = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json();
      // Reload at most once per published version, so a stale cached page can never loop.
      if (j.v && j.v !== BUILD && sessionStorage.getItem('btc5m.reloadedFor') !== j.v) { pendingUpdate = j.v; }
    } catch (e) { /* offline: try again next minute */ }
    if (pendingUpdate) {
      const w = E.windowInfo(feed.now()), live = mgr.state.active && mgr.state.active.status === 'live';
      if (!live || (w.elapsed > 60 && w.remaining > 45)) {
        U.toast('New version published. Updating…', 'up');
        persist();
        sessionStorage.setItem('btc5m.reloadedFor', pendingUpdate);
        setTimeout(() => location.reload(), 1500);
      }
    }
  }
  setInterval(checkUpdate, 60e3); setTimeout(checkUpdate, 5000);

  // ---------------------------------------------------------------- boot
  setMode(app.mode);
  document.querySelectorAll('#tfSeg button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.tf === app.tf)));
  U.renderHistory(mgr);
  // Model freshness: what the coefficients were fit on and when. Refit monthly (research/fit_model.py).
  { const M = E.MODEL, age = Math.floor((Date.now() - Date.parse(M.updated)) / 864e5);
    $('mFresh').textContent = `Model trained ${M.trained}, tested ${M.tested} (not a clean out-of-sample test: filters and factors were designed on Nov 25–Dec 21 data), coefficients updated ${M.updated} (${age} days ago)${age > 35 ? ' · due for a refit' : ''}.`;
    if (age > 35) $('mFresh').className = 'mfresh amber'; }
  // Recent finished windows, for the rolling Binance−Chainlink basis.
  if (location.hash !== '#demo') {
    market.history(20).catch(() => {}); setInterval(() => market.history(6).catch(() => {}), 5 * 60e3);
    const w0 = E.windowInfo(Date.now()).start;
    for (let k = 0; k <= 21; k++) loadTwap(w0 - k * 300000).catch(() => {});
    loadPmLive(w0);
    // At each open: the 60 s average is final the moment the window starts; poll the live endpoint and Gamma.
    setInterval(() => {
      const w = E.windowInfo(Date.now()).start;
      if (!app.twap.has(w)) loadTwap(w).catch(() => {});
      if (!app.pmLive.has(w)) loadPmLive(w);
      for (const [k] of app.twap) if (k < w - 3 * 3600e3) app.twap.delete(k);
    }, 1000);
  }
  if (location.hash === '#demo') feed.startDemo('demo requested');
  cycle();
})();
