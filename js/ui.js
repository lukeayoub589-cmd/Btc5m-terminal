/* DOM rendering. All values from the feed are written with textContent or escaped. Exposed as window.UI.
 * Colour rule: green / red / yellow belong to the call only (UP / DOWN / WAIT). Everything else is neutral
 * (white, grey, blue) unless a call is live, so a glance at colour always means "what to do". */
(function (root) {
  'use strict';
  const E = root.ENGINE;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const px = x => x == null || !Number.isFinite(x) ? '—' : x.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const sgn = x => (x >= 0 ? '+' : '−') + Math.abs(x).toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  const hhmmss = t => root.TZFMT ? root.TZFMT.hms12(t) : new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const hhmm = t => root.TZFMT ? root.TZFMT.hm12(t) : new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const c1 = v => v > 0 ? `${(100 * v).toFixed(1)}¢` : '—';
  const money = v => v == null || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : '−'}$${Math.abs(v).toFixed(2)}`;
  const stakeOf = () => { const v = parseFloat(($('stake') || {}).value); return Number.isFinite(v) && v > 0 ? v : 10; };

  // ---------------------------------------------------------------- window card (Chainlink scale)
  // w: { ev, now, clNow, clSrc, ptb: {v, src, err}, dist, pUp, bnPrice, basisNow, rb, callDir }
  function renderWindow(w) {
    const win = E.windowInfo(w.now);
    $('winId').textContent = `${hhmm(win.start)}–${hhmm(win.end)}`;
    $('clNow').textContent = w.clNow == null ? '—' : px(w.clNow);
    $('clNowLbl').textContent = w.clSrc === 'sim' ? '(simulated)' : '(Chainlink est.)';
    const src = w.ptb ? w.ptb.src : null;
    $('openLbl').textContent = src === 'chainlink' ? 'Price to beat (official)' : src === 'polymarket' ? 'Price to beat (Polymarket)' : src === 'estimate' ? `Price to beat (est. ±$${Math.max(1, Math.round(w.ptb.err || 0))})` : src === 'sim' ? 'Price to beat (simulated)' : 'Price to beat (loading…)';
    $('openPx').textContent = w.ptb ? px(w.ptb.v) : '—';
    $('distLbl').textContent = w.distLbl || 'Distance (est.)';
    $('distPx').textContent = w.dist == null ? '—' : sgn(w.dist);
    const u = w.pUp == null ? 50 : Math.round(w.pUp * 100);
    const ut = w.pUp == null ? '50%' : w.pUp > 0.99 ? '>99%' : w.pUp < 0.01 ? '<1%' : `${u}%`, dt = w.pUp == null ? '50%' : w.pUp < 0.01 ? '>99%' : w.pUp > 0.99 ? '<1%' : `${100 - u}%`;
    $('pUpBar').style.flexBasis = `${Math.max(u, 12)}%`; $('pUpBar').textContent = `UP ${ut}`;
    $('pDnBar').style.flexBasis = `${Math.max(100 - u, 12)}%`; $('pDnBar').textContent = `${dt} DOWN`;
    $('pUpBar').parentNode.dataset.call = w.callDir > 0 ? 'up' : w.callDir < 0 ? 'down' : '';
    // Polymarket's own view next to ours. Its traders see the live Chainlink price; we estimate it from Binance.
    const ml = $('mktLine');
    if (ml) {
      if (w.mktUp == null || w.pUp == null) ml.textContent = 'Polymarket: —';
      else {
        const m = Math.round(100 * w.mktUp), gap = u - m;
        // The in-window model already uses Polymarket's price as an input, and a 15-point gap is exactly when it calls,
        // so for it the gap is stated plainly. The old advice ("lean on the market") only applies to the older model.
        const big = Math.abs(gap) >= 15;
        ml.textContent = `Polymarket says UP ${m}%` + (!big ? '' : w.src === 'inwin'
          ? ` · the model is ${Math.abs(gap)} pts ${gap > 0 ? 'higher' : 'lower'} on UP`
          : ` · ${Math.abs(gap)} pts from ours: the market sees the live settlement price and we only estimate it, so lean on the market here`);
        ml.className = 'mkt-line' + (Math.abs(gap) >= 15 ? ' gap' : '');
      }
    }
    const d = [];
    if (w.bnPrice != null) d.push(['Binance BTCUSDT', px(w.bnPrice)]);
    if (w.ev && w.ev.window.bnOpen != null) d.push(['Binance open (this window)', px(w.ev.window.bnOpen)]);
    if (w.basisNow != null) d.push(['Binance − Chainlink at this open', sgn(w.basisNow)]);
    if (w.rb) d.push([`Basis used (median of last ${w.rb.n})`, `${sgn(w.rb.med)} ± ${w.rb.mad.toFixed(0)} · ${w.rb.mad < 8 ? 'stable' : w.rb.mad < 20 ? 'moderate' : 'unstable: filter widened'}`]);
    if (w.ev && w.ev.pOpen != null) d.push(['Signal only, P(Up) (ignores distance)', `${(100 * w.ev.pOpen).toFixed(1)}%`]);
    if (w.ev) d.push(['Grade / model edge', `${w.ev.grade} · ${(100 * (w.ev.mEdge || 0)).toFixed(1)} pts`]);
    $('winDetails').innerHTML = d.map(([k, v]) => `<span>${esc(k)}</span><b class="num">${esc(v)}</b>`).join('');
  }

  // ---------------------------------------------------------------- Polymarket odds (neutral unless a call is live)
  function renderMarket(pUp, q, status, minEdge, slug, callDir) {
    const st = $('pmStatus'); st.textContent = status.text; st.className = 'tag ' + (status.kind === 'err' ? 'warn' : '');
    if (slug) $('pmLink').href = `https://polymarket.com/event/${slug}`;
    for (const [side, key, dir] of [['Up', 'up', 1], ['Dn', 'dn', -1]]) {
      const quote = q && q[key];
      const box = $('pm' + side);
      box.className = 'pm-side' + (callDir === dir ? (dir > 0 ? ' call-up' : ' call-down') : '');
      if (!quote) { $(`pm${side}Ask`).textContent = '—'; $(`pm${side}Edge`).textContent = status.kind === 'err' ? 'no odds' : '—'; continue; }
      $(`pm${side}Ask`).textContent = `${(100 * quote.price).toFixed(1)}¢`;
      const settled = quote.price < 0.05 || quote.price > 0.95;
      const e = pUp == null || settled ? null : (dir > 0 ? pUp : 1 - pUp) - quote.cost;
      $(`pm${side}Edge`).textContent = `+${(100 * quote.fee).toFixed(2)}¢ fee · ${settled ? 'settling' : e == null ? 'edge —' : `edge ${e >= 0 ? '+' : '−'}${Math.abs(100 * e).toFixed(1)}¢`}`;
    }
  }

  // ---------------------------------------------------------------- filters: failed first in plain words
  function renderGates(ev) {
    const hard = ev.gates.filter(g => !g.info && !g.na);
    const fail = hard.filter(g => !g.ok), pass = hard.filter(g => g.ok);
    $('gatesFail').innerHTML = fail.length
      ? fail.map(g => `<li class="no"><span class="gx">✕</span><span>${esc(g.fail || g.label)}</span></li>`).join('')
      : '<li class="none">Nothing blocking.</li>';
    $('gatesPassSum').textContent = `${pass.length} passed`;
    $('gatesPass').innerHTML = pass.map(g => `<li class="ok"><span class="gx">✓</span><span>${esc(g.label)}</span><small>${esc(g.detail)}</small></li>`).join('');
    const extra = ev.gates.filter(g => g.info || g.na);
    $('gatesInfo').innerHTML = extra.length ? `<div class="gi-h">Not counted</div>` + extra.map(g => `<div class="gi"><span>${esc(g.label)}${g.na ? ': N/A' : ' (info only)'}</span><small>${esc(g.detail)}</small></div>`).join('') : '';
    const s = $('gateSum'); s.textContent = fail.length ? `${fail.length} blocking` : 'all clear'; s.className = 'tag';
  }

  function renderFactors(ev) {
    $('factors').innerHTML = ev.factors.map(f => {
      const off = f.weight === 0, v = off ? 0 : f.vote, w = Math.abs(v) * 50;
      const style = v >= 0 ? `left:50%;width:${w}%` : `right:50%;width:${w}%`;
      const fade = f.weight < 0;
      const tag = off ? 'levels only' : fade ? `<abbr title="Fade: this signal is used in reverse. A bullish reading votes DOWN, because at the 5-minute horizon BTC tends to mean-revert.">fade</abbr> · w${Math.abs(f.weight)}` : `w${f.weight}`;
      const raw = fade ? ` · raw ${f.value >= 0 ? '+' : ''}${f.value.toFixed(2)}` : '';
      return `<div class="factor"><div class="name">${esc(f.label)}<small>${tag}</small></div><div class="v">${off ? '—' : (v >= 0 ? '+' : '') + v.toFixed(2)}</div><div class="fbar"><i style="${style}"></i></div><div class="note">${esc((f.note || '') + raw)}</div></div>`;
    }).join('');
    $('scoreV').textContent = ev.score.toFixed(0);
    $('modelV').textContent = ev.pOpen == null ? '—' : `${(100 * ev.pOpen).toFixed(1)}%`;
    $('agreeV').textContent = `${ev.agree}/${ev.factors.filter(f => f.weight).length}`;
    $('htfV').textContent = ev.htfAligned ? 'yes' : 'no';
    $('trigV').textContent = ev.trigger || 'none';
  }

  // ---------------------------------------------------------------- records
  const PAPER_TARGET = 200;
  // The entry timing changed on Dec 22 (v4: next window's call before the open), so the 200-call count restarts here.
  // Earlier calls stay in the table; they just don't count toward the new record.
  const COUNT_FROM = Date.UTC(2026, 11, 22, 9, 15);
  function paperLine(mode, mgr, S, demo) {
    if (mode === 'scalp') {
      const s = S.stats('paper', null);
      return `Paper (Scalp): ${s.n} trades · P&L after fees ${s.n ? money(s.pnl) : '$0.00'} · stopped Dec 23`;
    }
    const st = mgr.stats(demo, 'standard', demo ? 0 : COUNT_FROM);
    const pnl = st.priced ? st.pnlPerUsd * stakeOf() : 0;
    return `Paper (Standard): ${st.n}/${PAPER_TARGET} calls · P&L after fees ${money(pnl)}${st.n < PAPER_TARGET ? ' · Unproven' : ''}${demo ? ' · simulated' : ''}`;
  }

  function renderHistory(mgr, mode, S) {
    const demo = document.getElementById('feedDot').classList.contains('demo');
    // Scalp calls stopped Dec 23 2026: the saved scalp record stays readable in its own fold under Track record.
    renderScalpRecord(S);
    const H = mgr.state.history.filter(h => (h.mode || 'standard') === 'standard').slice().reverse().slice(0, 80);
    const tb = document.querySelector('#histTbl tbody');
    if (!H.length) tb.innerHTML = '<tr><td colspan="13" class="empty-row">No calls yet. A call is recorded when a B-or-better setup passes every filter and beats the price.</td></tr>';
    else tb.innerHTML = H.map(h => {
      const res = h.result === 'win' ? '<span class="res-win">WIN</span>' : h.result === 'loss' ? '<span class="res-loss">LOSS</span>' : h.result === 'n/a' ? 'n/a' : 'pending';
      const resTxt = h.outcome != null ? `${h.outcome > 0 ? 'Up' : 'Down'}${h.resSrc && h.resSrc !== 'polymarket' ? ` (${h.resSrc})` : ''}` : '';
      const st = h.status === 'live' ? 'live' : h.status === 'pending' ? 'before open' : h.status === 'invalidated' ? 'invalidated' : 'expired';
      const rel = h.entryRel != null ? `${h.entryRel <= 0 ? '−' : '+'}${Math.abs(h.entryRel)}s${h.entryRel > 0 ? ' <small>late</small>' : ''}` : (h.elapsed != null ? `+${h.elapsed}s` : '—');
      const lag = h.lagCost > 0 ? `${c1(h.lagCost)}${h.cost ? ` <small>${h.lagCost >= h.cost ? '+' : '−'}${Math.abs(100 * (h.lagCost - h.cost)).toFixed(1)}</small>` : ''}` : '—';
      const edge = h.edge != null ? `${h.edge >= 0 ? '+' : '−'}${Math.abs(100 * h.edge).toFixed(1)}¢` : '—';
      const pnl = h.pnl != null && h.cost ? money(h.pnl * stakeOf() / h.cost) : '—';
      return `<tr class="${h.status === 'live' ? 'live' : ''}"><td>${esc(hhmmss(h.t))}</td><td>${esc(hhmm(h.wStart))}</td><td>${rel}</td><td class="${h.dir > 0 ? 'up' : 'down'}">${h.dir > 0 ? 'UP' : 'DOWN'}</td><td>${esc(h.grade)}</td><td>${esc(c1(h.ask || h.mktPx))}</td><td>${esc(c1(h.mktPx))}</td><td>${h.fee != null ? `${(100 * h.fee).toFixed(2)}¢` : '—'}</td><td>${lag}</td><td>${esc(edge)}</td><td>${esc(st)}${h.demo ? ' · sim' : ''}</td><td>${res} ${esc(resTxt)}</td><td>${esc(pnl)}</td></tr>`;
    }).join('');
    const s = mgr.stats(demo, 'standard', demo ? 0 : COUNT_FROM);
    const stake = stakeOf();
    const g = ['A+', 'A', 'B'].map(k => s.by[k] ? `<div class="stat"><span>${k} hit rate</span><b>${Math.round(100 * s.by[k].w / s.by[k].n)}%</b><small>${s.by[k].w}/${s.by[k].n}</small></div>` : '').join('');
    const preN = mgr.state.history.filter(h => h.entryRel != null && h.entryRel <= 0 && (h.result === 'win' || h.result === 'loss') && !!h.demo === demo && (demo || h.t >= COUNT_FROM)).length;
    $('stats').innerHTML = `<div class="stat wide"><span>Record</span><b>${esc(paperLine('standard', mgr, null, demo))}</b><small>Settled by Polymarket's official result. Unproven until ${PAPER_TARGET} calls. Counting from ${esc(new Date(COUNT_FROM).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}, when the entry timing changed; earlier calls stay in the table but don't count.</small></div>`
      + `<div class="stat"><span>Hit rate</span><b>${s.rate == null ? '—' : Math.round(s.rate * 100) + '%'}</b><small>${s.avgCost != null ? `break-even ${Math.round(100 * s.avgCost)}%` : 'needs priced calls'}</small></div>`
      + `<div class="stat"><span>P&amp;L at $${esc(stake)} a call</span><b>${s.priced ? money(s.pnlPerUsd * stake) : '—'}</b><small>${s.priced ? `ROI ${(100 * s.roi).toFixed(1)}% · ${s.priced} priced` : 'after taker fees'}</small></div>`
      + (s.lagged ? `<div class="stat"><span>P&amp;L if 600 ms late</span><b>${money(s.lagPerUsd * stake)}</b><small>${s.lagged} calls</small></div>` : '')
      + `<div class="stat"><span>Bought before the open</span><b>${preN}</b><small>of ${s.n} settled</small></div>`
      + g
      + (root.APP_CALIB ? `<div class="stat"><span>Calibration</span><b>${root.APP_CALIB.k.toFixed(2)}×</b><small>${root.APP_CALIB.n < 10 ? `default · ${root.APP_CALIB.n}/10 live calls` : `from ${root.APP_CALIB.n} live calls · 1.4–2.2`}</small></div>` : '')
      + `<div class="stat"><span>Binance disagreed</span><b>${s.cmp ? s.disagree : '—'}</b><small>${s.cmp ? `of ${s.cmp} settled` : 'vs settlement'}</small></div>`;
  }

  function renderScalpRecord(S) {
    const T = S.state.trades.slice().reverse().slice(0, 80);
    const tb = document.querySelector('#scalpTbl tbody');
    if (!T.length) tb.innerHTML = '<tr><td colspan="11" class="empty-row">No scalp calls were logged in this browser. Scalp calls stopped on Dec 23 2026.</td></tr>';
    else tb.innerHTML = T.map(t => {
      const ex = t.exits.length ? t.exits.reduce((s, x) => s + x.px * x.shares, 0) / t.exits.reduce((s, x) => s + x.shares, 0) : null;
      const lag = t.lagEntry ? c1(t.lagEntry.px) : '—';
      const why = t.status === 'void' ? 'void' : t.status === 'open' ? 'open' : (t.endReason || '').replace(/\s*\(.*\)/, '');
      return `<tr><td>${esc(hhmmss(t.t))}</td><td>${t.kind === 'real' ? 'Yours' : 'Paper'}${t.against ? ' · against' : ''}${t.demo ? ' · sim' : ''}</td><td class="${t.dir > 0 ? 'up' : 'down'}">${t.dir > 0 ? 'UP' : 'DOWN'}</td><td>${c1(t.entry.px)}</td><td>${lag}</td><td>${c1(t.plan.tp)}</td><td>${c1(t.plan.stop)}</td><td>${ex == null ? '—' : c1(ex)}</td><td>${esc(why)}</td><td>${t.pnlPerShare != null ? `${t.pnlPerShare >= 0 ? '+' : '−'}${Math.abs(100 * t.pnlPerShare).toFixed(1)}¢` : '—'}</td><td>${t.pnl != null ? money(t.pnl) : '—'}</td></tr>`;
    }).join('');
    const box = (label, s) => `<div class="stat"><span>${label}</span><b>${s.n} trade${s.n === 1 ? '' : 's'} · ${s.rate == null ? '—' : Math.round(100 * s.rate) + '% won'}</b><small>avg win ${s.avgWin == null ? '—' : `+${(100 * s.avgWin).toFixed(1)}¢`} · avg loss ${s.avgLoss == null ? '—' : `${(100 * s.avgLoss).toFixed(1)}¢`} /share · P&L ${money(s.pnl)} · worst streak ${s.worst}</small></div>`;
    const dis = S.disabled();
    $('scalpStats').innerHTML = `<div class="stat wide"><span>Record</span><b>${esc(paperLine('scalp', null, S))}</b><small>${dis ? `Scalp calls disabled: paper record lost ${money(dis.pnl)} over ${dis.n} trades after fees.` : 'Scalp calls stopped on Dec 23 2026; this is the saved record. Paper calls were logged at the real ask and sold at the real bid, after both taker fees. Void = the page was closed before the exit, so no exit price exists. Replayed on past Polymarket trades (Aug 20–Dec 21, about 2,000 trades), these rules lost about 8% per trade at bot speed and 11% at hand speed after fees.'}</small></div>`
      + box('Paper, with main model', S.stats('paper', false)) + box('Paper, against main model', S.stats('paper', true)) + box('Real trades', S.stats('real', null));
  }

  // ---------------------------------------------------------------- chart (Binance prices)
  function drawChart(canvas, data, ev, tf, livePrice, active, opts) {
    if (!data || !ev) return;
    opts = opts || {};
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
    if (opts.zones) {
      const zs = ev.zones;
      if (tf === 'm5') { z.ob = [...zs.ob5.bull.map(o => ({ ...o, s: 1 })), ...zs.ob5.bear.map(o => ({ ...o, s: -1 }))]; z.fvg = [...zs.fv5.bull, ...zs.fv5.bear]; }
      if (tf === 'm15') { z.ob = [...zs.ob15.bull.map(o => ({ ...o, s: 1 })), ...zs.ob15.bear.map(o => ({ ...o, s: -1 }))]; z.fvg = [...zs.fv15.bull, ...zs.fv15.bear]; }
      if (tf === 'm1') {
        const I = root.IND, a1 = I.atr(data.m1), ob = I.orderBlocks(data.m1, a1), fv = I.fvgs(data.m1, a1);
        z.ob = [...ob.bull.map(o => ({ ...o, s: 1 })), ...ob.bear.map(o => ({ ...o, s: -1 }))]; z.fvg = [...fv.bull, ...fv.bear];
      }
    }
    const sameWin = ev.window.start === E.windowInfo(ev.t).start;
    // The chart is on Binance prices, so the price to beat is drawn at its Binance equivalent (Chainlink + basis).
    const toBeat = sameWin ? (ev.window.openSrc !== 'binance' ? ev.window.open + (ev.window.basis || 0) : ev.window.bnOpen ?? ev.window.open) : null;
    if (toBeat) lines.push({ p: toBeat, col: '#e9eef6', lbl: 'price to beat (Binance equivalent)', w: 1.6 });
    const live = active && active.status === 'live' ? active : null;
    if (live && live.inv) lines.push({ p: live.inv, col: '#6ea8ff', lbl: 'invalidation' });
    if (live && live.tgt) lines.push({ p: live.tgt, col: '#a98bff', lbl: 'target' });
    const opp = opts.zones && ev.opposing && sameWin ? ev.opposing : null;
    let hi = Math.max(...c.map(x => x.h)), lo = Math.min(...c.map(x => x.l));
    const span0 = hi - lo;
    for (const L of lines) if (Math.abs(L.p - last.c) < span0 * 1.2) { hi = Math.max(hi, L.p); lo = Math.min(lo, L.p); }
    const pad = (hi - lo) * 0.06; hi += pad; lo -= pad;
    const y = p => padT + (hi - p) / (hi - lo) * (H - padT - padB);
    const x = t => { const i = c.findIndex(k => k.t >= t); return (i < 0 ? c.length : i) * cw; };
    g.strokeStyle = 'rgba(42,56,80,.45)'; g.lineWidth = 1; g.font = '11px Inter, system-ui, sans-serif'; g.fillStyle = '#8b97ad';
    const step = niceStep((hi - lo) / 5);
    for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) {
      const yy = Math.round(y(p)) + .5; g.beginPath(); g.moveTo(0, yy); g.lineTo(W - padR, yy); g.stroke();
      g.fillText(p.toLocaleString('en-US', { maximumFractionDigits: 0 }), W - padR + 6, yy + 4);
    }
    const every = Math.max(1, Math.ceil(c.length / Math.max(2, Math.floor((W - padR) / 80))));
    c.forEach((k, i) => { if (i % every === 0) g.fillText(new Date(k.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), i * cw + 2, H - 6); });
    const right = W - padR;
    for (const o of z.ob) {
      const x0 = Math.max(0, x(o.t)); if (x0 >= right) continue;
      g.fillStyle = 'rgba(233,238,246,.07)'; g.strokeStyle = o.s > 0 ? 'rgba(110,168,255,.55)' : 'rgba(169,139,255,.55)';
      g.fillRect(x0, y(o.hi), right - x0, Math.max(1, y(o.lo) - y(o.hi)));
      g.strokeRect(x0 + .5, y(o.hi) + .5, right - x0 - 1, Math.max(1, y(o.lo) - y(o.hi)));
    }
    for (const f of z.fvg) {
      const x0 = Math.max(0, x(f.t)); if (x0 >= right) continue;
      g.fillStyle = 'rgba(169,139,255,.14)';
      g.fillRect(x0, y(f.hi), right - x0, Math.max(1, y(f.lo) - y(f.hi)));
    }
    if (tf !== 'm15') {
      const ws = E.windowInfo(ev.t).start, x0 = x(ws);
      if (x0 < right) { g.fillStyle = 'rgba(110,168,255,.05)'; g.fillRect(Math.max(0, x0), padT, right - Math.max(0, x0), H - padT - padB); }
    }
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
    if (opp) {
      const y1 = Math.max(padT, y(opp.hi)), y2 = Math.min(H - padB, y(opp.lo));
      if (y2 > y1) {
        g.fillStyle = 'rgba(233,238,246,.08)'; g.fillRect(0, y1, right, Math.max(2, y2 - y1));
        g.strokeStyle = 'rgba(233,238,246,.35)'; g.lineWidth = 1; g.strokeRect(0.5, y1 + .5, right - 1, Math.max(2, y2 - y1) - 1);
        g.fillStyle = 'rgba(233,238,246,.8)'; g.font = '11px Inter, system-ui, sans-serif'; g.fillText('nearest opposing zone', 6, y1 + 12);
      }
    }
    const tags = [], lbls = [];
    for (const L of lines) {
      const yy = y(L.p); if (yy < padT || yy > H - padB) continue;
      g.setLineDash(L.w ? [] : [5, 4]); g.strokeStyle = L.col; g.lineWidth = L.w || 1.2;
      g.beginPath(); g.moveTo(0, yy); g.lineTo(right, yy); g.stroke(); g.setLineDash([]);
      lbls.push({ y: yy - 4, col: L.col, txt: L.lbl });
      tags.push({ y: yy, col: L.col, txt: L.p.toLocaleString('en-US', { maximumFractionDigits: 0 }) });
    }
    // Line labels: keep them at least 14 px apart so they never print over each other.
    lbls.sort((a, b) => a.y - b.y);
    for (let i = 1; i < lbls.length; i++) if (lbls[i].y - lbls[i - 1].y < 14) lbls[i].y = lbls[i - 1].y + 14;
    g.font = '11px Inter, system-ui, sans-serif';
    for (const L of lbls) {
      const w = g.measureText(L.txt).width;
      g.fillStyle = 'rgba(11,15,22,.75)'; g.fillRect(4, L.y - 10, w + 4, 13);
      g.fillStyle = L.col; g.fillText(L.txt, 6, L.y);
    }
    tags.push({ y: y(last.c), col: '#e9eef6', txt: last.c.toLocaleString('en-US', { maximumFractionDigits: 0 }), solid: true });
    tags.sort((a, b) => a.y - b.y);
    for (let i = 1; i < tags.length; i++) if (tags[i].y - tags[i - 1].y < 16) tags[i].y = tags[i - 1].y + 16;
    for (const t of tags) {
      g.fillStyle = t.solid ? t.col : '#0d121b'; g.strokeStyle = t.col;
      g.fillRect(right + 2, t.y - 8, padR - 4, 16); g.strokeRect(right + 2.5, t.y - 7.5, padR - 5, 15);
      g.fillStyle = t.solid ? '#0b0f16' : t.col; g.font = '600 11px Inter, system-ui, sans-serif';
      g.fillText(t.txt, right + 7, t.y + 4);
    }
  }
  function niceStep(r) { const p = 10 ** Math.floor(Math.log10(r)); const m = r / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }

  function toast(msg, cls) {
    const t = $('toast'); t.textContent = msg; t.className = 'toast show ' + (cls || '');
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.className = 'toast'; }, 4200);
  }

  root.UI = { renderWindow, renderMarket, renderGates, renderFactors, renderHistory, paperLine, drawChart, toast, px, esc, sgn, hhmm, hhmmss, c1, money, stakeOf };
})(window);
