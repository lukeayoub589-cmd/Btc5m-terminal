/* App controller: evaluation loop aligned to the clock, live ticks, the main card, pre-open calls, scalp
 * tracking, persistence, demo fallback, and wiring between DATA, ENGINE, POLY, SCALP and UI. */
(function () {
  'use strict';
  const E = window.ENGINE, U = window.UI, D = window.DATA, P = window.POLY, S = window.SCALP;
  const $ = id => document.getElementById(id);
  const REFRESH = 15000;
  const KEY = 'btc5m.terminal.v1';
  const W5 = 300000;
  const PRE = 40;      // the next window's call shows this many seconds before it opens
  const BUY_PRE = 20;  // ... and is recorded as a paper entry in the last 20 s (the tested entry time)

  const store = {
    load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } },
    save(o) { try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) { /* storage unavailable */ } },
  };
  const saved = store.load();
  const app = {
    mode: saved.mode === 'scalp' ? 'scalp' : 'standard',
    tf: ['m1', 'm5', 'm15'].includes(saved.tf) ? saved.tf : 'm5',
    zones: !!saved.zones,
    data: null, ev: null, nextAt: 0, busy: false, demoCycles: 0, livePx: null, lastErr: null,
    minEdge: Number.isFinite(+saved.minEdge) ? Math.max(0.5, +saved.minEdge) : 1, stake: +saved.stake > 0 ? +saved.stake : 10, alerts: !!saved.alerts,
  };
  $('minEdge').value = app.minEdge; $('stake').value = app.stake; $('zonesToggle').checked = app.zones;
  $('wallet').value = S.state.wallet || '';
  const mgr = E.createManager({ history: saved.history || [], active: saved.active && saved.active.status === 'live' ? saved.active : null });
  // Simulated signals are never saved, so they can't pollute live stats after a reload.
  const persist = () => { const a = mgr.state.active; store.save({ mode: app.mode, tf: app.tf, zones: app.zones, history: mgr.state.history.filter(h => !h.demo), active: a && !a.demo ? a : null, mktUp: $('mktUp').value, minEdge: app.minEdge, stake: app.stake, alerts: app.alerts }); };
  if (saved.mktUp) $('mktUp').value = saved.mktUp;

  const feed = D.createFeed({
    onTick(p, t) {
      app.livePx = p; app.tickAt = Date.now();
      renderPrice();
      if (mgr.tick(p, t)) { U.toast(`Signal invalidated: BTC traded through ${U.px(mgr.state.active.inv)}`); persist(); renderAll(); }
    },
    onStatus(s) {
      const dot = $('feedDot'), txt = $('feedTxt');
      if (s.kind === 'live') { dot.className = 'dot live'; txt.textContent = `${s.source} · live`; $('errBanner').classList.remove('show'); }
      else if (s.kind === 'demo') { dot.className = 'dot demo'; txt.textContent = 'Simulated feed'; $('demoBanner').classList.add('show'); $('errBanner').classList.remove('show'); }
      else { dot.className = 'dot err'; txt.textContent = 'Feed error, retrying'; }
    },
  });

  // ---------------------------------------------------------------- Polymarket odds + Chainlink settlement price
  const market = P.createMarket({ stake: () => app.stake, onUpdate: st => { renderMarket(); if (st.ok && st.book) S.record(st.book, st.wStart, Date.now()); } });

  // Price to beat, best source first:
  //  1. official: Polymarket's published priceToBeat (or the previous window's finalPrice) from Gamma;
  //     usually out 1-5 minutes after the open.
  //  2. polymarket: polymarket.com's own live endpoint. It sends no CORS header, so browsers on other sites
  //     normally can't read it; tried once, then skipped.
  //  3. estimate: Chainlink's price to beat is a 60 s average ending at the open. Binance 1 s closes averaged
  //     over the same 60 s, minus the rolling median gap between that average and the official value over
  //     the last 20 windows. Checked on 40 windows: median error $1.8, 90% within $3.4, max $6.2.
  function refOpen(wStart) {
    const m = market.cache.get(wStart), pv = market.cache.get(wStart - W5);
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
      const r = await fetch(`https://polymarket.com/api/crypto/crypto-price?symbol=BTC&eventStartTime=${iso(w)}&variant=fiveminute&endDate=${iso(w + W5)}&twapEnabled=true&twapLookbackSeconds=60`);
      const j = await r.json();
      if (Number.isFinite(j.openPrice) && j.openPrice > 1000) app.pmLive.set(w, j.openPrice);
    } catch (e) { app.pmLiveOff = true; }
  }
  const med = a => { const s = [...a].sort((x, y) => x - y), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
  function twapBasis() {
    const xs = [];
    for (const [w, tw] of app.twap) {
      const m = market.cache.get(w), pv = market.cache.get(w - W5);
      const p = (m && m.priceToBeat) || (pv && pv.finalPrice);
      if (p) xs.push([w, tw - p]);
    }
    xs.sort((a, b) => b[0] - a[0]);
    const v = xs.slice(0, 20).map(x => x[1]);
    if (v.length < 5) return null;
    const m = med(v);
    return { med: m, mad: med(v.map(x => Math.abs(x - m))), n: v.length };
  }
  // Rolling Binance−Chainlink basis: median (and median abs deviation) of Binance 5m open − Polymarket's
  // price to beat over the last 20 windows. Tested Nov 20–Dec 20 (8,923 windows): predicting the official
  // result from Binance with this median beat the basis measured at the window's own open at every point
  // of the window (68.3% vs 66.1% at 1 minute in, 92.2% vs 88.6% at 4 minutes).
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
    const m = med(v);
    return { med: m, mad: med(v.map(x => Math.abs(x - m))), n: v.length };
  }
  function buildRef(d, now) {
    if (feed.isDemo()) return null;
    const w = E.windowInfo(now).start, r = refOpen(w);
    const c5 = d.m5.find(x => x.t === w);
    app.ptb = r ? { w, ...r } : null;
    if (!r || !c5) return null;
    app.basisNow = c5.o - r.v;
    const rb = rollingBasis();
    app.basis = rb && rb.n >= 5 ? rb.med : app.basisNow;
    return { open: r.v, price: d.price - app.basis, src: r.src, err: r.err };
  }
  const settleRef = {
    official: w => { const m = market.cache.get(w); return m && m.winner ? m.winner : null; },
    chainlink: w => {
      const r = refOpen(w), m = market.cache.get(w), nx = market.cache.get(w + W5);
      const close = (m && m.finalPrice) || (nx && nx.priceToBeat) || null;
      return r && r.src === 'chainlink' && close ? { open: r.v, close } : null; // never settle on an estimate
    },
  };
  const basisNow = () => feed.isDemo() ? 0 : (app.basis ?? null);
  const clNow = () => { const p = app.livePx ?? (app.data && app.data.price), b = basisNow(); return p == null || b == null ? null : p - b; };

  // Quotes for both sides. Live order book first, then the manual UP price, then (simulator only) a synthetic book.
  function quotes(ev, now) {
    if (feed.isDemo()) {
      if (!ev || ev.pUp == null) return null;
      const fair = 0.5 + (ev.pUp - 0.5) * 0.5;
      return { up: { ...P.simQuote(fair, 1, now), src: 'sim' }, dn: { ...P.simQuote(fair, -1, now), src: 'sim' } };
    }
    const st = market.state;
    if (st.ok && now - st.t < 20000) {
      const up = market.quote(1), dn = market.quote(-1);
      if (up || dn) return { up: up && { ...up, src: 'live' }, dn: dn && { ...dn, src: 'live' } };
    }
    const v = parseFloat($('mktUp').value);
    if (Number.isFinite(v) && v > 0 && v < 100) {
      const mk = p => ({ price: p, ask: p, fee: P.feePerShare(p), cost: p + P.feePerShare(p), src: 'manual' });
      return { up: mk(v / 100), dn: mk(1 - v / 100) };
    }
    return null;
  }
  const isBlocking = g => !g.ok && !g.info && !g.na;
  function addAppGates(ev, now) {
    if (feed.isDemo()) return ev;
    const ages = feedAges(now);
    const ok = ages.trade < 10 && ages.book < 10;
    ev.gates.push({ id: 'feeds', label: 'Price and odds fresh', ok, detail: `trade ${fmtAge(ages.trade)} · book ${fmtAge(ages.book)}`, fail: `Data delayed: last trade ${fmtAge(ages.trade)}, last book ${fmtAge(ages.book)}` });
    const ptbOk = ev.window.openSrc !== 'binance';
    ev.gates.push({ id: 'ptb', label: 'Price to beat known', ok: ptbOk, detail: ptbOk ? ev.window.openSrc : 'loading', fail: 'Price to beat not loaded yet' });
    ev.blocked = ev.gates.filter(isBlocking);
    ev.actionable = ev.actionable && ok && ptbOk;
    ev.bias = ev.actionable ? (ev.dir > 0 ? 'UP' : 'DOWN') : 'NEUTRAL';
    return ev;
  }
  function evaluate(d, now) {
    const rb = rollingBasis();
    d.calib = app.calib.k; d.basisMad = rb ? rb.mad : 0;
    // Calls always come from the Standard model; Scalp mode trades shares around it (see scalp.js).
    const ev = E.evaluate(d, 'standard', now);
    const q = quotes(ev, now);
    E.applyEdge(ev, q ? (ev.dir > 0 ? q.up : q.dn) : null, Math.max(0.5, app.minEdge) / 100);
    return addAppGates(ev, now);
  }
  const fmtAge = s => !Number.isFinite(s) ? '—' : s < 10 ? `${s.toFixed(1)}s` : `${Math.round(s)}s`;
  function feedAges(now) {
    return { trade: app.tickAt ? (Date.now() - app.tickAt) / 1000 : Infinity, book: market.state.ok && market.state.t ? (now - market.state.t) / 1000 : Infinity };
  }

  // Adaptive calibration: blend the 1.8× default with what the last 80 settled live calls imply, weighted
  // n / (n + 60), hard-bounded to 1.4–2.2×.
  app.calib = { k: 1.8, n: 0, h: null };
  function updateCalib() {
    const Sx = mgr.state.history.filter(h => !h.demo && (h.result === 'win' || h.result === 'loss') && h.mEdge > 0).slice(-80);
    const n = Sx.length;
    if (n < 10) { app.calib = { k: 1.8, n, h: n ? Sx.filter(h => h.result === 'win').length / n : null }; }
    else {
      const h = Sx.filter(x => x.result === 'win').length / n, me = Sx.reduce((a, x) => a + x.mEdge, 0) / n;
      const kObs = (h - 0.5) / Math.max(me, 0.01), wt = n / (n + 60);
      app.calib = { k: Math.min(2.2, Math.max(1.4, 1.8 * (1 - wt) + kObs * wt)), n, h };
    }
    window.APP_CALIB = app.calib;
  }
  updateCalib();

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
    U.renderMarket(ev ? ev.pUp : null, q, status, app.minEdge / 100, st.market && st.market.slug, app.callDir || 0);
    const m = st.market, parts = [];
    if (ev && ev.window.openSrc === 'estimate') parts.push(`Price to beat estimated until Polymarket publishes it (±$${Math.round(ev.window.openErr)})`);
    if (m) parts.push(`Taker fee ${m.fee.rate} × p(1−p) per share, on buys and sells`);
    if (st.err && !feed.isDemo()) parts.push(`odds error: ${st.err}`);
    $('pmFoot').textContent = parts.join(' · ') || 'Prices are what a taker pays for your stake, plus the taker fee.';
  }

  // Ask Polymarket for official results of finished windows (once a minute per window, up to 3 hours back).
  const lastAsk = new Map();
  function fetchResults(now) {
    if (feed.isDemo()) return;
    const want = new Set(mgr.state.history.filter(h => !h.demo && h.resSrc !== 'polymarket' && h.result !== 'n/a' && now > h.wStart + 315000 && now < h.wStart + 3 * 3600e3).map(h => h.wStart));
    for (const w of want) {
      if (now - (lastAsk.get(w) || 0) < 60000) continue;
      lastAsk.set(w, now);
      market.result(w).then(() => { if (mgr.resolve(app.data && app.data.m5, feed.now(), settleRef)) { updateCalib(); persist(); renderRecords(); } });
    }
  }

  // ---------------------------------------------------------------- alerts
  let actx = null;
  // Alert tone: a synthesized bird "tweet", two quick chirps sweeping down in pitch. No audio file.
  function beep() {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      const chirp = (t, f0, f1, len) => {
        const o = actx.createOscillator(), g = actx.createGain(), vib = actx.createOscillator(), vg = actx.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + len);
        vib.frequency.value = 38; vg.gain.value = 140; vib.connect(vg); vg.connect(o.frequency);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.3, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
        o.connect(g); g.connect(actx.destination);
        o.start(t); vib.start(t); o.stop(t + len + 0.01); vib.stop(t + len + 0.01);
      };
      const t = actx.currentTime + 0.02;
      chirp(t, 4200, 2600, 0.07); chirp(t + 0.09, 4600, 2800, 0.08);
      chirp(t + 0.30, 4200, 2600, 0.07); chirp(t + 0.39, 4600, 2800, 0.09);
    } catch (e) { /* audio blocked */ }
  }
  function notify(title, body, hold = 45000) {
    if (!app.alerts) return;
    beep();
    try { navigator.vibrate && navigator.vibrate([120, 60, 120]); } catch (e) {}
    try { if ('Notification' in window && Notification.permission === 'granted') { const n = new Notification(title, { body, tag: 'btc5m', renotify: true }); n.onclick = () => { window.focus(); n.close(); }; setTimeout(() => n.close(), hold); } } catch (e) {}
    const t0 = document.title; document.title = `● ${title.replace('BTC 5m: ', '')}`; setTimeout(() => { document.title = t0; }, hold);
  }
  function renderAlertBtn() { $('alertBtn').setAttribute('aria-pressed', String(app.alerts)); $('alertTxt').textContent = app.alerts ? 'Alerts on' : 'Alerts off'; }
  $('alertBtn').addEventListener('click', async () => {
    app.alerts = !app.alerts; renderAlertBtn(); persist();
    if (!app.alerts) return;
    beep();
    if ('Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch (e) {} }
    const np = 'Notification' in window ? Notification.permission : 'unsupported';
    U.toast(np === 'granted' ? 'Alerts on: sound + notification for calls and scalp exits' : 'Alerts on: sound only (browser notifications are blocked)');
  });
  renderAlertBtn();

  // ---------------------------------------------------------------- header price (Chainlink scale)
  function renderPrice() {
    const cl = clNow();
    $('px').textContent = cl == null ? '—' : cl.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    $('pxSrc').textContent = feed.isDemo() ? 'sim' : 'est.';
    const c = $('pxChg');
    const ptb = currentPtb();
    if (cl != null && ptb) { const d = cl - ptb.v; c.textContent = `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)} vs price to beat`; }
    else c.textContent = '';
  }
  function currentPtb() {
    const now = feed.now(), w = E.windowInfo(now).start;
    if (feed.isDemo()) return app.ev && app.ev.window.start === w && app.ev.window.open ? { v: app.ev.window.open, src: 'sim', err: 0 } : null;
    return app.ptb && app.ptb.w === w ? app.ptb : null;
  }

  function renderWindowCard() {
    const now = feed.now(), w = E.windowInfo(now);
    const ev = app.ev && app.ev.window.start === w.start ? app.ev : null;
    const ptb = currentPtb(), cl = clNow();
    const pUp = ev ? ev.pUp : null;
    const qq = quotes(ev, now);
    const mktUp = qq && qq.up && qq.dn ? Math.min(0.99, Math.max(0.01, (qq.up.price + (1 - qq.dn.price)) / 2)) : qq && qq.up ? qq.up.price : null;
    U.renderWindow({ ev, now, mktUp, clNow: cl, clSrc: feed.isDemo() ? 'sim' : 'est', ptb, dist: cl != null && ptb ? cl - ptb.v : null, pUp, bnPrice: app.livePx ?? (app.data && app.data.price), basisNow: feed.isDemo() ? null : app.basisNow, rb: rollingBasis(), callDir: app.callDir || 0 });
    const d = app.data;
    if (d && d.m1 && d.m1.length > 5) {
      const k = d.m1.slice(-5), v = k.reduce((s, x) => s + x.v, 0), b = k.reduce((s, x) => s + x.bv, 0);
      const buy = v > 0 ? b / v : 0.5;
      $('pBuy').style.width = `${(100 * buy).toFixed(0)}%`;
      $('pTxt').textContent = `Buyers ${(100 * buy).toFixed(0)}% · sellers ${(100 - 100 * buy).toFixed(0)}%${d.book && Number.isFinite(d.book.imbalance) ? ` · book ${d.book.imbalance >= 0 ? '+' : '−'}${Math.abs(100 * d.book.imbalance).toFixed(0)}%` : ''}${d.estimatedFlow ? ' (est.)' : ''}`;
    }
  }
  function renderRecords() { U.renderHistory(mgr, app.mode, S); }
  function renderAll() {
    renderMain();
    renderWindowCard();
    if (app.ev) { U.renderGates(app.ev); U.renderFactors(app.ev); }
    renderRecords();
    renderMarket();
    drawChart();
  }
  function drawChart() { U.drawChart($('chart'), app.data, app.ev, app.tf, app.livePx, mgr.state.active, { zones: app.zones }); }

  // ---------------------------------------------------------------- evaluation loop
  async function cycle(manual) {
    if (app.busy) return;
    app.busy = true; $('refreshBtn').classList.add('busy');
    try {
      if (feed.isDemo() && !manual && ++app.demoCycles % 4 === 0 && location.hash !== '#demo') {
        feed.stopDemo();
        try { await feed.snapshot(); $('demoBanner').classList.remove('show'); if (mgr.state.active && mgr.state.active.demo) mgr.state.active = null; }
        catch (err) { feed.startDemo('live sources unreachable'); }
      }
      const mk = feed.isDemo() ? null : Promise.race([market.refresh(feed.now()), new Promise(r => setTimeout(r, 3500))]);
      const d = await feed.snapshot();
      await mk;
      if (!d.demo) { const w0 = E.windowInfo(feed.now()).start; if (!app.twap.has(w0)) await Promise.race([loadTwap(w0).catch(() => {}), new Promise(r => setTimeout(r, 2000))]); }
      const now = feed.now();
      if (app.livePx && !d.demo && now - d.priceTime < 5000) d.price = app.livePx;
      if (!d.demo && (!app.tickAt || Date.now() - app.tickAt > 2000)) app.tickAt = Date.now();
      d.ref = buildRef(d, now);
      app.data = d;
      app.ev = evaluate(d, now);
      const events = mgr.step(app.ev, now);
      if (mgr.resolve(d.m5, now, d.demo ? null : settleRef)) updateCalib();
      fetchResults(now);
      if (events.includes('issued')) {
        const s = mgr.state.active;
        U.toast(`${s.dir > 0 ? 'UP' : 'DOWN'} · grade ${s.grade}${s.late ? ' · late' : ''}${s.cost ? ` · entry ${(100 * s.cost).toFixed(1)}¢ incl. fee` : ''}`);
        if (!s.late) notify(`BTC 5m: ${s.dir > 0 ? 'UP' : 'DOWN'}`, `Grade ${s.grade} · fill ${s.cost ? (100 * s.cost).toFixed(1) + '¢' : '—'}`);
        lagFill(s, () => market.refresh(feed.now()).then(() => market.quote(s.dir)));
      } else if (events.includes('invalidated')) U.toast(`Signal invalidated: ${mgr.state.active.endReason}`);
      persist();
      app.lastErr = null;
      $('errBanner').classList.remove('show');
      renderAll(); renderPrice();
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
        $('errTxt').textContent = `Live data failed (${(e.errors || [e.message]).slice(0, 2).join('; ')}). Retrying on the next check; no new calls until it recovers.`;
        $('errBanner').classList.add('show');
      }
      if (app.ev) renderAll();
    } finally {
      app.busy = false; $('refreshBtn').classList.remove('busy');
      schedule();
    }
  }
  // Second paper fill: the same order re-priced ~600 ms later, as if it arrived with that delay.
  function lagFill(s, requote) {
    if (s.demo) return;
    setTimeout(() => requote().then(q => { if (q) { s.lagCost = q.cost; s.lagPx = q.price; persist(); renderRecords(); } }).catch(() => {}), 600);
  }

  // Every 15 s normally; every 5 s during the first 50 s of a window; the first check of a window runs
  // 1.2 s after the open, once the last pre-open second of Binance data is out.
  let timer = null;
  function schedule() {
    clearTimeout(timer);
    const now = feed.now();
    const w = E.windowInfo(now), step = w.elapsed < 50 && !feed.isDemo() ? 5000 : REFRESH;
    let next = Math.ceil((now + 500) / step) * step + 250;
    if (next >= w.end) next = w.end + 1200;
    app.nextAt = next; app.step = step;
    timer = setTimeout(cycle, app.nextAt - now);
  }

  // ---------------------------------------------------------------- next-window call (the main entry)
  // Tested on 1,337 calls (Nov 20–Dec 22) at real Polymarket trade prices: entries 0–15 s after the open returned
  // +2.1% (median fill) / −2.9% (conservative) after the fee, 15–45 s about −0.5% / −4.6%: little or no edge.
  // Before the open the test showed +7.6% / +3.1%, but it used the call made at the open (up to 20 s of look-ahead),
  // so it was re-tested properly (research/preopen/): signal at −20 s from 1 s data, 1,089 calls, real trades
  // between −20 s and the open, fee included: +1.4% at the median trade, −2.3% at a cautious one (±5%), i.e. no edge.
  // Calls are still shown and paper-traded (that is the live test), but labelled "No proven edge · paper only".
  // Separate pre-open paper test (js/preopen.js): the first B-or-better next-window call's real ask, and again 600 ms
  // later, settled by Polymarket's official result. Kept apart from the call record.
  const preopen = window.PREOPEN.create({ peek: w => market.peek(w), result: w => market.result(w), now: () => feed.now(), onChange: renderPreopen });
  function renderPreopen() {
    const s = preopen.stats('standard'), f = x => x.n ? `${x.n} filled, ${x.wins} won, P&L ${x.pnl >= 0 ? '+' : '−'}$${Math.abs(x.pnl * 10).toFixed(2)} at $10 a call` : 'none filled yet';
    $('preTxt').textContent = `Pre-open paper test (${s.late.n < window.PREOPEN.CALLS ? 'unproven' : 'sample complete'}): ${s.late.n}/${window.PREOPEN.CALLS} calls. ${s.logged} logged, ${s.settled} settled. At the real ask: ${f(s.first)}. 600 ms later: ${f(s.late)}.`;
  }
  $('preCsv').addEventListener('click', async () => { try { await navigator.clipboard.writeText(preopen.csv()); U.toast('Pre-open test copied as CSV'); } catch (e) { U.toast('Clipboard blocked by the browser'); } });
  setInterval(() => preopen.settle(), 60e3); setTimeout(() => preopen.settle(), 8000); renderPreopen();
  let warned = 0;
  function previewTick() {
    const now = feed.now(), w = E.windowInfo(now);
    if (!app.data || w.remaining > PRE) return;
    const d = app.data, m1 = d.m1.map(x => ({ ...x })), lc = m1[m1.length - 1], px = app.livePx ?? d.price;
    if (!lc || lc.t !== w.end - 60000) return;
    lc.closed = true; lc.c = px; lc.h = Math.max(lc.h, px); lc.l = Math.min(lc.l, px);
    // Evaluated as of the open; the live price is current, so its age is measured now (feedAges), not from the open.
    const ag = feedAges(now), fresh = feed.isDemo() || (ag.trade < 10 && ag.book < 10);
    let ev; try { ev = E.evaluate({ ...d, m1, price: px, priceTime: fresh ? w.end : d.priceTime, ref: null, calib: app.calib.k }, 'standard', w.end); } catch (e) { return; }
    const nq = app.nextQ && app.nextQ.w === w.end && now - app.nextQ.t < 8000 ? app.nextQ : null;
    E.applyEdge(ev, nq ? (ev.dir > 0 ? nq.up : nq.dn) : (feed.isDemo() ? P.simQuote(0.5, ev.dir || 1, now) : null), Math.max(0.5, app.minEdge) / 100);
    app.preview = { w: w.end, ev };
    // Sticky: once a B-or-better call shows, keep it until the lean flips or fades below C, so a grade
    // wobbling between B and C in the last seconds doesn't make the card flicker.
    // A coloured call needs every filter to pass; only the price check may still be pending (handled on the card).
    const strong = fresh && ev.dir !== 0 && ['A+', 'A', 'B'].includes(ev.grade) && !ev.blocked.some(g => g.id !== 'edge' && g.id !== 'timing');
    const L = app.readyLock && app.readyLock.w === w.end ? app.readyLock : null;
    if (strong && !feed.isDemo() && Date.now() - (app.tickAt || 0) < 5000) preopen.signal(w.end, ev, 'standard', app.minEdge, app.stake);
    if (strong) app.readyLock = { w: w.end, ev };
    else if (L && (!fresh || ev.dir !== L.ev.dir || !['A+', 'A', 'B', 'C'].includes(ev.grade) || ev.blocked.some(g => g.id !== 'edge' && g.id !== 'timing'))) app.readyLock = null;
    else if (L) app.readyLock = { w: w.end, ev: { ...ev, grade: L.ev.grade, held: true } };
    if (!feed.isDemo() && !app.peeking && (!nq || now - nq.t > 2000)) {
      app.peeking = true;
      market.peek(w.end).then(q => { if (q) app.nextQ = { ...q, w: w.end, t: feed.now() }; }).catch(() => {}).finally(() => { app.peeking = false; });
    }
    // Record the paper entry in the last 20 s if the call still beats the next market's price.
    const lock = app.readyLock && app.readyLock.w === w.end ? app.readyLock.ev : null;
    if (lock && w.remaining <= BUY_PRE && ev.dir === lock.dir && ev.actionable) {
      const q = feed.isDemo() ? P.simQuote(0.5 + (ev.pWinOpen - 0.5) * 0.5, ev.dir, now) : (nq && (ev.dir > 0 ? nq.up : nq.dn));
      if (q) {
        const sig = {
          id: `${now}`, t: now, wStart: w.end, mode: 'standard', dir: ev.dir, grade: lock.grade, conf: ev.conf, pUp: ev.pUp, price: px,
          inv: ev.invalidation, tgt: ev.target, trigger: ev.trigger, demo: !!d.demo, openSrc: 'pre-open', elapsed: -Math.ceil(w.remaining),
          entryRel: -Math.ceil(w.remaining), pWin: ev.pWinOpen, mktPx: q.price, ask: q.ask ?? q.price, fee: q.fee, cost: q.cost,
          edge: ev.pWinOpen - q.cost, oddsSrc: feed.isDemo() ? 'sim' : 'live', mEdge: ev.mEdge, calib: ev.calib,
        };
        const rec = mgr.issuePre(sig);
        if (rec) {
          persist(); renderRecords();
          notify(`BTC 5m: ${sig.dir > 0 ? 'UP' : 'DOWN'} next window`, `Grade ${sig.grade} · max ${cents(maxPrice(ev.pWinOpen, feeRate()))} · now ${cents(q.price)}`);
          lagFill(rec, () => market.peek(w.end).then(x => x && (sig.dir > 0 ? x.up : x.dn)));
        }
      }
    }
    if (lock && app.alerts && (lock.grade === 'A+' || lock.grade === 'A') && w.remaining <= 30 && warned !== w.end) { warned = w.end; beep(); }
  }
  setInterval(previewTick, 1000);

  // ---------------------------------------------------------------- main card
  // Highest price worth paying: p + fee(p) = win chance − min edge, with fee = r·p·(1−p).
  function maxPrice(pWin, r) {
    const T = pWin - Math.max(0.5, app.minEdge) / 100;
    if (T <= 0) return null;
    if (!(r > 0)) return Math.min(0.99, T);
    const disc = (1 + r) ** 2 - 4 * r * T;
    return disc < 0 ? null : Math.min(0.99, ((1 + r) - Math.sqrt(disc)) / (2 * r));
  }
  const feeRate = () => market.state.market ? market.state.market.fee.rate : P.DEFAULT_FEE.rate;
  const cents = x => x == null || !Number.isFinite(x) ? '—' : `${(100 * x).toFixed(0)}¢`;
  const cents1 = x => x == null || !Number.isFinite(x) ? '—' : `${(100 * x).toFixed(1)}¢`;
  const winLbl = (s) => `${U.hhmm(s)}–${U.hhmm(s + W5)} window`;
  const clock = s => E.fmtClock(Math.ceil(Math.max(0, s)));

  function timerText(w) {
    if (w.remaining <= PRE) return `Next window opens in ${clock(w.remaining)}`;
    if (w.elapsed <= 45) return `Entry open: ${clock(45 - w.elapsed)} left`;
    return `Entry closed, next call in ${clock(w.remaining - PRE)}`;
  }

  // The model's lean for the window the card is about, next to Polymarket's price. Not a call: a call also needs
  // grade B or better, every filter passed and a price worth paying.
  function leanFor(now, w, ev) {
    if (w.remaining <= PRE && app.preview && app.preview.w === w.end) {
      const p = app.preview.ev; if (!p || p.dir === 0 || p.pWinOpen == null) return 'Next window: model has no lean';
      const nq = app.nextQ && app.nextQ.w === w.end ? (p.dir > 0 ? app.nextQ.up : app.nextQ.dn) : null;
      return `Next window: model leans ${p.dir > 0 ? 'UP' : 'DOWN'} ${Math.round(100 * p.pWinOpen)}% · Polymarket charges ${nq ? cents(nq.price) : '—'} · lean, not a call`;
    }
    if (!ev || ev.pUp == null) return '';
    const dir = ev.pUp >= 0.5 ? 1 : -1, p = dir > 0 ? ev.pUp : 1 - ev.pUp;
    const q = quotes(ev, now), side = q && (dir > 0 ? q.up : q.dn);
    return `This window: model leans ${dir > 0 ? 'UP' : 'DOWN'} ${Math.round(100 * p)}% · Polymarket charges ${side ? cents(side.price) : '—'} · lean, not a call`;
  }
  function standardCard(now, w) {
    const r = feeRate();
    const a = mgr.state.active;
    const live = a && a.status === 'live' && a.wStart === w.start ? a : null;
    const pend = mgr.state.history.find(h => h.status === 'pending' && h.wStart === w.end && !!h.demo === feed.isDemo());
    const lock = app.readyLock && app.readyLock.w === w.end && w.remaining <= PRE ? app.readyLock.ev : null;
    const ev = app.ev && app.ev.window.start === w.start ? app.ev : null;
    const C = { state: 'wait', word: 'WAIT', forTxt: winLbl(w.start), why: '', tags: [], max: null, now: null, grid: [], link: market.state.market && market.state.market.slug, dir: 0 };
    if (live) {
      const side = live.dir > 0 ? 'UP' : 'DOWN';
      const pWin = ev && ev.pUp != null ? (live.dir > 0 ? ev.pUp : 1 - ev.pUp) : live.pWin;
      const max = pWin != null ? maxPrice(pWin, r) : null;
      const q = feed.isDemo() ? quotes(ev, now) && quotes(ev, now)[live.dir > 0 ? 'up' : 'dn'] : market.quote(live.dir);
      const pxNow = q ? q.price : null;
      const age = (now - Math.max(live.t, live.wStart)) / 1000, dk = E.decay(age, 'standard');
      const mktP = pxNow != null ? pxNow : null; // what the market charges for our side ≈ its chance for it
      C.grid = [
        ['Entered', `${live.entryRel != null ? (live.entryRel <= 0 ? `${-live.entryRel}s before open` : `${live.entryRel}s after open`) : '—'}${live.cost ? ` · ${cents1(live.mktPx)} + ${cents1(live.fee)} fee` : ''}`],
        ['Chance now: model / market', `${pWin != null ? Math.round(100 * pWin) + '%' : '—'} / ${mktP != null ? Math.round(100 * mktP) + '%' : '—'}`],
        ['Grade / confidence', `${live.grade} · ${Math.round(live.conf * dk.k)}%`],
        ['Invalidation (BTC, Binance)', U.px(live.inv)],
      ];
      // Only an in-window (late) call flips to "don't chase"; a call bought before the open stays on screen to hold.
      if (live.late && max != null && pxNow != null && pxNow > max && w.elapsed <= 45) {
        C.why = `${side} now costs ${cents(pxNow)}, above the ${cents(max)} the edge is worth. Don't chase.`;
        C.tags = [`${side} called`, 'Too late'];
        C.grid = [];
      } else {
        C.state = live.dir > 0 ? 'up' : 'down'; C.word = side; C.dir = live.dir;
        C.forTxt = `${winLbl(w.start)} · settles in ${clock(w.remaining)}`;
        // Say plainly when the call no longer matches the live numbers, so the card never contradicts the panel below.
        const turned = pWin != null && pWin < 0.5;
        C.why = `${live.late ? 'Called after the open' : 'Called before the open'}${turned ? `; the model now gives ${side} only ${Math.round(100 * pWin)}%` : ''}.`;
        C.tags = [`Grade ${live.grade}`, live.late ? 'Late' : 'Before open'];
        if (live.late) { C.max = max; C.now = pxNow; } else { C.max = live.cost; C.maxLbl = 'Entry'; C.now = pxNow; }
      }
      return C;
    }
    const pre = pend || (lock && lock.dir !== 0 && ['A+', 'A', 'B'].includes(lock.grade) ? lock : null);
    if (pre) {
      const dir = pre.dir, side = dir > 0 ? 'UP' : 'DOWN';
      const pWin = pend ? pend.pWin : lock.pWinOpen;
      const max = maxPrice(pWin, r);
      const nq = app.nextQ && app.nextQ.w === w.end ? (dir > 0 ? app.nextQ.up : app.nextQ.dn) : null;
      const pxNow = nq ? nq.price : (pend ? pend.mktPx : null);
      C.link = app.nextQ && app.nextQ.slug;
      C.forTxt = `Next window: ${winLbl(w.end)}`;
      if (!pend && pxNow != null && max != null && pxNow > max) {
        C.why = `Next window leans ${side} (grade ${lock.grade}), but the market already charges ${cents(pxNow)}, above the ${cents(max)} max. Already priced in.`;
        C.tags = ['Already priced in'];
        return C;
      }
      C.state = dir > 0 ? 'up' : 'down'; C.word = side; C.dir = dir; C.next = true; C.max = max; C.now = pxNow;
      C.why = pend ? `Entry logged ${-pend.entryRel}s before the open at ${cents1(pend.cost)} with fee.` : `Buy at or under ${cents(max)} before the open.`;
      C.tags = [`Grade ${pend ? pend.grade : lock.grade}`, 'Before open'];
      C.grid = [['Chance to win', `${Math.round(100 * pWin)}%`], ['Opens in', clock(w.remaining)], ['Polymarket price now', cents1(pxNow)]];
      return C;
    }
    C.lean = leanFor(now, w, ev);
    // WAIT: the one main reason.
    if (w.remaining <= PRE && app.preview && app.preview.w === w.end) {
      const p = app.preview.ev, f = p.blocked && p.blocked.find(g => g.id !== 'timing');
      C.forTxt = `Next window: ${winLbl(w.end)}`;
      C.why = p.dir === 0 ? 'Next window: no clear lean.' : !['A+', 'A', 'B'].includes(p.grade) ? `Next window leans ${p.dir > 0 ? 'UP' : 'DOWN'} but only grade ${p.grade} (needs B).` : f ? `Next window: ${f.fail}.` : 'Next window: waiting for the price check.';
    } else if (ev) {
      const f = ev.blocked.find(g => g.id !== 'timing');
      C.why = w.elapsed > 45 ? 'Entries for this window are closed.' : ev.dir === 0 ? 'No clear lean this window.' : f ? `${f.fail}.` : !['A+', 'A', 'B'].includes(ev.grade) ? `Grade ${ev.grade} is too weak (needs B).` : 'Waiting for the next check.';
    } else C.why = 'Evaluating…';
    return C;
  }

  // ---- scalp card: live tracker for open trades, otherwise the current plan or WAIT
  let lastPlan = null;
  function scalpCtx(now) {
    const w = E.windowInfo(now);
    const ages = feedAges(now);
    const demo = feed.isDemo();
    // Only the book of the window being traded (a trade is never priced on the next window's market).
    const sideBook = demo ? demoBook : (dir, ws) => market.state.wStart === (ws ?? w.start) && market.state.wStart === w.start ? market.sideBook(dir) : null;
    const ptb = currentPtb();
    return { now, win: w, ev: app.ev && app.ev.window.start === w.start ? app.ev : null, price: app.livePx ?? (app.data && app.data.price), basis: basisNow(), ptb: ptb ? ptb.v : null, sideBook, tradeAge: ages.trade, bookAge: demo ? 0 : ages.book, stake: app.stake, demo, winEnd: s => s + W5 };
  }
  // Simulated order book for the demo feed: around the model's fair value with a 2¢ spread.
  function demoBook(dir) {
    const ev = app.ev; if (!ev || ev.pUp == null) return null;
    const mid = Math.min(0.95, Math.max(0.05, dir > 0 ? ev.pUp : 1 - ev.pUp));
    const lv = (p0, s) => Array.from({ length: 8 }, (_, i) => [Math.round((p0 + s * i * 0.01) * 100) / 100, 60 + 40 * i]);
    const ask = Math.round((mid + 0.01) * 100) / 100, bid = Math.round((mid - 0.01) * 100) / 100;
    return { ask, bid, asks: lv(ask, 1), bids: lv(bid, -1), fee: P.DEFAULT_FEE, t: Date.now(), slug: null, token: 'sim' };
  }
  function scalpCard(now, w) {
    const ctx = scalpCtx(now);
    const C = { state: 'wait', word: 'WAIT', forTxt: winLbl(w.start), why: '', tags: [], max: null, now: null, grid: [], link: market.state.market && market.state.market.slug, dir: 0, buttons: {} };
    const open = S.openTrades().filter(t => !!t.demo === ctx.demo);
    const tr = app.track || [];
    const real = open.find(t => t.kind === 'real'), paper = open.find(t => t.kind === 'paper');
    const t = real || paper;
    if (t) {
      const x = tr.find(z => z.trade.id === t.id) || {};
      const side = t.dir > 0 ? 'UP' : 'DOWN';
      C.state = t.dir > 0 ? 'up' : 'down'; C.dir = t.dir;
      C.word = x.state || t.state || 'HOLD';
      C.forTxt = `${side} scalp · ${winLbl(t.wStart)} · exit by ${U.hhmmss(t.plan.exitBy)} (${clock((t.plan.exitBy - now) / 1000)})`;
      const act = { HOLD: 'Hold. Sell at the take-profit, the stop, or the exit time, whichever comes first.', 'TAKE PROFIT': 'Sell now: take-profit reached.', STOP: 'Sell now: stop hit. The stop is locked; never widen it or average down.', 'TIME EXIT': 'Sell now: exit time reached. Never hold a scalp to the result.' }[C.word];
      C.why = act;
      C.tags = [t.kind === 'real' ? 'Your trade' : null, t.against ? 'Against main model' : null];
      C.max = x.sell; C.maxLbl = 'Sell now'; C.now = null;
      const fillTxt = t.kind === 'real' ? `${t.entry.shares.toFixed(1)} shares at ${cents1(t.entry.px)} (${t.entry.src === 'wallet' ? 'from wallet' : 'entered by you'})`
        : paper && paper.fill ? fillStatus(paper) : S.isAddr(S.state.wallet) ? 'Not filled' : 'No wallet set: tap I entered';
      const pl = t.plan;
      C.grid = [
        ['Sell price now (your size)', cents1(x.sell)],
        ['Net P&L now', x.net == null ? '—' : `${U.money(x.net)} (${x.net >= 0 ? '+' : '−'}${Math.abs(100 * x.net / Math.max(1e-9, t.sharesLeft)).toFixed(1)}¢/share)`],
        ['Take profit (sell at bid)', cents(pl.tp)], ['Stop (locked)', cents(pl.stop)], ['Max entry', cents(pl.maxEntry)],
        ['Net win / net loss per share', `+${(100 * pl.netWin).toFixed(1)}¢ / −${(100 * pl.netLoss).toFixed(1)}¢`],
        ['Break-even win rate', `${Math.round(100 * pl.be)}%`],
        ['Entry (ask + fee)', `${cents1(t.entry.px)} + ${cents1(t.entry.fee)}`], ['Shares left', `${t.sharesLeft.toFixed(1)} of ${t.entry.shares.toFixed(1)}`],
        ['BTC invalidation (Binance)', U.px(pl.invBtc)], ['Your order', fillTxt],
      ];
      C.buttons = { entered: !real, sold: !!real };
      app.lastCallForReal = t.kind === 'paper' ? t : app.lastCallForReal;
      return C;
    }
    const dis = S.disabled();
    if (dis) { C.why = `Scalp calls disabled: the paper record lost ${U.money(dis.pnl)} over ${dis.n} trades after fees.`; return C; }
    const p = lastPlan;
    C.why = p && p.wait ? `${p.wait}.` : 'Scanning 1m setups…';
    return C;
  }
  function fillStatus(paper) {
    const f = paper.fill; if (!f) return '—';
    const of = paper.plan.shares;
    if (f.filled <= 0.01) return paper.plan.ask > paper.plan.maxEntry || (f.ask != null && f.ask > paper.plan.maxEntry) ? 'Not filled · Cancel order, don\'t chase' : 'Not filled';
    if (f.filled < of * 0.98) return `Partly filled: ${f.filled.toFixed(1)} of ${of.toFixed(1)} shares`;
    return 'Filled';
  }

  function renderMain() {
    const now = feed.now(), w = E.windowInfo(now);
    const C = app.mode === 'scalp' ? scalpCard(now, w) : standardCard(now, w);
    app.callDir = C.next ? 0 : C.dir; // colour the current window's panel only for a call on the current window
    const card = $('mainCard');
    card.dataset.state = C.state;
    $('mWord').textContent = C.word;
    $('mFor').textContent = C.forTxt;
    $('mWhy').textContent = C.why;
    $('mLean').textContent = C.lean || '';
    $('mLean').hidden = !C.lean || C.state !== 'wait';
    $('mTags').innerHTML = C.tags.filter(Boolean).map(t => `<span class="mtag">${U.esc(t)}</span>`).join('');
    const isCall = C.state !== 'wait';
    $('mMaxBox').hidden = !isCall || C.max == null;
    $('mMaxLbl').textContent = C.maxLbl || (app.mode === 'scalp' ? 'Max entry' : 'Max price');
    $('mMax').textContent = C.maxLbl ? cents1(C.max) : cents(C.max);
    $('mNow').textContent = C.now != null ? `now ${cents1(C.now)}` : '';
    $('mMax').className = 'num ' + (C.maxLbl || C.max == null || C.now == null ? '' : C.now <= C.max - 0.02 ? 'ok' : C.now <= C.max ? 'near' : 'over');
    $('mGrid').hidden = !isCall || !C.grid.length;
    $('mGrid').innerHTML = C.grid.map(([k, v]) => `<div><span>${U.esc(k)}</span><b class="num">${U.esc(v)}</b></div>`).join('');
    $('mTimer').textContent = app.mode === 'scalp' && isCall ? `Window closes in ${clock(w.remaining)}` : timerText(w);
    $('mFill').style.width = `${(w.elapsed / 300) * 100}%`;
    $('mCut').style.left = `${(45 / 300) * 100}%`;
    $('mPaper').textContent = U.paperLine(app.mode, mgr, S, feed.isDemo());
    $('actBtn').href = C.link ? `https://polymarket.com/event/${C.link}` : 'https://polymarket.com/crypto/5M';
    $('iEntered').hidden = !(C.buttons && C.buttons.entered);
    $('iSold').hidden = !(C.buttons && C.buttons.sold);
    // Header countdown for the next window's call (last 30 s).
    const hn = $('hdrNext'), lk = app.readyLock && app.readyLock.w === w.end ? app.readyLock.ev : null;
    if (app.mode === 'standard' && lk && w.remaining <= 30 && lk.dir !== 0 && ['A+', 'A', 'B'].includes(lk.grade)) {
      hn.hidden = false; hn.className = 'hdr-next ' + (lk.dir > 0 ? 'up' : 'down');
      hn.textContent = `Next ${lk.dir > 0 ? 'UP' : 'DOWN'} ${lk.grade} · ${clock(w.remaining)}`;
    } else hn.hidden = true;
  }

  // ---------------------------------------------------------------- scalp loop (every second)
  let walletBusy = false;
  function scalpTick() {
    const now = feed.now();
    const ctx = scalpCtx(now);
    // Track open trades first (exits, alerts, data loss).
    app.track = S.track(ctx, (t, state) => {
      const side = t.dir > 0 ? 'UP' : 'DOWN';
      notify(`BTC 5m: ${state} ${side} scalp`, `Sell ${side} shares now · sell price ~${cents1((app.track.find(x => x.trade.id === t.id) || {}).sell)}`, 20000);
      U.toast(`${state}: ${side} scalp`);
    });
    const lost = app.track.some(x => x.lost);
    $('lostBanner').classList.toggle('show', lost);
    if (lost) $('lostTxt').textContent = 'The price or order-book feed stopped during an open scalp. Check your position on Polymarket directly.';
    // New plan (only while no paper trade is open).
    if (!S.openTrades().some(t => t.kind === 'paper' && !!t.demo === ctx.demo)) {
      lastPlan = ctx.ev ? S.plan(ctx) : { wait: 'Evaluating' };
      if (lastPlan && !lastPlan.wait && !S.disabled()) {
        const t = S.issue(lastPlan, ctx.demo);
        if (t) {
          renderRecords();
          if (app.mode === 'scalp') notify(`BTC 5m: ${t.dir > 0 ? 'UP' : 'DOWN'} scalp`, `Max entry ${cents(t.plan.maxEntry)} · TP ${cents(t.plan.tp)} · stop ${cents(t.plan.stop)} · exit by ${U.hhmmss(t.plan.exitBy)}`, 20000);
          if (!ctx.demo) setTimeout(() => { const b = market.sideBook(t.dir); const a = b && P.fillPrice(b.asks, app.stake); if (a) { t.lagEntry = { px: a, fee: P.feePerShare(a, b.fee) }; S.save(); renderRecords(); } }, 600);
        }
      }
    }
    // Wallet: read real fills for the open call's token (public activity feed; no keys).
    const call = S.openTrades().find(t => t.kind === 'paper' && !t.demo);
    const real = S.openTrades().find(t => t.kind === 'real' && !t.demo);
    if (S.isAddr(S.state.wallet) && (call || real) && !walletBusy && now - (app.walletAt || 0) > 5000) {
      walletBusy = true; app.walletAt = now;
      const base = real || call;
      const token = base.plan.token;
      S.walletFills(token, base.t).then(f => {
        if (!f) return;
        if (call) { const b = market.sideBook(call.dir); call.fill = { filled: f.buy.shares, avg: f.buy.avg, ask: b ? b.ask : null }; }
        if (f.buy.shares > 0.01) {
          const rt = S.addReal(call || { id: base.callId, wStart: base.wStart, dir: base.dir, against: base.against, setup: base.setup, plan: base.plan }, f.buy.avg, f.buy.shares, 'wallet');
          const sold = rt.exits.reduce((s, x) => s + x.shares, 0);
          if (f.sell.shares > sold + 0.01) S.recordExit(rt, f.sell.avg, f.sell.shares - sold, 'sold (wallet)', Date.now());
        }
        S.save(); renderRecords();
      }).catch(() => {}).finally(() => { walletBusy = false; });
    }
    // Keep the book fresh every second while a trade is open.
    if (!ctx.demo && S.openTrades().length && !document.hidden) market.refresh(now);
    if (app.mode === 'scalp') renderMain();
    const wi = S.state.walletInfo;
    $('recInfo').textContent = `${S.rec.on ? `${S.rec.n.toLocaleString()} book snapshots recorded here` : 'recording unavailable in this browser'}${wi ? ` · wallet read ${Math.round((Date.now() - wi.t) / 1000)}s ago${wi.newest ? `, newest fill ${Math.round((Date.now() - wi.newest) / 1000)}s old (Polymarket caches this feed ~15 s)` : ''}` : ''}`;
  }
  setInterval(scalpTick, 1000);

  // Manual "I entered" / "I sold" (price and shares only).
  let formMode = null;
  function openForm(kind) {
    formMode = kind; $('realForm').hidden = false;
    $('realFormLbl').textContent = kind === 'entered' ? 'Your entry' : 'Your sale';
    $('realPx').value = ''; $('realSh').value = '';
    $('realPx').focus();
  }
  $('iEntered').addEventListener('click', () => openForm('entered'));
  $('iSold').addEventListener('click', () => openForm('sold'));
  $('realCancel').addEventListener('click', () => { $('realForm').hidden = true; });
  $('realForm').addEventListener('submit', e => {
    e.preventDefault();
    const pxv = parseFloat($('realPx').value) / 100, sh = parseFloat($('realSh').value);
    if (!(pxv > 0 && pxv < 1 && sh > 0)) return;
    if (formMode === 'entered') {
      const base = S.openTrades().find(t => t.kind === 'paper') || app.lastCallForReal;
      if (base) S.addReal(base, pxv, sh, 'manual');
    } else {
      const rt = S.openTrades().find(t => t.kind === 'real');
      if (rt) S.recordExit(rt, pxv, sh, 'sold (manual)', Date.now());
    }
    $('realForm').hidden = true; renderMain(); renderRecords();
  });

  // ---------------------------------------------------------------- UI clocks
  setInterval(() => {
    const now = feed.now();
    const left = Math.max(0, app.nextAt - now);
    $('refreshArc').style.strokeDashoffset = String(62.83 * (1 - left / (app.step || REFRESH)));
    renderWindowCard();
    const a = mgr.state.active;
    if (a && a.status === 'live') {
      const dk = E.decay((now - Math.max(a.t, a.wStart)) / 1000, 'standard');
      if (dk.phase === 'expired' || now >= a.wStart + W5) { a.status = 'expired'; a.endT = now; a.endReason = dk.phase === 'expired' ? 'decayed' : 'window closed'; persist(); renderRecords(); }
    }
  }, 1000);
  setInterval(drawChart, 2000);
  // Fast clock: countdowns tick 4× a second; the market switches the instant a window opens.
  setInterval(() => {
    const now = feed.now(), w = E.windowInfo(now);
    if (app.lastWs !== w.start) { app.lastWs = w.start; if (!feed.isDemo()) market.refresh(now).then(renderMarket); }
    if (app.mode === 'standard') renderMain(); else { $('mTimer').textContent = S.openTrades().length ? `Window closes in ${clock(w.remaining)}` : timerText(w); $('mFill').style.width = `${(w.elapsed / 300) * 100}%`; }
    if (!feed.isDemo()) {
      const ag = feedAges(now), el = $('ages');
      el.hidden = false;
      el.textContent = `trade ${fmtAge(ag.trade)} · book ${fmtAge(ag.book)}`;
      el.className = 'ages num' + (ag.trade >= 10 || ag.book >= 10 ? ' bad' : '');
    } else $('ages').hidden = true;
    $('refreshTxt').textContent = `${Math.ceil(Math.max(0, app.nextAt - now) / 1000)}s`;
  }, 250);
  setInterval(() => { if (!feed.isDemo() && !document.hidden) market.refresh(feed.now()); else renderMarket(); }, 2000);

  // Price fallback: if the trade stream is silent for 4 s, poll the last price over REST every 2 s.
  setInterval(async () => {
    if (feed.isDemo() || document.hidden || Date.now() - (app.tickAt || 0) < 4000) return;
    const src = (app.data && app.data.source && app.data.source.rest) || 'https://data-api.binance.vision';
    try {
      const r = await fetch(`${src}/api/v3/ticker/price?symbol=BTCUSDT`, { cache: 'no-store' });
      const j = await r.json(); const p = +j.price;
      if (Number.isFinite(p)) { app.livePx = p; app.tickAt = Date.now(); renderPrice(); if (mgr.tick(p, feed.now())) { persist(); renderAll(); } }
    } catch (e) { /* next try in 2 s */ }
  }, 2000);

  // ---------------------------------------------------------------- controls
  function setMode(m) {
    app.mode = m;
    document.querySelectorAll('.mode-seg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
    $('realForm').hidden = true;
    persist();
    renderAll();
  }
  document.querySelectorAll('.mode-seg button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  document.querySelectorAll('#tfSeg button').forEach(b => b.addEventListener('click', () => {
    app.tf = b.dataset.tf;
    document.querySelectorAll('#tfSeg button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    persist(); drawChart();
  }));
  $('zonesToggle').addEventListener('change', () => { app.zones = $('zonesToggle').checked; persist(); drawChart(); });
  $('refreshBtn').addEventListener('click', () => cycle(true));
  const reEval = () => { if (app.data) { app.ev = evaluate(app.data, feed.now()); U.renderGates(app.ev); renderMain(); } renderMarket(); persist(); };
  $('mktUp').addEventListener('input', reEval);
  $('minEdge').addEventListener('input', () => { const v = parseFloat($('minEdge').value); app.minEdge = Number.isFinite(v) ? Math.max(0.5, Math.min(20, v)) : 1; reEval(); });
  $('stake').addEventListener('input', () => { const v = parseFloat($('stake').value); if (v > 0) { app.stake = v; persist(); renderRecords(); } });
  $('wallet').addEventListener('change', () => {
    const v = $('wallet').value.trim();
    if (v && !S.isAddr(v)) { U.toast('That is not a wallet address (0x + 40 hex characters). Never paste a private key here.'); $('wallet').value = S.state.wallet; return; }
    S.state.wallet = v; S.save(); U.toast(v ? 'Wallet saved in this browser only' : 'Wallet removed');
  });
  $('exportBooks').addEventListener('click', async () => {
    const rows = await S.exportBooks();
    const blob = new Blob([JSON.stringify(rows)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `polymarket-btc5m-books-${Date.now()}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
  $('retryLive').addEventListener('click', () => { feed.stopDemo(); if (mgr.state.active && mgr.state.active.demo) mgr.state.active = null; $('demoBanner').classList.remove('show'); $('feedTxt').textContent = 'Connecting…'; app.livePx = null; cycle(true); });
  let armed = 0;
  $('clearHist').addEventListener('click', e => {
    if (Date.now() - armed > 3000) { armed = Date.now(); e.target.textContent = 'Tap again to clear'; setTimeout(() => { e.target.textContent = 'Clear'; }, 3000); return; }
    if (app.mode === 'scalp') { S.state.trades = S.state.trades.filter(t => t.status === 'open'); S.save(); }
    else mgr.state.history = mgr.state.active && mgr.state.active.status === 'live' ? [mgr.state.active] : [];
    e.target.textContent = 'Clear'; armed = 0; persist(); renderRecords();
  });
  $('copyCsv').addEventListener('click', async () => {
    let rows;
    if (app.mode === 'scalp') {
      rows = [['time', 'type', 'side', 'against_model', 'entry', 'entry_fee', 'lag_entry', 'shares', 'tp', 'stop', 'exit_by', 'exit_avg', 'exit_reason', 'pnl', 'pnl_per_share']]
        .concat(S.state.trades.map(t => { const sh = t.exits.reduce((s, x) => s + x.shares, 0); return [new Date(t.t).toISOString(), t.kind, t.dir > 0 ? 'UP' : 'DOWN', !!t.against, t.entry.px.toFixed(4), t.entry.fee.toFixed(5), t.lagEntry ? t.lagEntry.px.toFixed(4) : '', t.entry.shares.toFixed(2), t.plan.tp, t.plan.stop, new Date(t.plan.exitBy).toISOString(), sh ? (t.exits.reduce((s, x) => s + x.px * x.shares, 0) / sh).toFixed(4) : '', t.endReason || '', t.pnl != null ? t.pnl.toFixed(4) : '', t.pnlPerShare != null ? t.pnlPerShare.toFixed(4) : '']; }));
    } else {
      rows = [['time', 'window', 'entry_vs_open_s', 'call', 'grade', 'ask', 'fill', 'fee', 'cost', 'lag_cost', 'p_win', 'edge', 'status', 'polymarket_result', 'settled_by', 'result', 'pnl_per_share']]
        .concat(mgr.state.history.map(h => [new Date(h.t).toISOString(), new Date(h.wStart).toISOString(), h.entryRel ?? h.elapsed ?? '', h.dir > 0 ? 'UP' : 'DOWN', h.grade, h.ask ?? '', h.mktPx ?? '', h.fee != null ? h.fee.toFixed(5) : '', h.cost != null ? h.cost.toFixed(4) : '', h.lagCost != null ? h.lagCost.toFixed(4) : '',
          h.pWin != null ? h.pWin.toFixed(4) : '', h.edge != null ? h.edge.toFixed(4) : '', h.status, h.outcome == null ? '' : h.outcome > 0 ? 'Up' : 'Down', h.resSrc || '', h.result || 'pending', h.pnl != null ? h.pnl.toFixed(4) : '']));
    }
    const csv = rows.map(r => r.join(',')).join('\n');
    try { await navigator.clipboard.writeText(csv); U.toast('Record copied as CSV'); } catch (err) { U.toast('Clipboard blocked by the browser'); }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) cycle(true); });
  const ro = new ResizeObserver(drawChart); ro.observe($('chart'));

  // ---------------------------------------------------------------- auto-update
  const BUILD = (document.querySelector('meta[name="build"]') || {}).content || '0';
  let pendingUpdate = false;
  async function checkUpdate() {
    if (location.protocol === 'file:') return;
    try {
      const r = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!r.ok) return;
      const j = await r.json();
      if (j.v && j.v !== BUILD && sessionStorage.getItem('btc5m.reloadedFor') !== j.v) pendingUpdate = j.v;
    } catch (e) { /* offline */ }
    if (pendingUpdate) {
      const w = E.windowInfo(feed.now()), live = (mgr.state.active && mgr.state.active.status === 'live') || S.openTrades().length;
      if (!live || (w.elapsed > 60 && w.remaining > 45)) {
        U.toast('New version published. Updating…');
        persist();
        sessionStorage.setItem('btc5m.reloadedFor', pendingUpdate);
        setTimeout(() => location.reload(), 1500);
      }
    }
  }
  setInterval(checkUpdate, 60e3); setTimeout(checkUpdate, 5000);

  // ---------------------------------------------------------------- boot
  document.querySelectorAll('#tfSeg button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.tf === app.tf)));
  { const M = E.MODEL, age = Math.floor((Date.now() - Date.parse(M.updated)) / 864e5);
    $('mFresh').textContent = `Model coefficients fit on ${M.trained} official results, updated ${M.updated} (${age} days ago)${age > 35 ? ' · due for a refit' : ''}. Nov 20–Dec 21 is not a clean test period (several settings were chosen on it); the live record from Dec 22 on is the honest test.`; }
  setMode(app.mode);
  if (location.hash !== '#demo') {
    market.history(20).catch(() => {}); setInterval(() => market.history(6).catch(() => {}), 5 * 60e3);
    const w0 = E.windowInfo(Date.now()).start;
    for (let k = 0; k <= 21; k++) loadTwap(w0 - k * W5).catch(() => {});
    loadPmLive(w0);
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
