// Parity: js/inwin.js features + model vs the Python pipeline on real hold-out windows.
const fs = require('fs'), vm = require('vm');
const ctx = { console, Math, JSON, Map, Set, Date, localStorage: { getItem: () => null, setItem: () => {} }, AbortController, setTimeout, clearTimeout, fetch: null };
ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync('/mnt/project-files/btc5m-terminal/js/inwin.js', 'utf8'), ctx);
const I = ctx.INWIN;
const lines = fs.readFileSync('data/hold_sep.jsonl', 'utf8').trim().split('\n').slice(0, 40).map(JSON.parse);
const rows = JSON.parse(fs.readFileSync('parity_rows.json'));
let n = 0, maxd = 0;
for (const rec of lines) {
  const W = rec.w * 1000;
  const k = rec.bn.map(x => ({ r: x[0], c: x[1], v: x[2], bv: x[3] }));
  for (const row of rows.filter(r => r.w === rec.w)) {
    // feed the Python 10 s price and the 30-40 s-ago price as single mid samples
    const Wf = W + row.s * 7919; // a separate key per check, so mid samples don't mix
    if (row.mu_old != null) I.addMid(Wf, { bid: row.mu_old, ask: row.mu_old }, null, Wf + (row.s - 35) * 1000);
    I.addMid(Wf, { bid: row.mu, ask: row.mu }, null, Wf + (row.s - 5) * 1000);
    const ev = I.features(k, Wf, row.s, Wf + row.s * 1000);
    if (ev.err) { console.log('err', rec.w, row.s, ev.err); continue; }
    const d = Math.abs(ev.pUp - row.p); maxd = Math.max(maxd, d); n++;
  }
}
console.log('compared', n, 'checks; max |pUp js - py| =', maxd.toExponential(2));
