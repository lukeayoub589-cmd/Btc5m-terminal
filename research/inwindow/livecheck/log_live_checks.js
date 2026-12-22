// Logs every in-window check the live page makes, with its exact inputs, for an offline live-vs-test comparison.
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const fs = require('fs');
(async () => {
  const mins = +(process.argv[2] || 70), port = process.argv[3] || '8110', out = '/tmp/t/checks_live.jsonl';
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const pg = await b.newPage({ viewport: { width: 1280, height: 900 } });
  pg.on('pageerror', e => fs.appendFileSync(out, JSON.stringify({ pageerror: e.message }) + '\n'));
  await pg.route(/fonts\.(googleapis|gstatic)/, r => r.abort());
  await pg.addInitScript(() => {
    window.__checks = [];
    const t = setInterval(() => {
      if (!window.INWIN || window.INWIN.__wrapped) return;
      const I = window.INWIN, f = I.features, d = I.decide;
      I.features = function (...a) { const ev = f.apply(this, a); window.__checks.push({ w: a[1], s: a[2], at: Date.now(), err: ev.err || null, mu: ev.mu, pUp: ev.pUp, x: ev.x }); return ev; };
      I.decide = function (ev, r) { const c = d.call(this, ev, r); const last = window.__checks[window.__checks.length - 1]; if (last && last.w === ev.w && last.s === ev.s) { last.best = ev.best || null; last.call = c ? c.dir : 0; } else if (last) { last.best = ev.best || null; last.call = c ? c.dir : 0; } return c; };
      I.__wrapped = true; clearInterval(t);
    }, 5);
  });
  await pg.goto(`http://127.0.0.1:${port}/index.html`);
  const end = Date.now() + mins * 60000;
  while (Date.now() < end) {
    await pg.waitForTimeout(15000);
    const xs = await pg.evaluate(() => window.__checks.splice(0));
    for (const x of xs) fs.appendFileSync(out, JSON.stringify(x) + '\n');
  }
  await b.close();
})();
