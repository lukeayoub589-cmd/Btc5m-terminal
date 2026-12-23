require('/mnt/project-files/btc5m-terminal/js/forecast.js');
const S = require('/tmp/sc/fc_js_sample.json');
let worstC = 0, worstS = 0, n = 0;
for (const r of S) {
  const k = r.bc.map((c, i) => ({ r: i - 120, c })).filter(x => x.c != null);
  const f = FORECAST.range(k, r.s, { med: r.basis, mad: r.mad });
  if (f.err) { console.log('err', r.w, r.s, f.err); continue; }
  worstC = Math.max(worstC, Math.abs(f.centre - r.c)); worstS = Math.max(worstS, Math.abs(f.sd / r.sd - 1)); n++;
}
console.log(`${n} rows; largest centre difference $${worstC.toFixed(6)}; largest spread difference ${(100 * worstS).toFixed(5)}%`);
