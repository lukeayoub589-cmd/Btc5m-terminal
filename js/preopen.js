/* Pre-open paper test. The first time a B-or-better call for the next window appears (last 40 s before its open), log the
 * real Polymarket ask for that side, and again 600 ms later. Settled only by Polymarket's official result. Measures
 * whether the pre-open edge exists at prices that could really be paid. Kept apart from the signal history.
 */
(function (root) {
  'use strict';
  const KEY = 'btc5m.preopen.v1', DELAY = 600, MAX = 5000, CALLS = 200;
  const id = r => `${r.w}|${r.mode}`;
  // Add or update rows without dropping any another tab wrote; the first record of a call wins over a second one.
  function merge(stored, mine) {
    const m = new Map(stored.map(r => [id(r), r]));
    for (const r of mine) { const o = m.get(id(r)); if (!o || o.sigAt >= r.sigAt) m.set(id(r), o && o.win != null && r.win == null ? { ...r, win: o.win } : r); }
    return [...m.values()].sort((a, b) => a.w - b.w).slice(-MAX);
  }
  // A fill counts only if the quote came before the open, the book could fill the stake, and it was at or under max price.
  const fills = (r, q) => !!q && q.at < r.w && !q.thin && r.pWin - q.cost >= r.minEdge / 100 - 1e-9;
  const pnl = (win, dir, cost) => (win === dir ? 1 / cost : 0) - 1; // per $1 staked, after the fee
  function stats(rows, mode) {
    const all = rows.filter(r => r.mode === mode), done = all.filter(r => r.win != null);
    const side = k => { const L = done.filter(r => fills(r, r[k])); return { n: L.length, wins: L.filter(r => r.win === r.dir).length, pnl: L.reduce((s, r) => s + pnl(r.win, r.dir, r[k].cost), 0) }; };
    return { logged: all.length, settled: done.length, first: side('q1'), late: side('q2') };
  }
  function csv(rows) {
    const q = x => x ? [new Date(x.at).toISOString(), x.price, x.cost.toFixed(5), x.thin ? 1 : 0] : ['', '', '', ''];
    return [['window', 'mode', 'call', 'grade', 'p_win', 'min_edge_c', 'stake', 'signal_at', 'secs_before_open', 'ask1_at', 'ask1', 'cost1', 'thin1', 'ask2_at', 'ask2', 'cost2', 'thin2', 'fill1', 'fill2', 'result', 'pnl1_per_usd', 'pnl2_per_usd']]
      .concat(rows.map(r => [new Date(r.w).toISOString(), r.mode, r.dir > 0 ? 'UP' : 'DOWN', r.grade, r.pWin.toFixed(4), r.minEdge, r.stake, new Date(r.sigAt).toISOString(), ((r.w - r.sigAt) / 1000).toFixed(1), ...q(r.q1), ...q(r.q2),
        fills(r, r.q1) ? 1 : 0, fills(r, r.q2) ? 1 : 0, r.win == null ? 'pending' : r.win > 0 ? 'UP' : 'DOWN',
        ...['q1', 'q2'].map(k => r.win != null && fills(r, r[k]) ? pnl(r.win, r.dir, r[k].cost).toFixed(4) : '')])).map(a => a.join(',')).join('\n');
  }
  function create({ peek, result, now, onChange = () => {}, storage = root.localStorage, wait = ms => new Promise(r => setTimeout(r, ms)) }) {
    const load = () => { try { const a = JSON.parse(storage.getItem(KEY)); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
    let rows = load(), settling = false;
    const save = () => { rows = merge(load(), rows); try { storage.setItem(KEY, JSON.stringify(rows)); } catch (e) { /* storage unavailable */ } onChange(); };
    const read = async (w, dir) => { try { const b = await peek(w), q = b && (dir > 0 ? b.up : b.dn); return q ? { at: now(), price: q.price, cost: q.cost, thin: !!q.thin } : null; } catch (e) { return null; } };
    async function signal(w, ev, mode, minEdge, stake) {
      if (now() >= w || rows.some(r => r.w === w && r.mode === mode)) return;
      const r = { w, mode, dir: ev.dir, grade: ev.grade, pWin: ev.pWinOpen, minEdge, stake, sigAt: now(), q1: null, q2: null, win: null };
      rows.push(r);
      const q1 = await read(w, r.dir); await wait(DELAY); const q2 = await read(w, r.dir);
      const cur = rows.find(x => id(x) === id(r)) || r; cur.q1 = q1; cur.q2 = q2; save();
    }
    async function settle() {
      if (settling) return; settling = true;
      try {
        const due = [...new Set(rows.filter(r => r.win == null && now() > r.w + 315000).map(r => r.w))].slice(-10);
        for (const w of due) { const m = await result(w); if (m && m.winner != null) { rows.forEach(r => { if (r.w === w) r.win = m.winner; }); save(); } }
      } finally { settling = false; }
    }
    return { signal, settle, rows: () => rows, stats: mode => stats(rows, mode), csv: () => csv(rows) };
  }
  root.PREOPEN = { create, stats, merge, fills, csv, CALLS, KEY };
})(typeof window !== 'undefined' ? window : globalThis);
