// Evaluate the CURRENT engine 20 s before every window open, exactly like the live page's next-window preview:
// the last minute is only known up to -20 s (from Binance 1 s data), treated as closed at that price.
const vm = require('vm'), fs = require('fs');
const ctx = { console, Date, Math, JSON, Map, setInterval, clearInterval, setTimeout, clearTimeout }; ctx.globalThis = ctx; vm.createContext(ctx);
const J = '/mnt/project-files/btc5m-terminal/js/';
for (const f of ['indicators', 'engine']) vm.runInContext(fs.readFileSync(J + f + '.js', 'utf8'), ctx);
const all = JSON.parse(fs.readFileSync('/tmp/oos/ho.json')), sec = JSON.parse(fs.readFileSync('/tmp/pre/sec.json'));
const LEAD = +(process.argv[2] || 20) * 1000;
function agg(src, ms, now) { const out = new Map(); for (const x of src) { const t = Math.floor(x.t / ms) * ms; const a = out.get(t); if (!a) out.set(t, { t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v, bv: x.bv, closed: t + ms <= now }); else { a.h = Math.max(a.h, x.h); a.l = Math.min(a.l, x.l); a.c = x.c; a.v += x.v; a.bv += x.bv; } } return [...out.values()]; }
const idx = new Map(all.map((x, i) => [x.t, i]));
const rows = []; let skipped = 0;
for (const [ns, s] of Object.entries(sec)) {
  const n = +ns, i = idx.get(n - 60000);
  if (i == null || i < 7200 || all[i].t !== n - 60000) { skipped++; continue; }
  const [o, h, l, c, v, bv, cnt] = s;
  if (cnt < 30) { skipped++; continue; }
  const part = { t: n - 60000, o, h, l, c, v, bv, closed: true };
  const hist = [...all.slice(i - 7200, i), part];
  const now = n - LEAD;
  const d = { m1: hist.slice(-200), m5: agg(hist, 3e5, now).slice(-300), m15: agg(hist, 9e5, now).slice(-200), h1: agg(hist, 36e5, now).slice(-120), price: c, priceTime: n, ref: null, calib: 1.8 };
  let ev; try { ev = ctx.ENGINE.evaluate(d, 'standard', n); } catch (e) { skipped++; continue; }
  const blocked = ev.blocked.map(g => g.id).filter(id => id !== 'edge' && id !== 'timing');
  const strong = ev.dir !== 0 && ['A+', 'A', 'B'].includes(ev.grade) && blocked.length === 0;
  rows.push({ t: n, dir: ev.dir, grade: ev.grade, act: strong, pWin: ev.pWinOpen != null ? +ev.pWinOpen.toFixed(4) : null, pUp: ev.pUp != null ? +ev.pUp.toFixed(4) : null, blocked });
}
fs.writeFileSync(`/tmp/pre/pre_rows_${LEAD / 1000}.json`, JSON.stringify(rows));
console.log('rows', rows.length, 'calls', rows.filter(r => r.act).length, 'skipped', skipped);
