// Scalp replay on real Polymarket trades (Dec 22 2026). Runs the page's own engine (js/engine.js 1m setups) and
// scalp planner (js/scalp.js, rules unchanged) on past windows, then fills and exits at real trade prices.
//
// Inputs: Binance 1m klines (JSON [[t,o,h,l,c,v,takerBuyBase],...]) and window files from
// research/inwindow/fetch_iw.py (per window: official result + price to beat, Binance 1s closes -120..+300 s,
// Polymarket trades per second per outcome and side).
// usage: node research/scalp_replay.js m1.json windows1.jsonl [windows2.jsonl ...]
//
// Limits (also in the README): no historical order books exist, so the book is rebuilt from trades.
//  - ask at second u = price of taker BUYs of that side at u, or 1 - taker SELLs of the other side;
//    bid = taker SELLs of that side, or 1 - taker BUYs of the other side (Polymarket's two books mirror each other).
//  - The planner sees the latest ask/bid from the 10 s before the check (never later). Depth is assumed
//    deep enough for a $10 stake. Spread = that ask - bid (noisy).
//  - Entry at real trades 1-5 s after the call (bot speed) or 10-15 s after (hand speed); skipped if above the
//    card's max entry ("don't chase"). Exits: the first second the bid reaches the take-profit or the stop
//    (or BTC crosses the stop level), or the sell-by time; sold at real trades 1-5 s / 10-15 s later.
//  - Taker fee 0.05 * p(1-p) on both legs (today's rate; the Aug-Sep markets charged less).
//  - The engine is evaluated every 15 s (the page refreshes every 15 s and plans every second).
const vm = require('vm'), fs = require('fs'), path = require('path');
const ctx = { console, Date, Math, JSON, Map, Set, setTimeout, clearTimeout, setInterval, clearInterval };
ctx.globalThis = ctx; vm.createContext(ctx);
for (const f of ['indicators', 'engine', 'poly', 'scalp']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', f + '.js'), 'utf8'), ctx);
const { ENGINE: E, SCALP: S, POLY: P } = ctx;
const FEE = { rate: 0.05, exponent: 1 };
const fee = p => P.feePerShare(p, FEE);

const M1 = JSON.parse(fs.readFileSync(process.argv[2])).map(x => ({ t: x[0], o: x[1], h: x[2], l: x[3], c: x[4], v: x[5], bv: x[6], closed: true }));
const T0 = M1[0].t;
function aggAll(ms) {
  const out = [], idx = new Map();
  for (const x of M1) {
    const t = Math.floor(x.t / ms) * ms; let a = idx.get(t);
    if (!a) { a = { t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v, bv: x.bv, closed: true }; idx.set(t, a); out.push(a); }
    else { a.h = Math.max(a.h, x.h); a.l = Math.min(a.l, x.l); a.c = x.c; a.v += x.v; a.bv += x.bv; }
  }
  return { out, pos: new Map(out.map((b, i) => [b.t, i])) };
}
const AG = { 3e5: aggAll(3e5), 9e5: aggAll(9e5), 36e5: aggAll(36e5) };

const wins = [];
for (const f of process.argv.slice(3)) for (const l of fs.readFileSync(f, 'utf8').split('\n')) if (l) { const r = JSON.parse(l); if (r.ptb && r.bn && r.tr) wins.push(r); }
wins.sort((a, b) => a.w - b.w);

// Book side from trades at one second. o = 0 (UP) or 1 (DOWN). Returns {typ, lo, hi} or null.
function obs(tr, s, o, kind) {
  const xs = [];
  const own = tr[`${s},${o},${kind === 'ask' ? 0 : 1}`], oth = tr[`${s},${1 - o},${kind === 'ask' ? 1 : 0}`];
  if (own) xs.push([own[2], own[0], own[1]]);
  if (oth) xs.push([1 - oth[2], 1 - oth[1], 1 - oth[0]]);
  if (!xs.length) return null;
  return { typ: xs.reduce((a, x) => a + x[0], 0) / xs.length, lo: Math.min(...xs.map(x => x[1])), hi: Math.max(...xs.map(x => x[2])) };
}
// Fill over a range of seconds: typical = first second with trades (its average), cautious = worst price in the range.
function fillIn(tr, o, kind, a, b) {
  let first = null, worst = null;
  for (let s = a; s <= b; s++) { const x = obs(tr, s, o, kind); if (!x) continue; if (!first) first = x.typ; worst = worst == null ? (kind === 'ask' ? x.hi : x.lo) : kind === 'ask' ? Math.max(worst, x.hi) : Math.min(worst, x.lo); }
  return first == null ? null : { typ: first, cau: worst };
}
function bookAt(tr, s, o) {
  let ask = null, bid = null;
  for (let u = s - 1; u >= s - 10 && (ask == null || bid == null); u--) {
    if (ask == null) { const x = obs(tr, u, o, 'ask'); if (x) ask = x.typ; }
    if (bid == null) { const x = obs(tr, u, o, 'bid'); if (x) bid = x.typ; }
  }
  if (ask == null || bid == null) return null;
  ask = Math.round(ask * 100) / 100; bid = Math.min(Math.round(bid * 100) / 100, ask - 0.01);
  return { ask, bid, asks: [[ask, 1e6]], bids: [[bid, 1e6]], fee: FEE, token: 'replay', slug: 'replay' };
}

function candles(W, bn, s) {
  const now = W + s * 1000, ms1 = W + 60000 * Math.floor(s / 60);
  const i1 = (ms1 - T0) / 60000;
  if (i1 < 7200 || i1 > M1.length) return null;
  const closed = M1.slice(i1 - 200, i1);
  const prev = M1[i1 - 1].c;
  const secs = bn.filter(x => x[0] >= (ms1 - W) / 1000 && x[0] < s);
  const cs = secs.map(x => x[1]);
  const part = { t: ms1, o: prev, h: Math.max(prev, ...cs), l: Math.min(prev, ...cs), c: cs.length ? cs[cs.length - 1] : prev, v: secs.reduce((a, x) => a + x[2], 0) || 0.01, bv: secs.reduce((a, x) => a + x[3], 0) || 0.005, closed: false };
  const m1 = [...closed.slice(1), part];
  const hi = (ms, n) => {
    const A = AG[ms], b0 = Math.floor(now / ms) * ms, k = A.pos.get(b0);
    if (k == null) return null;
    const bars = A.out.slice(Math.max(0, k - n + 1), k);
    const inB = M1.slice((b0 - T0) / 60000, i1);
    const pb = { t: b0, o: inB.length ? inB[0].o : part.o, h: Math.max(part.h, ...inB.map(x => x.h)), l: Math.min(part.l, ...inB.map(x => x.l)), c: part.c, v: inB.reduce((a, x) => a + x.v, 0) + part.v, bv: inB.reduce((a, x) => a + x.bv, 0) + part.bv, closed: false };
    return [...bars, pb];
  };
  return { m1, m5: hi(3e5, 300), m15: hi(9e5, 200), h1: hi(36e5, 120), price: part.c, priceTime: now };
}

const res = [], basisHist = [];
let evals = 0, planned = 0, waits = {};
const t0 = Date.now();
for (const r of wins) {
  const W = r.w * 1000, bn = r.bn, tr = r.tr;
  const px = s => { const x = bn.find(y => y[0] === s); return x ? x[1] : null; };
  // Binance - Chainlink basis: median of the last 20 windows' (Binance 5m open - official price to beat), as the page does.
  const bOpen = px(0);
  const basis = basisHist.length >= 5 ? [...basisHist].sort((a, b) => a - b)[Math.floor(basisHist.length / 2)] : (bOpen != null ? bOpen - r.ptb : 0);
  if (bOpen != null) { basisHist.push(bOpen - r.ptb); if (basisHist.length > 20) basisHist.shift(); }
  const win = E.windowInfo(W + 1000);
  let busyUntil = -1, nIn = 0;
  for (let s = 5; s <= 230 && nIn < S.RULES.perWindow; s += 15) {
    if (s <= busyUntil) continue;
    const d = candles(W, bn, s); if (!d || !d.m5 || !d.m15 || !d.h1) continue;
    d.calib = 1.8; d.basisMad = 0; d.ref = { open: r.ptb, price: d.price - basis };
    let ev; try { ev = E.evaluate(d, 'standard', W + s * 1000); } catch (e) { continue; }
    evals++;
    const sideBook = dir => bookAt(tr, s, dir > 0 ? 0 : 1);
    const p = S.plan({ now: W + s * 1000, win: E.windowInfo(W + s * 1000), ev, price: d.price, basis, ptb: r.ptb, sideBook, tradeAge: 0, bookAge: 0, stake: 10, demo: false });
    if (p.wait) { const k = p.wait.replace(/\(.*\)|[0-9.]+¢?/g, '#'); waits[k] = (waits[k] || 0) + 1; continue; }
    planned++; nIn++;
    const o = p.dir > 0 ? 0 : 1, exitS = Math.round((p.exitBy - W) / 1000);
    const one = { w: r.w, s, dir: p.dir, against: p.against, kind: p.kind, ask: p.ask, bid: p.bid, maxEntry: p.maxEntry, tp: p.tp, stop: p.stop, netWin: p.netWin, netLoss: p.netLoss, exitS, up: r.up };
    for (const [spd, a, b] of [['bot', 1, 5], ['hand', 10, 15]]) {
      const f = fillIn(tr, o, 'ask', s + a, s + b);
      if (!f) { one[spd] = { skip: 'no trade to fill' }; continue; }
      if (f.typ > p.maxEntry + 1e-9) { one[spd] = { skip: 'above max entry' }; continue; }
      const eS = s + b;
      let why = 'time', u = eS, sk = null, lastBid = null;
      // CONFIRM=1 (robustness check only): a share-price stop or take-profit needs two observed seconds in a row,
      // to see whether single odd trade prints drive the result.
      const conf = process.env.CONFIRM === '1';
      for (u = eS; u < Math.min(exitS, 295); u++) {
        const bid = obs(tr, u, o, 'bid'), btc = px(u);
        const btcStop = btc != null && (p.dir > 0 ? btc <= p.invBtc : btc >= p.invBtc);
        const lo = bid && bid.typ <= p.stop && (!conf || (lastBid != null && lastBid <= p.stop));
        const hi = bid && bid.typ >= p.tp && (!conf || (lastBid != null && lastBid >= p.tp));
        if (bid) lastBid = bid.typ;
        // VARIANT (what-if only, not the page's rules): nostop = no share-price stop (BTC stop, take-profit and time kept);
        // time = no stops or take-profit, sell at the sell-by time.
        const V = process.env.VARIANT || '';
        if (V === 'time') continue;
        if ((lo && V !== 'nostop') || btcStop) { why = 'stop'; sk = btcStop ? 'btc' : 'price'; break; }
        if (hi) { why = 'tp'; break; }
      }
      let x = fillIn(tr, o, 'bid', u + a, Math.max(u + b, 299));
      let xTyp, xCau, settled = false;
      if (x) { const xr = fillIn(tr, o, 'bid', u + a, u + b) || x; xTyp = xr.typ; xCau = xr.cau; }
      else { settled = true; xTyp = xCau = (o === 0 ? r.up : 1 - r.up); }
      const pnl = (e, xp) => { const cost = e + fee(e); return (xp - (settled ? 0 : fee(xp)) - cost) / cost; };
      one[spd] = { entry: f.typ, why, sk, held: u - eS, roi: pnl(f.typ, xTyp), roiC: pnl(f.cau, xCau), settled };
    }
    res.push(one);
    busyUntil = Math.max(exitS, s);
  }
}
const days = (wins[wins.length - 1].w - wins[0].w) / 86400 + 1 / 288;
function sum(label, rows, spd, key = 'roi') {
  const a = rows.map(x => x[spd]).filter(x => x && x.roi != null).map(x => x[key]);
  if (!a.length) return console.log(`${label.padEnd(38)} n=0`);
  const mean = a.reduce((s, x) => s + x, 0) / a.length;
  const bs = []; for (let i = 0; i < 400; i++) { let t = 0; for (let j = 0; j < a.length; j++) t += a[Math.floor(Math.random() * a.length)]; bs.push(t / a.length); }
  bs.sort((x, y) => x - y);
  console.log(`${label.padEnd(38)} n=${String(a.length).padStart(5)}  won ${(100 * a.filter(x => x > 0).length / a.length).toFixed(1)}%  avg ROI ${(100 * mean >= 0 ? '+' : '')}${(100 * mean).toFixed(2)}%  (90% range ${(100 * bs[20]).toFixed(2)} to ${(100 * bs[379]).toFixed(2)})`);
}
console.log(`windows ${wins.length} (${new Date(wins[0].w * 1000).toISOString().slice(0, 10)} to ${new Date(wins[wins.length - 1].w * 1000).toISOString().slice(0, 10)}), engine checks ${evals}, scalp calls ${planned} (${(planned / days).toFixed(1)}/day), ${((Date.now() - t0) / 1000).toFixed(0)} s`);
for (const spd of ['bot', 'hand']) {
  const R = res.filter(x => x[spd]);
  const sk = {}; R.forEach(x => { if (x[spd].skip) sk[x[spd].skip] = (sk[x[spd].skip] || 0) + 1; });
  const ex = {}; R.forEach(x => { if (x[spd].why) ex[x[spd].why] = (ex[x[spd].why] || 0) + 1; });
  console.log(`\n${spd === 'bot' ? 'BOT SPEED (fill 1-5 s after the call, exit 1-5 s after the trigger)' : 'HAND SPEED (fill 10-15 s after the call, exit 10-15 s after the trigger)'}`);
  console.log('  skipped:', JSON.stringify(sk), ' exits:', JSON.stringify(ex), ' held to settlement (no exit trade):', R.filter(x => x[spd].settled).length);
  const F = R.filter(x => x[spd].roi != null), med = a => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };
  if (F.length) console.log(`  stops by BTC level ${F.filter(x => x[spd].sk === 'btc').length}, by share price ${F.filter(x => x[spd].sk === 'price').length} · median take-profit ${(100 * med(F.map(x => x.tp - x.ask))).toFixed(0)}¢ above the ask, stop ${(100 * med(F.map(x => x.bid - x.stop))).toFixed(0)}¢ below the bid · median hold ${med(F.map(x => x[spd].held))} s`);
  sum('  all filled, typical prices', R, spd); sum('  all filled, cautious prices', R, spd, 'roiC');
  sum('  with the main model', R.filter(x => !x.against), spd); sum('  against the main model', R.filter(x => x.against), spd);
  for (const k of [...new Set(res.map(x => x.kind))]) sum(`  setup: ${k}`, R.filter(x => x.kind === k), spd);
  const mid = wins[Math.floor(wins.length / 2)].w;
  sum('  first half of the dates', R.filter(x => x.w < mid), spd); sum('  second half of the dates', R.filter(x => x.w >= mid), spd);
}
console.log('\nmost common reasons for no scalp at a check:', JSON.stringify(Object.entries(waits).sort((a, b) => b[1] - a[1]).slice(0, 6)));
if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(res));
