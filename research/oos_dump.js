// Evaluate the engine at every 5m window open on a 1m candle file and dump one row per window.
// usage: node oos_dump.js DATA.json standard|scalp OUT.json
const vm = require('vm'), fs = require('fs'), path = require('path');
const ctx = { console, Date, Math, JSON, Map, setInterval, clearInterval, setTimeout, clearTimeout }; ctx.globalThis = ctx; vm.createContext(ctx);
for (const f of ['indicators', 'engine']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', f + '.js'), 'utf8'), ctx);
const all = JSON.parse(fs.readFileSync(process.argv[2])); const mode = process.argv[3] || 'standard';
function agg(src, ms, n) { const out = new Map(); for (const x of src) { const t = Math.floor(x.t / ms) * ms; const a = out.get(t); if (!a) out.set(t, { t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v, bv: x.bv, closed: t + ms <= n }); else { a.h = Math.max(a.h, x.h); a.l = Math.min(a.l, x.l); a.c = x.c; a.v += x.v; a.bv += x.bv; } } return [...out.values()]; }
const rows = [];
for (let i = 6000; i < all.length - 5; i++) {
  const n = all[i].t; if (n % 300000 !== 0) continue;
  if (all[i + 4].t !== n + 240000) continue; // gap in data
  const pc = all[i - 1].c; const hist = [...all.slice(Math.max(0, i - 7200), i), { t: n, o: pc, h: pc, l: pc, c: pc, v: .01, bv: .005, closed: false }];
  const d = { m1: hist.slice(-200), m5: agg(hist, 3e5, n).slice(-300), m15: agg(hist, 9e5, n).slice(-200), h1: agg(hist, 36e5, n).slice(-120), price: pc, priceTime: n };
  const r = ctx.ENGINE.evaluate(d, mode, n); if (!r.window.open) continue;
  const up = all[i + 4].c >= all[i].o ? 1 : -1;
  const sg = r.sigSec * Math.sqrt(60); const ret = k => Math.log(pc / all[i - 1 - k].c) / (sg * Math.sqrt(k));
  const fx = Object.fromEntries(r.factors.map(f => [f.key, +f.value.toFixed(3)]));
  const tk = all.slice(i - 5, i); const tb = tk.reduce((a, x) => a + x.bv, 0) / Math.max(1e-9, tk.reduce((a, x) => a + x.v, 0));
  rows.push({ fx, r1: +ret(1).toFixed(3), r3: +ret(3).toFixed(3), r5: +ret(5).toFixed(3), r15: +ret(15).toFixed(3), r60: +ret(60).toFixed(3), tb: +tb.toFixed(3), vol: +(r.sigSec * 1e5).toFixed(3), t: n, dir: r.dir, score: +r.score.toFixed(1), conf: r.conf, grade: r.grade, act: r.actionable, blocked: r.blocked.map(g => g.id), trig: r.trigger, up, pUp: +r.pUp.toFixed(4) });
}
fs.writeFileSync(process.argv[4], JSON.stringify(rows)); console.log(mode, rows.length);
