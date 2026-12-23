/* Round-the-clock paper recorder. Runs the terminal page's own code (page.js) without a browser, and writes down every
 * paper call it makes, what Polymarket's order book really asked for it, and the order books themselves.
 *
 * Paper only: it reads public prices. There is no order code here, no wallet, no key and no login.
 * Its record is its own (--data folder). It never reads or writes any browser's saved history.
 *
 *   node recorder.js --data /path/to/data            run until stopped
 *   node recorder.js --data /path/to/data --minutes 9  run for 9 minutes
 *
 * Each call is priced three times by reading the book again AFTER the call exists: straight away, 600 ms later and
 * 12 s later. Every price is stored with the time the request left (q) and the time the answer arrived (t).
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), { execFileSync } = require('child_process');
const { load } = require('./page');

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const ROOT = path.resolve(arg('root', path.join(__dirname, '..')));
const DATA = path.resolve(arg('data', path.join(__dirname, 'data')));
const MINUTES = +arg('minutes', 0);
const W = 300000, STAKE = 10, LEVELS = 10, KEEP = 3 * 86400e3;
const CLOB = 'https://clob.polymarket.com';
const DELAYS = [0, 600, 12000];
fs.mkdirSync(path.join(DATA, 'books'), { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const day = t => new Date(t).toISOString().slice(0, 10), hour = t => new Date(t).toISOString().slice(0, 13).replace('T', '_');
const append = (file, row) => fs.appendFileSync(path.join(DATA, file), JSON.stringify(row) + '\n');
const log = (...a) => { const s = `${new Date().toISOString()} ${a.map(x => (x instanceof Error ? x.stack : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`; console.log(s); fs.appendFileSync(path.join(DATA, `log-${day(Date.now())}.txt`), s + '\n'); };

// ---------------------------------------------------------------- order books: every distinct book any read returns
const tokens = new Map(); // token id -> { w, side }
const lastHash = new Map();
let gz = null, gzHour = null;
function bookWriter(t) {
  const h = hour(t);
  if (h !== gzHour) {
    if (gz) gz.end();
    gz = zlib.createGzip({ level: 9 }); gz.pipe(fs.createWriteStream(path.join(DATA, 'books', `${h}.jsonl.gz`), { flags: 'a' }));
    gzHour = h;
  }
  return gz;
}
const health = { books: 0, bookErr: 0, bookGapMax: 0, lastBook: 0, kl: 0, klErr: 0, checks: 0, rttSum: 0, rttMax: 0 };
function saveBook(token, b, q, t) {
  const m = tokens.get(token); if (!m) return;
  if (lastHash.get(token) === b.hash) return; // unchanged since the last read
  lastHash.set(token, b.hash);
  const L = (xs, up) => (xs || []).map(x => [+x.price, +x.size]).sort((a, c) => (up ? a[0] - c[0] : c[0] - a[0])).slice(0, LEVELS);
  bookWriter(t).write(JSON.stringify({ t, q, bt: +b.timestamp || null, w: m.w, o: m.side, b: L(b.bids, false), a: L(b.asks, true) }) + '\n');
}
function noteBook(ok, q, t) {
  if (!ok) { health.bookErr++; return; }
  if (health.lastBook) {
    const gap = t - health.lastBook; health.bookGapMax = Math.max(health.bookGapMax, gap);
    if (gap > 5000) append('gaps.jsonl', { from: health.lastBook, to: t, ms: gap, what: 'order books' });
  }
  health.lastBook = t; health.books++; health.rttSum += t - q; health.rttMax = Math.max(health.rttMax, t - q);
}

// The page's fetch, with a note taken of what came back and when. It changes nothing about the answers.
async function tapFetch(url, opts) {
  const q = Date.now(), isBook = url.startsWith(`${CLOB}/book?`), isK = url.includes('/klines?');
  let r, text;
  try { r = await fetch(url, opts); text = await r.text(); }
  catch (e) { if (isBook) noteBook(false); if (isK) health.klErr++; throw e; }
  const t = Date.now();
  if (isBook) {
    noteBook(r.ok, q, t);
    if (r.ok) try { saveBook(url.split('token_id=')[1], JSON.parse(text), q, t); } catch (e) { log('book save failed', e); }
  } else if (isK) { if (r.ok) health.kl++; else health.klErr++; }
  else if (r.ok && url.includes('gamma-api') && url.includes('/events?')) {
    try {
      for (const ev of JSON.parse(text)) {
        const m = /^btc-updown-5m-(\d+)$/.exec(ev.slug || ''); if (!m) continue;
        const mk = ev.markets[0], ids = JSON.parse(mk.clobTokenIds), out = JSON.parse(mk.outcomes);
        ids.forEach((id, i) => tokens.set(id, { w: +m[1] * 1000, side: /^up$/i.test(out[i]) ? 'U' : 'D' }));
      }
    } catch (e) { log('market parse failed', e); }
  }
  return { ok: r.ok, status: r.status, json: async () => JSON.parse(text), text: async () => text };
}

// ---------------------------------------------------------------- calls: append-only journal, replayed at start
const calls = new Map();
const JOURNAL = 'calls.jsonl';
function apply(row) {
  if (row.type === 'call') calls.set(row.id, { ...row, quotes: {}, winner: null });
  const c = calls.get(row.id); if (!c) return;
  if (row.type === 'quote') c.quotes[row.delay] = row;
  if (row.type === 'result') c.winner = row.winner;
}
if (fs.existsSync(path.join(DATA, JOURNAL))) for (const l of fs.readFileSync(path.join(DATA, JOURNAL), 'utf8').split('\n')) if (l) try { apply(JSON.parse(l)); } catch (e) { /* half-written last line */ }
const journal = row => { append(JOURNAL, row); apply(row); };

