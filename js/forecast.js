/* Finish forecast (Dec 23 2026): where BTC is likely to finish when the 5-minute window ends.
 *
 * A forecast, not a buy signal. It never makes a call, alert or record.
 *  - Chance of finishing above the price to beat: the in-window model's own chance (js/inwin.js, unchanged).
 *  - Finish-price range, from BTC alone: centre = the Chainlink estimate now (Binance 1 s close minus the rolling
 *    gap between Binance's 60 s average and the official price to beat), or after 4:00 the 60 s settlement average
 *    with the seconds already known. Spread = BTC's 1 s volatility over the last 120 s scaled to the time left,
 *    plus the noise in that gap, then widened by how far such forecasts actually missed.
 *    The widening was set on Aug 20-Sep 19 2026 only and checked once on Sep 20-Dec 21 (research/forecast/README.md).
 */
(function (root) {
  'use strict';
  // Edges of the 10/25/50/75/90% range in spreads, by seconds into the window (fit on Aug 20-Sep 19 2026).
  const QTAB = [
    [10, [-2.159, -0.973, -0.004, 0.974, 2.158]],
    [30, [-2.107, -0.938, -0.006, 0.965, 2.080]],
    [60, [-2.090, -0.903, -0.002, 0.902, 1.998]],
    [90, [-1.933, -0.873, 0.005, 0.900, 1.971]],
    [120, [-1.875, -0.881, -0.010, 0.901, 1.977]],
    [150, [-1.918, -0.874, -0.016, 0.925, 1.950]],
    [180, [-1.840, -0.857, -0.014, 0.889, 1.910]],
    [210, [-1.786, -0.822, -0.041, 0.783, 1.817]],
    [240, [-1.659, -0.767, -0.020, 0.740, 1.621]],
    [255, [-1.496, -0.711, -0.021, 0.687, 1.483]],
    [270, [-1.416, -0.705, 0.001, 0.699, 1.412]],
    [285, [-1.474, -0.789, -0.004, 0.788, 1.512]],
  ];
  function edges(s) {
    if (s <= QTAB[0][0]) return QTAB[0][1];
    for (let i = 1; i < QTAB.length; i++) {
      const [s1, q1] = QTAB[i];
      if (s <= s1) { const [s0, q0] = QTAB[i - 1], f = (s - s0) / (s1 - s0); return q0.map((v, j) => v + f * (q1[j] - v)); }
    }
    return QTAB[QTAB.length - 1][1];
  }

  // Past test (Aug 20-Oct 17 2026, 16,702 windows; the model's weights were fit on other dates): how often the side
  // above 50% won, model vs Polymarket's 10-second trade price at the same second.
  const PAST = { windows: 16702, from: 'Aug 20', to: 'Oct 17 2026', rows: [[30, 0.652, 0.647], [60, 0.690, 0.684], [120, 0.753, 0.749], [180, 0.828, 0.825], [240, 0.921, 0.913], [270, 0.972, 0.970]] };

  // k: Binance 1 s klines ({r, c}) from INWIN.klines; s: check second; basis: {med, mad} of Binance 60 s average
  // minus the official price to beat over recent windows (the page's twapBasis()).
  function range(k, s, basis) {
    if (!basis || !Number.isFinite(basis.med)) return { err: 'no basis yet' };
    const bn = new Map(k.filter(x => x.r < s).map(x => [x.r, x.c]));
    const grid = new Map(); let last = null;
    for (let r = -120; r < s; r++) { if (bn.has(r)) last = bn.get(r); grid.set(r, last); }
    const pc = grid.get(s - 1);
    if (!pc) return { err: 'no BTC price' };
    const rets = [];
    for (let r = s - 120; r < s; r++) { const a = grid.get(r), b = grid.get(r - 1); if (a && b) rets.push(Math.log(a / b)); }
    if (rets.length <= 60) return { err: 'not enough 1 s history' };
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const sig = Math.max(Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length), 1e-6);
    const sd1 = sig * pc, now = pc - basis.med, sb = Math.max(1, 1.4826 * (basis.mad || 0));
    let centre, v;
    if (s <= 240) { centre = now; v = sd1 * sd1 * ((240 - s) + 20); }
    else {
      let sum = 0; for (let u = 240; u < s; u++) sum += grid.get(u) - basis.med;
      const m = 300 - s; centre = (sum + now * m) / 60; v = sd1 * sd1 * m ** 3 / (3 * 3600);
    }
    const sd = Math.sqrt(v + sb * sb), q = edges(s);
    return { s, centre, sd, lo80: centre + q[0] * sd, lo50: centre + q[1] * sd, mid: centre + q[2] * sd, hi50: centre + q[3] * sd, hi80: centre + q[4] * sd };
  }

  root.FORECAST = { range, edges, PAST, version: 'fc-1' };
})(typeof window !== 'undefined' ? window : globalThis);
