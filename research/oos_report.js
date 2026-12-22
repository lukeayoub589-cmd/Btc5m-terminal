// Summarise oos_dump.js output: hit rate by grade and month, actionable calls, a crude
// one-call-per-window cap, and calibration of the score -> P(win) mapping.
// usage: node oos_report.js ROWS.json
const fs = require('fs');
const rows = JSON.parse(fs.readFileSync(process.argv[2]));
const hr = R => R.length ? `${(100 * R.filter(r => r.dir === r.up).length / R.length).toFixed(1)}% n=${R.length} ±${(196 * Math.sqrt(0.25 / R.length)).toFixed(1)}` : '-';
const act = rows.filter(r => r.act);
console.log('base rate Up', (100 * rows.filter(r => r.up > 0).length / rows.length).toFixed(1) + '%', 'windows', rows.length);
console.log('ACTIONABLE (A+/A/B, all gates pass):', hr(act));
for (const g of ['A+', 'A', 'B']) console.log('  grade', g, hr(act.filter(r => r.grade === g)));
console.log('  grade A+/A only', hr(act.filter(r => r.grade !== 'B')));
const byM = {}; for (const r of act) { const k = new Date(r.t).toISOString().slice(0, 7); (byM[k] = byM[k] || []).push(r); }
for (const k of Object.keys(byM).sort()) console.log('  month', k, hr(byM[k]));
console.log('  UP calls', hr(act.filter(r => r.dir > 0)), ' DOWN calls', hr(act.filter(r => r.dir < 0)));
console.log('all directional, any grade, no gates', hr(rows.filter(r => r.dir)));
for (const g of ['A+', 'A', 'B', 'C', 'D', 'F']) console.log('  raw grade', g, hr(rows.filter(r => r.dir && r.grade === g)));
// score buckets among actionable
for (const [lo, hi] of [[0, 30], [30, 40], [40, 50], [50, 60], [60, 101]]) console.log('  |score|', lo, '-', hi, hr(act.filter(r => Math.abs(r.score) >= lo && Math.abs(r.score) < hi)));
// fit win prob = 0.5 + k*|score|/100 by least squares on actionable rows
let num = 0, den = 0; for (const r of act) { const x = Math.abs(r.score) / 100; const y = (r.dir === r.up ? 1 : 0) - 0.5; num += x * y; den += x * x; }
console.log('fitted slope k (P = 0.5 + k*|S|/100):', (num / den).toFixed(3));
// mean model pWin vs actual
const mp = act.reduce((s, r) => s + (r.dir > 0 ? r.pUp : 1 - r.pUp), 0) / act.length;
console.log('model pWin mean', (100 * mp).toFixed(1) + '%');
// break-even after taker fee at 50c (rate .05): cost .5125
const w = act.filter(r => r.dir === r.up).length; const pnl = w * (1 - 0.5125) - (act.length - w) * 0.5125;
console.log(`P&L per share if filled at 50c + 1.25c fee: ${pnl.toFixed(1)} over ${act.length} calls (${(100 * pnl / (0.5125 * act.length)).toFixed(1)}% ROI)`);
const pnl2 = w * (1 - 0.5325) - (act.length - w) * 0.5325;
console.log(`P&L per share if filled at 52c + fee: ${pnl2.toFixed(1)} (${(100 * pnl2 / (0.5325 * act.length)).toFixed(1)}% ROI)`);