let P = null, side = null; // the page's POLY module, and this recorder's own market reader made from it
async function quote(w, dir, stake) {
  let m = side.cache.get(w); if (!m) { m = await side.result(w); }
  if (!m || !m.tokenUp) throw new Error('market not listed yet');
  tokens.set(m.tokenUp, { w, side: 'U' }); tokens.set(m.tokenDn, { w, side: 'D' });
  const q = Date.now();
  const r = await tapFetch(`${CLOB}/book?token_id=${dir > 0 ? m.tokenUp : m.tokenDn}`, { signal: AbortSignal.timeout(4000) });
  const t = Date.now(); if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const b = await r.json(), num = xs => (xs || []).map(x => [+x.price, +x.size]);
  const asks = num(b.asks).sort((x, y) => x[0] - y[0]), bids = num(b.bids).sort((x, y) => y[0] - x[0]);
  const fill = P.fillPrice(asks, stake), px = fill ?? (asks[0] && asks[0][0]) ?? null;
  const fee = px == null ? null : P.feePerShare(px, m.fee);
  return { q, t, bt: +b.timestamp || null, ask: asks[0] ? asks[0][0] : null, askSz: asks[0] ? asks[0][1] : 0, bid: bids[0] ? bids[0][0] : null, price: px, thin: fill == null, feeRate: m.fee.rate, fee, cost: px == null ? null : px + fee };
}
async function takeQuotes(id, w, dir, stake) {
  const t0 = Date.now();
  await Promise.all(DELAYS.map(async delay => {
    await sleep(Math.max(0, t0 + delay - Date.now()));
    for (let i = 0; i < 3; i++) {
      try { const x = await quote(w, dir, stake); journal({ type: 'quote', id, delay, late: x.q - t0 - delay, ...x }); return; }
      catch (e) { if (i === 2) journal({ type: 'quote', id, delay, err: String(e.message || e) }); else await sleep(300); }
    }
  }));
}
// rule: which paper rule; w: window start; dir: 1 UP, -1 DOWN. One call per rule per window.
function paperCall(rule, version, w, dir, info = {}) {
  const id = `${rule}|${version}|${w}`; if (calls.has(id)) return false;
  const t = Date.now();
  journal({ type: 'call', id, rule, version, w, dir, t, secs: (t - w) / 1000, stake: STAKE, code: CODE, ...info });
  log(`CALL ${rule} ${dir > 0 ? 'UP' : 'DOWN'} for ${new Date(w).toISOString()}`, info);
  takeQuotes(id, w, dir, STAKE).catch(e => log('quotes failed', e));
  return true;
}
async function settle() {
  const now = Date.now(), due = new Set([...calls.values()].filter(c => c.winner == null && now > c.w + W + 15000 && now < c.w + KEEP).map(c => c.w));
  for (const w of due) {
    const m = await side.result(w);
    if (m && m.winner) for (const c of calls.values()) if (c.w === w && c.winner == null) journal({ type: 'result', id: c.id, t: Date.now(), winner: m.winner, priceToBeat: m.priceToBeat, finalPrice: m.finalPrice });
  }
}

// ---------------------------------------------------------------- run the page, listening to its calls
let CODE = 'unknown';
try { CODE = execFileSync('git', ['-C', ROOT, 'log', '-1', '--format=%h', '--', 'js'], { encoding: 'utf8' }).trim(); } catch (e) { /* not a git checkout */ }

