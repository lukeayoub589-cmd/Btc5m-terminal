// node research/test_preopen.js : checks the pre-open paper log.
const assert = require('assert'); require('../js/preopen.js'); const P = globalThis.PREOPEN;
(async () => {
  let t = 1e12, mem = {}, n = 0; const w = 1e12 + 30000;
  const storage = { getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; } };
  const o = { storage, now: () => t, wait: async ms => { t += ms; }, peek: async () => { const p = [0.5, 0.7][n++]; return { up: { price: p, cost: p + 0.01, thin: false }, dn: null }; }, result: async () => ({ winner: 1 }) };
  const a = P.create(o), ev = { dir: 1, grade: 'A', pWinOpen: 0.6 };
  await a.signal(w, ev, 'standard', 1, 10); await a.signal(w, ev, 'standard', 1, 10);
  assert.equal(n, 2); assert.equal(a.rows().length, 1); assert.equal(a.rows()[0].q2.at - a.rows()[0].q1.at, 600);
  await a.settle(); assert.equal(a.rows()[0].win, null);
  t = w + 316000; await a.settle();
  const s = a.stats('standard'); assert.equal(s.first.n, 1); assert.ok(Math.abs(s.first.pnl - (1 / 0.51 - 1)) < 1e-9);
  assert.equal(s.late.n, 0, '70c is over max price, so no fill');
  await a.signal(w, ev, 'scalp', 1, 10); assert.equal(a.rows().length, 1, 'no logging after the open');
  assert.equal(P.create(o).rows().length, 1, 'survives refresh');
  assert.equal(P.fills({ w, pWin: .6, minEdge: 1 }, { at: w + 1, cost: .5 }), false);
  assert.equal(P.fills({ w, pWin: .6, minEdge: 1 }, { at: w - 1, cost: .5, thin: true }), false);
  const mk = (w, x) => ({ w, mode: 'standard', sigAt: 1, win: null, ...x });
  assert.equal(P.merge([mk(1), mk(2, { win: 1 })], [mk(2), mk(3)]).length, 3); assert.equal(P.merge([mk(2, { win: 1 })], [mk(2)])[0].win, 1);
  assert.equal(a.csv().split('\n')[0].split(',').length, a.csv().split('\n')[1].split(',').length);
  console.log('ok');
})();
