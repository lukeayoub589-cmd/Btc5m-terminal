/* Market scanner: live Polymarket odds for 10 short Up/Down markets. Our call is shown for BTC 5m only, because
 * that is the only market our model covers. Alerts only: it reads public prices and never trades.
 *
 * What exists on Polymarket (checked with curl against gamma-api.polymarket.com, Dec 23 2026):
 *  - 5-minute:  <asset>-updown-5m-<window start, unix seconds>   btc, eth, sol, xrp (also doge, bnb, hype, zec)
 *  - 15-minute: <asset>-updown-15m-<window start, unix seconds>  same assets
 *  - Hourly:    btc-updown-1h-<window start, unix seconds>, starting on the hour (series btc-up-or-down-hourly).
 *               eth, sol and xrp have 1h too. The old bitcoin-up-or-down-<month>-<day>-<h>am-et slugs are 2025
 *               markets and are no longer created.
 *  - Gold 15m:  xau-updown-15m-<window start, unix seconds> (series gold-up-or-down-15m, settles on Chainlink XAU/USD).
 *               It exists. Gold may not run around the clock; a window with no event shows "No market now".
 *  - Also seen, not used here: 4h and 1d crypto, silver (xag), oil (wti), natgas, stocks and indices 15m/1h.
 *  Events are listed hours ahead of time (windows about 10 h out were already listed for 5m, 15m and 1h), so the next
 *  window is looked up early and the row switches the second a window ends.
 *
 * How prices are read:
 *  - Gamma: one GET /events?slug=a&slug=b&… for the current and next window of every market, with a parameter that
 *    changes every 5 s (Gamma sits behind a CDN that caches each URL for up to 300 s). It runs only when a window
 *    rolls over or a slug is still unknown. It gives each market's UP and DOWN token ids and its end time.
 *  - CLOB: one POST /books with all 20 token ids, every 5 s while the page is visible (paused when the tab is hidden or
 *    after stop()). Price = midpoint of the best bid and best ask in each token's own book (UP book for UP, DOWN book
 *    for DOWN). Expired or unknown tokens are simply left out of the reply. Not used: GET /prices (its BUY/SELL naming
 *    is easy to misread) and Gamma's outcomePrices (cached). When the spread is wider than 10¢ the midpoint is only a
 *    rough guide, so that cell is dimmed and the row's tooltip gives the bid and ask.
 *  - Near the end of a window a settled-looking market often has only one side of its book (for example UP bid 99¢
 *    and no ask, checked with curl). There is no midpoint then: rows[].upPrice stays null and the cell shows the bound
 *    the book does give, such as "≥99.0%" or "≤1.0%", dimmed. The footer counts a market as quoted when both its
 *    cells show a midpoint or a bound.
 *  - Both hosts send Access-Control-Allow-Origin: *, and POST /books passes the CORS preflight.
 *
 * API: const sc = SCANNER.create(containerEl, { now, ourCall }); sc.start(); sc.stop();
 *      sc.rows -> [{ key, name, slug, upPrice, dnPrice, endsAt, t }]  (prices are midpoints 0..1 or null; times in ms; t = when read)
 * All feed values are written with textContent. Exposed as window.SCANNER.
 */
