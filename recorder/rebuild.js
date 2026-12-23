/* Rebuild the paper calls for windows nobody was recording, from public history, with the page's own model files
 * (../js/inwin.js and ../js/fade.js, unchanged).
 *
 * Inputs: Binance 1-second and 1-minute bars, and every Polymarket trade (data-api v2/trades, second timestamps).
 * This is NOT a record of order-book asks. Prices are real taker buys of the called side, the first at or after:
 *   fast = signal + 1 s, hand = signal + 12 s, where the signal is taken as LATER than the live page makes it (SIGNAL).
 * Polymarket's price input comes from trades, not the book mid, so a few calls differ from the live ones.
 *
 *   node rebuild.js --from 2026-12-22T11:10Z --to 2026-12-23T05:00Z --out rebuilt.jsonl     (resumes; skips windows done)
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const ROOT = path.resolve(arg('root', path.join(__dirname, '..'))), OUT = arg('out', 'rebuilt.jsonl');
const W = 300000, SIGNAL = +arg('signal', 2), FEE = 0.05, PAR = +arg('parallel', 8);
const from = Math.ceil(Date.parse(arg('from')) / W) * W, to = Math.min(Date.parse(arg('to', new Date().toISOString())), Date.now() - W - 420000);

const ctx = { console, AbortController, setTimeout, clearTimeout, fetch: null, localStorage: { getItem: () => null, setItem() {} } };
ctx.window = ctx; vm.createContext(ctx);
for (const f of ['inwin', 'fade']) vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', `${f}.js`), 'utf8'), ctx, { filename: `js/${f}.js` });
const I = ctx.INWIN, F = ctx.FADE;
// Fingerprint of both models' weights and rules. If they change, the count has to start again in a new file.
const FP = crypto.createHash('sha256').update(JSON.stringify([I.MODEL, I.CHECKS, F.MODEL])).digest('hex').slice(0, 12);

async function get(url) {
  let err;
  for (let i = 0; i < 5; i++) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(20000) }); if (r.ok) return await r.json(); err = new Error(`HTTP ${r.status}`); if (r.status === 429) await new Promise(z => setTimeout(z, 3000)); }
    catch (e) { err = e; }
    await new Promise(z => setTimeout(z, 400 * (i + 1)));
  }
  throw err;
}
async function trades(cond, since) {
  const all = []; let cur = '';
  for (let i = 0; i < 60; i++) {
    const d = await get(`https://data-api.polymarket.com/v2/trades?conditionId=${cond}&limit=1000${cur ? `&cursor=${encodeURIComponent(cur)}` : ''}`);
    for (const t of d.data) all.push([t.timestamp, t.outcome_index, t.side === 'BUY' ? 1 : 0, +t.price, +t.size]);
    if (!d.data.length || !d.pagination.has_more || d.data[d.data.length - 1].timestamp < since) return all;
    cur = d.pagination.next_cursor;
  }
  throw new Error('too many trade pages');
}
// First second with taker buys of outcome o at or after second a (relative to the open), up to b: that second's average
// price, its worst price, and which second it was.
function firstBuy(tr, o, a, b) {
  let best = null;
  for (const [s, oi, buy, p, z] of tr) {
    if (oi !== o || !buy || s < a || s >= b) continue;
    if (!best || s < best.s) best = { s, n: p * z, d: z, worst: p };
    else if (s === best.s) { best.n += p * z; best.d += z; best.worst = Math.max(best.worst, p); }
  }
  return best && { s: best.s, px: +(best.n / best.d).toFixed(5), worst: best.worst };
}
let m1 = []; // Binance 1-minute bars for the before-open rule
async function loadMinutes() {
  let t = from - 1600 * 60000;
  while (t < to) { const k = await get(`https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=1000&startTime=${t}`); if (!k.length) break; m1.push(...k); t = +k[k.length - 1][0] + 60000; }
  for (let i = 1; i < m1.length; i++) if (m1[i][0] - m1[i - 1][0] !== 60000) throw new Error(`1-minute bars have a hole at ${new Date(m1[i][0]).toISOString()}`);
}
async function one(w) {
  const evs = await get(`https://gamma-api.polymarket.com/events?slug=btc-updown-5m-${w / 1000}&_=${Math.floor(Date.now() / 5000)}`);
  if (!evs[0]) return { w, err: 'no market' };
  const m = evs[0].markets[0], op = JSON.parse(m.outcomePrices).map(Number), up = op[0] === 1 && op[1] === 0 ? 1 : op[0] === 0 && op[1] === 1 ? -1 : 0;
  if (!up) return { w, retry: true }; // not settled yet: left for the next run
  if (m.feeSchedule && (m.feeSchedule.rate !== FEE || m.feeSchedule.exponent !== 1)) return { w, err: `fee is ${JSON.stringify(m.feeSchedule)}` };
  const [k, raw] = await Promise.all([
    get(`https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1s&startTime=${w - 125000}&limit=425`),
    trades(m.conditionId, w / 1000 - 130)]);
  const tr = raw.map(t => [t[0] - w / 1000, ...t.slice(1)]).filter(t => t[0] >= -130 && t[0] < 300);
  const bars = k.map(x => ({ r: Math.round((x[0] - w) / 1000), c: +x[4], v: +x[5], bv: +x[9] }));
  const out = { w, up, model: FP, trades: tr.length, calls: [] };
  if (bars.length < 400) out.warn = `only ${bars.length} one-second bars`;
  // Polymarket's UP price each second from trades (DOWN trades at 1 - p), size-weighted over the 10 s blocks the model reads
  const upAvg = (a, b) => { let n = 0, d = 0; for (const [s, o, , p, z] of tr) if (s >= a && s < b) { n += (o === 0 ? p : 1 - p) * z; d += z; } return d ? n / d : null; };
  const price = (dir, sig) => ({ fast: firstBuy(tr, dir > 0 ? 0 : 1, sig + 1, Math.min(300, sig + 31)), hand: firstBuy(tr, dir > 0 ? 0 : 1, sig + 12, Math.min(300, sig + 42)) });
  let n = 0, call = null;
  for (const s of I.CHECKS) {
    const mu = upAvg(s - 10, s); if (mu == null) continue;
    const key = w + s * 7919; // separate key per check so the price samples don't mix; the inputs don't depend on it
    const old = upAvg(s - 40, s - 30);
    if (old != null) I.addMid(key, { bid: old, ask: old }, null, key + (s - 35) * 1000);
    I.addMid(key, { bid: mu, ask: mu }, null, key + (s - 5) * 1000);
    const ev = I.features(bars, key, s, key + s * 1000); if (ev.err) continue; n++;
    const c = I.decide(ev, FEE);
    if (c && !call) { call = { rule: 'inwin', version: I.MODEL.version, s, sig: s + SIGNAL, dir: c.dir, p: +c.pSide.toFixed(4), mid: +c.mk.toFixed(4), max: +I.maxPrice(c.pSide, FEE).toFixed(4), ...price(c.dir, s + SIGNAL) }; }
  }
  out.checks = n; if (call) out.calls.push(call);
  for (const { lead } of F.MODEL.rule) {
    const last = m1.findIndex(x => +x[0] === w - (lead + 1) * 60000);
    if (last < 1499) { out.warn = 'not enough 1-minute bars'; break; }
    const pr = F.predict(m1.slice(last - 1498, last + 1), F.MODEL.leads[lead]), d = F.decide(pr, lead);
    if (d && d.call) { const sig = -lead * 60 + SIGNAL; out.calls.push({ rule: 'fade', version: F.MODEL.version, lead, sig, dir: d.dir, p: +d.pSide.toFixed(4), max: +F.maxPrice(d.pSide, FEE).toFixed(4), ...price(d.dir, sig) }); break; }
  }
  return out;
}
(async () => {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  const other = have.find(r => r.model && r.model !== FP);
  if (other) { console.error(`STOP: ${OUT} was made with model ${other.model}, the code now has ${FP}. Weights or rules changed: start a new count in a new file.`); process.exit(2); }
  const done = new Set(have.map(r => r.w));
  const todo = []; for (let w = from; w <= to; w += W) if (!done.has(w)) todo.push(w);
  if (todo.length) await loadMinutes();
  console.log(`${todo.length} windows to rebuild, ${done.size} already done`);
  let bad = 0;
  await Promise.all(Array.from({ length: PAR }, async () => { while (todo.length) { const w = todo.shift(); let r; try { r = await one(w); } catch (e) { bad++; console.log(new Date(w).toISOString(), 'failed, will retry next run:', e.message); continue; } if (r.retry) { bad++; continue; } fs.appendFileSync(OUT, JSON.stringify(r) + '\n'); } }));
  console.log(`done, ${bad} windows left for the next run`);
})();