const page = load({
  root: ROOT, fetch: tapFetch, storageFile: path.join(DATA, 'page-storage.json'), log,
  hook(w, file) {
    if (file === 'js/inwin.js') {
      const I = w.INWIN, issue = I.issue, features = I.features;
      I.features = (k, wS, s, now) => { const ev = features(k, wS, s, now); health.checks++; append(`checks-${day(now)}.jsonl`, { rule: 'inwin', w: wS, s, t: now, ...(ev.err ? { err: ev.err } : { pUp: +ev.pUp.toFixed(5), mu: +ev.mu.toFixed(4), btc: ev.btc, x: Object.fromEntries(Object.entries(ev.x).map(([a, b]) => [a, +b.toFixed(4)])) }) }); return ev; };
      I.issue = rec => { const r = issue(rec); if (r && !r.demo) paperCall('inwin', I.MODEL.version, r.w, r.dir, { check: r.s, p: r.pSide, mid: r.mk, max: r.max, pageAsk: r.ask, pagePrice: r.price }); return r; };
    }
    if (file === 'js/fade.js') {
      const F = w.FADE, issue = F.issue, decide = F.decide;
      F.decide = (pr, lead) => { const d = decide(pr, lead); if (d) append(`checks-${day(Date.now())}.jsonl`, { rule: 'fade', t: Date.now(), lead, pUp: +pr.pUp.toFixed(5), z10: +pr.z10.toFixed(4), call: d.call }); return d; };
      F.issue = rec => { const r = issue(rec); if (r) paperCall('fade', F.MODEL.version, r.w, r.dir, { lead: r.lead, p: r.pSide, max: r.max }); return r; };
    }
    if (file === 'js/preopen.js') {
      const create = w.PREOPEN.create;
      w.PREOPEN.create = o => {
        const x = create(o), signal = x.signal;
        x.signal = (wS, ev, mode, minEdge, stake) => { const n = x.rows().length, p = signal(wS, ev, mode, minEdge, stake); if (x.rows().length > n) paperCall('preopen', `engine-${w.ENGINE.MODEL.updated}`, wS, ev.dir, { grade: ev.grade, mode, p: ev.pWinOpen, minEdge }); return p; };
        return x;
      };
    }
    if (file === 'js/poly.js') { P = w.POLY; side = P.createMarket({ stake: () => STAKE }); }
  },
});
append('runs.jsonl', { start: Date.now(), code: CODE, hash: page.hash, node: process.version, minutes: MINUTES || null });
log(`started: page code ${CODE}, data in ${DATA}, ${calls.size} earlier calls`);

// ---------------------------------------------------------------- extra paper rules: every file in rules/ (see rules/README.md)
const rules = fs.readdirSync(path.join(__dirname, 'rules')).filter(f => f.endsWith('.js')).map(f => { const r = require(path.join(__dirname, 'rules', f)); log(`rule loaded: ${r.id} ${r.version}`); return { ...r, last: 0, busy: false }; });
const api = {
  page: page.window, now: () => Date.now(), log,
  windowStart: () => Math.floor(Date.now() / W) * W,
  quote: (w, dir) => quote(w, dir, STAKE),
};
setInterval(() => {
  for (const r of rules) {
    const now = Date.now(); if (r.busy || now - r.last < (r.every || 1000)) continue;
    r.last = now; r.busy = true;
    Promise.resolve().then(() => r.tick({ ...api, call: (w, dir, info) => paperCall(r.id, r.version, w, dir, info) })).catch(e => log(`rule ${r.id}`, e)).finally(() => { r.busy = false; });
  }
}, 250);

setInterval(() => settle().catch(e => log('settle', e)), 20000);
setInterval(() => {
  const h = { ...health, t: Date.now(), rttAvg: health.books ? Math.round(health.rttSum / health.books) : null, mem: Math.round(process.memoryUsage().rss / 1e6) };
  delete h.rttSum; append(`health-${day(h.t)}.jsonl`, h);
  Object.assign(health, { books: 0, bookErr: 0, bookGapMax: 0, kl: 0, klErr: 0, checks: 0, rttSum: 0, rttMax: 0 });
  if (gz) gz.flush();
  for (const [k, v] of tokens) if (v.w < Date.now() - 12 * W) { tokens.delete(k); lastHash.delete(k); }
}, 60000);

let stopping = false;
function stop(why) {
  if (stopping) return; stopping = true;
  log(`stopping: ${why}`); append('runs.jsonl', { stop: Date.now(), why });
  page.storage.flush(); if (gz) gz.end(); setTimeout(() => process.exit(0), 800);
}
process.on('SIGINT', () => stop('asked to stop')); process.on('SIGTERM', () => stop('asked to stop'));
process.on('unhandledRejection', e => log('unhandled', e instanceof Error ? e : String(e)));
process.on('uncaughtException', e => { log('error', e); });
if (MINUTES) setTimeout(() => stop(`${MINUTES} minutes done`), MINUTES * 60000);
