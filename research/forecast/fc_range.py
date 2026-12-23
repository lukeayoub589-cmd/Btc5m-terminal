import json, numpy as np, datetime as dt
R = json.load(open('/tmp/sc/fc_rows.json'))
cut = int(dt.datetime(2026,10,18,tzinfo=dt.timezone.utc).timestamp())
for name, f in (('Aug 20-Oct 17', lambda w: w < cut), ('Oct 18-Dec 21', lambda w: w >= cut)):
    Q = [r for r in R if f(r['w']) and r['fin'] is not None]
    print(f'== {name}: {len({r["w"] for r in Q})} windows with an official final price')
    print(' time | median miss $ | 80% range width $ | inside 50% range | inside 80% range | inside 95% range')
    for s in (10, 30, 60, 120, 180, 240, 270, 285):
        q = [r for r in Q if r['s'] == s]
        e = np.array([r['fin'] - r['c'] for r in q]); sd = np.array([r['sd'] for r in q]); zz = np.abs(e) / sd
        print(f" {s//60}:{s%60:02d} | {np.median(np.abs(e)):7.1f} | {np.median(2*1.2816*sd):7.0f} | {100*np.mean(zz<.6745):.1f}% | {100*np.mean(zz<1.2816):.1f}% | {100*np.mean(zz<1.96):.1f}%   (bias {np.median(e):+.1f})")