(function (root) {
  'use strict';
  const GAMMA = 'https://gamma-api.polymarket.com';
  const CLOB = 'https://clob.polymarket.com';
  const PRICE_MS = 5000;    // price refresh while visible
  const RETRY_MS = 10000;   // wait after a failed Gamma request
  const MISSING_MS = 30000; // ask Gamma again about a window it had no event for
  const STALE_MS = 20000;   // prices older than this are dimmed
  const WIDE = 0.10;        // spread above this: midpoint is a rough guide
  const OURS = 'btc-5m';
  const NOT_COVERED = 'Our model only covers BTC 5-minute markets.';

  const MARKETS = [
    ['btc', 'BTC', '5m', 300], ['btc', 'BTC', '15m', 900], ['btc', 'BTC', '1h', 3600],
    ['eth', 'ETH', '5m', 300], ['eth', 'ETH', '15m', 900],
    ['sol', 'SOL', '5m', 300], ['sol', 'SOL', '15m', 900],
    ['xrp', 'XRP', '5m', 300], ['xrp', 'XRP', '15m', 900],
    ['xau', 'Gold', '15m', 900],
  ].map(([prefix, asset, tf, dur]) => ({ key: `${prefix}-${tf}`, prefix, asset, tf, name: `${asset} ${tf}`, ms: dur * 1000 }));

  const HELP = {
    market: ['Market', 'Each row is one of Polymarket\u2019s Up or Down markets, for the window running now. Tap a row to open that market on Polymarket in a new tab.'],
    up: ['UP', 'The midpoint between the best bid and the best ask for UP on Polymarket. Read it as the market\u2019s chance that the price finishes the window at or above where it started. Buying UP costs the ask plus a fee, so a bit more than this. When only one side of the book has orders, usually near the end of a window, it shows a limit instead, such as \u226599%.'],
    dn: ['DOWN', 'The same for DOWN, read from the DOWN order book. UP and DOWN add up to about 100%.'],
    left: ['Time left', 'How long until this window closes and the market settles. The next window starts straight away, and the row moves to it.'],
    call: ['Our call', 'The live call from this page\u2019s model for the current BTC 5-minute window, the same as on the call card. ' + NOT_COVERED + ' The other rows show \u2014.'],
    na: ['Our call', NOT_COVERED],
  };

  const slugOf = (m, ws) => `${m.prefix}-updown-${m.tf}-${Math.floor(ws / 1000)}`;
  const winStart = (m, t) => Math.floor(t / m.ms) * m.ms;
  const parseArr = v => { if (Array.isArray(v)) return v; try { const a = JSON.parse(v); return Array.isArray(a) ? a : null; } catch (e) { return null; } };
  const pct = p => p == null ? '\u2014' : `${(p * 100).toFixed(1)}%`;
  const cents = p => p == null ? '\u2014' : `${Math.round(p * 1000) / 10}\u00a2`;
  function fmtLeft(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
  }

  async function getJSON(url, ms) {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } finally { clearTimeout(to); }
  }
  async function postJSON(url, body, ms) {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal, cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } finally { clearTimeout(to); }
  }

  // One Gamma event -> { slug, tokUp, tokDn, endsAt }, or null when it has no usable Up/Down tokens.
  function parseEvent(ev) {
    const m = ev && Array.isArray(ev.markets) ? ev.markets[0] : null;
    if (!m) return null;
    const outcomes = parseArr(m.outcomes) || [], tokens = parseArr(m.clobTokenIds) || [];
    const iUp = outcomes.findIndex(o => /^up$/i.test(o)), iDn = outcomes.findIndex(o => /^down$/i.test(o));
    if (iUp < 0 || iDn < 0 || !tokens[iUp] || !tokens[iDn]) return null;
    const end = Date.parse(m.endDate || ev.endDate || '');
    return { slug: ev.slug || m.slug, tokUp: String(tokens[iUp]), tokDn: String(tokens[iDn]), endsAt: Number.isFinite(end) ? end : null };
  }

  function topOfBook(b) {
    let bid = null, ask = null;
    for (const x of b.bids || []) { const p = +x.price; if (p > 0 && +x.size > 0 && (bid == null || p > bid)) bid = p; }
    for (const x of b.asks || []) { const p = +x.price; if (p > 0 && +x.size > 0 && (ask == null || p < ask)) ask = p; }
    return { bid, ask };
  }
  const midOf = q => q && q.bid != null && q.ask != null ? Math.round((q.bid + q.ask) / 2 * 1e4) / 1e4 : null;
  // What a cell shows: the midpoint, a bound when only one side of the book has orders, or nothing.
  function shown(q, side) {
    if (q && q.bid != null && q.ask != null) {
      const v = midOf(q), wide = q.ask - q.bid > WIDE + 1e-9;
      return { txt: pct(v), v, cls: wide ? 'sc-wide' : '', note: wide ? `${side}: spread is wide (bid ${cents(q.bid)}, ask ${cents(q.ask)}), so the midpoint is only a rough guide.` : '' };
    }
    if (q && q.bid != null) return { txt: `\u2265${pct(q.bid)}`, v: q.bid, cls: 'sc-bound', note: `${side}: buyers at ${cents(q.bid)} but no sellers, so no midpoint; at least ${pct(q.bid)}.` };
    if (q && q.ask != null) return { txt: `\u2264${pct(q.ask)}`, v: q.ask, cls: 'sc-bound', note: `${side}: sellers at ${cents(q.ask)} but no buyers, so no midpoint; at most ${pct(q.ask)}.` };
    return { txt: '\u2014', v: null, cls: '', note: '' };
  }

  function create(container, opts = {}) {
    if (!container) throw new Error('SCANNER.create needs a container element');
    const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const ourCall = typeof opts.ourCall === 'function' ? opts.ourCall : () => null;
    const doc = container.ownerDocument || document;

    // Per market: window start, slug state ('pending' until Gamma answers, 'ok', or 'missing' when there is no event),
    // tokens, top of book, and the public row object (kept the same object so callers can hold on to it).
    const S = MARKETS.map(m => ({ m, ws: null, state: 'pending', tokUp: null, tokDn: null, qUp: null, qDn: null,
      row: { key: m.key, name: m.name, slug: null, upPrice: null, dnPrice: null, endsAt: null, t: null } }));
    const rows = S.map(s => s.row);
    const cache = new Map(); // slug -> parsed event, or { missing: true, at }
    let running = false, tickTimer = null, pTimer = null, pBusy = false, pAgain = false, rBusy = false, rNext = 0;
    let lastOk = null, errG = null, errC = null; // last Gamma / CLOB problem, cleared by that host's next success
    let el = null, popTrig = null;

    // ------------------------------------------------------------ data
    // Move each market to the window that is running now and pick up its tokens once Gamma has them.
    function apply(t) {
      let changed = false;
      for (const s of S) {
        const ws = winStart(s.m, t);
        if (s.ws !== ws) {
          s.ws = ws; s.state = 'pending'; s.tokUp = s.tokDn = null; s.qUp = s.qDn = null;
          Object.assign(s.row, { slug: null, upPrice: null, dnPrice: null, endsAt: null, t: null });
          changed = true;
        }
        if (s.state !== 'ok') {
          const c = cache.get(slugOf(s.m, ws));
          if (c && !c.missing) {
            s.state = 'ok'; s.tokUp = c.tokUp; s.tokDn = c.tokDn;
            s.row.slug = c.slug; s.row.endsAt = c.endsAt != null ? c.endsAt : ws + s.m.ms;
            changed = true;
          } else if (c && c.missing && s.state !== 'missing') { s.state = 'missing'; changed = true; }
        }
      }
      return changed;
    }

    // Look up, in one Gamma request, every current or next-window slug we don't know yet.
    async function resolve() {
      const t = now();
      if (rBusy || t < rNext) return;
      const want = [];
      for (const s of S) {
        const ws = winStart(s.m, t);
        for (const w of [ws, ws + s.m.ms]) {
          const slug = slugOf(s.m, w), c = cache.get(slug);
          if (!c || (c.missing && t - c.at >= MISSING_MS)) want.push(slug);
        }
      }
      if (!want.length) return;
      rBusy = true;
      try {
        const q = want.map(x => `&slug=${encodeURIComponent(x)}`).join('');
        const evs = await getJSON(`${GAMMA}/events?limit=50${q}&_=${Math.floor(Date.now() / 5000)}`, 6000);
        const got = new Set();
        for (const ev of Array.isArray(evs) ? evs : []) {
          const p = parseEvent(ev);
          if (p && p.slug && want.includes(p.slug)) { cache.set(p.slug, p); got.add(p.slug); }
        }
        for (const x of want) if (!got.has(x)) cache.set(x, { missing: true, at: t });
        rNext = 0; errG = null;
      } catch (e) {
        rNext = now() + RETRY_MS; errG = `Gamma: ${e.message || e}`;
      } finally { rBusy = false; }
      // Forget windows that ended more than two hours ago.
      for (const k of cache.keys()) { const ws = +k.split('-').pop() * 1000; if (ws < t - 2 * 3600e3) cache.delete(k); }
      if (apply(now())) kickPrices(0);
      render();
    }

    async function refreshPrices() {
      const req = S.filter(s => s.tokUp && s.tokDn).map(s => ({ s, up: s.tokUp, dn: s.tokDn }));
      if (!req.length) return;
      const ids = [];
      for (const r of req) ids.push({ token_id: r.up }, { token_id: r.dn });
      try {
        const books = await postJSON(`${CLOB}/books`, ids, 6000);
        const t = now(), by = new Map();
        for (const b of Array.isArray(books) ? books : []) if (b && b.asset_id != null) by.set(String(b.asset_id), topOfBook(b));
        for (const { s, up, dn } of req) {
          if (s.tokUp !== up) continue; // the window rolled while this request was out
          s.qUp = by.get(up) || null; s.qDn = by.get(dn) || null;
          s.row.upPrice = midOf(s.qUp); s.row.dnPrice = midOf(s.qDn);
          s.row.t = s.row.upPrice != null || s.row.dnPrice != null ? t : null;
        }
        lastOk = t; errC = null;
      } catch (e) { errC = `CLOB: ${e.message || e}`; }
    }

    // One price request at a time; a request asked for while one is out runs straight after it.
    function kickPrices(delay) {
      clearTimeout(pTimer); pTimer = null;
      if (!running || doc.hidden) return;
      if (pBusy) { pAgain = true; return; }
      pTimer = setTimeout(pricesNow, delay);
    }
    async function pricesNow() {
      pTimer = null;
      if (!running || doc.hidden) return;
      pBusy = true;
      const t0 = Date.now();
      try { await refreshPrices(); } finally { pBusy = false; }
      render();
      // Next request 5 s after this one started, so the request time doesn't stretch the cadence.
      if (pAgain) { pAgain = false; kickPrices(0); } else kickPrices(Math.max(1000, PRICE_MS - (Date.now() - t0)));
    }

    // Once a second, on the second: roll windows, look up slugs, redraw the countdowns.
    function tick() {
      clearTimeout(tickTimer); tickTimer = null;
      if (!running) return;
      if (!doc.hidden) {
        if (apply(now())) kickPrices(0);
        resolve();
        render();
      }
      tickTimer = setTimeout(tick, 1000 - (now() % 1000) + 15);
    }

    // ------------------------------------------------------------ view
    function build() {
      el = doc.createElement('div');
      el.className = 'sc-root';
      const hb = (k, txt, cls = '') => `<span class="sc-hc ${cls}" role="columnheader"><button type="button" class="sc-h" data-sc-help="${k}" aria-expanded="false">${txt}</button></span>`;
      const head = cls => `<div class="sc-row sc-head ${cls}" role="row">${hb('market', 'Market')}${hb('up', 'UP')}${hb('dn', 'DOWN', 'sc-r')}` +
        `${hb('left', '<span class="sc-long">Time left</span><span class="sc-short">Left</span>', 'sc-r')}${hb('call', '<span class="sc-cl">Our call</span><span class="sc-cs">Call</span>', 'sc-r')}</div>`;
      const half = Math.ceil(S.length / 2);
      // A second header sits before the second half; it only shows when a wide scanner splits into two columns.
      el.innerHTML =
        `<div class="sc-tbl" role="table" aria-label="Market scanner" style="--sc-half:${half + 1}">` + head('') +
          S.map((s, i) => (i === half ? head('sc-head2') : '') + `<div class="sc-row${s.m.key === OURS ? ' sc-ours' : ''}" role="row" data-key="${s.m.key}">` +
            `<span class="sc-c sc-mkt" role="cell"><a class="sc-link" target="_blank" rel="noopener"><b>${s.m.asset}</b> <span class="sc-tf">${s.m.tf}</span></a><small class="sc-note" hidden></small></span>` +
            `<span class="sc-c sc-up" role="cell"><span class="sc-v">\u2014</span><i class="sc-bar" aria-hidden="true"><i></i></i></span>` +
            `<span class="sc-c sc-dn sc-r" role="cell"><span class="sc-v">\u2014</span></span>` +
            `<span class="sc-c sc-left sc-r" role="cell">\u2014</span>` +
            `<span class="sc-c sc-call sc-r" role="cell">${s.m.key === OURS ? '<span class="sc-cv">\u2014</span>' : '<button type="button" class="sc-na" data-sc-help="na" aria-expanded="false" aria-label="No call: why?">\u2014</button>'}</span>` +
          `</div>`).join('') +
        `</div>` +
        `<div class="sc-foot"></div>` +
        `<div class="sc-pop" role="tooltip" hidden><b class="sc-pop-h"></b><span class="sc-pop-t"></span></div>`;
      container.appendChild(el);
      for (const s of S) {
        const r = el.querySelector(`[data-key="${s.m.key}"]`);
        s.el = { r, a: r.querySelector('.sc-link'), note: r.querySelector('.sc-note'), up: r.querySelector('.sc-up'), upV: r.querySelector('.sc-up .sc-v'),
          bar: r.querySelector('.sc-bar > i'), dn: r.querySelector('.sc-dn'), dnV: r.querySelector('.sc-dn .sc-v'), left: r.querySelector('.sc-left'), call: r.querySelector('.sc-cv') };
      }
      el.addEventListener('click', onClick);
    }

    const setText = (node, txt) => { if (node && node.textContent !== txt) node.textContent = txt; };
    const setAttr = (node, k, v) => { if (v == null) { if (node.hasAttribute(k)) node.removeAttribute(k); } else if (node.getAttribute(k) !== v) node.setAttribute(k, v); };

    function render() {
      if (!el) return;
      const t = now();
      let call = null;
      try { call = ourCall(); } catch (e) { call = null; }
      let quoted = 0;
      for (const s of S) {
        const { row } = s, E = s.el;
        setAttr(E.a, 'href', row.slug ? `https://polymarket.com/event/${row.slug}` : null);
        setAttr(E.a, 'aria-label', row.slug ? `${row.name} on Polymarket (opens in a new tab)` : null);
        E.r.classList.toggle('sc-linked', !!row.slug);
        const note = s.state === 'missing' ? 'No market now' : '';
        setText(E.note, note); E.note.hidden = !note;
        setAttr(E.note, 'title', note ? 'Polymarket has no market listed for this window.' : null);
        const u = shown(s.qUp, 'UP'), d = shown(s.qDn, 'DOWN');
        if (u.v != null && d.v != null) quoted++;
        setText(E.upV, u.txt);
        setText(E.dnV, d.txt);
        E.bar.style.width = u.v == null ? '0%' : `${(u.v * 100).toFixed(1)}%`;
        // The row link covers the cells, so a wide-spread note goes on the link's tooltip.
        const notes = [];
        for (const [cell, x] of [[E.up, u], [E.dn, d]]) {
          cell.classList.toggle('sc-wide', x.cls === 'sc-wide');
          cell.classList.toggle('sc-bound', x.cls === 'sc-bound');
          if (x.note) notes.push(x.note);
        }
        setAttr(E.a, 'title', row.slug ? [`Open ${row.name} on Polymarket`, ...notes].join('\n') : null);
        setText(E.left, row.endsAt != null ? fmtLeft(row.endsAt - t) : '\u2014');
        if (E.call) {
          const dir = call && (call.dir === 1 || call.dir === -1) ? call.dir : 0;
          setText(E.call, dir ? String(call.label || (dir > 0 ? 'UP' : 'DOWN')) : 'No call');
          E.call.className = `sc-cv ${dir > 0 ? 'sc-call-up' : dir < 0 ? 'sc-call-dn' : 'sc-call-none'}`;
        }
      }
      const age = lastOk == null ? '\u2014' : `${Math.max(0, Math.round((t - lastOk) / 1000))} s old`;
      const foot = el.querySelector('.sc-foot');
      setText(foot, `${quoted} of ${S.length} markets quoted \u00b7 prices ${age}`);
      const err = [errG, errC].filter(Boolean).join('; ');
      setAttr(foot, 'title', err ? `Last problem: ${err}. Retrying.` : null);
      el.classList.toggle('sc-stale', lastOk != null && t - lastOk > STALE_MS);
    }

    // ------------------------------------------------------------ explanations
    function closePop() {
      if (!el) return;
      el.querySelector('.sc-pop').hidden = true;
      if (popTrig) popTrig.setAttribute('aria-expanded', 'false');
      popTrig = null;
    }
    function openPop(trig) {
      const h = HELP[trig.dataset.scHelp];
      if (!h) return;
      if (popTrig === trig) { closePop(); return; }
      closePop();
      const pop = el.querySelector('.sc-pop');
      pop.querySelector('.sc-pop-h').textContent = h[0];
      pop.querySelector('.sc-pop-t').textContent = h[1];
      pop.style.left = '0px'; pop.style.top = '0px'; pop.hidden = false;
      const rr = el.getBoundingClientRect(), br = trig.getBoundingClientRect();
      const pw = pop.offsetWidth, ph = pop.offsetHeight;
      const left = Math.max(4, Math.min(br.left - rr.left + br.width / 2 - pw / 2, rr.width - pw - 4));
      const vh = root.innerHeight || doc.documentElement.clientHeight;
      const above = br.bottom + ph + 10 > vh && br.top - ph - 10 > 0;
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(above ? br.top - rr.top - ph - 6 : br.bottom - rr.top + 6)}px`;
      popTrig = trig; trig.setAttribute('aria-expanded', 'true');
    }
    function onClick(e) {
      const trig = e.target.closest('[data-sc-help]');
      if (trig && el.contains(trig)) { e.preventDefault(); e.stopPropagation(); openPop(trig); return; }
      if (popTrig && !e.target.closest('.sc-pop')) closePop();
    }
    function onDocClick(e) { if (popTrig && el && !el.contains(e.target)) closePop(); }
    function onKey(e) { if (e.key === 'Escape' && popTrig) { const t = popTrig; closePop(); t.focus(); } }
    function onVis() { if (!running) return; if (doc.hidden) { clearTimeout(pTimer); pTimer = null; } else { tick(); kickPrices(0); } }

    // ------------------------------------------------------------ public
    function start() {
      if (running) return;
      running = true;
      if (!el) build();
      doc.addEventListener('visibilitychange', onVis);
      doc.addEventListener('click', onDocClick);
      doc.addEventListener('keydown', onKey);
      root.addEventListener('resize', closePop);
      tick();
      kickPrices(0);
    }
    function stop() {
      running = false;
      clearTimeout(tickTimer); clearTimeout(pTimer); tickTimer = pTimer = null; pAgain = false;
      doc.removeEventListener('visibilitychange', onVis);
      doc.removeEventListener('click', onDocClick);
      doc.removeEventListener('keydown', onKey);
      root.removeEventListener('resize', closePop);
      closePop();
    }

    return { start, stop, rows };
  }

  root.SCANNER = { create, MARKETS: MARKETS.map(m => ({ key: m.key, name: m.name })) };
})(typeof window !== 'undefined' ? window : globalThis);
