/* DOM rendering. All values from the feed are written with textContent or escaped. Exposed as window.UI. */
(function (root) {
  'use strict';
  const E = root.ENGINE;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const px = x => x == null || !Number.isFinite(x) ? '—' : x.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const sgn = x => (x >= 0 ? '+' : '−') + Math.abs(x).toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  const hhmmss = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const hhmm = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const arrow = d => d > 0
    ? '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 1l4 6H1z" fill="currentColor"/></svg>'
    : d < 0 ? '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 9L1 3h8z" fill="currentColor"/></svg>' : '';
  const CIRC = 326.73;
  const stakeOf = () => { const v = parseFloat(($('stake') || {}).value); return Number.isFinite(v) && v > 0 ? v : 10; };

  // ---------------------------------------------------------------- signal hero
  function renderSignal(ev, mgr, now) {
    const card = $('signalCard');
    const a = mgr.state.active;
    const live = a && a.status === 'live' ? a : null;
    const recent = a && a.status !== 'live' && now - (a.endT || a.t) < 20000 ? a : null; // keep showing the end state briefly
    let bias = 'NEUTRAL', grade = ev ? ev.grade : '—', confShown = ev ? ev.conf : 0, phase = 'none', pill = 'No active signal', pillCls = '';
    let k = 0;

    if (live) {
      const age = (now - live.t) / 1000;
      const dk = E.decay(age, live.mode);
      k = dk.k; phase = dk.phase;
      bias = live.dir > 0 ? 'UP' : 'DOWN';
      grade = live.grade;
      confShown = Math.round(live.conf * dk.k);
      const M = E.MODES[live.mode];
      if (phase === 'fresh') { pill = `Fresh ${E.fmtClock(age)} · decays at ${E.fmtClock(M.hold)}`; pillCls = 'fresh'; }
      else if (phase === 'aging') { pill = `Decaying · ${E.fmtClock(M.expire - age)} left`; pillCls = 'aging'; }
      else { pill = `Stale · expires in ${E.fmtClock(M.expire - age)}`; pillCls = 'stale'; }
      if (live.reconfirms) pill += ` · reconfirmed ×${live.reconfirms}`;
    } else if (recent) {
      phase = 'expired';
      pill = recent.status === 'invalidated' ? `Invalidated: ${recent.endReason || ''}` : `Expired${recent.endReason ? ': ' + recent.endReason : ''}`;
      pillCls = recent.status === 'invalidated' ? 'invalidated' : '';
      confShown = 0; grade = recent.grade;
    } else if (ev) {
      pill = ev.actionable ? 'Qualified, waiting on cap/cooldown' : ev.blocked.length ? `Blocked by ${ev.blocked.length} filter${ev.blocked.length > 1 ? 's' : ''}` : `No setup (grade ${ev.grade})`;
      if (mgr.state.suppressed && now - mgr.state.suppressed.t < 16000 && ev.actionable) pill = `Held back: ${mgr.state.suppressed.why}`;
    }

    card.dataset.bias = bias;
    const b = $('bias'); b.dataset.v = bias; b.innerHTML = arrow(bias === 'UP' ? 1 : bias === 'DOWN' ? -1 : 0) + esc(bias);
    const g = $('grade'); g.textContent = grade; g.dataset.g = grade;
    const p = $('phasePill'); p.textContent = pill; p.className = 'pill ' + pillCls;
    const ring = $('ring'); ring.dataset.phase = live ? phase : 'none';
    $('confPct').textContent = live ? `${confShown}%` : ev ? `${ev.conf}%` : '—';
    $('ringVal').style.strokeDashoffset = CIRC * (1 - (live ? confShown : (ev ? ev.conf : 0)) / 100);
    const bar = $('decayBar');
    bar.style.width = `${(live ? k : 0) * 100}%`;
    bar.style.background = phase === 'fresh' ? 'var(--up)' : phase === 'aging' ? 'var(--amber)' : 'var(--down)';

    const sub = $('sigSub');
    if (live) {
      sub.innerHTML = `<b>${esc(live.mode === 'scalp' ? 'Scalp' : 'Standard')}</b> call for the ${esc(hhmm(live.wStart))} window · trigger <b>${esc(live.trigger || 'confluence')}</b> · issued ${esc(hhmmss(live.t))}`;
      $('invLv').textContent = px(live.inv); $('invWhy').textContent = ev && ev.dir === live.dir ? ev.invalidationWhy : 'set at issue';
      $('tgtLv').textContent = px(live.tgt); $('tgtWhy').textContent = ev && ev.dir === live.dir ? ev.targetWhy : 'set at issue';
      $('entryLv').textContent = px(live.price); $('entryWhy').textContent = live.cost ? `paid ${(100 * live.cost).toFixed(1)}¢ incl. fee · P(win) ${Math.round(100 * live.pWin)}%` : `P(${live.dir > 0 ? 'Up' : 'Down'}) ${live.pUp != null ? Math.round(100 * (live.dir > 0 ? live.pUp : 1 - live.pUp)) + '%' : '—'} at issue`;
    } else if (ev) {
      const lean = ev.lean === 'FLAT' ? 'flat' : `leaning ${ev.lean}`;
      const why = ev.blocked.length ? 'Failed checks: ' + ev.blocked.map(x => x.label.toLowerCase()).join('; ') : ev.gradeWhy[0] || `Grade ${ev.grade} is below B`;
      const mp = ev.pOpen == null ? '' : `model P(Up) ${(100 * ev.pOpen).toFixed(1)}%, `;
      sub.innerHTML = `Engine is <b>${esc(lean)}</b> (${esc(mp)}grade ${esc(ev.grade)}). ${esc(why)}.`;
      $('invLv').textContent = px(ev.invalidation); $('invWhy').textContent = ev.invalidationWhy ? `if ${ev.lean}: ${ev.invalidationWhy}` : '';
      $('tgtLv').textContent = px(ev.target); $('tgtWhy').textContent = ev.targetWhy || '';
      $('entryLv').textContent = '—'; $('entryWhy').textContent = 'no live call';
    }
  }

  // ---------------------------------------------------------------- window card
  function renderWindow(ev, mode, now, price) {
    const w = E.windowInfo(now);
    const M = E.MODES[mode];
    $('winId').textContent = `${hhmm(w.start)}–${hhmm(w.end)}`;
    $('winLeft').textContent = E.fmtClock(Math.ceil(w.remaining - 0.05)); // round up, like Polymarket's own timer
    $('winFill').style.width = `${(w.elapsed / 300) * 100}%`;
    $('winCut').style.left = `${(M.entryUntil / 300) * 100}%`;
    $('cutLbl').textContent = `entries close ${E.fmtClock(M.entryUntil)}`;
    $('winPhase').textContent = w.elapsed <= M.entryUntil ? 'Entry window open' : 'Late: no new entries';
    $('winPhase').className = 'num ' + (w.elapsed <= M.entryUntil ? 'up' : 'amber');
    if (!ev) return;
    const sameWin = ev.window.start === w.start;
    const open = sameWin ? ev.window.open : null;
    $('openPx').textContent = sameWin && ev.window.openSrc === 'binance' && !ev.demo ? '—' : px(open);
    const src = sameWin ? ev.window.openSrc : 'binance';
    $('openLbl').textContent = src === 'chainlink' ? 'Price to beat (official)' : src === 'polymarket' ? 'Price to beat (Polymarket live)' : src === 'estimate' ? `Price to beat (est. ±$${Math.max(1, Math.round(ev.window.openErr || 0))})` : (ev.demo ? 'Price to beat (simulated)' : 'Price to beat (loading…)');
    $('distLbl').textContent = src !== 'binance' ? 'Distance (est. Chainlink now)' : 'Distance (Binance vs Binance open)';
    // Chainlink distance ≈ Binance move since the open, because the basis is measured at the open.
    const p = price ?? ev.price;
    const dist = !open || (src === 'binance' && !ev.demo) ? null : src !== 'binance' ? p - (ev.window.basis || 0) - open : p - open; // est. Chainlink now − price to beat
    const dEl = $('distPx');
    dEl.textContent = dist == null ? '—' : sgn(dist);
    dEl.className = 'num ' + (dist == null ? '' : dist >= 0 ? 'up' : 'down');
    const pUp = sameWin ? ev.pUp : null;
    const u = pUp == null ? 50 : Math.round(pUp * 100);
    $('pUpBar').style.flexBasis = `${Math.max(u, 12)}%`; $('pUpBar').textContent = `UP ${u}%`;
    $('pDnBar').style.flexBasis = `${Math.max(100 - u, 12)}%`; $('pDnBar').textContent = `${100 - u}% DOWN`;
  }

  // ---------------------------------------------------------------- Polymarket odds
  // q = { up, dn } quotes ({price, fee, cost, src}) or nulls; pUp = calibrated model; status = {kind, text}
  function renderMarket(pUp, q, status, minEdge, slug) {
    const st = $('pmStatus'); st.textContent = status.text; st.className = 'tag ' + (status.kind === 'live' ? 'up' : status.kind === 'err' ? 'down' : 'amber');
    if (slug) $('pmLink').href = `https://polymarket.com/event/${slug}`;
    let best = null;
    for (const [side, key, dir] of [['Up', 'up', 1], ['Dn', 'dn', -1]]) {
      const quote = q && q[key];
      const box = $('pm' + side);
      box.classList.remove('best');
      if (!quote) { $(`pm${side}Ask`).textContent = '—'; $(`pm${side}Edge`).textContent = status.kind === 'err' ? 'no odds' : '—'; $(`pm${side}Edge`).className = 'num'; continue; }
      $(`pm${side}Ask`).textContent = `${(100 * quote.price).toFixed(1)}¢`;
      // Near-settled prices (under 5¢ / over 95¢): the market already knows the Chainlink result better
      // than a Binance-based model, so no edge is claimed.
      const settled = quote.price < 0.05 || quote.price > 0.95;
      const e = pUp == null || settled ? null : (dir > 0 ? pUp : 1 - pUp) - quote.cost;
      const el = $(`pm${side}Edge`);
      el.textContent = `+${(100 * quote.fee).toFixed(2)}¢ fee · ${settled ? 'settling' : e == null ? 'edge —' : `edge ${e >= 0 ? '+' : '−'}${Math.abs(100 * e).toFixed(1)}¢`}`;
      const good = e != null && e >= minEdge && e <= 0.15;
      el.className = 'num ' + (good ? 'pos' : 'neg');
      if (good && (!best || e > best.e)) best = { box, e };
    }
    if (best) best.box.classList.add('best');
  }

  // ---------------------------------------------------------------- gates & factors
  const ICON_OK = '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="rgba(34,211,160,.15)" stroke="#22d3a0"/><path d="M5 8.2l2 2 4-4.4" fill="none" stroke="#22d3a0" stroke-width="1.8" stroke-linecap="round"/></svg>';
  const ICON_NO = '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="rgba(255,92,122,.15)" stroke="#ff5c7a"/><path d="M5.5 5.5l5 5m0-5l-5 5" stroke="#ff5c7a" stroke-width="1.8" stroke-linecap="round"/></svg>';
  function renderGates(ev) {
    $('gates').innerHTML = ev.gates.map(g => `<li class="${g.ok ? 'ok' : 'no'}">${g.ok ? ICON_OK : ICON_NO}<span>${esc(g.label)}</span><small>${esc(g.detail)}</small></li>`).join('');
    const n = ev.blocked.length;
    const s = $('gateSum'); s.textContent = n ? `${n} blocking` : 'all clear'; s.className = 'tag ' + (n ? 'down' : 'up');
  }

  function renderFactors(ev) {
    $('modeTag').textContent = E.MODES[ev.mode].label;
    $('factors').innerHTML = ev.factors.map(f => {
      // Bars show each factor's VOTE (green = pushes UP). Faded factors vote against their raw reading.
      const off = f.weight === 0, v = off ? 0 : f.vote, w = Math.abs(v) * 50;
      const style = v >= 0 ? `left:50%;width:${w}%;background:var(--up)` : `right:50%;width:${w}%;background:var(--down)`;
      const tag = off ? 'levels only' : f.weight < 0 ? `fade · w${Math.abs(f.weight)}` : `w${f.weight}`;
      const raw = f.weight < 0 ? ` · raw ${f.value >= 0 ? '+' : ''}${f.value.toFixed(2)}` : '';
      return `<div class="factor"><div class="name">${esc(f.label)}<small>${esc(tag)}</small></div><div class="v ${v > 0.15 ? 'up' : v < -0.15 ? 'down' : 'mute'}">${off ? '—' : (v >= 0 ? '+' : '') + v.toFixed(2)}</div><div class="fbar"><i style="${style}"></i></div><div class="note">${esc((f.note || '') + raw)}</div></div>`;
    }).join('');
    $('scoreV').textContent = ev.score.toFixed(0);
    $('modelV').textContent = ev.pOpen == null ? '—' : `${(100 * ev.pOpen).toFixed(1)}%`;
    $('agreeV').textContent = `${ev.agree}/${ev.factors.filter(f => f.weight).length}`;
    $('htfV').textContent = ev.htfAligned ? 'yes' : 'no';
    $('trigV').textContent = ev.trigger || 'none';
  }

  function renderScalps(ev) {
    const el = $('scalps');
    if (!ev.scalps.length) { el.innerHTML = '<div class="empty">No clean 1m setup right now. Scalps need a fresh sweep, gap retest or block reaction with reward ≥ 0.8× risk.</div>'; return; }
    el.innerHTML = ev.scalps.map(s => `<div class="scalp"><span class="d ${s.dir > 0 ? 'up' : 'down'}">${s.dir > 0 ? 'UP' : 'DOWN'}</span><div><div class="t">${esc(s.kind)}${s.aligned ? ' <span class="pill fresh" style="padding:1px 7px">with 5m</span>' : ''}</div><div class="s">inv ${esc(px(s.inv))} · tgt ${esc(px(s.tgt))} · ${esc(s.why)}</div></div><div class="rr">${s.rr.toFixed(1)}R<small>${esc(px(Math.abs(s.tgt - s.entry)))} pts</small></div></div>`).join('');
  }

  // ---------------------------------------------------------------- history
  function renderHistory(mgr) {
    const H = mgr.state.history.slice().reverse().slice(0, 60);
    const tb = document.querySelector('#histTbl tbody');
    if (!H.length) { tb.innerHTML = '<tr><td colspan="16" class="mute" style="font-family:var(--sans)">No signals yet. Calls appear here when a B-or-better setup passes every filter.</td></tr>'; }
    else tb.innerHTML = H.map(h => {
      const res = h.result === 'win' ? '<span class="res-win">WIN</span>' : h.result === 'loss' ? '<span class="res-loss">LOSS</span>' : h.result === 'n/a' ? '<span class="res-pending">n/a</span>' : '<span class="res-pending">pending</span>';
      const st = h.status === 'live' ? '<span class="amber">live</span>' : h.status === 'invalidated' ? '<span class="down">invalidated</span>' : 'expired';
      const c1 = v => v > 0 ? `${(100 * v).toFixed(1)}¢` : '—';
      const sig = h.ask > 0 ? c1(h.ask) : h.mktPx > 0 ? c1(h.mktPx) : '—';
      const paid = h.cost ? `${c1(h.cost)}${h.oddsSrc === 'manual' ? ' m' : ''}` : '—';
      const lag = h.lagCost > 0 ? `${c1(h.lagCost)}${h.cost ? ` <small class="${h.lagCost > h.cost + 1e-9 ? 'down' : 'mute'}">${h.lagCost >= h.cost ? '+' : '−'}${Math.abs(100 * (h.lagCost - h.cost)).toFixed(1)}</small>` : ''}` : '—';
      const edge = h.edge != null ? `${h.edge >= 0 ? '+' : '−'}${Math.abs(100 * h.edge).toFixed(1)}¢` : '—';
      const by = h.resSrc ? `${h.resSrc === 'polymarket' ? 'Polymarket' : h.resSrc === 'chainlink' ? 'Chainlink' : 'Binance'}${h.bnResult != null && h.outcome != null && h.resSrc !== 'binance' && h.bnResult !== h.outcome ? ' ≠ Binance' : ''}` : '—';
      const pnl = h.pnl != null ? `${h.pnl >= 0 ? '+' : '−'}$${Math.abs(h.pnl * stakeOf() / h.cost).toFixed(2)}` : '—';
      return `<tr class="${h.status === 'live' ? 'live' : ''}"><td>${esc(hhmmss(h.t))}</td><td>${esc(hhmm(h.wStart))}</td><td>${h.mode === 'scalp' ? 'Scalp' : 'Std'}${h.demo ? ' · sim' : ''}</td><td class="${h.dir > 0 ? 'up' : 'down'}">${h.dir > 0 ? 'UP' : 'DOWN'}</td><td>${esc(h.grade)}</td><td>${esc(h.conf)}%</td><td title="best ask when the call fired">${esc(sig)}</td><td title="your stake walked through the book, plus taker fee">${esc(paid)}</td><td title="same order arriving ~600 ms later">${lag}</td><td>${esc(edge)}</td><td>${esc(px(h.open))}</td><td>${esc(px(h.inv))}</td><td>${st}</td><td>${res}</td><td>${esc(by)}</td><td class="${h.pnl == null ? '' : h.pnl >= 0 ? 'pos' : 'neg'}">${esc(pnl)}</td></tr>`;
    }).join('');
    const demo = document.getElementById('feedDot').classList.contains('demo');
    const s = mgr.stats(demo);
    const g = ['A+', 'A', 'B'].map(k => s.by[k] ? `<div class="stat"><span>${k} hit rate</span><b>${Math.round(100 * s.by[k].w / s.by[k].n)}%</b> <small class="mute">${s.by[k].w}/${s.by[k].n}</small></div>` : '').join('');
    const stake = stakeOf();
    const pnl = s.priced ? `${s.pnlPerUsd >= 0 ? '+' : '−'}$${Math.abs(s.pnlPerUsd * stake).toFixed(2)}` : '—';
    const be = s.avgCost != null ? `break-even ${Math.round(100 * s.avgCost)}%` : 'needs priced calls';
    const srcTxt = Object.entries(s.src).map(([k, v]) => `${k} ${v}`).join(' · ');
    $('stats').innerHTML = `<div class="stat"><span>Resolved ${demo ? 'simulated' : 'live'} calls</span><b>${s.n}</b><small class="src mute">${esc(srcTxt || 'settled by Polymarket / Chainlink')}</small></div>`
      + `<div class="stat"><span>Hit rate</span><b class="${s.rate == null ? '' : s.avgCost != null ? (s.rate >= s.avgCost ? 'up' : 'down') : s.rate >= 0.5 ? 'up' : 'down'}">${s.rate == null ? '—' : Math.round(s.rate * 100) + '%'}</b><small class="src mute">${esc(be)}</small></div>`
      + `<div class="stat"><span>P&amp;L at $${esc(stake)} a call</span><b class="${!s.priced ? '' : s.pnlPerUsd >= 0 ? 'up' : 'down'}">${esc(pnl)}</b><small class="src mute">${s.priced ? `ROI ${(100 * s.roi).toFixed(1)}% · ${s.priced} priced` : 'after taker fees'}</small></div>`
      + g
      + (s.lagged ? `<div class="stat"><span>P&amp;L if 600 ms late</span><b class="${s.lagPerUsd >= 0 ? 'up' : 'down'}">${s.lagPerUsd >= 0 ? '+' : '−'}$${Math.abs(s.lagPerUsd * stake).toFixed(2)}</b><small class="src mute">${s.lagged} calls</small></div>` : '')
      + (root.APP_CALIB ? `<div class="stat"><span>Calibration</span><b>${root.APP_CALIB.k.toFixed(2)}×</b><small class="src mute">${root.APP_CALIB.n < 10 ? `default · ${root.APP_CALIB.n}/10 live calls` : `from ${root.APP_CALIB.n} live calls · bounds 1.4–2.2`}</small></div>` : '')
      + `<div class="stat"><span>Binance disagreed</span><b>${s.cmp ? s.disagree : '—'}</b><small class="src mute">${s.cmp ? `of ${s.cmp} Chainlink-settled` : 'vs settlement feed'}</small></div>`
      + `<div class="stat"><span>Invalidated</span><b>${mgr.state.history.filter(h => h.status === 'invalidated').length}</b></div>`;
  }

  // ---------------------------------------------------------------- chart
  function drawChart(canvas, data, ev, tf, livePrice, active) {
    if (!data || !ev) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const src = data[tf];
    const n = W < 500 ? 40 : 64;
    const c = src.slice(-n).map(x => ({ ...x }));
    const last = c[c.length - 1];
    if (livePrice) { last.c = livePrice; last.h = Math.max(last.h, livePrice); last.l = Math.min(last.l, livePrice); }
        const padR = 74, padT = 10, padB = 22;
    const cw = (W - padR) / c.length;
    const lines = [];
    const z = { ob: [], fvg: [] };
    const zs = ev.zones;
    if (tf === 'm5') { z.ob = [...zs.ob5.bull.map(o => ({ ...o, s: 1 })), ...zs.ob5.bear.map(o => ({ ...o, s: -1 }))]; z.fvg = [...zs.fv5.bull, ...zs.fv5.bear]; }
    if (tf === 'm15') { z.ob = [...zs.ob15.bull.map(o => ({ ...o, s: 1 })), ...zs.ob15.bear.map(o => ({ ...o, s: -1 }))]; z.fvg = [...zs.fv15.bull, ...zs.fv15.bear]; }
    if (tf === 'm1') {
      const I = root.IND, a1 = I.atr(data.m1), ob = I.orderBlocks(data.m1, a1), fv = I.fvgs(data.m1, a1);
      z.ob = [...ob.bull.map(o => ({ ...o, s: 1 })), ...ob.bear.map(o => ({ ...o, s: -1 }))]; z.fvg = [...fv.bull, ...fv.bear];
    }
    const sameWin = ev.window.start === E.windowInfo(ev.t).start;
    // Price to beat on the chart's (Binance) scale: the Binance 5m open, which equals Polymarket's Chainlink
    // price to beat plus this window's basis.
    const toBeat = sameWin ? (ev.window.openSrc !== 'binance' ? ev.window.open + (ev.window.basis || 0) : ev.window.bnOpen ?? ev.window.open) : null;
    if (toBeat) lines.push({ p: toBeat, col: '#f5b544', lbl: 'to beat', w: 2 });
    const inv = active && active.status === 'live' ? active.inv : null, tgt = active && active.status === 'live' ? active.tgt : null;
    if (inv) lines.push({ p: inv, col: '#ff5c7a', lbl: 'inv' });
    else if (sameWin && ev.dir !== 0 && ev.invalidation) lines.push({ p: ev.invalidation, col: 'rgba(255,92,122,.6)', lbl: 'inv?' });
    const opp = ev.opposing && sameWin ? ev.opposing : null;
    if (tgt) lines.push({ p: tgt, col: '#6ea8ff', lbl: 'tgt' });
    let hi = Math.max(...c.map(x => x.h)), lo = Math.min(...c.map(x => x.l));
    const span0 = hi - lo;
    for (const L of lines) if (Math.abs(L.p - last.c) < span0 * 1.2) { hi = Math.max(hi, L.p); lo = Math.min(lo, L.p); }
    const pad = (hi - lo) * 0.06; hi += pad; lo -= pad;
    const y = p => padT + (hi - p) / (hi - lo) * (H - padT - padB);
    const x = t => { const i = c.findIndex(k => k.t >= t); return (i < 0 ? c.length : i) * cw; };

    // grid
    g.strokeStyle = 'rgba(42,56,80,.45)'; g.lineWidth = 1; g.font = '11px JetBrains Mono, monospace'; g.fillStyle = '#5d6a82';
    const step = niceStep((hi - lo) / 5);
    for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) {
      const yy = Math.round(y(p)) + .5; g.beginPath(); g.moveTo(0, yy); g.lineTo(W - padR, yy); g.stroke();
      g.fillText(p.toLocaleString('en-US', { maximumFractionDigits: 0 }), W - padR + 6, yy + 4);
    }
    // time labels
    g.fillStyle = '#5d6a82';
    const every = Math.max(1, Math.ceil(c.length / Math.max(2, Math.floor((W - padR) / 80))));
    c.forEach((k, i) => { if (i % every === 0) g.fillText(hhmm(k.t), i * cw + 2, H - 6); });

    // zones
    const right = W - padR;
    for (const o of z.ob) {
      const x0 = Math.max(0, x(o.t)); if (x0 >= right) continue;
      g.fillStyle = o.s > 0 ? 'rgba(34,211,160,.14)' : 'rgba(255,92,122,.14)';
      g.strokeStyle = o.s > 0 ? 'rgba(34,211,160,.45)' : 'rgba(255,92,122,.45)';
      g.fillRect(x0, y(o.hi), right - x0, Math.max(1, y(o.lo) - y(o.hi)));
      g.strokeRect(x0 + .5, y(o.hi) + .5, right - x0 - 1, Math.max(1, y(o.lo) - y(o.hi)));
    }
    for (const f of z.fvg) {
      const x0 = Math.max(0, x(f.t)); if (x0 >= right) continue;
      g.fillStyle = 'rgba(169,139,255,.16)';
      g.fillRect(x0, y(f.hi), right - x0, Math.max(1, y(f.lo) - y(f.hi)));
    }
    // window shading on 1m/5m
    if (tf !== 'm15') {
      const ws = E.windowInfo(ev.t).start, x0 = x(ws);
      if (x0 < right) { g.fillStyle = 'rgba(110,168,255,.05)'; g.fillRect(Math.max(0, x0), padT, right - Math.max(0, x0), H - padT - padB); }
    }
    // candles
    c.forEach((k, i) => {
      const up = k.c >= k.o, col = up ? '#22d3a0' : '#ff5c7a';
      const cx = i * cw + cw / 2;
      g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
      g.beginPath(); g.moveTo(Math.round(cx) + .5, y(k.h)); g.lineTo(Math.round(cx) + .5, y(k.l)); g.stroke();
      const bw = Math.max(1, cw * 0.62), top = y(Math.max(k.o, k.c)), bh = Math.max(1, Math.abs(y(k.o) - y(k.c)));
      g.globalAlpha = k.closed === false ? .65 : 1;
      g.fillRect(cx - bw / 2, top, bw, bh);
      g.globalAlpha = 1;
    });
    // nearest opposing zone (the wall the call has to break through)
    if (opp) {
      const y1 = Math.max(padT, y(opp.hi)), y2 = Math.min(H - padB, y(opp.lo));
      if (y2 > y1) {
        g.fillStyle = 'rgba(255,92,122,.10)'; g.fillRect(0, y1, right, Math.max(2, y2 - y1));
        g.strokeStyle = 'rgba(255,92,122,.45)'; g.lineWidth = 1; g.strokeRect(0.5, y1 + .5, right - 1, Math.max(2, y2 - y1) - 1);
        g.fillStyle = 'rgba(255,140,160,.9)'; g.font = '10px JetBrains Mono, monospace'; g.fillText(ev.blocker ? 'opposing zone (blocks)' : 'opposing zone', 6, y1 + 11);
      }
    }
    // level lines
    const tags = [];
    for (const L of lines) {
      const yy = y(L.p); if (yy < padT || yy > H - padB) continue;
      g.setLineDash(L.w ? [] : [5, 4]); g.strokeStyle = L.col; g.lineWidth = L.w || 1.2;
      g.beginPath(); g.moveTo(0, yy); g.lineTo(right, yy); g.stroke(); g.setLineDash([]);
      g.fillStyle = L.col; g.font = '10px JetBrains Mono, monospace'; g.fillText(L.lbl, 6, yy - 4);
      tags.push({ y: yy, col: L.col, txt: L.p.toLocaleString('en-US', { maximumFractionDigits: 0 }) });
    }
    // live price tag
    tags.push({ y: y(last.c), col: last.c >= last.o ? '#22d3a0' : '#ff5c7a', txt: last.c.toLocaleString('en-US', { maximumFractionDigits: 0 }), solid: true });
    tags.sort((a, b) => a.y - b.y);
    for (let i = 1; i < tags.length; i++) if (tags[i].y - tags[i - 1].y < 16) tags[i].y = tags[i - 1].y + 16;
    for (const t of tags) {
      g.fillStyle = t.solid ? t.col : '#0d121b'; g.strokeStyle = t.col;
      g.fillRect(right + 2, t.y - 8, padR - 4, 16); g.strokeRect(right + 2.5, t.y - 7.5, padR - 5, 15);
      g.fillStyle = t.solid ? '#06110d' : t.col; g.font = '600 11px JetBrains Mono, monospace';
      g.fillText(t.txt, right + 7, t.y + 4);
    }
  }
  function niceStep(r) { const p = 10 ** Math.floor(Math.log10(r)); const m = r / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }

  function toast(msg, cls) {
    const t = $('toast'); t.textContent = msg; t.className = 'toast show ' + (cls || '');
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.className = 'toast'; }, 4200);
  }

  root.UI = { renderSignal, renderWindow, renderMarket, renderGates, renderFactors, renderScalps, renderHistory, drawChart, toast, px, esc };
})(window);
