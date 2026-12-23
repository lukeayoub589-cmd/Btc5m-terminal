/* My position (Dec 23 2026): follow a fill you entered yourself against Polymarket's live bids. Display only.
 * You type the side, average price and shares; nothing is read from or sent to any account (no wallet, no keys).
 * Saved in this browser under 'btc5m.position.v1': { pos, done }. Settled positions move to `done` (last 50).
 *   POSITION.value(pos, book, feeRate) -> what selling now would bring at the bids for your shares, after the taker fee,
 *   and the P&L if the window settles your way or not. book = poly.js sideBook(dir): { bids: [[price, size]...] }.
 */
(function (root) {
  'use strict';
  const KEY = 'btc5m.position.v1';
  const st = (() => { try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && typeof s === 'object') return { pos: s.pos || null, done: Array.isArray(s.done) ? s.done : [] }; } catch (e) {} return { pos: null, done: [] }; })();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ pos: st.pos, done: st.done.slice(-50) })); } catch (e) {} };
  const fee = (p, r) => r * p * (1 - p);

  function set(p) { st.pos = { ...p, t: Date.now() }; save(); return st.pos; }
  function clear() { st.pos = null; save(); }

  // Walk the bids for your share count. Returns null when the book is empty.
  function sellAt(book, shares) {
    const bids = book && Array.isArray(book.bids) ? book.bids : [];
    let left = shares, got = 0, filled = 0;
    for (const [p, s] of bids) { if (left <= 0) break; const q = Math.min(left, +s); got += q * +p; filled += q; left -= q; }
    if (!filled) return null;
    return { avg: got / filled, filled, short: Math.max(0, shares - filled) };
  }
  function value(pos, book, r) {
    if (!pos) return null;
    const cost = pos.shares * pos.px, buyFee = pos.shares * fee(pos.px, r);
    const out = { cost, buyFee, paid: cost + buyFee, ifWin: pos.shares - cost - buyFee, ifLose: -(cost + buyFee) };
    const s = sellAt(book, pos.shares);
    if (s) {
      out.bid = s.avg; out.short = s.short;
      out.sellGross = s.filled * s.avg; out.sellFee = s.filled * fee(s.avg, r);
      out.sellNet = out.sellGross - out.sellFee;
      out.pnlNow = out.sellNet - out.paid * (s.filled / pos.shares);
    }
    return out;
  }
  // After the window ends, look up the official result (resultFn(w) -> {winner: 1|-1}) and file the position.
  async function settle(resultFn, now, r) {
    const p = st.pos;
    if (!p || now < p.end + 15000) return false;
    const m = await resultFn(p.w).catch(() => null);
    if (!m || !m.winner) return false;
    const v = value(p, null, r);
    st.done.push({ ...p, winner: m.winner, result: m.winner === p.dir ? 'win' : 'loss', pnl: m.winner === p.dir ? v.ifWin : v.ifLose, feeRate: r, settledAt: now });
    st.pos = null; save();
    return true;
  }
  root.POSITION = { state: st, set, clear, value, settle, save };
})(window);
