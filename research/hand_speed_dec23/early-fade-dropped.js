/* Paper rule "early before-open call" (candidate from the research thread, Dec 23 2026). Alerts/paper only.
 * Same 12 inputs as js/fade.js, but checked once at 1:20 before the open (open-80 s) on 1-minute bars that END at
 * open-80 s, so a person can buy before the market reprices at open-60 s, when the normal 1-minute bar closes.
 * logit P(up) = 2/3 lead-1 model + 1/3 lead-2 model (both fitted on Binance Jan 4 2025 - Feb 11 2026 only).
 * Call if |P(up) - 50%| >= 4.5 points. Buy only at or under max: price + fee <= model chance - 1 point. Do not change anything here without a new version: it restarts the count.
 */
'use strict';
const M = {"1": {"mean": [0.00175281, -0.00319944, -0.00206192, -0.00230937, -0.00208966, -3.428e-05, 0.00887074, 5.392e-05, -0.00028006, 0.00100881, -0.02000404, -0.01981256], "sd": [0.97933495, 1.02062272, 1.01337344, 0.99709185, 0.98098005, 0.94633491, 0.9018286, 0.25450787, 0.28097213, 0.4736677, 0.16120865, 0.12065727], "b": [-0.00680045, -0.01587651, 0.01909533, -0.01747755, -0.02475227, 0.00794113, -0.0378713, -0.01444354, 0.00223524, -0.0115386, -0.00234341, 0.0225553, -0.03278758]}, "2": {"mean": [0.00233726, -0.003878, -0.00196017, -0.00229589, -0.00206585, 8.128e-05, 0.00910256, 7.415e-05, -0.00015853, 0.00101026, -0.02005179, -0.01981225], "sd": [1.00507013, 1.04355572, 1.00960219, 0.99332279, 0.97789762, 0.94391392, 0.90075836, 0.25285859, 0.27973926, 0.47351967, 0.16090607, 0.1205696], "b": [-0.00679967, -0.00659965, 0.04335635, -0.03989122, -0.02095037, 0.00518653, -0.03803548, -0.00972909, 0.00087973, 0.00010626, 0.00223905, 0.00531996, -0.02437839]}};
const EDGE = 0.045, MARGIN = 0.01, LEAD_MS = 80000, NEAR = 70, HOST = 'https://data-api.binance.vision';
async function kl(iv, end, limit, get) {
  const k = await get(`${HOST}/api/v3/klines?symbol=BTCUSDT&interval=${iv}&limit=${limit}&endTime=${end}`);
  if (!Array.isArray(k) || !k.length) throw new Error('bad klines'); return k;
}
// 1,460 one-minute rows shaped like Binance klines: the newest 70 end at open-80 s (from 1 s bars), older ones are normal bars.
async function bars(w, get) {
  const end = w - LEAD_MS, sec = [];
  for (let e = end - 1; sec.length < NEAR * 60 + 1;) { const k = await kl('1s', e, 1000, get); sec.unshift(...k); e = +k[0][0] - 1; }
  if (+sec[sec.length - 1][0] !== end - 1000) throw new Error('last second not there yet');
  const at = new Map(sec.map(k => [+k[0], k])), near = [];
  for (let i = NEAR; i >= 1; i--) {
    const a = end - i * 60000; let v = 0, b = 0, c = null;
    for (let t = a; t < a + 60000; t += 1000) { const k = at.get(t); if (k) { v += +k[5]; b += +k[9]; c = k[4]; } }
    if (c == null) throw new Error('missing minute');
    near.push([a, 0, 0, 0, c, v, 0, 0, 0, b]);
  }
  // normal bars that closed at or before the first near bar opened
  const cut = Math.floor((end - NEAR * 60000) / 60000) * 60000, o2 = await kl('1m', cut - 1, 1000, get), o1 = await kl('1m', +o2[0][0] - 1, 400, get);
  return [...o1, ...o2, ...near];
}
function pUp(K, predict) {
  const f = l => { const p = predict(K, M[l]); if (!p) throw new Error('not enough bars'); return Math.log(p.pUp / (1 - p.pUp)); };
  return 1 / (1 + Math.exp(-(2 * f(1) + f(2)) / 3));
}
const getJson = async u => { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
let done = 0;
module.exports = {
  id: 'early-fade', version: '1', every: 500, bars, pUp, EDGE, LEAD_MS,
  async tick(api) {
    const w = api.windowStart() + 300000, late = api.now() - (w - LEAD_MS);
    if (done === w || late < 1200 || late > 10000) return;      // Binance shows a second about 1.1 s after it ends
    const p = pUp(await bars(w, api.getJson || getJson), api.page.FADE.predict); done = w;
    if (Math.abs(p - 0.5) < EDGE) return;
    const side = Math.max(p, 1 - p); api.call(w, p > 0.5 ? 1 : -1, { p: side, max: api.page.FADE.maxPrice(side - MARGIN, 0.05) });
  },
};
