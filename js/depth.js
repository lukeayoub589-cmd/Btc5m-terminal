/* Market depth panel: Binance spot order book, liquidity walls, latest and largest trades, and the Polymarket
 * Up/Down books of the current window. Read-only market data for an alerts page: it never places orders.
 *
 *   const d = window.DEPTH.create(containerEl, { polyBook: dir => market.sideBook(dir), now: () => Date.now() });
 *   d.start(); d.stop();
 *   d.state -> { walls: { bid: {price, usd, pct} | null, ask: {...} | null } | null,
 *                spot: { bid, ask, spread } | null, t }
 *     price = lower edge of the $10 band, usd = dollars resting in it (only orders within ±0.5% count),
 *     pct = signed distance from the mid to the dollar-weighted price of those orders, in percent (bid negative,
 *     ask positive). spot.spread is rounded to the cent. walls and spot turn null once the last good order
 *     book read is older than 15 s; t is that read's time (ms, from opts.now), null before the first read.
 *
 * Binance (data-api.binance.vision, api.binance.com as fallback) is polled every 2 s while started and the page is
 * visible. Trades are read gap-free with fromId so "Largest" sees every trade of the last 5 minutes; on start the
 * last 5 minutes are back-filled. Exposed as window.DEPTH.
 */
(function (root) {
  'use strict';
  const HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
  const SYM = 'BTCUSDT';
  const TICK = 2000;          // poll every 2 s
  const STALE = 15000;        // older than this: show "—" and the age of the last good read
  const BAND = 0.005;         // walls: within ±0.5% of the mid
  const BUCKET = 10;          // walls: $10 price bands
  const BIG_MS = 300000;      // Largest: last 5 minutes
  const FILL_PAGES = 60;      // back-fill cap: 60 pages × 1000 trades
  const CATCHUP_PAGES = 10;   // live catch-up cap per tick before starting over
  const TABS = [['book', 'Order book'], ['latest', 'Latest'], ['largest', 'Largest'], ['poly', 'Polymarket']];
  let seq = 0;

  /* ---------- formatting ---------- */
  const DASH = '—';
  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nf3 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
  const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const usd2 = v => isNum(v) ? '$' + nf2.format(v) : DASH;
  const usdK = v => {
    if (!isNum(v)) return DASH;
    if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
    if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
    if (v >= 1e4) return `$${(v / 1e3).toFixed(1)}K`;
    if (v >= 1e3) return `$${(v / 1e3).toFixed(2)}K`;
    return v >= 1 ? `$${v.toFixed(0)}` : `$${v.toFixed(2)}`;
  };
  const btcAmt = q => isNum(q) ? q.toFixed(q >= 100 ? 2 : 4) : DASH;
  const cents = p => {
    if (!isNum(p)) return DASH;
    const c = p * 100, r = Math.round(c);
    return (Math.abs(c - r) < 1e-6 ? String(r) : c.toFixed(1)) + '¢';
  };
  const centsGap = d => isNum(d) ? cents(Math.max(0, d)) : DASH;
  const shares = s => !isNum(s) ? DASH : s >= 100 ? nf0.format(s) : String(+s.toFixed(s >= 10 ? 1 : 2));
  const age = ms => {
    if (!isNum(ms)) return '';
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`;
  };
  const agoShort = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };
  const clock = t => root.TZFMT ? root.TZFMT.hms(t) : new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const hm = t => root.TZFMT ? root.TZFMT.hm12(t) : new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const pctTxt = v => isNum(v) ? `${Math.abs(v).toFixed(2)}%` : DASH;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const errText = e => (e && e.name === 'AbortError') ? 'timed out' : (e && e.message) || String(e);

  /* ---------- explanations (tap a label) ---------- */
  const TIPS = {
    watch: ['Liquidity watch', 'A wall is an unusually big pile of resting orders near one price: buyers waiting below (bid wall) or sellers waiting above (ask wall). They can be pulled in a second, so treat a wall as a hint, not a floor or a ceiling.'],
    bidwall: ['Bid wall', 'The $10 price band below the mid (within 0.5%) with the most dollars of buy orders waiting. A drop can stall there while those orders stay.'],
    askwall: ['Ask wall', 'The $10 price band above the mid (within 0.5%) with the most dollars of sell orders waiting. A rise can stall there while those orders stay.'],
    book: ['Order book', 'Orders waiting on Binance spot (BTC/USDT): the 5 best prices people will buy at (bids) and sell at (asks). Read every 2 seconds. Polymarket settles on Chainlink\'s price, not Binance\'s, so this is a guide, not the settlement price.'],
    side: ['Bid / Ask', 'Bid: an order waiting to buy. Ask: an order waiting to sell.'],
    price: ['Price', 'Price of the order, in US dollars (USDT) per BTC.'],
    btc: ['BTC', 'How much BTC is waiting at that price.'],
    usd: ['Dollars', 'Price × amount: the dollar value waiting at that price.'],
    mid: ['Mid', 'Halfway between the best bid and the best ask: a fair "current price".'],
    spread: ['Spread', 'Best ask minus best bid. On Binance BTC it is usually one cent; a wider gap means a thinner, jumpier market.'],
    latest: ['Latest trades', 'The last 10 trades on Binance spot, newest first. Binance groups the fills of one order at one price into one trade.'],
    time: ['Time', 'When the trade happened (Binance\'s clock, shown in your time zone, 24-hour).'],
    tside: ['Buy / Sell', 'Who started the trade. Buy: a buyer paid the ask because they wanted in now. Sell: a seller took the bid because they wanted out now.'],
    tprice: ['Price', 'The price the trade happened at, in US dollars per BTC.'],
    tusd: ['Dollars', 'Price × amount: the dollar size of the trade.'],
    largest: ['Largest trades', 'The 8 biggest Binance spot trades by dollar value in the last 5 minutes, built from every trade Binance reports.'],
    ago: ['Ago', 'How long ago the trade happened.'],
    poly: ['Polymarket books', 'Orders waiting to buy and sell Up and Down shares in the current 5-minute window. A winning share pays $1, so the price in cents is roughly the market\'s odds. Buying now costs the ask, selling now gets the bid. Fees are not included.'],
    pmside: ['Bid / Ask', 'Bid: someone waiting to buy shares at that price. Ask: someone waiting to sell.'],
    cents: ['Price', 'Price per share in cents. A winning share pays 100¢.'],
    shares: ['Shares', 'How many shares are waiting at that price.'],
    pmusd: ['Dollars', 'Price × shares: the cash it takes to fill that whole level.'],
    pmspread: ['Spread', 'Best ask minus best bid, in cents: roughly what you lose buying and selling straight back, before fees.'],
  };

  /* ---------- Binance REST ---------- */
  let pref = 0; // index of the host that answered last
  async function bget(path, ms = 4000) {
    let err;
    for (let k = 0; k < HOSTS.length; k++) {
      const i = (pref + k) % HOSTS.length;
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), ms);
      try {
        const r = await fetch(HOSTS[i] + path, { signal: ctl.signal, cache: 'no-store' });
        if (r.status === 429 || r.status === 418) {
          const e = new Error(`Binance asked us to slow down (HTTP ${r.status})`);
          e.slow = (+r.headers.get('Retry-After') || (r.status === 418 ? 300 : 60)) * 1000;
          throw e;
        }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        pref = i;
        return j;
      } catch (e) { err = e; if (e.slow) throw e; } finally { clearTimeout(to); }
    }
    throw err;
  }

  function biggestBand(levels, mid, dir) {
    const lim = dir < 0 ? mid * (1 - BAND) : mid * (1 + BAND);
    const m = new Map();
    for (const [p, q] of levels) {
      if (dir < 0 ? p < lim : p > lim) break; // levels are sorted away from the mid
      const k = Math.floor(p / BUCKET) * BUCKET;
      const b = m.get(k) || { usd: 0, q: 0 };
      b.usd += p * q; b.q += q; m.set(k, b);
    }
    let best = null;
    for (const [k, v] of m) if (!best || v.usd > best.usd) best = { price: k, usd: v.usd, pct: (v.usd / v.q - mid) / mid * 100 };
    return best;
  }

  function analyse(j, t) {
    const side = a => (Array.isArray(a) ? a : []).map(x => [+x[0], +x[1]]).filter(x => x[0] > 0 && x[1] > 0);
    const bids = side(j && j.bids).sort((a, b) => b[0] - a[0]);
    const asks = side(j && j.asks).sort((a, b) => a[0] - b[0]);
    if (!bids.length || !asks.length) throw new Error('empty order book');
    const bid = bids[0][0], ask = asks[0][0], mid = (bid + ask) / 2;
    const top = a => a.slice(0, 5).map(([p, q]) => ({ p, q, usd: p * q }));
    return {
      t, bid, ask, mid, spread: ask - bid, bids: top(bids), asks: top(asks),
      walls: { bid: biggestBand(bids, mid, -1), ask: biggestBand(asks, mid, 1) },
      // How far from the mid the 1000 levels Binance sends actually reach (as a fraction).
      reach: { bid: (mid - bids[bids.length - 1][0]) / mid, ask: (asks[asks.length - 1][0] - mid) / mid },
    };
  }

  const conv = x => { const p = +x.p, q = +x.q; return { id: x.a, t: x.T, p, q, usd: p * q, buy: !x.m }; };

  /* ---------- module ---------- */
  function create(el, opts = {}) {
    if (!el) throw new Error('DEPTH.create needs a container element');
    const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const polyBook = typeof opts.polyBook === 'function' ? opts.polyBook : () => null;
    const id = `dp${++seq}`;
    const S = {
      started: false, busy: false, timer: null, ui: null, tab: 'book', backoff: 0, slowMsg: '',
      book: null, bookErr: null,
      tape: [], lastId: null, tapeT: null, tapeErr: null, gen: 0, cover: null, fill: null,
      polyT: null, tipBtn: null,
    };

    /* skeleton: built once; later renders only touch rows and text, so tap targets stay put */
    const th = (tip, label) => `<span role="columnheader"><button type="button" class="dp-tip" data-dp-tip="${tip}" aria-expanded="false">${label}</button></span>`;
    const head = (cols) => `<div class="dp-row dp-hrow" role="row">${cols.map(c => th(c[0], c[1])).join('')}</div>`;
    const ladder = (pre, cols, midHtml, label, wide) => `
      <div class="dp-lad${wide ? ' dp-lad-wide' : ''}"><div class="dp-lad-in">
        <div class="dp-g dp-g-a" role="table" aria-label="${label}: asks">${head(cols())}<div class="dp-rows" data-k="${pre}-a"></div></div>
        <div class="dp-mid">${midHtml}</div>
        <div class="dp-g dp-g-b" role="table" aria-label="${label}: bids">${head(cols())}<div class="dp-rows" data-k="${pre}-b"></div></div>
      </div></div>`;
    const bookCols = () => [['side', 'Side'], ['price', 'Price'], ['btc', 'BTC'], ['usd', 'Dollars']];
    const pmCols = () => [['pmside', 'Side'], ['cents', 'Price'], ['shares', 'Shares'], ['pmusd', 'Dollars']];
    const tipBtn = (tip, label, cls = '') => `<button type="button" class="dp-tip ${cls}" data-dp-tip="${tip}" aria-expanded="false">${label}</button>`;
    const pmBook = (k, name) => `
      <div class="dp-pmb">
        <div class="dp-pmb-h"><b>${name}</b><span class="dp-age" data-k="pm-${k}-age"></span></div>
        ${ladder(`pm-${k}`, pmCols, `<span>${tipBtn('pmspread', 'Spread')} <b data-k="pm-${k}-spr">${DASH}</b></span><span class="dp-mid-r" data-k="pm-${k}-best"></span>`, `Polymarket ${name}`)}
      </div>`;

    el.innerHTML = `
<div class="dp" id="${id}">
  <section class="dp-watch" aria-label="Liquidity watch">
    <div class="dp-watch-h">${tipBtn('watch', 'Liquidity watch', 'dp-h')}<span class="dp-note" data-k="w-note">Binance spot · ±0.5% of mid · $10 bands</span></div>
    <div class="dp-walls">
      <div class="dp-wall dp-wb">${tipBtn('bidwall', 'Bid wall', 'dp-wl')}<b class="dp-wall-usd" data-k="wb-usd">${DASH}</b><span class="dp-wall-sub" data-k="wb-sub"></span><span class="dp-wall-pct" data-k="wb-pct"></span><span class="dp-wall-note" data-k="wb-note"></span></div>
      <div class="dp-wall dp-wa">${tipBtn('askwall', 'Ask wall', 'dp-wl')}<b class="dp-wall-usd" data-k="wa-usd">${DASH}</b><span class="dp-wall-sub" data-k="wa-sub"></span><span class="dp-wall-pct" data-k="wa-pct"></span><span class="dp-wall-note" data-k="wa-note"></span></div>
    </div>
  </section>
  <div class="dp-tabs" role="tablist" aria-label="Market data">
    ${TABS.map(([k, label]) => `<button type="button" role="tab" id="${id}-t-${k}" aria-controls="${id}-p-${k}" aria-selected="${k === S.tab}" tabindex="${k === S.tab ? 0 : -1}" data-dp-tab="${k}">${label}</button>`).join('')}
  </div>
  <div class="dp-panel" role="tabpanel" id="${id}-p-book" aria-labelledby="${id}-t-book" data-p="book">
    <div class="dp-ph">${tipBtn('book', 'Binance spot · top 5', 'dp-h')}<span class="dp-age" data-k="book-age"></span></div>
    ${ladder('book', bookCols, `<span>${tipBtn('mid', 'Mid')} <b data-k="book-mid">${DASH}</b></span><span>${tipBtn('spread', 'Spread')} <b data-k="book-spr">${DASH}</b></span>`, 'Binance order book', true)}
  </div>
  <div class="dp-panel" role="tabpanel" id="${id}-p-latest" aria-labelledby="${id}-t-latest" data-p="latest" hidden>
    <div class="dp-ph">${tipBtn('latest', 'Latest trades · Binance spot', 'dp-h')}<span class="dp-age" data-k="latest-age"></span></div>
    <div class="dp-list dp-l-latest" role="table" aria-label="Latest trades">${head([['time', 'Time'], ['tside', 'Side'], ['tprice', 'Price'], ['tusd', 'Dollars']])}<div class="dp-rows" data-k="latest-rows"></div></div>
  </div>
  <div class="dp-panel" role="tabpanel" id="${id}-p-largest" aria-labelledby="${id}-t-largest" data-p="largest" hidden>
    <div class="dp-ph">${tipBtn('largest', 'Largest trades · last 5 min', 'dp-h')}<span class="dp-age" data-k="largest-age"></span></div>
    <div class="dp-list dp-l-largest" role="table" aria-label="Largest trades in the last 5 minutes">${head([['ago', 'Ago'], ['tside', 'Side'], ['tprice', 'Price'], ['tusd', 'Dollars']])}<div class="dp-rows" data-k="largest-rows"></div></div>
    <div class="dp-foot" data-k="largest-cover"></div>
  </div>
  <div class="dp-panel" role="tabpanel" id="${id}-p-poly" aria-labelledby="${id}-t-poly" data-p="poly" hidden>
    <div class="dp-ph">${tipBtn('poly', 'Polymarket · current window', 'dp-h')}<span class="dp-age" data-k="pm-age"></span></div>
    <div class="dp-empty" data-k="pm-wait">Waiting for Polymarket's order book</div>
    <div class="dp-pm" data-k="pm-books" hidden>${pmBook('u', 'Up')}${pmBook('d', 'Down')}</div>
  </div>
  <div class="dp-pop" role="tooltip" id="${id}-pop" hidden></div>
</div>`;

    const rootEl = el.querySelector('.dp');
    const pop = rootEl.querySelector('.dp-pop');
    const K = {};
    rootEl.querySelectorAll('[data-k]').forEach(n => { K[n.dataset.k] = n; });
    const setText = (k, s) => { const n = K[k]; if (n && n.textContent !== s) n.textContent = s; };
    const setHTML = (k, h) => { const n = K[k]; if (n && n._h !== h) { n._h = h; n.innerHTML = h; } };

    /* ---------- rows ---------- */
    const row = (cls, w, cells) => `<div class="dp-row ${cls}" role="row" style="--w:${w >= 2.5 ? Math.min(100, w).toFixed(1) : 0}%">${cells.map(c => `<span role="cell"${c[1] ? ` class="${c[1]}"` : ''}>${c[0]}</span>`).join('')}</div>`;
    const dashRows = (n, cls, label, cols) => Array.from({ length: n }, () => row(cls, 0, [[label, 'dp-side'], ...Array.from({ length: cols - 1 }, () => [DASH])])).join('');
    const paused = () => (!S.started ? ' · paused' : document.hidden ? ' · paused (tab hidden)' : '');
    const fresh = t => isNum(t) && now() - t <= STALE;
    const ageLine = (t, err, what) => {
      if (!S.started && t) return `Paused · last read at ${clock(t)}`;
      if (S.backoff > Date.now() && S.slowMsg) return `${S.slowMsg}; retrying in ${age(S.backoff - Date.now())}${t ? ` · last good read ${age(now() - t)} ago` : ''}`;
      if (fresh(t)) return `Updated ${age(now() - t)} ago${paused()}`;
      if (t) return `${DASH} last good read ${age(now() - t)} ago${err ? ` (${err})` : ''}${paused()}`;
      return err ? `Can't reach Binance (${err})${paused()}` : (S.started ? `Loading ${what}…` : `Not started`);
    };

    function renderWalls() {
      const b = S.book, ok = b && fresh(b.t);
      setText('w-note', `Binance spot · ±0.5% of mid · $10 bands${!S.started && b ? ` · paused, read at ${clock(b.t)}` : ''}`);
      for (const [k, dir] of [['wb', -1], ['wa', 1]]) {
        const w = ok ? (dir < 0 ? b.walls.bid : b.walls.ask) : null;
        const reach = ok ? (dir < 0 ? b.reach.bid : b.reach.ask) : null;
        setText(`${k}-usd`, w ? usdK(w.usd) : DASH);
        let sub;
        setText(`${k}-pct`, w ? `${pctTxt(w.pct)} ${dir < 0 ? 'below' : 'above'} mid` : '');
        if (w) sub = `$${nf0.format(w.price)}–${nf0.format(w.price + BUCKET)}`;
        else if (ok) sub = 'No orders within 0.5%';
        else sub = b ? `Last good read ${age(now() - b.t)} ago` : (S.bookErr ? `Can't reach Binance` : 'Loading…');
        setText(`${k}-sub`, sub);
        setText(`${k}-note`, ok && reach < BAND ? `Binance's data reaches only ${(reach * 100).toFixed(2)}% ${dir < 0 ? 'below' : 'above'}` : '');
      }
    }

    function renderBook() {
      const b = S.book, ok = b && fresh(b.t);
      setText('book-age', ageLine(b && b.t, S.bookErr, 'order book'));
      if (!ok) {
        setHTML('book-a', dashRows(5, 'dp-a', 'Ask', 4)); setHTML('book-b', dashRows(5, 'dp-b', 'Bid', 4));
        setText('book-mid', DASH); setText('book-spr', DASH);
        return;
      }
      const max = Math.max(...b.asks.map(x => x.usd), ...b.bids.map(x => x.usd), 1);
      const lv = (x, cls, label) => row(cls, x.usd / max * 100, [[label, 'dp-side'], [usd2(x.p), 'dp-px'], [btcAmt(x.q)], [usdK(x.usd), 'dp-usd']]);
      setHTML('book-a', b.asks.map(x => lv(x, 'dp-a', 'Ask')).join(''));
      setHTML('book-b', b.bids.map(x => lv(x, 'dp-b', 'Bid')).join(''));
      setText('book-mid', '$' + nf3.format(b.mid)); setText('book-spr', usd2(b.spread));
    }

    function tapeRef() { // the newest trade's time, moved forward by the time since that read: free of local clock error
      const last = S.tape[S.tape.length - 1];
      return last ? last.t + Math.max(0, now() - S.tapeT) : null;
    }

    function renderLatest() {
      const ok = fresh(S.tapeT) && S.tape.length;
      setText('latest-age', ageLine(S.tapeT, S.tapeErr, 'trades'));
      if (!ok) { setHTML('latest-rows', `<div class="dp-empty">${DASH}</div>`); return; }
      const list = S.tape.slice(-10).reverse();
      const max = Math.max(...list.map(x => x.usd), 1);
      setHTML('latest-rows', list.map(x => row(x.buy ? 'dp-b' : 'dp-a', x.usd / max * 100, [[clock(x.t), 'dp-time'], [x.buy ? 'Buy' : 'Sell', `dp-chip ${x.buy ? 'dp-buy' : 'dp-sell'}`], [usd2(x.p), 'dp-px'], [usdK(x.usd), 'dp-usd']])).join(''));
    }

    function renderLargest() {
      const ok = fresh(S.tapeT) && S.tape.length;
      setText('largest-age', ageLine(S.tapeT, S.tapeErr, 'trades'));
      if (!ok) { setHTML('largest-rows', `<div class="dp-empty">${DASH}</div>`); setText('largest-cover', ''); return; }
      const ref = tapeRef(), last = S.tape[S.tape.length - 1].t, from = last - BIG_MS;
      const top = [];
      for (const x of S.tape) {
        if (x.t < from) continue;
        if (top.length < 8) { top.push(x); top.sort((a, b) => b.usd - a.usd); } else if (x.usd > top[7].usd) { top[7] = x; top.sort((a, b) => b.usd - a.usd); }
      }
      const max = top.length ? top[0].usd : 1;
      setHTML('largest-rows', top.length ? top.map(x => row(x.buy ? 'dp-b' : 'dp-a', x.usd / max * 100, [[agoShort(ref - x.t), 'dp-time'], [x.buy ? 'Buy' : 'Sell', `dp-chip ${x.buy ? 'dp-buy' : 'dp-sell'}`], [usd2(x.p), 'dp-px'], [usdK(x.usd), 'dp-usd']])).join('') : `<div class="dp-empty">No trades in the last 5 minutes</div>`);
      const n = S.tape.reduce((c, x) => c + (x.t >= from ? 1 : 0), 0);
      const covered = S.cover != null && S.cover <= from + 1000;
      let note = covered ? `From ${nf0.format(n)} trades in the last 5 minutes` : `Covers only the last ${agoShort(last - Math.max(S.cover ?? last, from))} so far (${nf0.format(n)} trades)`;
      if (!covered && S.fill && S.fill.busy) note += ' · loading older trades…';
      else if (!covered && S.fill && S.fill.err) note += ` · couldn't load older trades (${S.fill.err})`;
      setText('largest-cover', note);
    }

    function pmSide(k, b, t) {
      const ok = b && isNum(b.t) && t - b.t <= STALE;
      setText(`pm-${k}-age`, !b ? DASH : ok ? '' : `${DASH} book ${age(t - b.t)} old`);
      if (!ok) {
        setHTML(`pm-${k}-a`, dashRows(5, 'dp-a', 'Ask', 4)); setHTML(`pm-${k}-b`, dashRows(5, 'dp-b', 'Bid', 4));
        setText(`pm-${k}-spr`, DASH); setText(`pm-${k}-best`, '');
        return;
      }
      const lv = (a, n) => (Array.isArray(a) ? a : []).slice(0, n).filter(x => isNum(x[0]) && isNum(x[1])).map(([p, s]) => ({ p, s, usd: p * s }));
      const asks = lv(b.asks, 5), bids = lv(b.bids, 5);
      const max = Math.max(...asks.map(x => x.usd), ...bids.map(x => x.usd), 1);
      const r = (x, cls, label) => row(cls, x.usd / max * 100, [[label, 'dp-side'], [cents(x.p), 'dp-px'], [shares(x.s)], [usdK(x.usd), 'dp-usd']]);
      const none = label => `<div class="dp-none">No ${label} orders</div>`;
      setHTML(`pm-${k}-a`, asks.length ? asks.map(x => r(x, 'dp-a', 'Ask')).join('') : none('sell'));
      setHTML(`pm-${k}-b`, bids.length ? bids.map(x => r(x, 'dp-b', 'Bid')).join('') : none('buy'));
      const bid = bids.length ? bids[0].p : null, ask = asks.length ? asks[0].p : null;
      setText(`pm-${k}-spr`, bid != null && ask != null ? centsGap(ask - bid) : DASH);
      setText(`pm-${k}-best`, `Bid ${cents(bid)} · Ask ${cents(ask)}`);
    }

    function renderPoly() {
      const t = now();
      const get = dir => { try { return polyBook(dir) || null; } catch (e) { return null; } };
      const up = get(1), dn = get(-1);
      if (up || dn) S.polyT = Math.max((up && up.t) || 0, (dn && dn.t) || 0) || S.polyT;
      const any = up || dn;
      K['pm-wait'].hidden = !!any; K['pm-books'].hidden = !any;
      if (!any) {
        setText('pm-wait', `Waiting for Polymarket's order book${S.polyT ? ` · last good read ${age(t - S.polyT)} ago` : ''}`);
        setText('pm-age', '');
        return;
      }
      const slug = (up || dn).slug || '';
      const ws = +String(slug).split('-').pop() * 1000;
      setText('pm-age', `${S.started ? `Book read ${age(t - S.polyT)} ago` : `Paused · book read at ${clock(S.polyT)}`}${isNum(ws) && ws > 0 ? ` · ${hm(ws)}–${hm(ws + 300000)} window` : ''}`);
      pmSide('u', up, t); pmSide('d', dn, t);
    }

    function render() {
      renderWalls();
      if (S.tab === 'book') renderBook();
      else if (S.tab === 'latest') renderLatest();
      else if (S.tab === 'largest') renderLargest();
      else renderPoly();
    }

    /* ---------- polling ---------- */
    async function pollDepth() {
      try {
        const j = await bget(`/api/v3/depth?symbol=${SYM}&limit=1000`, 5000);
        S.book = analyse(j, now()); S.bookErr = null;
      } catch (e) { S.bookErr = errText(e); if (e.slow) { S.backoff = Date.now() + e.slow; S.slowMsg = e.message; } }
    }

    function resetTape() { S.gen++; S.tape = []; S.lastId = null; S.cover = null; S.fill = null; }

    function addTrades(arr) {
      for (const x of arr || []) {
        if (!x || !isNum(x.a) || (S.lastId != null && x.a <= S.lastId)) continue;
        S.tape.push(conv(x)); S.lastId = x.a;
      }
    }

    function prune() {
      const last = S.tape[S.tape.length - 1];
      if (!last) return;
      const cut = last.t - BIG_MS - 5000;
      let i = 0; while (i < S.tape.length && S.tape[i].t < cut) i++;
      if (i) S.tape.splice(0, i);
      if (S.cover != null && S.cover < cut) S.cover = cut;
    }

    async function pollTape() {
      try {
        // Back after a long pause: older trades are useless and too many to page through, so start over.
        if (S.lastId != null && S.tapeT && now() - S.tapeT > BIG_MS - 60000) resetTape();
        if (S.lastId == null) {
          const got = await bget(`/api/v3/aggTrades?symbol=${SYM}&limit=50`);
          if (!Array.isArray(got) || !got.length) throw new Error('no trades');
          addTrades(got);
          S.cover = S.tape.length ? S.tape[0].t : null;
          S.tapeT = now(); S.tapeErr = null;
          backfill();
        } else {
          // Gap-free: continue from the last trade id seen.
          for (let i = 0; ; i++) {
            const got = await bget(`/api/v3/aggTrades?symbol=${SYM}&fromId=${S.lastId + 1}&limit=1000`);
            if (!Array.isArray(got)) throw new Error('bad reply');
            addTrades(got);
            if (got.length < 1000) break;
            if (i >= CATCHUP_PAGES - 1) { resetTape(); return pollTape(); }
          }
          S.tapeT = now(); S.tapeErr = null;
        }
        prune();
      } catch (e) { S.tapeErr = errText(e); if (e.slow) { S.backoff = Date.now() + e.slow; S.slowMsg = e.message; } }
    }

    // Load the trades of the last 5 minutes that came before the first live read: newest pages first, so a capped
    // or failed back-fill still leaves one unbroken stretch up to now.
    async function backfill() {
      const gen = S.gen;
      if (!S.tape.length) return;
      const endId = S.tape[0].id, t0 = S.tape[S.tape.length - 1].t - BIG_MS;
      S.fill = { busy: true, err: null };
      try {
        const first = await bget(`/api/v3/aggTrades?symbol=${SYM}&startTime=${t0}&endTime=${t0 + 59999}&limit=1`, 6000);
        if (gen !== S.gen) return;
        const a0 = Array.isArray(first) && first.length ? first[0].a : null;
        if (a0 == null) throw new Error('no trade id at the 5-minute mark');
        const starts = [];
        for (let k = endId - 1000; endId > a0; k -= 1000) { const s = Math.max(k, a0); starts.push(s); if (s === a0 || starts.length >= FILL_PAGES) break; }
        const pages = new Array(starts.length);
        let next = 0, failed = null;
        await Promise.all(Array.from({ length: Math.min(4, starts.length) }, async () => {
          while (next < starts.length && !failed && gen === S.gen) {
            const i = next++;
            try { pages[i] = await bget(`/api/v3/aggTrades?symbol=${SYM}&fromId=${starts[i]}&limit=1000`, 6000); } catch (e) { failed = e; }
          }
        }));
        if (gen !== S.gen) return;
        // Keep only the unbroken run of pages from the newest backwards.
        const seen = new Map();
        let oldest = null, complete = starts.length === 0;
        for (let i = 0; i < starts.length; i++) {
          const pg = pages[i];
          if (!Array.isArray(pg)) break;
          for (const x of pg) if (x && isNum(x.a) && x.a < endId && x.T >= t0) seen.set(x.a, x);
          oldest = starts[i];
          if (starts[i] === a0) complete = true;
        }
        const firstLive = S.tape.length ? S.tape[0].id : endId;
        const old = [...seen.values()].filter(x => x.a < firstLive && (oldest == null || x.a >= oldest)).sort((a, b) => a.a - b.a).map(conv);
        S.tape = old.concat(S.tape);
        S.cover = complete ? t0 : (old.length ? old[0].t : S.cover);
        S.fill = { busy: false, err: failed ? errText(failed) : (!complete ? 'too many trades to load' : null) };
        prune();
      } catch (e) {
        if (gen === S.gen) S.fill = { busy: false, err: errText(e) };
      }
      if (S.tab === 'largest') renderLargest();
    }

    function schedule(ms) {
      clearTimeout(S.timer); S.timer = null;
      if (S.started && !document.hidden) S.timer = setTimeout(tick, ms);
    }

    async function tick() {
      clearTimeout(S.timer); S.timer = null;
      if (!S.started || document.hidden || S.busy) return;
      if (Date.now() < S.backoff) { render(); schedule(Math.min(5000, S.backoff - Date.now())); return; }
      S.busy = true;
      const t0 = Date.now();
      try { await Promise.allSettled([pollDepth(), pollTape()]); } finally { S.busy = false; }
      try { render(); } catch (e) { console.error(e); }
      schedule(Math.max(250, TICK - (Date.now() - t0)));
    }

    function startUi() { if (!S.ui) S.ui = setInterval(() => { try { render(); } catch (e) { console.error(e); } }, 1000); }
    function stopUi() { clearInterval(S.ui); S.ui = null; }

    /* ---------- tabs and popovers ---------- */
    function setTab(k, focus) {
      if (!TABS.some(t => t[0] === k)) return;
      S.tab = k;
      rootEl.querySelectorAll('[data-dp-tab]').forEach(b => { const on = b.dataset.dpTab === k; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
      rootEl.querySelectorAll('.dp-panel').forEach(p => { p.hidden = p.dataset.p !== k; });
      closeTip();
      render();
    }

    function closeTip() {
      if (S.tipBtn) S.tipBtn.setAttribute('aria-expanded', 'false');
      S.tipBtn = null; pop.hidden = true;
    }

    function openTip(btn) {
      const tip = TIPS[btn.dataset.dpTip];
      if (!tip) return;
      if (S.tipBtn === btn) { closeTip(); return; }
      closeTip();
      pop.innerHTML = `<b>${esc(tip[0])}</b>${esc(tip[1])}`;
      pop.hidden = false;
      const r = rootEl.getBoundingClientRect(), a = btn.getBoundingClientRect();
      const w = pop.offsetWidth, h = pop.offsetHeight;
      const left = Math.max(0, Math.min(a.left - r.left, r.width - w));
      const below = a.bottom + 6 + h <= window.innerHeight || a.top - 6 - h < 0;
      pop.style.left = `${left}px`;
      pop.style.top = `${below ? a.bottom - r.top + 6 : a.top - r.top - 6 - h}px`;
      btn.setAttribute('aria-expanded', 'true'); btn.setAttribute('aria-describedby', pop.id);
      S.tipBtn = btn;
    }

    rootEl.addEventListener('click', e => {
      const tab = e.target.closest('[data-dp-tab]');
      if (tab && rootEl.contains(tab)) { setTab(tab.dataset.dpTab); return; }
      const t = e.target.closest('[data-dp-tip]');
      if (t && rootEl.contains(t)) openTip(t);
    });
    rootEl.querySelector('.dp-tabs').addEventListener('keydown', e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const i = TABS.findIndex(t => t[0] === S.tab), n = TABS.length;
      setTab(TABS[(i + (e.key === 'ArrowRight' ? 1 : n - 1)) % n][0], true);
      e.preventDefault();
    });
    // Tap anywhere else (or Esc) closes the explanation.
    document.addEventListener('click', e => {
      if (pop.hidden) return;
      if (pop.contains(e.target) || (S.tipBtn && S.tipBtn.contains(e.target))) return;
      closeTip();
    }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !pop.hidden) { const b = S.tipBtn; closeTip(); if (b) b.focus(); } });
    window.addEventListener('resize', () => { if (!pop.hidden) closeTip(); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { clearTimeout(S.timer); S.timer = null; stopUi(); render(); }
      else if (S.started) { startUi(); if (!S.busy) tick(); }
    });

    render();

    return {
      start() {
        if (S.started) return;
        S.started = true;
        if (!document.hidden) { startUi(); tick(); }
        render();
      },
      stop() {
        S.started = false;
        clearTimeout(S.timer); S.timer = null; stopUi();
        render();
      },
      get state() {
        const b = S.book, ok = b && fresh(b.t);
        const pick = w => w ? { price: w.price, usd: w.usd, pct: w.pct } : null;
        return {
          walls: ok && (b.walls.bid || b.walls.ask) ? { bid: pick(b.walls.bid), ask: pick(b.walls.ask) } : null,
          spot: ok ? { bid: b.bid, ask: b.ask, spread: Math.round(b.spread * 100) / 100 } : null,
          t: b ? b.t : null,
        };
      },
    };
  }

  root.DEPTH = { create };
})(typeof window !== 'undefined' ? window : globalThis);
