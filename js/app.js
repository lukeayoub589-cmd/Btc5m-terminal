/* App controller: evaluation loop aligned to the clock, live ticks, the main card, pre-open calls, scalp
 * tracking, persistence, demo fallback, and wiring between DATA, ENGINE, POLY, SCALP and UI. */
(function () {
  'use strict';
  const E = window.ENGINE, U = window.UI, D = window.DATA, P = window.POLY, S = window.SCALP, I = window.INWIN, FD = window.FADE, FC = window.FORECAST;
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
    // Scalp calls were stopped on Dec 23 2026 (they lost money in past-trade tests); the page always runs Standard.
    mode: 'standard',
    tf: ['m1', 'm5', 'm15'].includes(saved.tf) ? saved.tf : 'm5',
    zones: !!saved.zones,
    data: null, ev: null, nextAt: 0, busy: false, demoCycles: 0, livePx: null, lastErr: null,
    minEdge: Number.isFinite(+saved.minEdge) ? Math.max(0.5, +saved.minEdge) : 1, stake: +saved.stake > 0 ? +saved.stake : 10, alerts: !!saved.alerts,
  };
  $('minEdge').value = app.minEdge; $('stake').value = app.stake;
  $('wallet').value = S.state.wallet || '';
  const mgr = E.createManager({ history: saved.history || [], active: saved.active && saved.active.status === 'live' ? saved.active : null });
  // Simulated signals are never saved, so they can't pollute live stats after a reload.
  const persist = () => { const a = mgr.state.active; store.save({ mode: app.mode, tf: app.tf, zones: app.zones, history: mgr.state.history.filter(h => !h.demo), active: a && !a.demo ? a : null, mktUp: $('mktUp').value, minEdge: app.minEdge, stake: app.stake, alerts: app.alerts }); };
  if (saved.mktUp) $('mktUp').value = saved.mktUp;

  const feed = D.createFeed({
    onTick(p, t) {
      app.livePx = p; app.tickAt = Date.now(); app.pxAt = Date.now(); app.wsAt = Date.now();
      renderPrice();
      if (mgr.tick(p, t)) { persist(); renderRecords(); }
    },
    onStatus(s) {
      const dot = $('feedDot'), txt = $('feedTxt');
      if (s.kind === 'live') { dot.className = 'dot live'; txt.textContent = `${s.source} · live`; $('errBanner').classList.remove('show'); }
      else if (s.kind === 'demo') { dot.className = 'dot demo'; txt.textContent = 'Simulated feed'; $('demoBanner').classList.add('show'); $('errBanner').classList.remove('show'); }
      else { dot.className = 'dot err'; txt.textContent = 'Feed error, retrying'; }
    },
  });

  // ---------------------------------------------------------------- Polymarket odds + Chainlink settlement price
  const market = P.createMarket({ stake: () => app.stake, onUpdate: st => { renderMarket(); if (st.ok && st.book) { S.record(st.book, st.wStart, Date.now()); I.addMid(st.wStart, st.book.up, st.book.dn, feed.now()); } } });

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
    app.basisOk = !!(rb && rb.n >= 5);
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
  // For display only: no Chainlink estimate (and so no distance) until the gap has 5 windows behind it. In the first
  // seconds after the page opens the fallback gap can be tens of dollars off, so the page shows a dash instead.
  const clReady = () => feed.isDemo() || !!app.basisOk;
  const clShow = () => clReady() ? clNow() : null;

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
    const iwm = app.mode === 'standard' && app.inw && app.inw.w === E.windowInfo(now).start && !app.inw.err ? app.inw : null;
    const pm = app.mode === 'standard' && !feed.isDemo() ? (iwm ? iwm.pUp : null) : ev ? ev.pUp : null;
    U.renderMarket(pm, q, status, app.minEdge / 100, st.market && st.market.slug, app.callDir || 0);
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
  // Browsers (iPhone Safari above all) only let a page make sound after a tap on that page. After a reload,
  // auto-updates included, the sound stays blocked until the next tap, so the first tap anywhere unlocks it
  // and the Alerts button says when it's still blocked.
  const soundReady = () => !!actx && actx.state === 'running';
  function unlockAudio() {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      decodeAlert();
      if (actx.state !== 'running') actx.resume().then(renderAlertBtn, () => {});
      const b = actx.createBuffer(1, 1, 22050), src = actx.createBufferSource();
      src.buffer = b; src.connect(actx.destination); src.start(0);
      actx.onstatechange = renderAlertBtn;
    } catch (e) { /* no Web Audio */ }
    renderAlertBtn();
  }
  // (Taps on the Alerts button itself are left to its own handler, so a 'Tap for sound' tap doesn't also switch alerts off.)
  ['pointerdown', 'touchend', 'keydown'].forEach(t => document.addEventListener(t, e => { if (!soundReady() && !(e.target.closest && e.target.closest('#alertBtn'))) unlockAudio(); }, { capture: true, passive: true }));
  // iPhone: the default audio type is muted by the ring/silent switch. 'playback' plays through it (iOS 17+),
  // but it also pauses other audio, so it's set only for the length of the alert.
  const AS = navigator.audioSession;
  let asTimer = null;
  function audioForAlert() {
    if (!AS) return;
    try { AS.type = 'playback'; clearTimeout(asTimer); asTimer = setTimeout(() => { try { AS.type = 'auto'; } catch (e) {} }, 1500); } catch (e) {}
  }
  // Keep the screen on while alerts are on and the page is in view: phones pause a page when the screen locks,
  // and a paused page can't check or alert. The browser drops the lock when the page is hidden; it's taken again on return.
  let wake = null;
  async function keepAwake() {
    if (!app.alerts || document.hidden || !('wakeLock' in navigator) || (wake && !wake.released)) return;
    try { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } catch (e) { wake = null; }
  }
  function releaseAwake() { try { wake && wake.release(); } catch (e) {} wake = null; }
  document.addEventListener('visibilitychange', keepAwake);
  ['pointerdown', 'touchend'].forEach(t => document.addEventListener(t, keepAwake, { capture: true, passive: true }));
  // Alert sound: Luke's own file, sounds/alert.mp3 (chosen Dec 22). The file opens with about 0.9 s of silence,
  // so it's played from the first audible moment. The bytes are fetched at startup and decoded once audio exists;
  // until then (or if the file can't load) the synthesized tweet below plays instead.
  let alertBytes = null, alertBuf = null, alertOff = 0, alertDecoding = false, alertFailed = false, pendingBeep = 0;
  fetch('sounds/alert.mp3').then(r => r.ok ? r.arrayBuffer() : Promise.reject(new Error('no file'))).then(b => { alertBytes = b; decodeAlert(); }).catch(() => { alertFailed = true; });
  function playAlertBuf() {
    const src = actx.createBufferSource(); src.buffer = alertBuf; src.connect(actx.destination);
    src.start(actx.currentTime + 0.02, alertOff);
  }
  function decodeAlert() {
    if (alertBuf || alertDecoding || alertFailed || !alertBytes || !actx) return;
    alertDecoding = true;
    const fail = () => { alertDecoding = false; alertFailed = true; };
    const done = buf => {
      const d = buf.getChannelData(0); let i = 0;
      while (i < d.length && Math.abs(d[i]) < 0.01) i++;
      alertOff = i < d.length ? Math.max(0, i / buf.sampleRate - 0.02) : 0; alertBuf = buf; alertDecoding = false;
      // A beep asked for while the file was still decoding (e.g. the first tap after a reload) plays now.
      if (pendingBeep && Date.now() - pendingBeep < 1500) { pendingBeep = 0; try { playAlertBuf(); } catch (e) {} }
    };
    try {
      const pr = actx.decodeAudioData(alertBytes.slice(0), done, fail);
      if (pr && pr.catch) pr.catch(fail);
    } catch (e) { fail(); }
  }
  function tweet() {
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
  }
  function beep() {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      audioForAlert();
      if (alertBuf) { playAlertBuf(); return; }
      decodeAlert();
      if (alertDecoding) {
        pendingBeep = Date.now();
        setTimeout(() => { if (pendingBeep) { pendingBeep = 0; try { tweet(); } catch (e) {} } }, 1500);
        return;
      }
      tweet();
    } catch (e) { /* audio blocked */ }
  }
  function notify(title, body, hold = 45000) {
    if (!app.alerts) return;
    try { if (app.qv) app.qv.muteFor(8000); } catch (e) {}
    beep();
    try { navigator.vibrate && navigator.vibrate([120, 60, 120]); } catch (e) {}
    try { if ('Notification' in window && Notification.permission === 'granted') { const n = new Notification(title, { body, tag: 'btc5m', renotify: true }); n.onclick = () => { window.focus(); n.close(); }; setTimeout(() => n.close(), hold); } } catch (e) {}
    const t0 = document.title; document.title = `● ${title.replace('BTC 5m: ', '')}`; setTimeout(() => { document.title = t0; }, hold);
  }
  function renderAlertBtn() {
    const muted = app.alerts && !soundReady();
    $('alertBtn').setAttribute('aria-pressed', String(app.alerts));
    $('alertBtn').classList.toggle('needs-tap', muted);
    $('alertTxt').textContent = !app.alerts ? 'Alerts off' : muted ? 'Tap for sound' : 'Alerts on';
  }
  $('alertBtn').addEventListener('click', async () => {
    if (app.alerts && $('alertBtn').classList.contains('needs-tap')) { unlockAudio(); beep(); keepAwake(); U.toast('Alert sound on'); return; }
    app.alerts = !app.alerts; renderAlertBtn(); persist();
    if (!app.alerts) { releaseAwake(); return; }
    unlockAudio(); beep(); keepAwake();
    if ('Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch (e) {} }
    const np = 'Notification' in window ? Notification.permission : 'unsupported';
    const awake = 'wakeLock' in navigator ? ' The screen stays on while this page is open.' : '';
    U.toast((np === 'granted' ? 'Alerts on: sound + notification for calls.' : 'Alerts on: sound for calls.') + awake + ' Keep this page open: a locked phone pauses it.');
  });
  renderAlertBtn();

  // ---------------------------------------------------------------- header price (Chainlink scale)
  // Polymarket settles on the 60-second average of Chainlink from 4:00 to 5:00, not on the last price. In that
  // last minute the card averages its Chainlink estimate second by second and counts the seconds still to come
  // at the current price, so a late wick across the line isn't shown as a flip.
  const settleAvg = { w: null, secs: new Map() };
  function distNow(cl, ptb) {
    if (cl == null || !ptb) return { v: null, lbl: 'Distance (est.)' };
    const now = feed.now(), w = E.windowInfo(now), el = (now - w.start) / 1000;
    if (settleAvg.w !== w.start) { settleAvg.w = w.start; settleAvg.secs = new Map(); }
    if (el < 240 || feed.isDemo()) return { v: cl - ptb.v, lbl: 'Distance (est.)' };
    settleAvg.secs.set(Math.floor(el), cl);
    const xs = [...settleAvg.secs.values()], left = Math.max(0, 300 - el);
    const avg = (xs.reduce((a, b) => a + b, 0) + cl * left) / (xs.length + left);
    return { v: avg - ptb.v, lbl: 'Distance, 60 s average (est.)' };
  }
  function renderPrice() {
    const cl = clShow();
    $('px').textContent = cl == null ? '—' : cl.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    $('pxSrc').textContent = feed.isDemo() ? 'sim' : 'est.';
    const c = $('pxChg');
    const ptb = currentPtb();
    if (cl != null && ptb) { const d = cl - ptb.v; c.textContent = `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)} vs price to beat`; }
    else c.textContent = '';
    // Keep the window card's BTC and distance in step with the header (they used to redraw at different moments).
    if (cl != null) $('clNow').textContent = U.px(cl);
    const dn = distNow(cl, ptb);
    if (dn.v != null) { $('distPx').textContent = U.sgn(dn.v); $('distLbl').textContent = dn.lbl; }
    else if (!clReady()) { $('clNow').textContent = '—'; $('distPx').textContent = '—'; $('distLbl').textContent = 'Distance (loading)'; }
  }
  function currentPtb() {
    const now = feed.now(), w = E.windowInfo(now).start;
    if (feed.isDemo()) return app.ev && app.ev.window.start === w && app.ev.window.open ? { v: app.ev.window.open, src: 'sim', err: 0 } : null;
    return app.ptb && app.ptb.w === w ? app.ptb : null;
  }

  function renderWindowCard() {
    const now = feed.now(), w = E.windowInfo(now);
    const ev = app.ev && app.ev.window.start === w.start ? app.ev : null;
    const ptb = currentPtb(), cl = clShow();
    const iw = app.mode === 'standard' && app.inw && app.inw.w === w.start && !app.inw.err ? app.inw : null;
    const qq = quotes(ev, now);
    const mktUp = qq && qq.up && qq.dn ? Math.min(0.99, Math.max(0.01, (qq.up.price + (1 - qq.dn.price)) / 2)) : qq && qq.up ? qq.up.price : null;
    const std = app.mode === 'standard' && !feed.isDemo();
    const pUp = iw ? iw.pUp : std ? mktUp : ev ? ev.pUp : null;
    $('probSrc').textContent = iw ? `in-window model, as of ${clock(iw.s)}` : std ? (mktUp != null ? `Polymarket's price (model checks from 0:10)` : 'waiting for prices') : 'model + current distance + time left';
    U.renderWindow({ src: iw ? 'inwin' : std ? 'market' : 'old', ev, now, mktUp, clNow: cl, clSrc: feed.isDemo() ? 'sim' : 'est', ptb, dist: distNow(cl, ptb).v, distLbl: cl == null && !clReady() ? 'Distance (loading)' : distNow(cl, ptb).lbl, pUp, bnPrice: app.livePx ?? (app.data && app.data.price), basisNow: feed.isDemo() ? null : app.basisNow, rb: rollingBasis(), callDir: app.callDir || 0 });
    try { renderForecast(w, std ? mktUp : null, ptb); } catch (e) { console.error(e); }
    const d = app.data;
    if (d && d.m1 && d.m1.length > 5) {
      const k = d.m1.slice(-5), v = k.reduce((s, x) => s + x.v, 0), b = k.reduce((s, x) => s + x.bv, 0);
      const buy = v > 0 ? b / v : 0.5;
      $('pBuy').style.width = `${(100 * buy).toFixed(0)}%`;
      $('pTxt').textContent = `Buyers ${(100 * buy).toFixed(0)}% · sellers ${(100 - 100 * buy).toFixed(0)}%${d.book && Number.isFinite(d.book.imbalance) ? ` · book ${d.book.imbalance >= 0 ? '+' : '−'}${Math.abs(100 * d.book.imbalance).toFixed(0)}%` : ''}${d.estimatedFlow ? ' (est.)' : ''}`;
    }
  }
  // ---------------------------------------------------------------- finish forecast (display only: never a call, alert or record)
  // Chance = the in-window model's chance of UP at its latest check; range = js/forecast.js (BTC alone).
  const usd = v => `$${Math.round(v).toLocaleString('en-US')}`;
  function fcNote() {
    const P0 = FC.PAST, r = s => P0.rows.find(x => x[0] === s);
    $('fcNote').textContent = `Past test (${P0.from}–${P0.to}, ${P0.windows.toLocaleString('en-US')} windows): the side it favoured won ${pct(r(30)[1])} of the time at 0:30, ${pct(r(120)[1])} at 2:00 and ${pct(r(240)[1])} at 4:00. Polymarket's own price at the same second: ${pct(r(30)[2])}, ${pct(r(120)[2])}, ${pct(r(240)[2])}. The market catches up within seconds, so this shows where the window stands, not a side to buy.`;
  }
  function renderForecast(w, mktUp, ptb) {
    const card = $('fcCard'); if (!card) return;
    if (!$('fcNote').textContent) fcNote();
    const ev = app.inw && app.inw.w === w.start && !app.inw.err ? app.inw : null;
    const fc = app.fc && app.fc.w === w.start ? app.fc : null;
    $('fcPtb').textContent = ptb ? `${usd(ptb.v)}${ptb.src === 'estimate' ? ' (est.)' : ''}` : '';
    if (ev) {
      card.dataset.empty = '';
      $('fcAsOf').textContent = `as of ${clock(ev.s)} · updates every 10 s`;
      $('fcAbove').textContent = pct(ev.pUp); $('fcBelow').textContent = pct(1 - ev.pUp);
      $('fcBarA').style.width = `${(100 * ev.pUp).toFixed(1)}%`;
      $('fcMkt').textContent = `Polymarket at that check: ${pct(ev.mu)} above${mktUp != null ? ` · now ${pct(mktUp)}` : ''}`;
    } else {
      card.dataset.empty = '1';
      const bad = app.inw && app.inw.w === w.start && app.inw.err;
      $('fcAsOf').textContent = feed.isDemo() ? 'needs live data' : w.elapsed < 10 ? `first forecast at 0:10 (in ${clock(10 - w.elapsed)})` : bad ? 'last check skipped' : 'waiting for a check';
      $('fcAbove').textContent = '—'; $('fcBelow').textContent = '—'; $('fcBarA').style.width = '50%';
      $('fcMkt').textContent = mktUp != null ? `Polymarket now: ${pct(mktUp)} above` : 'Polymarket: —';
    }
    const strip = $('fcStrip');
    if (!fc || fc.err) {
      strip.style.visibility = 'hidden'; $('fcLo').textContent = ''; $('fcHi').textContent = ''; $('fcMid').textContent = '—';
      $('fcRange').textContent = feed.isDemo() ? 'Needs live Binance data.' : fc && fc.err ? `Range not ready (${fc.err}).` : 'The price range appears at the first check (0:10).';
      return;
    }
    strip.style.visibility = '';
    // Scale: the 8-in-10 range plus a margin, stretched to show the price to beat when it is reasonably close.
    const wd = Math.max(1, fc.hi80 - fc.lo80);
    let d0 = fc.lo80 - 0.25 * wd, d1 = fc.hi80 + 0.25 * wd;
    const pv = ptb ? ptb.v : null, near = pv != null && pv > fc.lo80 - 1.5 * wd && pv < fc.hi80 + 1.5 * wd;
    if (near) { d0 = Math.min(d0, pv - 0.08 * wd); d1 = Math.max(d1, pv + 0.08 * wd); }
    const X = v => Math.min(100, Math.max(0, (100 * (v - d0)) / (d1 - d0)));
    const place = (id, a, b) => { const el = $(id); el.style.left = `${X(a)}%`; if (b != null) el.style.width = `${X(b) - X(a)}%`; };
    place('fcB80', fc.lo80, fc.hi80); place('fcB50', fc.lo50, fc.hi50); place('fcTick', fc.mid);
    const pm = $('fcPtbMark');
    if (pv == null) pm.hidden = true;
    else {
      pm.hidden = false;
      const x = near ? X(pv) : pv < d0 ? 0 : 100;
      pm.style.left = `${x}%`;
      pm.className = 'ptb' + (x < 12 ? ' edge-l' : x > 88 ? ' edge-r' : '');
      $('fcPtbTxt').textContent = near ? 'to beat' : pv < d0 ? `← to beat ${usd(pv)}` : `to beat ${usd(pv)} →`;
    }
    const lo = $('fcLo'), hi = $('fcHi');
    lo.textContent = usd(fc.lo80); hi.textContent = usd(fc.hi80);
    lo.style.left = `${X(fc.lo80)}%`; hi.style.left = `${X(fc.hi80)}%`;
    $('fcMid').textContent = `about ${usd(fc.mid)}`;
    $('fcRange').innerHTML = `Half the time between <b>${usd(fc.lo50)}</b> and <b>${usd(fc.hi50)}</b> · 8 in 10 between <b>${usd(fc.lo80)}</b> and <b>${usd(fc.hi80)}</b> <span class="fc-src">(BTC alone, as of ${clock(fc.s)})</span>`;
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
  // The older model's call levels are not drawn: its calls are no longer shown on the card.
  // The chart is js/chart.js (its own data, tools and timer); this only asks it to redraw.
  function drawChart() { if (app.chart) app.chart.redraw(); }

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
        // The older before-open model keeps logging in the background (Details); calls and alerts come from js/inwin.js.
        lagFill(s, () => market.refresh(feed.now()).then(() => market.quote(s.dir)));
      }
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
      market.peek(w.end).then(q => { if (q) { app.nextQ = { ...q, w: w.end, t: feed.now() }; I.addMid(w.end, q.up, q.dn, feed.now()); } }).catch(() => {}).finally(() => { app.peeking = false; });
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
          lagFill(rec, () => market.peek(w.end).then(x => x && (sig.dir > 0 ? x.up : x.dn)));
        }
      }
    }
  }
  setInterval(previewTick, 1000);

  // ---------------------------------------------------------------- in-window model: checks, calls, records
  app.inw = null;
  const inwDone = new Set(); let inwBusy = false;
  async function inwTick() {
    if (feed.isDemo() || inwBusy) return;
    const now = feed.now(), w = E.windowInfo(now), el = (now - w.start) / 1000;
    const s = I.CHECKS.find(c => el >= c + 0.4 && el < c + 8 && !inwDone.has(`${w.start}:${c}`));
    if (s == null) return;
    inwDone.add(`${w.start}:${s}`); inwBusy = true;
    try {
      // Wait until Binance shows a bar for second s itself: that proves the bar for s-1 is final (not still forming,
      // and not missing). Using a stale or half-formed last second made live inputs differ from the tested ones.
      // Refetch every 0.6 s up to 5 s after the check time, then go ahead with what there is (as before).
      let k = await I.klines(w.start);
      while (!k.some(x => x.r >= s) && feed.now() < w.start + (s + 5) * 1000) {
        await new Promise(z => setTimeout(z, 600));
        k = await I.klines(w.start);
      }
      const ev = I.features(k, w.start, s, feed.now()); ev.w = w.start; ev.s = s;
      const call = I.decide(ev, feeRate());
      app.inw = ev;
      if (call && !I.forWindow(w.start, false)) {
        // Price the call on a book requested after the decision, never an older one (up to 3 s to get it).
        const tCall = feed.now();
        const st = await Promise.race([market.refreshAfter(tCall, feed.now), new Promise(z => setTimeout(() => z(null), 3000))]);
        const q = st && st.ok && st.wStart === w.start && st.t >= tCall ? market.quote(call.dir) : null;
        if (!q) ev.why = 'Polymarket order book not fresh';
        else {
          const r = feeRate();
          const rec = I.issue({ t: feed.now(), w: w.start, s, dir: call.dir, pSide: call.pSide, mk: call.mk, edge: call.edge, pUp: ev.pUp, ask: q.ask, price: q.price, fee: q.fee, cost: q.cost, max: I.maxPrice(call.pSide, r), btc: ev.btc, stake: app.stake, feeRate: r });
          if (rec) {
            const side = rec.dir > 0 ? 'UP' : 'DOWN';
            notify(`BTC 5m: ${side} now`, `Model ${pct(rec.pSide)} (past calls like this won ${pct(I.pastWon(rec.pSide).won)}) vs Polymarket ${cents(rec.mk)} · buy at or under ${cents(dispMaxIn(rec))}${dispFee() !== 0.05 ? ` (${Math.round(100 * dispFee())}% fee)` : ''} · closes in ${clock((w.end - feed.now()) / 1000)}`);
            U.toast(`${side} · model ${pct(rec.pSide)} vs ${cents(rec.mk)} · max ${cents(rec.max)}`);
            rec.bookMs = st.t - tCall; // how long after the decision the call's book was requested (ms)
            // +600 ms price: a book requested at least 600 ms after the call (not one already in flight from before).
            setTimeout(() => market.refreshAfter(rec.t + 600, feed.now).then(s2 => {
              const q2 = s2.ok && s2.wStart === rec.w && s2.t >= rec.t + 600 ? market.quote(rec.dir) : null;
              if (q2) { rec.lagPx = q2.price; rec.lagCost = q2.cost; rec.lagMs = s2.t - rec.t; I.save(); renderInwRecords(); }
            }).catch(() => {}), 600);
            // Hand-speed price: the same order about 12 s later (kept only if its book was requested 9-20 s after the call).
            setTimeout(() => market.refreshAfter(rec.t + 11000, feed.now).then(s3 => {
              const d = (s3.t - rec.t) / 1000, q3 = s3.ok && s3.wStart === rec.w ? market.quote(rec.dir) : null;
              if (q3 && d >= 9 && d <= 20) { rec.px12 = q3.price; rec.cost12 = q3.cost; rec.d12 = d; I.save(); renderInwRecords(); }
            }).catch(() => {}), 12000);
          }
        }
      }
      // Finish forecast range (display only), from the same 1-second BTC data the check used.
      try { app.fc = { w: w.start, ...FC.range(k, s, twapBasis()) }; } catch (e) { app.fc = { w: w.start, s, err: 'range failed' }; }
    } catch (e) { app.inw = { w: w.start, s, err: `BTC 1-second data failed (${e.message || e})` }; }
    finally { inwBusy = false; if (app.mode === 'standard') renderMain(); renderWindowCard(); renderInwRecords(); }
  }
  // Background tabs: browsers slow page timers to about once a minute after a few minutes hidden, which would skip
  // the 10-second checks. A tiny worker's timer isn't slowed that way, so it drives the checks; the page timer is
  // the fallback if workers are blocked. (A phone that suspends the browser entirely still can't be helped.)
  let tickers = 0;
  try {
    const wk = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 400);'], { type: 'text/javascript' })));
    let bookBusy = false;
    wk.onmessage = () => {
      tickers++; inwTick(); peekTick(); fadeTick();
      // Keep the order book fresh while the tab is hidden (the page's own 2 s refresh is throttled there).
      if (document.hidden && !feed.isDemo() && !bookBusy && feed.now() - (market.state.t || 0) > 1800) { bookBusy = true; market.refresh(feed.now()).catch(() => {}).finally(() => { bookBusy = false; }); }
    };
  } catch (e) { /* no workers: page timers only */ }
  setInterval(() => { if (!tickers) { inwTick(); peekTick(); fadeTick(); } tickers = 0; }, 1200);
  // Polymarket's price for the next window before it opens (the model's 30-40 s-ago input at 0:10-0:30).
  function peekTick() {
    if (feed.isDemo()) return;
    const now = feed.now(), w = E.windowInfo(now);
    if ((w.remaining > 42 && !FD.forWindow(w.end)) || app.peeking) return;
    if (app.nextQ && app.nextQ.w === w.end && now - app.nextQ.t < 1800) return;
    app.peeking = true;
    market.peek(w.end).then(q => { if (q) { app.nextQ = { ...q, w: w.end, t: feed.now() }; I.addMid(w.end, q.up, q.dn, feed.now()); } }).catch(() => {}).finally(() => { app.peeking = false; });
  }
  setInterval(() => { if (!feed.isDemo()) I.settle(w => market.result(w), feed.now()).then(ch => { if (ch) renderInwRecords(); }); }, 20000);
  // ---------------------------------------------------------------- before-open call (js/fade.js)
  // 2:00 and 1:00 before each open: lean against BTC's recent move. Separate record (btc5m.fade.v1), Unproven.
  app.fade = null; // latest check: { w, lead, dir, pSide, need, call, withMove } or { w, lead, err }
  const fadeDone = new Set(); let fadeBusy = false;
  async function fadeTick() {
    if (feed.isDemo() || fadeBusy) return;
    const now = feed.now(), w = E.windowInfo(now), open = w.end;
    if (FD.forWindow(open)) return;
    const step = FD.MODEL.rule.find(r => { const T = open - r.lead * 60000; return now >= T + 1500 && now < T + 25000 && !fadeDone.has(`${open}:${r.lead}`); });
    if (!step) return;
    const lead = step.lead, T = open - lead * 60000;
    fadeBusy = true;
    try {
      const K = await FD.bars(T);
      const pr = FD.predict(K, FD.MODEL.leads[lead]);
      if (!pr) throw new Error('not enough 1-minute history');
      fadeDone.add(`${open}:${lead}`);
      const d = FD.decide(pr, lead); d.w = open; d.pUp = pr.pUp; app.fade = d;
      if (d.call && !FD.forWindow(open)) {
        const r = feeRate();
        const rec = FD.issue({ t: feed.now(), w: open, lead, dir: d.dir, pUp: pr.pUp, pSide: d.pSide, z10: pr.z10, max: FD.maxPrice(d.pSide, r), btc: app.livePx ?? (app.data && app.data.price), stake: app.stake, feeRate: r });
        if (rec) {
          const side = rec.dir > 0 ? 'UP' : 'DOWN';
          notify(`BTC 5m: next window ${side}`, `Before-open call (unproven) for the ${U.hhmm(open)} window. Model ${pct(rec.pSide)} · buy before the open at or under ${cents(rec.max)}.`);
          U.toast(`Next window ${side} · before-open call · max ${cents(rec.max)}`);
          // Price it on the next window's book now and 600 ms later (a few tries if the book is slow).
          const price = async (tries) => {
            for (let i = 0; i < tries; i++) {
              const q = await market.peek(open).catch(() => null);
              const x = q && (rec.dir > 0 ? q.up : q.dn);
              if (x) return x;
              await new Promise(z => setTimeout(z, 700));
            }
            return null;
          };
          const x = await price(3);
          if (x) { Object.assign(rec, { ask: x.ask, price: x.price, fee: x.fee, cost: x.cost }); FD.save(); }
          setTimeout(() => price(2).then(y => {
            if (!y) return;
            rec.lagPx = y.price; rec.lagCost = y.cost;
            if (rec.cost == null) Object.assign(rec, { ask: y.ask, price: y.price, fee: y.fee, cost: y.cost });
            FD.save(); renderFadeRecords();
          }), 600);
          // Hand-speed price about 12 s after the call (kept only if taken 9-20 s after; hidden tabs can delay timers).
          setTimeout(() => price(1).then(y => {
            const dd = (feed.now() - rec.t) / 1000;
            if (y && dd >= 9 && dd <= 20) { rec.px12 = y.price; rec.cost12 = y.cost; rec.d12 = dd; FD.save(); renderFadeRecords(); }
          }), 12000);
        }
      }
    } catch (e) {
      const msg = String(e.message || e);
      // The last bar can land a second or two late on Binance's side: retry until 25 s after the check time.
      if (feed.now() >= T + 23000 || !/not closed/.test(msg)) { fadeDone.add(`${open}:${lead}`); app.fade = { w: open, lead, err: msg }; }
    } finally { fadeBusy = false; renderFade(); renderFadeRecords(); }
  }
  // The strip on the main card: the call for the next window (last 2 minutes) or for this window (after it opened).
  function renderFade() {
    const el = $('mPre'); if (!el) return;
    const now = feed.now(), w = E.windowInfo(now);
    if (feed.isDemo()) { el.hidden = true; return; }
    const nextRec = FD.forWindow(w.end), curRec = FD.forWindow(w.start);
    const rec = w.remaining <= 125 && nextRec ? nextRec : curRec;
    let st = 'none', word = '', txt = '';
    if (rec) {
      const side = rec.dir > 0 ? 'UP' : 'DOWN', isNext = rec.w === w.end;
      const q = isNext && app.nextQ && app.nextQ.w === w.end && now - app.nextQ.t < 8000 ? (rec.dir > 0 ? app.nextQ.up : app.nextQ.dn) : null;
      st = rec.dir > 0 ? 'up' : 'down'; word = side;
      txt = isNext
        ? `Next window ${U.hhmm(rec.w)}: before-open call, unproven. Model ${pct(rec.pSide)}. Buy before the open at or under ${cents(dispMaxFd(rec))}${dispFee() !== 0.05 ? ` (${Math.round(100 * dispFee())}% fee)` : ''}${q ? ` (now ${cents(q.price)}${q.price > dispMaxFd(rec) ? ', too high: skip' : ''})` : ''}. Opens in ${clock(w.remaining)}.`
        : `This window's before-open call (unproven): ${side} at ${rec.cost != null ? cents1(rec.cost) : '—'} incl. fee, made ${rec.lead}:00 before the open. Settles in ${clock(w.remaining)}.`;
      // Two models can disagree on the same window: say which is newer instead of leaving two opposite calls unexplained.
      const iw = !isNext ? I.forWindow(w.start, false) : null;
      if (iw && iw.dir !== rec.dir) txt += ` The in-window call (${iw.dir > 0 ? 'UP' : 'DOWN'}, made at ${clock(iw.s)}) is newer and uses Polymarket's live price.`;
    } else if (w.remaining <= 125) {
      const f = app.fade && app.fade.w === w.end ? app.fade : null;
      if (!f) txt = w.remaining > 120 ? `Before-open check for the ${U.hhmm(w.end)} window in ${clock(w.remaining - 120)}.` : `Before-open check for the ${U.hhmm(w.end)} window: waiting for Binance's 1-minute bar.`;
      else if (f.err) txt = `Before-open check (${f.lead}:00 before the open) skipped: ${f.err}.`;
      else {
        const side = f.dir > 0 ? 'UP' : 'DOWN';
        txt = f.withMove ? `No before-open call: the model leans ${side} with a big 10-minute move, which lost money in real bets.` : `No before-open call yet: model ${side} ${pct(f.pSide)}, a call needs ${(100 * f.need).toFixed(1)}%.`;
        if (f.lead === 2) txt += ` Last check 1:00 before the open (in ${clock(Math.max(0, w.remaining - 60))}).`;
        else txt = txt.replace('No before-open call yet', 'No before-open call for this window');
      }
    }
    el.hidden = !txt; el.dataset.state = st;
    $('mPreWord').textContent = word; $('mPreWord').hidden = !word;
    $('mPreTxt').textContent = txt;
    // Direct link to the called window's market (the next one before the open), so it's one tap away.
    const lk = $('mPreLink'); lk.hidden = !rec; if (rec) lk.href = `https://polymarket.com/event/btc-updown-5m-${Math.round(rec.w / 1000)}`;
  }
  function renderFadeRecords() {
    const tb = $('fadeTbl'); if (!tb) return;
    const st = FD.stats(), stake = app.stake;
    const money = x => `${x >= 0 ? '+' : '−'}$${Math.abs(x).toFixed(2)}`;
    $('fadeStats').textContent = `${st.n}/${st.target} calls settled${st.open ? `, ${st.open} open` : ''} · won ${st.wins}${st.n ? ` (${Math.round(100 * st.wins / st.n)}%)` : ''} · P&L after fees at the 600 ms price: ${money(st.pnl * stake)} at $${stake} a call${st.avgCost != null ? ` · average entry ${cents1(st.avgCost)}` : ''} · ${st.n < st.target ? 'Unproven' : 'sample complete'} · counting since ${new Date(st.since).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
    $('fadeStats').textContent += extraLine(st, stake);
    const part = k => { const x = FD.stats(k); return x.n ? `${x.n} settled, won ${x.wins}, ${money(x.pnl * stake)}` : 'none settled'; };
    $('fadeSplit').textContent = `Weekend (Sat-Sun UTC): ${part('weekend')} · Weekdays: ${part('weekday')}. Kept apart because weekend calls did better in the history tests; too few calls to filter on yet.`;
    const rows = FD.state.history.slice(-150).reverse();
    tb.querySelector('tbody').innerHTML = rows.length ? rows.map(h => `<tr><td>${U.hhmmss(h.t)}</td><td>${U.hhmm(h.w)}${FD.weekend(h.w) ? ' <small>wknd</small>' : ''}</td><td>${h.lead}:00 before</td><td class="${h.dir > 0 ? 'up' : 'down'}">${h.dir > 0 ? 'UP' : 'DOWN'}</td><td>${pct(h.pSide)}</td><td>${cents(h.max)}</td><td>${cents1(h.cost)}</td><td>${h.lagCost != null ? cents1(h.lagCost) : '—'}</td><td class="${h.result === 'win' ? 'res-win' : h.result === 'loss' ? 'res-loss' : ''}">${h.result === 'win' ? 'Won' : h.result === 'loss' ? 'Lost' : h.result === 'n/a' ? 'n/a' : 'Open'}</td><td>${h.pnlPerDollar != null ? money(h.pnlPerDollar * stake) : '—'}</td></tr>`).join('')
      : '<tr><td colspan="10" class="empty-row">No before-open calls yet. About 15 a day are expected.</td></tr>';
  }
  $('fadeCsv').addEventListener('click', async () => { try { await navigator.clipboard.writeText(FD.csv()); U.toast('Before-open calls copied as CSV'); } catch (e) { U.toast('Clipboard blocked by the browser'); } });
  setInterval(() => { if (!feed.isDemo()) FD.settle(w => market.result(w), feed.now()).then(ch => { if (ch) renderFadeRecords(); }); }, 20000);
  setTimeout(() => { renderFadeRecords(); FD.settle(w => market.result(w), feed.now()).then(ch => { if (ch) renderFadeRecords(); }); }, 3500);
  setInterval(renderFade, 1000);

  function renderInwInputs() {
    const ev = app.inw, el = $('inwInputs'); if (!el) return;
    if (!ev || ev.err || !ev.x) { el.textContent = ev && ev.err ? `Last check skipped: ${ev.err}.` : 'Waiting for the first check of the window (0:10).'; return; }
    const x = ev.x, f2 = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2);
    const rows = [
      ['Checked at', `${U.hhmm(ev.w)} window, ${clock(ev.s)}`],
      ['Polymarket UP price (10 s average of the order-book mid)', cents1(ev.mu)],
      ['Its change since 30-40 s earlier', `${(x.dmu10 * 10 >= 0 ? '+' : '−') + Math.abs(x.dmu10 * 10).toFixed(1)}¢`],
      ['BTC since the open, in volatility units', f2(x.z)],
      ['BTC momentum 5 / 15 / 30 / 60 s (volatility units)', `${f2(x.m5)} / ${f2(x.m15)} / ${f2(x.m30)} / ${f2(x.m60)}`],
      ['Binance taker-buy share 15 / 60 s', `${Math.round(100 * (x.tb15 + 0.5))}% / ${Math.round(100 * (x.tb60 + 0.5))}%`],
      ['Model chance of UP', pct(ev.pUp)],
    ];
    el.innerHTML = rows.map(([k, v]) => `<span>${U.esc(k)}</span><b class="num">${U.esc(v)}</b>`).join('');
  }
  // "Only calls at or under the max price" and "priced 12 s after the call" next to the main 600 ms number.
  function extraLine(st, stake) {
    const m = x => `${x >= 0 ? '+' : '−'}$${Math.abs(x * stake).toFixed(2)}`;
    // Return per call with a 90% range (normal approximation), once there are 20 settled calls.
    const pc = x => `${x >= 0 ? '+' : '−'}${Math.abs(100 * x).toFixed(1)}%`;
    const r = st.rets && st.rets.length >= 20 ? (() => { const n = st.rets.length, mu = st.rets.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(st.rets.reduce((a, b) => a + (b - mu) ** 2, 0) / (n - 1)), h = 1.645 * sd / Math.sqrt(n); return ` · return per call ${pc(mu)} (90% range ${pc(mu - h)} to ${pc(mu + h)}${mu - h > 0 ? '' : ', could be zero or a loss'})`; })() : '';
    const a = st.nMax ? ` · only calls at or under the max price: ${st.nMax}, won ${st.winsMax}, ${m(st.pnlMax)}` : '';
    const b = st.n12 ? ` · priced 12 s after the call (hand speed): ${m(st.pnl12)} over ${st.n12}` : '';
    return r + a + b;
  }
  function renderInwRecords() {
    renderInwInputs();
    const st = I.stats(), stake = app.stake;
    const money = x => `${x >= 0 ? '+' : '−'}$${Math.abs(x).toFixed(2)}`;
    $('inwStats').textContent = `${st.n}/${st.target} calls settled${st.open ? `, ${st.open} open` : ''} · won ${st.wins}${st.n ? ` (${Math.round(100 * st.wins / st.n)}%)` : ''} · P&L after fees at the 600 ms price: ${money(st.pnl * stake)} at $${stake} a call${st.avgCost != null ? ` · average entry ${cents1(st.avgCost)}` : ''} · ${st.n < st.target ? 'Unproven' : 'sample complete'} · counting since ${new Date(st.since).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
    $('inwStats').textContent += extraLine(st, stake);
    const rows = I.state.history.filter(h => !h.demo).slice(-150).reverse();
    $('inwTbl').querySelector('tbody').innerHTML = rows.length ? rows.map(h => `<tr><td>${U.hhmmss(h.t)}</td><td>${U.hhmm(h.w)}</td><td>${clock(h.s)}</td><td class="${h.dir > 0 ? 'up' : 'down'}">${h.dir > 0 ? 'UP' : 'DOWN'}</td><td>${pct(h.pSide)}</td><td>${cents(h.mk)}</td><td>${cents1(h.cost)}</td><td>${h.lagCost != null ? cents1(h.lagCost) : '—'}</td><td class="${h.result === 'win' ? 'res-win' : h.result === 'loss' ? 'res-loss' : ''}">${h.result === 'win' ? 'Won' : h.result === 'loss' ? 'Lost' : h.result === 'n/a' ? 'n/a' : 'Open'}</td><td>${h.pnlPerDollar != null ? money(h.pnlPerDollar * stake) : '—'}</td></tr>`).join('')
      : '<tr><td colspan="10" class="empty-row">No calls yet. A call is made when, at a 10-second check, the model beats Polymarket\'s price plus the fee by 15 points on a side priced 55-85¢.</td></tr>';
  }
  $('inwCsv').addEventListener('click', async () => { try { await navigator.clipboard.writeText(I.csv()); U.toast('In-window calls copied as CSV'); } catch (e) { U.toast('Clipboard blocked by the browser'); } });
  setTimeout(() => { renderInwRecords(); I.settle(w => market.result(w), feed.now()).then(ch => { if (ch) renderInwRecords(); }); }, 3000);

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
  // Fee shown to the user (Settings: 5% polymarket.com or 11% Polymarket US). Display only: calls, their saved max
  // prices and the paper record always use the market's own fee schedule.
  const dispFee = () => (app.set && app.set.fee === 0.11 ? 0.11 : 0.05);
  const dispMaxIn = rec => dispFee() === 0.05 || rec.pSide == null ? rec.max : I.maxPrice(rec.pSide, dispFee());
  const dispMaxFd = rec => dispFee() === 0.05 || rec.pSide == null ? rec.max : FD.maxPrice(rec.pSide, dispFee());
  const clock = s => E.fmtClock(Math.ceil(Math.max(0, s)));

  function timerText(w) {
    if (app.mode === 'standard') {
      const el = w.elapsed, nx = I.CHECKS.find(c => c > el - 0.4);
      if (el < 10) return `First check in ${clock(10 - el)}`;
      if (nx != null && !I.forWindow(w.start, feed.isDemo())) return `Next check in ${clock(nx - el)} · closes in ${clock(w.remaining)}`;
      return `Window closes in ${clock(w.remaining)}`;
    }
    if (w.remaining <= PRE) return `Next window opens in ${clock(w.remaining)}`;
    if (w.elapsed <= 45) return `Entry open: ${clock(45 - w.elapsed)} left`;
    return `Entry closed, next call in ${clock(w.remaining - PRE)}`;
  }

  const pct = x => x == null || !Number.isFinite(x) ? '—' : x > 0.99 ? '>99%' : x < 0.01 ? '<1%' : `${Math.round(100 * x)}%`;
  const pts = x => `${x >= 0 ? '+' : '−'}${Math.abs(100 * x).toFixed(1)} pts`;
  // The model's latest read of the current window next to Polymarket's price. Not a call: a call needs the
  // model's chance for a side to beat Polymarket's price plus the fee by 15 points (side priced 55-85c) at a 10-second check.
  // The model needs 10 s of Polymarket prices; right after the page opens there are none yet. That isn't a data fault.
  const OPENED = Date.now();
  const justOpened = ev => /no Polymarket price/.test(ev.err || '') && Date.now() - OPENED < 25000;
  function leanFor(w) {
    const ev = app.inw && app.inw.w === w.start ? app.inw : null;
    if (!ev) return w.elapsed < 10 ? '' : 'Model: waiting for its first check';
    if (ev.err) return justOpened(ev) ? 'Model: collecting Polymarket prices (page just opened)' : `Model: last check skipped (${ev.err})`;
    const dir = ev.pUp >= 0.5 ? 1 : -1, side = dir > 0 ? 'UP' : 'DOWN';
    return `Model ${side} ${pct(dir > 0 ? ev.pUp : 1 - ev.pUp)} · Polymarket ${side} ${cents(dir > 0 ? ev.mu : 1 - ev.mu)} · as of ${clock(ev.s)}`;
  }
  function standardCard(now, w) {
    const C = { state: 'wait', word: 'WAIT', forTxt: winLbl(w.start), why: '', tags: [], max: null, now: null, grid: [], link: market.state.market && market.state.market.slug, dir: 0 };
    if (feed.isDemo()) { C.why = 'Calls need live Binance and Polymarket data.'; return C; }
    const ev = app.inw && app.inw.w === w.start ? app.inw : null;
    const rec = I.forWindow(w.start, false);
    if (rec) {
      const side = rec.dir > 0 ? 'UP' : 'DOWN';
      const q = market.state.wStart === w.start ? market.quote(rec.dir) : null;
      const pNow = ev && !ev.err ? (rec.dir > 0 ? ev.pUp : 1 - ev.pUp) : null;
      const mkNow = ev && !ev.err ? (rec.dir > 0 ? ev.mu : 1 - ev.mu) : null;
      C.state = rec.dir > 0 ? 'up' : 'down'; C.word = side; C.dir = rec.dir;
      C.forTxt = `${winLbl(w.start)} · settles in ${clock(w.remaining)}`;
      const dmax = dispMaxIn(rec);
      const chase = q && dmax != null && q.price > dmax;
      const past = I.pastWon(rec.pSide);
      C.why = `Called at ${clock(rec.s)}: model ${pct(rec.pSide)} vs Polymarket's 10-second average ${cents(rec.mk)} plus the fee. In past tests, calls at this level won ${pct(past.won)}.`
        + (pNow != null && pNow < rec.pSide - 0.1 ? ` The model now says ${pct(pNow)}.` : '')
        + (chase ? ` ${side} now costs ${cents(q.price)}, above the max: don't chase.` : ` Buy at or under ${cents(dmax)}${dispFee() !== 0.05 ? ` (max at the ${Math.round(100 * dispFee())}% fee)` : ''}.`)
        + (q && q.cost != null ? ` At ${cents(q.price)} plus the fee you need ${pct(q.cost)} wins to break even.` : '');
      C.tags = [`Called at ${clock(rec.s)}`, `Gap ${pts(rec.edge)}`];
      C.max = dmax; C.now = q ? q.price : null; C.pSide = rec.pSide; C.recMax = rec.max;
      C.grid = [
        ['Model chance: at call / now', `${pct(rec.pSide)} / ${pct(pNow)}`],
        ['Past calls at this level won', `${pct(past.won)} of ${past.n.toLocaleString('en-US')}`],
        ['Polymarket 10 s average: at call / now', `${cents(rec.mk)} / ${cents(mkNow)}`],
        ['Buy price + fee: call / +0.6 s / +12 s', `${cents1(rec.cost)} / ${rec.lagCost != null ? cents1(rec.lagCost) : '…'} / ${rec.cost12 != null ? cents1(rec.cost12) : '…'}`],
        ['BTC at the call (Binance)', U.px(rec.btc)],
      ];
      return C;
    }
    C.lean = leanFor(w);
    const el = w.elapsed;
    if (el < 10) C.why = 'The first check is at 0:10, then every 10 seconds to 4:40.';
    else if (el >= 281) C.why = 'No call this window. The next window\'s first check is at 0:10.';
    else if (!ev) C.why = 'Waiting for the next check.';
    else if (ev.err) C.why = justOpened(ev) ? 'Collecting Polymarket prices: the page just opened, so the first check needs 10 s of prices.' : `The ${clock(ev.s)} check was skipped: ${ev.err}.`;
    else if (ev.why) C.why = `No call: ${ev.why}.`;
    else if (ev.best) {
      const b = ev.best, side = b.dir > 0 ? 'UP' : 'DOWN';
      C.why = b.edge >= I.MODEL.margin && !b.inBand ? `No call: ${side} has the edge but Polymarket prices it at ${cents(b.mk)}, outside 55-85¢.`
        : `No call yet. Biggest gap: ${side}, model ${pct(b.pSide)} vs Polymarket ${cents(b.mk)} (${pts(b.edge)} after the fee). A call needs +${(100 * I.MODEL.margin).toFixed(0)} on a side priced 55-85¢.`;
    }
    else C.why = 'Waiting for the next check.';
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
  // Scalp card. Words: UP/DOWN = buy now (at or under the max entry); HOLD = you logged a buy, keep it;
  // SELL = sell your shares now; WAIT = nothing to do. A paper call never shows HOLD: you hold nothing until you buy.
  function scalpCard(now, w) {
    const ctx = scalpCtx(now);
    const C = { state: 'wait', word: 'WAIT', forTxt: winLbl(w.start), why: '', tags: [], max: null, now: null, grid: [], link: market.state.market && market.state.market.slug, dir: 0, buttons: {} };
    const open = S.openTrades().filter(t => !!t.demo === ctx.demo);
    const tr = app.track || [];
    const real = open.find(t => t.kind === 'real'), paper = open.find(t => t.kind === 'paper');
    const t = real || paper;
    if (t) {
      const x = tr.find(z => z.trade.id === t.id) || {};
      const side = t.dir > 0 ? 'UP' : 'DOWN', pl = t.plan;
      const left = (pl.exitBy - now) / 1000;
      const levels = `sell when the sell price reaches ${cents(pl.tp)} (take profit) or drops to ${cents(pl.stop)} (stop), or at ${U.hhmmss(pl.exitBy)} at the latest`;
      const state = x.state || t.state || 'HOLD';
      const exitTxt = { 'TAKE PROFIT': 'take profit reached', STOP: 'stop hit', 'TIME EXIT': 'time is up' }[state];
      C.ring = { p: (now - t.t) / Math.max(1, pl.exitBy - t.t), left, lbl: 'to sell by' };
      const levelGrid = [
        ['Take profit: sell at', cents(pl.tp)], ['Stop: sell at (locked)', cents(pl.stop)], ['Sell by', `${U.hhmmss(pl.exitBy)} (${clock(left)})`],
        ['Net win / net loss per share', `+${(100 * pl.netWin).toFixed(1)}¢ / −${(100 * pl.netLoss).toFixed(1)}¢`],
        ['Break-even win rate', `${Math.round(100 * pl.be)}%`], ['BTC stop level (Binance)', U.px(pl.invBtc)],
      ];
      if (real) {
        C.state = t.dir > 0 ? 'up' : 'down'; C.dir = t.dir;
        C.word = exitTxt ? 'SELL' : 'HOLD';
        C.forTxt = `Your ${side} scalp · ${winLbl(t.wStart)}`;
        C.why = exitTxt ? `Sell your ${side} shares now: ${exitTxt}. Then tap I sold.${state === 'STOP' ? ' Never widen the stop or average down.' : ''}`
          : `You hold ${t.sharesLeft.toFixed(1)} ${side} shares bought at ${cents1(t.entry.px)}. Keep them for now: ${levels}.`;
        C.tags = ['Your trade', t.against ? 'Against the main model' : null];
        C.max = x.sell; C.maxLbl = 'Sell price now';
        C.grid = [
          ['P&L now, after fees', x.net == null ? '—' : `${U.money(x.net)} (${x.net >= 0 ? '+' : '−'}${Math.abs(100 * x.net / Math.max(1e-9, t.sharesLeft)).toFixed(1)}¢/share)`],
          ...levelGrid,
          ['You bought', `${t.entry.shares.toFixed(1)} shares at ${cents1(t.entry.px)} (${t.entry.src === 'wallet' ? 'from wallet' : 'entered by you'})`],
          ['Shares left', `${t.sharesLeft.toFixed(1)} of ${t.entry.shares.toFixed(1)}`],
        ];
        C.buttons = { sold: true };
        return C;
      }
      // A paper call: tell the user to buy only while the price is at or under the max entry.
      const done = S.state.trades.filter(r => r.kind === 'real' && r.callId === t.id && r.status === 'closed').pop();
      if (done) {
        C.forTxt = `Your ${side} scalp · ${winLbl(t.wStart)}`;
        C.why = `You sold this scalp${done.pnl != null ? `: ${U.money(done.pnl)} after fees` : ''}. Nothing to do. The paper version keeps running to its own exit, then the next scalp can be called.`;
        C.tags = ['Your trade · closed'];
        return C;
      }
      const b = ctx.sideBook(t.dir, t.wStart);
      const ask = b && b.ask != null ? b.ask : null;
      const canBuy = state === 'HOLD' && ask != null && ask <= pl.maxEntry + 1e-9;
      C.forTxt = `Scalp call ${clock((now - t.t) / 1000)} ago · ${winLbl(t.wStart)}`;
      C.tags = ['Paper call · lost money in past-trade tests', t.against ? 'Against the main model' : null];
      if (canBuy) {
        C.state = t.dir > 0 ? 'up' : 'down'; C.dir = t.dir; C.word = side;
        C.why = `Buy ${side} shares now at or under ${cents(pl.maxEntry)}, then tap I bought. After that, ${levels}.`;
        C.max = pl.maxEntry; C.now = ask; C.maxName = 'Buy at or under';
      } else {
        C.why = (ask == null ? `No ${side} price right now, so don't buy this scalp.` : `Too late to buy this scalp: ${side} costs ${cents(ask)}, above the ${cents(pl.maxEntry)} max. Don't chase.`)
          + ` If you already bought, ${levels}. Tap I bought so the page tracks it.`;
        C.lean = `Paper scalp still tracked: ${side} from ${cents1(t.entry.px)}, sell price now ${cents1(x.sell)}.`;
      }
      C.grid = [['Buy price now (ask)', cents1(ask)], ['Max entry', cents(pl.maxEntry)], ...levelGrid,
        ['Your order', S.isAddr(S.state.wallet) ? fillStatus(paper) : 'Tap I bought after you buy']];
      C.buttons = { entered: true };
      app.lastCallForReal = paper;
      return C;
    }
    const dis = S.disabled();
    if (dis) { C.why = `Scalp calls disabled: the paper record lost ${U.money(dis.pnl)} over ${dis.n} trades after fees.`; return C; }
    C.tags = ['Scalp rules lost money in past-trade tests'];
    const p = lastPlan;
    C.why = p && p.wait ? `No scalp right now. ${p.wait}.` : 'Scanning 1m setups…';
    const last = S.state.trades.filter(z => z.status !== 'open' && !!z.demo === ctx.demo && now - z.t < 30 * 60e3).pop();
    if (last) C.lean = `Last scalp: ${last.dir > 0 ? 'UP' : 'DOWN'} at ${U.hhmm(last.t)} · ${last.kind === 'real' ? 'yours' : 'paper'} · ${scalpEnd(last)}${last.pnl != null ? ` · ${U.money(last.pnl)} after fees` : ''}`;
    return C;
  }
  const scalpEnd = t => t.status === 'void' ? 'void (page closed before the exit)' : (t.endReason || t.state || '').replace(/\s*\(.*\)/, '');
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
    card.dataset.state = C.state; card.dataset.word = C.word;
    $('mWord').textContent = C.word;
    $('mFor').textContent = C.forTxt;
    $('mWhy').textContent = C.why;
    $('mLean').textContent = C.lean || '';
    $('mLean').hidden = !C.lean || C.state !== 'wait';
    $('mTags').innerHTML = C.tags.filter(Boolean).map(t => `<span class="mtag">${U.esc(t)}</span>`).join('');
    const isCall = C.state !== 'wait';
    $('mMaxBox').hidden = !isCall || C.max == null;
    $('mMaxLbl').textContent = C.maxName || C.maxLbl || (app.mode === 'scalp' ? 'Max entry' : 'Max price');
    $('mMax').textContent = C.maxLbl ? cents1(C.max) : cents(C.max);
    $('mNow').textContent = (C.now != null ? `now ${cents1(C.now)}` : '') + (C.recMax != null && dispFee() !== 0.05 ? `${C.now != null ? ' · ' : ''}${Math.round(100 * dispFee())}% fee (5%: ${cents(C.recMax)})` : '');
    if (C.recMax != null && dispFee() !== 0.05) $('mMaxLbl').textContent = `Max price (${Math.round(100 * dispFee())}% fee)`;
    $('mMax').className = 'num ' + (C.maxLbl || C.max == null || C.now == null ? '' : C.now <= C.max - 0.02 ? 'ok' : C.now <= C.max ? 'near' : 'over');
    $('mGrid').hidden = !isCall || !C.grid.length;
    $('mGrid').innerHTML = C.grid.map(([k, v]) => `<div><span>${U.esc(k)}</span><b class="num">${U.esc(v)}</b></div>`).join('');
    $('mTimer').textContent = app.mode === 'scalp' && isCall ? `Window closes in ${clock(w.remaining)}` : timerText(w);
    $('mFill').style.width = `${(w.elapsed / 300) * 100}%`;
    // Countdown ring on the call card (display only): share of the window gone and the time left,
    // or, during a scalp, the share of the hold gone and the time left to sell.
    const R = C.ring || { p: w.elapsed / 300, left: w.remaining, lbl: 'left in window' };
    card.style.setProperty('--p', Math.min(1, Math.max(0, R.p)).toFixed(4));
    $('mRingT').textContent = clock(R.left); $('mRingL').textContent = R.lbl;
    // Scalp: a new scalp needs 45 s before its exit, and exits are at least 30 s before the close, so none after 3:45.
    $('mCut').style.left = `${((app.mode === 'standard' ? 10 : 225) / 300) * 100}%`;
    $('mBarL').textContent = app.mode === 'standard' ? '▲ checks every 10 s, 0:10 to 4:40' : 'the line at 3:45 = last new scalp';
    $('mBarL').style.marginLeft = app.mode === 'standard' ? '' : '0';
    $('mPaper').textContent = U.paperLine(app.mode, mgr, S, feed.isDemo());
    $('actBtn').href = C.link ? `https://polymarket.com/event/${C.link}` : 'https://polymarket.com/crypto/5M';
    $('iEntered').hidden = app.mode === 'scalp' ? !(C.buttons && C.buttons.entered) : (feed.isDemo() || !!(window.POSITION && POSITION.state.pos && POSITION.state.pos.w === w.start));
    $('iSold').hidden = !(C.buttons && C.buttons.sold);
    // Header countdown for the next window's call (last 30 s).
    const hn = $('hdrNext'), lk = app.readyLock && app.readyLock.w === w.end ? app.readyLock.ev : null;
    if (false && lk) {
      hn.hidden = false; hn.className = 'hdr-next ' + (lk.dir > 0 ? 'up' : 'down');
      hn.textContent = `Next ${lk.dir > 0 ? 'UP' : 'DOWN'} ${lk.grade} · ${clock(w.remaining)}`;
    } else hn.hidden = true;
  }

  // ---------------------------------------------------------------- scalp loop (every second)
  let walletBusy = false;
  const SCALP_OFF = true; // Dec 23 2026: scalp calls stopped (lost money in past-trade tests). Saved scalp records are kept.
  function scalpTick() {
    const now = feed.now();
    const ctx = scalpCtx(now);
    // Track open trades first (exits, alerts, data loss).
    app.track = S.track(ctx, (t, state) => {
      const side = t.dir > 0 ? 'UP' : 'DOWN', why = { 'TAKE PROFIT': 'take profit reached', STOP: 'stop hit', 'TIME EXIT': 'time is up' }[state] || state.toLowerCase();
      const realOpen = S.openTrades().some(r => r.kind === 'real' && !!r.demo === !!t.demo);
      // Paper scalps log silently in Standard mode; a paper exit is not announced when your own trade is tracked.
      if (t.kind === 'paper' && (realOpen || app.mode !== 'scalp')) return;
      const sell = cents1((app.track.find(x => x.trade.id === t.id) || {}).sell);
      if (t.kind === 'real') { notify(`BTC 5m: SELL your ${side} scalp`, `${why[0].toUpperCase() + why.slice(1)} · sell price ~${sell}`, 20000); U.toast(`Sell your ${side} shares now: ${why}`); }
      else { notify(`BTC 5m: scalp ${why}`, `If you bought ${side}: sell now · sell price ~${sell}`, 20000); U.toast(`Scalp ${why}: if you bought ${side}, sell now`); }
    });
    const lost = app.track.some(x => x.lost);
    $('lostBanner').classList.toggle('show', lost);
    if (lost) $('lostTxt').textContent = 'The price or order-book feed stopped during an open scalp. Check your position on Polymarket directly.';
    // New plan: none since Dec 23 2026 (scalp calls stopped). Any trade already open is still tracked to its exit above.
    if (!SCALP_OFF && !S.openTrades().some(t => t.kind === 'paper' && !!t.demo === ctx.demo)) {
      lastPlan = ctx.ev ? S.plan(ctx) : { wait: 'Evaluating' };
      if (lastPlan && !lastPlan.wait && !S.disabled()) {
        const t = S.issue(lastPlan, ctx.demo);
        if (t) {
          renderRecords();
          if (app.mode === 'scalp') notify(`BTC 5m: scalp, buy ${t.dir > 0 ? 'UP' : 'DOWN'}`, `Buy at or under ${cents(t.plan.maxEntry)}. Sell at ${cents(t.plan.tp)}, or ${cents(t.plan.stop)} if it drops, by ${U.hhmmss(t.plan.exitBy)}. Paper call, unproven.`, 20000);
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
    $('realFormLbl').textContent = kind === 'entered' ? 'What you bought' : 'What you sold';
    $('realPx').value = ''; $('realSh').value = '';
    $('realPx').focus();
  }
  $('iEntered').addEventListener('click', () => { if (app.mode === 'scalp') openForm('entered'); else if (app.openPos) app.openPos('new'); });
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

  // Seconds to the model's next 10-second check (standard mode, live data); the header ring shows it.
  function nextCheck(now) {
    if (app.mode !== 'standard' || feed.isDemo()) return null;
    const w = E.windowInfo(now), el = w.elapsed, nx = I.CHECKS.find(c => c > el - 0.4);
    if (nx != null) return { left: Math.max(0, nx - el), span: 10 };
    return { left: Math.max(0, 310 - el), span: 30 };
  }
  // ---------------------------------------------------------------- UI clocks
  setInterval(() => {
    const now = feed.now();
    const nc = nextCheck(now);
    const left = nc ? nc.left * 1000 : Math.max(0, app.nextAt - now);
    $('refreshArc').style.strokeDashoffset = String(62.83 * (1 - left / (nc ? nc.span * 1000 : (app.step || REFRESH))));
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
    const nc2 = nextCheck(now);
    $('refreshTxt').textContent = `${Math.ceil(nc2 ? nc2.left : Math.max(0, app.nextAt - now) / 1000)}s`;
  }, 250);
  // Order book every second while the page is in view (prices here move several cents in 2 s; Polymarket allows 1,500 book requests per 10 s).
  setInterval(() => { if (!feed.isDemo() && !document.hidden) market.refresh(feed.now()); else renderMarket(); }, 1000);

  // Price fallback: if the trade stream is silent for 4 s, poll the last price over REST every 2 s.
  setInterval(async () => {
    if (feed.isDemo() || document.hidden || Date.now() - (app.wsAt || 0) < 4000) return;
    const src = (app.data && app.data.source && app.data.source.rest) || 'https://data-api.binance.vision';
    try {
      const r = await fetch(`${src}/api/v3/ticker/price?symbol=BTCUSDT`, { cache: 'no-store' });
      const j = await r.json(); const p = +j.price;
      if (Number.isFinite(p)) { app.livePx = p; app.tickAt = Date.now(); app.pxAt = Date.now(); renderPrice(); if (mgr.tick(p, feed.now())) { persist(); renderAll(); } }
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
    // Clears the older model's table only. The scalp record has no clear button (saved history is kept).
    mgr.state.history = mgr.state.active && mgr.state.active.status === 'live' ? [mgr.state.active] : [];
    e.target.textContent = 'Clear'; armed = 0; persist(); renderRecords();
  });
  const copyRows = async rows => {
    const csv = rows.map(r => r.join(',')).join('\n');
    try { await navigator.clipboard.writeText(csv); U.toast('Record copied as CSV'); } catch (err) { U.toast('Clipboard blocked by the browser'); }
  };
  $('scalpCsv').addEventListener('click', () => copyRows([['time', 'type', 'side', 'against_model', 'entry', 'entry_fee', 'lag_entry', 'shares', 'tp', 'stop', 'exit_by', 'exit_avg', 'exit_reason', 'pnl', 'pnl_per_share']]
    .concat(S.state.trades.map(t => { const sh = t.exits.reduce((s, x) => s + x.shares, 0); return [new Date(t.t).toISOString(), t.kind, t.dir > 0 ? 'UP' : 'DOWN', !!t.against, t.entry.px.toFixed(4), t.entry.fee.toFixed(5), t.lagEntry ? t.lagEntry.px.toFixed(4) : '', t.entry.shares.toFixed(2), t.plan.tp, t.plan.stop, new Date(t.plan.exitBy).toISOString(), sh ? (t.exits.reduce((s, x) => s + x.px * x.shares, 0) / sh).toFixed(4) : '', t.endReason || '', t.pnl != null ? t.pnl.toFixed(4) : '', t.pnlPerShare != null ? t.pnlPerShare.toFixed(4) : '']; }))));
  $('copyCsv').addEventListener('click', () => copyRows([['time', 'window', 'entry_vs_open_s', 'call', 'grade', 'ask', 'fill', 'fee', 'cost', 'lag_cost', 'p_win', 'edge', 'status', 'polymarket_result', 'settled_by', 'result', 'pnl_per_share']]
    .concat(mgr.state.history.map(h => [new Date(h.t).toISOString(), new Date(h.wStart).toISOString(), h.entryRel ?? h.elapsed ?? '', h.dir > 0 ? 'UP' : 'DOWN', h.grade, h.ask ?? '', h.mktPx ?? '', h.fee != null ? h.fee.toFixed(5) : '', h.cost != null ? h.cost.toFixed(4) : '', h.lagCost != null ? h.lagCost.toFixed(4) : '',
      h.pWin != null ? h.pWin.toFixed(4) : '', h.edge != null ? h.edge.toFixed(4) : '', h.status, h.outcome == null ? '' : h.outcome > 0 ? 'Up' : 'Down', h.resSrc || '', h.result || 'pending', h.pnl != null ? h.pnl.toFixed(4) : '']))));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) cycle(true); });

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
  }
  // Reload only at 4:42-4:55 of a window: after the last in-window check (4:40) and after any before-open call
  // (made at 3:00 or 4:00) has had its +600 ms and +12 s prices taken, so a reload never cuts a check or a call short.
  // Checked every 2 s (the minute-long version check alone would land on the same second of every window).
  let reloading = false;
  function applyUpdate() {
    if (!pendingUpdate || reloading) return;
    const w = E.windowInfo(feed.now()), scalping = S.openTrades().length > 0;
    if (scalping || w.elapsed < 282 || w.elapsed > 295) return;
    reloading = true;
    U.toast('New version published. Updating…');
    persist();
    sessionStorage.setItem('btc5m.reloadedFor', pendingUpdate);
    setTimeout(() => location.reload(), 1500);
  }
  setInterval(checkUpdate, 60e3); setTimeout(checkUpdate, 5000); setInterval(applyUpdate, 2000);

  // ---------------------------------------------------------------- boot
  { const M = E.MODEL, age = Math.floor((Date.now() - Date.parse(M.updated)) / 864e5);
    $('mFresh').textContent = `Model coefficients fit on ${M.trained} official results, updated ${M.updated} (${age} days ago)${age > 35 ? ' · due for a refit' : ''}. Nov 20–Dec 21 is not a clean test period (several settings were chosen on it); the live record from Dec 22 on is the honest test.`; }
  setMode(app.mode);
  // ---------------------------------------------------------------- chart, depth, markets (information only: no calls, no alerts)
  const tbOr = () => { const b = twapBasis(); return b && b.n >= 5 ? b.med : basisNow(); };
  const tbShow = () => { const b = twapBasis(); return b && b.n >= 5 ? b.med : clReady() ? basisNow() : null; }; // display only
  function chartTargets() {
    const out = [], now = feed.now(), basis = tbShow(), ptb = currentPtb();
    if (ptb && basis != null) out.push({ p: ptb.v + basis, kind: 'ptb5', label: '5m to beat', explain: `This 5-minute window's price to beat is ${usd(ptb.v)}${ptb.src === 'estimate' ? ' (estimated until Polymarket publishes it)' : ''} on Chainlink's scale, which Polymarket settles on. The chart uses Binance prices, so the line is drawn at the Binance equivalent (about ${usd(ptb.v + basis)}).` });
    const m = window.ROUNDS && ROUNDS.m15;
    if (m && m.ptb && basis != null && now < m.end) out.push({ p: m.ptb + basis, kind: 'ptb15', label: '15m to beat', explain: `The BTC 15-minute market's price to beat is ${usd(m.ptb)} (Chainlink), drawn at the Binance equivalent. Our calls are for the 5-minute market only.` });
    return out;
  }
  function chartForecast() {
    const w = E.windowInfo(feed.now()), fc = app.fc && app.fc.w === w.start && !app.fc.err ? app.fc : null, b = twapBasis();
    if (!fc || !b) return null;
    return { lo80: fc.lo80 + b.med, lo50: fc.lo50 + b.med, mid: fc.mid + b.med, hi50: fc.hi50 + b.med, hi80: fc.hi80 + b.med, tEnd: w.end };
  }
  function chartCalls() {
    const out = [];
    for (const h of I.state.history.slice(-30)) if (!h.demo) out.push({ t: h.t, dir: h.dir, label: `${h.dir > 0 ? 'UP' : 'DOWN'} call ${clock(h.s)}${h.result === 'win' ? ' · won' : h.result === 'loss' ? ' · lost' : ''}` });
    for (const h of (FD.state.history || []).slice(-30)) if (!h.demo && h.t) out.push({ t: h.t, dir: h.dir, label: `Before-open ${h.dir > 0 ? 'UP' : 'DOWN'}${h.result === 'win' ? ' · won' : h.result === 'loss' ? ' · lost' : ''}` });
    return out;
  }
  function chartChips() {
    const w = E.windowInfo(feed.now()), ev = app.inw && app.inw.w === w.start && !app.inw.err ? app.inw : null;
    const out = [];
    if (ev) out.push(
      { text: `5m forecast ${pct(ev.pUp)} above`, explain: `The in-window model's chance that BTC ends this 5-minute window above the price to beat, as of its ${clock(ev.s)} check. A forecast, not a buy signal: in tests Polymarket's price caught up within seconds.` },
      { text: `5m Polymarket UP ${pct(ev.mu)}`, explain: "Polymarket's own price for UP in this 5-minute window at the same check (10-second average of the order-book mid)." });
    const m = window.ROUNDS && ROUNDS.m15;
    if (m && m.t && feed.now() - m.t < 15000 && feed.now() < m.end) {
      const up = m.up != null ? m.up : m.oneSided && m.upBid != null && m.upAsk == null ? m.upBid : null;
      if (up != null) out.push({ text: `15m Polymarket UP ${pct(up)}`, explain: "Polymarket's price for UP in the BTC 15-minute market running now (midpoint of its best bid and ask). Odds only: the page has no tested 15-minute rule and makes no 15-minute calls." });
    }
    return out;
  }
  const chartOpts = { now: () => feed.now(), live: () => app.livePx ?? (app.data && app.data.price), window: () => { const w = E.windowInfo(feed.now()); return { start: w.start, end: w.end }; }, targets: chartTargets, forecast: chartForecast, calls: chartCalls, chips: chartChips };
  function makeChart() { if (app.chart || !window.CHART) return; try { app.chart = CHART.create($('chartMount'), chartOpts); } catch (e) { console.error('chart', e); } }
  function killChart() { if (!app.chart) return; try { app.chart.destroy(); } catch (e) {} app.chart = null; $('chartMount').textContent = ''; }
  try { if (window.DEPTH) { app.depth = DEPTH.create($('depthMount'), { polyBook: dir => market.sideBook(dir), now: () => feed.now() }); app.depth.start(); } } catch (e) { console.error('depth', e); }
  try {
    if (window.SCANNER) {
      app.scan = SCANNER.create($('scanMount'), { now: () => feed.now(), ourCall: () => { const r = I.forWindow(E.windowInfo(feed.now()).start, false); return r ? { dir: r.dir, label: `${r.dir > 0 ? 'UP' : 'DOWN'} call` } : null; } });
    }
  } catch (e) { console.error('scanner', e); }
  try { if (window.ROUNDS) ROUNDS.start(() => feed.now()); } catch (e) { console.error('rounds', e); }
  // ---------------------------------------------------------------- Dec 23: Quick view, analysis, my position, settings, feeds, pop-out
  // All information only: nothing below makes a call, changes a rule, sends an alert of its own or touches a wallet.
  const SET_KEY = 'btc5m.settings.v1', VIEW_KEY = 'btc5m.view.v1';
  const lsJ = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  const lsW = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  app.set = Object.assign({ tz: '', fee: 0.05, hide: {} }, lsJ(SET_KEY) || {});
  if (app.set.fee !== 0.11) app.set.fee = 0.05;
  if (!app.set.hide || typeof app.set.hide !== 'object') app.set.hide = {};
  const saveSet = () => lsW(SET_KEY, app.set);
  const TZ = window.TZFMT || { hms: t => new Date(t).toLocaleTimeString(), dayKey: t => new Date(t).toDateString(), zoneLabel: () => 'this device', set() {} };
  TZ.set(app.set.tz);
  const f2 = v => Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const usd2 = v => v == null || !Number.isFinite(v) ? '—' : `${v < 0 ? '−' : ''}$${f2(v)}`;
  const sgnUsd = v => v == null || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : '−'}$${f2(v)}`;
  const curW = () => E.windowInfo(feed.now());
  const curEv = () => { const w = curW(); return app.inw && app.inw.w === w.start && !app.inw.err ? app.inw : null; };
  const bookMid = b => b && b.bid != null && b.ask != null ? (b.bid + b.ask) / 2 : null;

  // ---- data the quick view and the analysis panels read (each returns null when it has nothing)
  function odds5() {
    if (feed.isDemo() || market.state.wStart !== curW().start) return null;
    const u = market.sideBook(1), d = market.sideBook(-1);
    if (!u || !d) return null;
    const up = bookMid(u), dn = bookMid(d);
    return { up, dn, upBid: u.bid, upAsk: u.ask, dnBid: d.bid, dnAsk: d.ask, oneSided: up == null || dn == null, t: u.t };
  }
  function call5() {
    if (feed.isDemo()) return null;
    const now = feed.now(), w = E.windowInfo(now), el = (now - w.start) / 1000, rec = I.forWindow(w.start, false);
    const base = { start: w.start, end: w.end };
    if (rec) return { ...base, state: 'called', word: rec.dir > 0 ? 'UP' : 'DOWN', dir: rec.dir, calledAt: rec.s, t: rec.t, price: rec.price, max: dispMaxIn(rec) };
    return { ...base, state: el < 10 ? 'waiting' : el > 281 ? 'done' : 'checking', word: 'WAIT', dir: 0 };
  }
  function today5() {
    const k = TZ.dayKey(feed.now());
    const hs = I.state.history.filter(h => !h.demo && TZ.dayKey(h.t) === k);
    const done = hs.filter(h => h.result === 'win' || h.result === 'loss');
    return { calls: hs.length, wins: done.filter(h => h.result === 'win').length, losses: done.filter(h => h.result === 'loss').length, pnl: done.reduce((a, h) => a + (h.pnlPerDollar || 0), 0), open: hs.filter(h => h.result == null).length, stake: app.stake };
  }
  // Last 8 finished windows that this page watched to the end (or called). Windows the page didn't see are left out.
  function rounds5() {
    const w0 = curW().start, res = (window.ROUNDS && ROUNDS.results('5m')) || new Map(), out = [];
    for (let k = 1; k <= 12 && out.length < 8; k++) {
      const w = w0 - k * W5, rec = I.forWindow(w, false);
      let outcome = res.get(w) ?? null;
      if (outcome == null && rec && (rec.result === 'win' || rec.result === 'loss')) outcome = rec.result === 'win' ? rec.dir : -rec.dir;
      if (rec) out.push({ w, kind: 'call', dir: rec.dir, result: rec.result, outcome });
      else if (inwDone.has(`${w}:280`)) out.push({ w, kind: 'pass', outcome });
    }
    return out;
  }
  function avgLock5() {
    const xs = I.state.history.filter(h => !h.demo && Number.isFinite(h.s)).map(h => h.s);
    return xs.length >= 3 ? med(xs) : null;
  }
  function fcQuick() {
    const ev = curEv(), w = curW(), fc = app.fc && app.fc.w === w.start && !app.fc.err ? app.fc : null;
    if (!ev && !fc) return null;
    return { pUp: ev ? ev.pUp : null, s: ev ? ev.s : fc.s, ...(fc ? { lo80: fc.lo80, lo50: fc.lo50, mid: fc.mid, hi50: fc.hi50, hi80: fc.hi80 } : {}) };
  }
  // Distance to the price to beat as the page shows it: in the last 60 s the settlement-average estimate.
  function dist5() {
    if (feed.isDemo()) return null;
    const ptb = currentPtb(), d = distNow(clShow(), ptb);
    return d.v == null ? null : { v: d.v, avg: /60 s average/.test(d.lbl) };
  }
  // The before-open call for the next window (or this one, in its first 90 s).
  function pre5() {
    if (feed.isDemo()) return null;
    const now = feed.now(), w = E.windowInfo(now);
    const rec = FD.forWindow(w.end, false) || (now - w.start < 90000 ? FD.forWindow(w.start, false) : null);
    return rec ? { w: rec.w, dir: rec.dir, lead: rec.lead, max: dispMaxFd(rec), t: rec.t } : null;
  }
  const walls = () => app.depth && app.depth.state ? app.depth.state.walls : null;
  const flow = () => app.chart && app.chart.flow && app.chart.flow.t ? app.chart.flow : null;
  const qOpts = {
    now: () => feed.now(),
    btc: () => feed.isDemo() ? null : { binance: app.livePx ?? (app.data && app.data.price), chainlink: clShow(), t: app.pxAt || null },
    dist5: dist5, pre5,
    basis: () => feed.isDemo() ? null : tbShow(),
    call5, ptb5: () => feed.isDemo() ? null : currentPtb(), odds5, today5, rounds5, avgLock5, forecast: fcQuick,
    m15: () => window.ROUNDS ? ROUNDS.m15 : null, rounds15: () => window.ROUNDS ? ROUNDS.results('15m') : null, walls, flow,
  };
  const anOpts = {
    now: () => feed.now(), w5: () => { const w = curW(); return { start: w.start, end: w.end }; },
    live: () => app.livePx ?? (app.data && app.data.price), chainlink: () => feed.isDemo() ? null : clShow(),
    ptb5: () => feed.isDemo() ? null : currentPtb(),
    forecast: () => { const ev = curEv(); return ev ? { pUp: ev.pUp, s: ev.s, mu: ev.mu } : null; },
    odds5, m15: () => window.ROUNDS ? ROUNDS.m15 : null, walls, flow, sig: () => { const ev = curEv(); return ev ? ev.sig : null; }, dist5,
  };
  function makeAnalysis() { if (app.an || !window.ANALYSIS) return; try { app.an = ANALYSIS.create($('analysisMount'), anOpts); } catch (e) { console.error('analysis', e); } }
  function killAnalysis() { if (!app.an) return; try { app.an.destroy(); } catch (e) {} app.an = null; $('analysisMount').textContent = ''; }

  // ---- panels shown on the full page (Settings)
  const PANELS = ['fcCard', 'analysisSec', 'depthSec', 'marketsSec'];
  function syncPanels() {
    for (const id of PANELS) { const el = $(id); if (el) el.hidden = !!app.set.hide[id]; }
    document.querySelectorAll('.jump a').forEach(a => { const id = (a.getAttribute('href') || '').slice(1); if (PANELS.includes(id)) a.hidden = !!app.set.hide[id]; });
    const desk = app.view === 'desk';
    if (desk && !app.set.hide.analysisSec) makeAnalysis(); else killAnalysis();
    if (app.scan) { if (desk && !app.set.hide.marketsSec) app.scan.start(); else app.scan.stop(); }
  }

  // ---- Quick / Full view. Quick is the default on a phone-sized screen the first time; the choice is then saved.
  const phoneSized = () => window.matchMedia && matchMedia('(max-width: 760px)').matches;
  app.view = ((lsJ(VIEW_KEY) || {}).v) || (phoneSized() ? 'quick' : 'desk');
  function placePos() {
    const form = $('posForm'), card = $('posCard');
    if (app.view === 'quick') { $('qActs').after(form); form.after(card); }
    else { document.querySelector('.call-wrap').after(form); form.after(card); }
  }
  function setView(v, save) {
    app.view = v === 'quick' ? 'quick' : 'desk';
    if (save) lsW(VIEW_KEY, { v: app.view });
    document.body.classList.toggle('quick', app.view === 'quick');
    $('quickWrap').hidden = app.view !== 'quick';
    document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === app.view)));
    placePos();
    if (app.view === 'quick') {
      killChart(); killAnalysis(); if (app.scan) app.scan.stop();
      if (!app.qv && window.QUICK) { try { app.qv = QUICK.create($('quickMount'), qOpts); } catch (e) { console.error('quick', e); } }
    } else {
      if (app.qv) { try { app.qv.destroy(); } catch (e) {} app.qv = null; $('quickMount').textContent = ''; }
      makeChart(); syncPanels();
    }
    setHdrH(); renderQuickBar(); renderPos();
  }
  document.querySelectorAll('.view-seg [data-view], #setView [data-view]').forEach(b => b.addEventListener('click', () => { setView(b.dataset.view, true); window.scrollTo(0, 0); }));

  // ---- quick bar: the before-open call (same text as the call card) and links
  function renderQuickBar() {
    if (app.view !== 'quick') return;
    const pre = $('mPre'), on = !pre.hidden && $('mPreTxt').textContent.trim();
    $('qPre').dataset.state = on ? pre.dataset.state || 'none' : 'none';
    // Simple Quick view: the strip shows only when there is a before-open call (not the check's status text).
    $('qBar').hidden = !(on && (pre.dataset.state === 'up' || pre.dataset.state === 'down'));
    $('qPreWord').textContent = on && !$('mPreWord').hidden ? $('mPreWord').textContent : '';
    $('qPreTxt').textContent = on ? $('mPreTxt').textContent : 'Before-open call: none for the next window yet.';
    $('qOpen').href = $('actBtn').href;
    const p = window.POSITION && POSITION.state.pos;
    $('qBought').textContent = p ? 'My position ↓' : 'I bought';
  }
  $('qBought').addEventListener('click', () => { if (window.POSITION && POSITION.state.pos) $('posCard').scrollIntoView({ behavior: 'smooth', block: 'center' }); else openPos('new'); });

  // ---- my position (POSITION in js/position.js): typed in by the user, valued at the live bids
  const PS = window.POSITION;
  let posMode = null, posSide = 1, delArm = 0;
  function paintSide() { document.querySelectorAll('#posSideSeg [data-side]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.side === posSide))); }
  document.querySelectorAll('#posSideSeg [data-side]').forEach(b => b.addEventListener('click', () => { posSide = +b.dataset.side; paintSide(); posHint(); }));
  function posHint() {
    const w = curW(), q = market.state.wStart === w.start ? market.quote(posSide) : null;
    $('posPx').placeholder = q && q.ask != null ? `ask now ${(100 * q.ask).toFixed(1)}` : '';
  }
  function openPos(mode) {
    if (!PS) return;
    const p = PS.state.pos, w = curW();
    if ((mode === 'sold' || mode === 'edit') && !p) return;
    posMode = mode; delArm = 0; $('posDel').textContent = 'Remove';
    const f = $('posForm'); f.hidden = false;
    if (mode === 'sold') {
      $('posFormH').textContent = `What you sold · your ${p.dir > 0 ? 'UP' : 'DOWN'} shares`;
      $('posSideSeg').hidden = true;
      const b = market.state.wStart === p.w ? market.sideBook(p.dir) : null;
      $('posPx').value = ''; $('posPx').placeholder = b && b.bid != null ? `bid now ${(100 * b.bid).toFixed(1)}` : '';
      $('posSh').value = String(p.shares);
    } else {
      const rec = I.forWindow(w.start, false);
      posSide = mode === 'edit' ? p.dir : rec ? rec.dir : posSide;
      $('posFormH').textContent = mode === 'edit' ? 'Edit your fill' : `What you bought · ${winLbl(w.start)}`;
      $('posSideSeg').hidden = false; paintSide();
      $('posPx').value = mode === 'edit' ? (100 * p.px).toFixed(1) : '';
      $('posSh').value = mode === 'edit' ? String(p.shares) : '';
      posHint();
    }
    f.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  app.openPos = openPos;
  $('posCancel').addEventListener('click', () => { $('posForm').hidden = true; });
  $('posSold').addEventListener('click', () => openPos('sold'));
  $('posEdit').addEventListener('click', () => openPos('edit'));
  $('posDel').addEventListener('click', () => {
    if (!PS || !PS.state.pos) return;
    if (Date.now() - delArm > 4000) { delArm = Date.now(); $('posDel').textContent = 'Tap again to remove'; return; }
    PS.clear(); delArm = 0; $('posDel').textContent = 'Remove'; renderPos(); renderMain(); renderQuickBar();
  });
  $('posForm').addEventListener('submit', e => {
    e.preventDefault();
    if (!PS) return;
    const px = parseFloat($('posPx').value) / 100, sh = parseFloat($('posSh').value);
    if (!(px > 0 && px < 1 && sh > 0)) return;
    const w = curW(), r = dispFee();
    if (posMode === 'sold') {
      const p = PS.state.pos; if (!p) return;
      const q = Math.min(sh, p.shares);
      const paid = q * p.px * (1 + r * (1 - p.px)), got = q * px * (1 - r * (1 - px));
      PS.state.done.push({ ...p, shares: q, result: 'sold', exitPx: px, pnl: got - paid, feeRate: r, settledAt: Date.now() });
      if (p.shares - q > 1e-6) p.shares = +(p.shares - q).toFixed(4); else PS.state.pos = null;
      PS.save();
      U.toast(`Saved: sold ${q} shares at ${cents1(px)}, ${sgnUsd(got - paid)} after fees`);
    } else if (posMode === 'edit') { Object.assign(PS.state.pos, { dir: posSide, px, shares: sh }); PS.save(); }
    else PS.set({ dir: posSide, px, shares: sh, w: w.start, end: w.end, slug: market.state.market && market.state.market.slug });
    $('posForm').hidden = true; renderPos(); renderMain(); renderQuickBar(); renderToday();
  });
  function renderPos() {
    const card = $('posCard'), p = PS && PS.state.pos;
    if (!p) { card.hidden = true; return; }
    card.hidden = false;
    const now = feed.now(), r = dispFee(), side = p.dir > 0 ? 'UP' : 'DOWN', left = (p.end - now) / 1000;
    const live = left > 0 && market.state.wStart === p.w;
    const book = live ? market.sideBook(p.dir) : null;
    const v = PS.value(p, book, r);
    $('posTag').textContent = left > 0 ? `${side} · ${winLbl(p.w)} · ${clock(left)} left` : `${side} · ${winLbl(p.w)} · waiting for Polymarket's result`;
    $('posFee').textContent = r === 0.11 ? 'fee 11% (Polymarket US)' : 'fee 5% (polymarket.com)';
    const cell = (k, b, sm, big) => `<div${big ? ' class="big"' : ''}><span>${U.esc(k)}</span><b>${U.esc(b)}</b>${sm ? `<small>${U.esc(sm)}</small>` : ''}</div>`;
    const sellTxt = v.sellNet != null ? cell('Sell now at the bids', usd2(v.sellNet), `avg bid ${cents1(v.bid)} · after ${usd2(v.sellFee)} fee${v.short > 0 ? ` · only ${(p.shares - v.short).toFixed(1)} sh bid` : ''}`)
      : cell('Sell now at the bids', '—', left <= 0 ? 'window closed' : live ? 'no bids in the book' : 'book not loaded');
    const pnlPct = v.pnlNow != null ? v.pnlNow / (v.paid * ((p.shares - (v.short || 0)) / p.shares)) : null;
    $('posGrid').innerHTML = [
      cell('You hold', `${side} · ${p.shares} sh`, `at ${cents1(p.px)} · paid ${usd2(v.paid)} incl. ${usd2(v.buyFee)} fee`),
      sellTxt,
      cell('P&L if you sell now', v.pnlNow != null ? sgnUsd(v.pnlNow) : '—', pnlPct != null ? `${pnlPct >= 0 ? '+' : '−'}${Math.abs(100 * pnlPct).toFixed(1)}% on what you paid` : '', true),
      cell('If it settles', `${side} wins ${sgnUsd(v.ifWin)}`, `${side} loses ${sgnUsd(v.ifLose)}`),
    ].join('');
    const cl = clShow(), ptb = currentPtb(), d = cl != null && ptb && ptb.w === p.w ? cl - ptb.v : null;
    $('posNote').textContent = `${d != null && left > 0 ? `BTC is ${usd2(Math.abs(d))} ${d >= 0 ? 'above' : 'below'} the price to beat (Chainlink estimate). ` : ''}Sell value walks polymarket.com's live bids for your share count, minus the taker fee (${r} × p × (1 − p) per share). Polymarket US prices can differ. The page never tells you when to sell.`;
  }
  if (PS) {
    setInterval(() => {
      if (feed.isDemo() || !PS.state.pos) return;
      PS.settle(w => market.result(w), feed.now(), dispFee()).then(ch => {
        if (!ch) return;
        const d = PS.state.done[PS.state.done.length - 1];
        U.toast(`Your ${d.dir > 0 ? 'UP' : 'DOWN'} position ${d.result === 'win' ? 'won' : 'lost'}: ${sgnUsd(d.pnl)} after fees`);
        renderPos(); renderMain(); renderQuickBar(); renderToday();
      }).catch(() => {});
    }, 20000);
  }

  // ---- today and the last rounds, at the top of the track record
  function renderToday() {
    const t = today5(), r = rounds5(), k = TZ.dayKey(feed.now());
    const mine = PS ? PS.state.done.filter(d => d.settledAt && TZ.dayKey(d.settledAt) === k) : [];
    const myPnl = mine.reduce((a, d) => a + (d.pnl || 0), 0);
    const chip = x => {
      if (x.kind !== 'call') return `<span class="chip2" title="${U.esc(U.hhmm(x.w))} window: no call">Pass</span>`;
      const d = x.dir > 0 ? 'UP' : 'DOWN', res = x.result === 'win' ? ' ✓' : x.result === 'loss' ? ' ✗' : ' …';
      return `<span class="chip2 ${x.result === 'win' ? 'win' : x.result === 'loss' ? 'loss' : ''}" title="${U.esc(U.hhmm(x.w))} window: ${d} call${x.result === 'win' ? ', won' : x.result === 'loss' ? ', lost' : ''}">${d}${res}</span>`;
    };
    $('recToday').innerHTML = `<span>In-window calls today <small>(${U.esc(TZ.zoneLabel())})</small>: <b>${t.calls ? `${t.wins}W · ${t.losses}L${t.open ? ` · ${t.open} open` : ''}${t.wins + t.losses ? ` · ${sgnUsd(t.pnl * app.stake)} at $${app.stake} a call` : ''}` : 'none yet'}</b></span>`
      + `<span>Last rounds this page watched: ${r.length ? `<span class="chips">${r.map(chip).join('')}</span>` : '<b>none yet</b>'}</span>`
      + `<span>Your positions today: <b>${mine.length ? `${mine.length} · ${sgnUsd(myPnl)} after fees` : 'none'}</b></span>`;
  }

  // ---- data feeds sheet
  const ageTxt = s => !Number.isFinite(s) ? 'no data' : s < 1.5 ? 'now' : s < 90 ? `${Math.round(s)} s ago` : `${Math.round(s / 60)} min ago`;
  function renderFeeds() {
    const now = feed.now(), a = feedAges(now), ptb = currentPtb(), tb = twapBasis(), m = window.ROUNDS && ROUNDS.m15, ds = app.depth && app.depth.state, ev = app.inw, w = curW();
    const src = { chainlink: 'official, from Polymarket', polymarket: 'from Polymarket\'s live page', estimate: 'estimate', sim: 'simulated' };
    const rows = [
      ['Binance BTC price', a.trade < 10, ageTxt(a.trade), 'Live price and 1-second candles, data-api.binance.vision.'],
      ['Polymarket 5m order book', a.book < 10, market.state.ok ? ageTxt(a.book) : (market.state.err || 'not loaded'), market.state.market ? market.state.market.slug : ''],
      ['Price to beat', !!ptb && ptb.src !== 'estimate', ptb ? (src[ptb.src] || ptb.src) : 'not yet', ptb ? `${usd2(ptb.v)}${ptb.src === 'estimate' ? `, estimated from Binance until Polymarket publishes it (about ±${usd2(ptb.err)})` : ''}` : 'Polymarket publishes it about 30–40 s after the open.'],
      ['Chainlink estimate', !!tb && tb.n >= 5, tb ? `${tb.n} windows` : 'collecting', tb ? `Binance minus ${usd2(tb.med)}, the median gap over recent windows. Polymarket settles on Chainlink.` : 'Needs 5 finished windows.'],
      ['Polymarket 15m market', !!(m && m.t && now - m.t < 15000), m && m.t ? ageTxt((now - m.t) / 1000) : (m && m.err) || 'not loaded', m && m.slug ? m.slug : ''],
      ['Binance order book (walls)', !!(ds && ds.t && now - ds.t < 10000), ds && ds.t ? ageTxt((now - ds.t) / 1000) : 'not loaded', 'Depth panel and the wall row in Quick view.'],
      ['In-window model', !!(ev && !ev.err && ev.w === w.start), ev && ev.w === w.start ? (ev.err ? 'check skipped' : `last check ${clock(ev.s)}`) : 'waiting', ev && ev.w === w.start && ev.err ? ev.err : 'Checks every 10 s from 0:10 to 4:40.'],
    ];
    $('feedList').innerHTML = rows.map(([k, ok, v, sm]) => `<div class="feed-row" data-ok="${ok ? 1 : 0}"><i class="fd"></i><b>${U.esc(k)}</b><span>${U.esc(v)}</span>${sm ? `<small>${U.esc(sm)}</small>` : ''}</div>`).join('');
  }
  const feedSheet = $('feedSheet'), setSheet = $('setSheet');
  const openSheet = d => { try { d.showModal(); } catch (e) { d.setAttribute('open', ''); } };
  for (const d of [feedSheet, setSheet]) d.addEventListener('click', e => { if (e.target === d) d.close(); });
  $('feed').addEventListener('click', () => { renderFeeds(); openSheet(feedSheet); });
  $('feed').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); renderFeeds(); openSheet(feedSheet); } });

  // ---- settings sheet
  const CH_KEY = 'btc5m.chart.v1', CH_TOG = { targets: true, ind: false, ob: false, lvl: true, pat: false, vol: true };
  function fillSettings() {
    document.querySelectorAll('#setView [data-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === app.view)));
    document.querySelectorAll('#setFee [data-fee]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.fee === app.set.fee)));
    $('setTz').value = app.set.tz || '';
    const cs = lsJ(CH_KEY) || {};
    $('setTf').value = cs.tf || '1m';
    $('setBars').value = cs.bars ? String(cs.bars) : '';
    const tog = Object.assign({}, CH_TOG, cs.tog || {});
    document.querySelectorAll('#setLayers [data-tog]').forEach(c => { c.checked = !!tog[c.dataset.tog]; });
    document.querySelectorAll('#setPanels [data-sec]').forEach(c => { c.checked = !app.set.hide[c.dataset.sec]; });
    $('setVoice').checked = app.qv ? !!app.qv.voiceOn : !!((lsJ('btc5m.quick.v1') || {}).voice);
  }
  $('setBtn').addEventListener('click', () => { fillSettings(); openSheet(setSheet); });
  document.querySelectorAll('#setFee [data-fee]').forEach(b => b.addEventListener('click', () => {
    app.set.fee = +b.dataset.fee === 0.11 ? 0.11 : 0.05; saveSet(); fillSettings();
    renderMain(); renderFade(); renderPos();
    U.toast(app.set.fee === 0.11 ? 'Showing the 11% Polymarket US fee for max prices and your P&L' : 'Showing polymarket.com\'s 5% fee');
  }));
  $('setTz').addEventListener('change', () => {
    app.set.tz = $('setTz').value; saveSet(); TZ.set(app.set.tz);
    renderMain(); renderFade(); renderInwRecords(); renderFadeRecords(); renderRecords(); renderToday(); if (app.chart) app.chart.redraw();
  });
  function chartSave(fn) {
    const cs = lsJ(CH_KEY) || {}; fn(cs); lsW(CH_KEY, cs);
    if (app.chart) { killChart(); makeChart(); }
  }
  $('setTf').addEventListener('change', () => chartSave(cs => { cs.tf = $('setTf').value; }));
  $('setBars').addEventListener('change', () => chartSave(cs => { cs.bars = $('setBars').value ? +$('setBars').value : null; }));
  document.querySelectorAll('#setLayers [data-tog]').forEach(c => c.addEventListener('change', () => chartSave(cs => { cs.tog = Object.assign({}, CH_TOG, cs.tog || {}, { [c.dataset.tog]: c.checked }); })));
  document.querySelectorAll('#setPanels [data-sec]').forEach(c => c.addEventListener('change', () => { app.set.hide[c.dataset.sec] = !c.checked; saveSet(); if (app.view === 'desk') syncPanels(); }));
  $('setVoice').addEventListener('change', () => {
    const on = $('setVoice').checked;
    if (app.qv) app.qv.voiceOn = on;
    else { const q = lsJ('btc5m.quick.v1') || {}; q.voice = on; lsW('btc5m.quick.v1', q); }
  });
  $('setMore').addEventListener('click', e => {
    e.preventDefault(); setSheet.close();
    if (app.view === 'quick') setView('desk', true);
    const d = document.querySelector('#window .pm-settings'); if (d) d.open = true;
    setTimeout(() => (d || $('window')).scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  });

  // ---- pop-out mini window (Document Picture-in-Picture: Chrome and Edge on a computer; not available on iPhone)
  let pipWin = null;
  const PIP_CSS = `body{margin:0;background:#07080c;color:#f4f5f8;font:14px/1.35 Inter,system-ui,-apple-system,sans-serif}
    .pp{display:grid;gap:4px;padding:12px 14px}.pw{font:800 40px/1 Manrope,Inter,system-ui,sans-serif;letter-spacing:-.02em;color:#fbbf24}
    .pp[data-state=up] .pw{color:#34d399}.pp[data-state=down] .pw{color:#fb7185}.pt{font-size:13px;color:#a9afbd}
    .ps{font-size:14px;font-variant-numeric:tabular-nums}.pb{font-size:12.5px;color:#a9afbd}`;
  if ('documentPictureInPicture' in window) $('pipBtn').hidden = false;
  $('pipBtn').addEventListener('click', async () => {
    if (pipWin) { try { pipWin.close(); } catch (e) {} pipWin = null; return; }
    try {
      pipWin = await window.documentPictureInPicture.requestWindow({ width: 320, height: 180 });
      const d = pipWin.document, st = d.createElement('style');
      st.textContent = PIP_CSS; d.head.appendChild(st);
      d.body.innerHTML = '<div class="pp" id="pp"><div class="pw" id="ppWord">—</div><div class="pt" id="ppT">—</div><div class="ps" id="ppS"></div><div class="pb" id="ppB"></div></div>';
      pipWin.addEventListener('pagehide', () => { pipWin = null; });
      renderPip();
    } catch (e) { pipWin = null; U.toast('The pop-out window is not available in this browser.'); }
  });
  function renderPip() {
    if (!pipWin) return;
    const d = pipWin.document, g = id => d.getElementById(id);
    if (!g('pp')) return;
    const w = curW(), rec = I.forWindow(w.start, false), cl = clShow(), ptb = currentPtb();
    g('pp').dataset.state = $('mainCard').dataset.state;
    g('ppWord').textContent = $('mWord').textContent;
    g('ppT').textContent = `${clock(w.remaining)} left · ${winLbl(w.start)}`;
    g('ppS').textContent = cl != null ? `BTC ${U.px(cl)}${ptb ? ` · ${usd2(Math.abs(cl - ptb.v))} ${cl >= ptb.v ? 'above' : 'below'} the price to beat` : ''}` : '';
    const q = rec && market.state.wStart === w.start ? market.quote(rec.dir) : null, mx = rec ? dispMaxIn(rec) : null;
    g('ppB').textContent = rec ? (q && mx != null && q.price > mx ? `Now ${cents(q.price)}: over the ${cents(mx)} max, skip` : `Buy at or under ${cents(mx)}`) : (!$('mPre').hidden ? $('mPreTxt').textContent : '');
  }

  // ---- header height (sticky section tabs sit under it) and section highlight
  function setHdrH() { const h = document.querySelector('header.bar'); if (h) document.documentElement.style.setProperty('--hdrH', `${h.offsetHeight}px`); }
  window.addEventListener('resize', setHdrH);
  const jumpLinks = [...document.querySelectorAll('.jump a')];
  function spy() {
    if (app.view !== 'desk') return;
    const y = (document.querySelector('header.bar').offsetHeight || 0) + 70;
    let on = null;
    for (const a of jumpLinks) { const el = $(a.getAttribute('href').slice(1)); if (el && !el.hidden && el.getBoundingClientRect().top <= y) on = a; }
    jumpLinks.forEach(a => a.classList.toggle('on', a === on));
  }
  window.addEventListener('scroll', () => requestAnimationFrame(spy), { passive: true });

  // ---- one-second refresh for the pieces above (the quick view refreshes itself)
  let todayTick = 0;
  setInterval(() => {
    $('hdrClock').textContent = TZ.hms(feed.now());
    try { if (app.an) app.an.render(); } catch (e) { console.error('analysis', e); }
    try { renderQuickBar(); renderPos(); renderPip(); } catch (e) { console.error(e); }
    if (feedSheet.open) renderFeeds();
    if (++todayTick % 5 === 1) { try { renderToday(); } catch (e) { console.error(e); } }
  }, 1000);
  setView(app.view, false);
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
