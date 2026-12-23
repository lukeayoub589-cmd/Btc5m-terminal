/* Results of the paper record. Two kinds of record, never mixed:
 *   node report.js live DATA_FOLDER      calls the recorder made live, at real order-book asks read after each call
 *   node report.js rebuilt FILE.jsonl    calls rebuilt from history, at real trades (rebuild.js)
 * Add --csv FILE to also write one row per call. P&L is per $1 staked, after the taker fee; range = 90% bootstrap,
 * resampling whole hours, because calls close together win and lose together.
 */
'use strict';
const fs = require('fs'), path = require('path');
const [, , kind, src] = process.argv, ci = process.argv.indexOf('--csv'), W = 300000, GOAL = 200;
const feeOf = p => 0.05 * p * (1 - p), iso = t => new Date(t).toISOString();
const lines = f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);

// -> rows { rule, version, w, dir, at (seconds from the open), p, max, win, prices: { label: { px, cost, late } } }
let rows = [], labels, notes = [];
if (kind === 'live') {
  labels = ['at call', '+600 ms', '+12 s'];
  const m = new Map();
  for (const r of lines(path.join(src, 'calls.jsonl'))) {
    if (r.type === 'call') m.set(r.id, { ...r, at: (r.t - r.w) / 1000, prices: {}, win: null });
    const c = m.get(r.id); if (!c) continue;
    // A price counts only if the book was asked for after the call and could fill the whole $10.
    if (r.type === 'quote' && r.price != null && !r.thin && r.q >= c.t) c.prices[labels[[0, 600, 12000].indexOf(r.delay)]] = { px: r.price, cost: r.cost, late: r.t - c.t };
    if (r.type === 'result') c.win = r.winner === c.dir;
  }
  rows = [...m.values()];
} else if (kind === 'rebuilt') {
  labels = ['fast', 'fast, worst price', 'hand', 'hand, worst price'];
  const all = lines(src), seen = new Set(), R = all.filter(r => !seen.has(r.w) && seen.add(r.w)).sort((a, b) => a.w - b.w);
  const ws = R.map(r => r.w), missing = ws.length ? (ws[ws.length - 1] - ws[0]) / W + 1 - ws.length : 0;
  notes.push(`${R.length} windows, ${iso(ws[0])} to ${iso(ws[ws.length - 1] + W)}; ${missing} missing, ${R.filter(r => r.err || r.warn).length} with a data problem`);
  for (const r of R) for (const c of r.calls || []) {
    const pr = {}; for (const k of ['fast', 'hand']) if (c[k]) { pr[k] = { px: c[k].px, cost: c[k].px + feeOf(c[k].px) }; pr[`${k}, worst price`] = { px: c[k].worst, cost: c[k].worst + feeOf(c[k].worst) }; }
    rows.push({ ...c, w: r.w, at: c.sig, prices: pr, win: r.up === c.dir });
  }
} else { console.log('usage: report.js live FOLDER | rebuilt FILE'); process.exit(1); }

const rng = (s => () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; })(7);
function range(xs) {
  const by = new Map(); for (const x of xs) { const h = Math.floor(x.w / 3600e3); by.has(h) ? by.get(h).push(x.r) : by.set(h, [x.r]); }
  const g = [...by.values()], out = [];
  for (let i = 0; i < 4000; i++) { let s = 0, n = 0; for (let j = 0; j < g.length; j++) { const a = g[Math.floor(rng() * g.length)]; for (const r of a) s += r; n += a.length; } out.push(s / n); }
  out.sort((a, b) => a - b); return [out[200], out[3799]];
}
const pc = x => `${x >= 0 ? '+' : '-'}${Math.abs(100 * x).toFixed(1)}%`;
const line = (name, xs, lab) => {
  const s = xs.filter(r => r.win != null && r.prices[lab]).map(r => ({ w: r.w, win: r.win, cost: r.prices[lab].cost, r: r.win ? 1 / r.prices[lab].cost - 1 : -1 }));
  if (!s.length) return `  ${name.padEnd(34)} no priced and settled calls`;
  const avg = k => s.reduce((a, x) => a + x[k], 0) / s.length, [lo, hi] = s.length >= 20 ? range(s) : [null];
  return `  ${name.padEnd(34)} ${String(s.length).padStart(4)} calls  won ${(100 * s.filter(x => x.win).length / s.length).toFixed(1)}%  avg cost ${(100 * avg('cost')).toFixed(1)}c  P&L per $1 ${pc(avg('r'))}${lo == null ? '  (too few for a range)' : `  (${pc(lo)} to ${pc(hi)})`}`;
};
for (const n of notes) console.log(n);
for (const rule of [...new Set(rows.map(r => `${r.rule} ${r.version}`))]) {
  const xs = rows.filter(r => `${r.rule} ${r.version}` === rule), done = xs.filter(r => r.win != null);
  console.log(`\n${rule}: ${xs.length} calls, ${done.length} settled, ${xs.length - done.length} waiting; goal ${GOAL}${done.length < GOAL ? ' (not reached: unproven)' : ''}`);
  for (const l of labels) console.log(line(l, xs, l));
  const last = labels[labels.length > 3 ? 2 : 1];
  console.log(line(`${last}, only at or under max`, xs.filter(r => r.prices[last] && r.max != null && r.prices[last].px <= r.max + 1e-9), last));
}
if (ci > 0) {
  const head = ['rule', 'version', 'window_utc', 'side', 'signal_s_from_open', 'model_chance', 'max_price', ...labels.flatMap(l => [`price ${l}`, `cost ${l}`]), 'result'].map(x => `"${x}"`).join(',');
  fs.writeFileSync(process.argv[ci + 1], [head, ...rows.sort((a, b) => a.w - b.w).map(r => [r.rule, r.version, iso(r.w), r.dir > 0 ? 'UP' : 'DOWN', (+r.at).toFixed(1), r.p ?? '', r.max ?? '', ...labels.flatMap(l => (r.prices[l] ? [r.prices[l].px.toFixed(4), r.prices[l].cost.toFixed(4)] : ['', ''])), r.win == null ? 'pending' : r.win ? 'won' : 'lost'].join(','))].join('\n') + '\n');
}
