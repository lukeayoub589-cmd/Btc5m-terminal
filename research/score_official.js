// Re-score oos_dump.js rows against official Polymarket (Chainlink) outcomes and measure Binance disagreement.
// usage: node score_official.js ROWS.json OUTCOMES.json CANDLES.json
const fs = require('fs');
const rows = JSON.parse(fs.readFileSync(process.argv[2])), oc = JSON.parse(fs.readFileSync(process.argv[3]));
const c1 = JSON.parse(fs.readFileSync(process.argv[4])); const byT = new Map(c1.map((x, i) => [x.t, i]));
let n = 0, dis = 0, basis = [];
for (const [k, v] of Object.entries(oc)) {
  const i = byT.get(+k * 1000); if (i == null || !v.win || i + 4 >= c1.length) continue;
  const bn = c1[i + 4].c >= c1[i].o ? 1 : -1; n++; if (bn !== v.win) dis++;
  if (v.ptb) basis.push(c1[i].o - v.ptb);
}
basis.sort((a, b) => a - b);
console.log(`Binance vs official: ${n} windows, disagree ${dis} (${(100 * dis / n).toFixed(1)}%); Binance−Chainlink basis at open median ${basis[basis.length >> 1].toFixed(1)}, p10 ${basis[basis.length * .1 | 0].toFixed(1)}, p90 ${basis[basis.length * .9 | 0].toFixed(1)}`);
const hr = R => R.length ? `${(100 * R.filter(r => r.dir === r.off).length / R.length).toFixed(1)}% n=${R.length} ±${(196 * Math.sqrt(.25 / R.length)).toFixed(1)}` : '-';
const act = rows.filter(r => r.act && oc[r.t / 1000] && oc[r.t / 1000].win).map(r => ({ ...r, off: oc[r.t / 1000].win }));
console.log('actionable vs official:', hr(act), '| vs Binance:', hr(act.map(r => ({ ...r, off: r.up }))));
for (const g of ['A+', 'A', 'B']) console.log('  ', g, hr(act.filter(r => r.grade === g)));
const w = act.filter(r => r.dir === r.off).length; for (const c of [0.5, 0.52]) { const cost = c + 0.05 * c * (1 - c); const pnl = w * (1 - cost) - (act.length - w) * cost; console.log(`  P&L/share at ${c * 100}¢ + fee: ${pnl.toFixed(1)} (${(100 * pnl / (cost * act.length)).toFixed(1)}% ROI)`); }
