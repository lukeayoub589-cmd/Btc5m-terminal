# Paper recorder

Counts the terminal's paper calls without anyone's phone or PC being on. Paper only: public prices, no order code, no wallet, no login. Its record is its own and is never merged with a browser's saved history.

There are two parts. Both use the page's own model files (`../js`) unchanged.

| | `rebuild.js` | `recorder.js` |
|---|---|---|
| Works from | public history, after the fact | live prices, as they happen |
| Needs a machine that's always on | no | yes, or it only covers the time it runs |
| Prices | real Polymarket trades (someone bought that side at that price) | the real order-book ask for $10, with the fee |
| Covers | every 5-minute window, no gaps | windows while it was running; gaps are logged |
| Rules | in-window, before-open | in-window, before-open, older pre-open engine, and any file in `rules/` |
| Saves order books | no (no public source has them) | yes, every change, top 10 levels a side |

```
node rebuild.js --from 2026-12-22T11:25Z --out rebuilt.jsonl     # adds new windows, skips the ones already done
node report.js rebuilt rebuilt.jsonl --csv rebuilt.csv
node recorder.js --data DATA_FOLDER [--minutes 9]
node report.js live DATA_FOLDER --csv live.csv
```

## Timing rules
- Every price comes from after the call existed. Live: the book is asked for again after the call, 600 ms later and 12 s later; each price keeps the time the request left and the time the answer came.
- Rebuilt: the call is treated as made 2 s after the check, later than the live page makes it. "fast" is the first taker buy of that side from 1 s after the call, "hand" from 12 s after.
- Rebuilt prices look slightly too good. Against the real ask for $10 in the live order book at the same moments (Dec 23 2026, 3 windows, 05:10-05:25 UTC, 110 moments), the 12 s price averaged 0.9c lower (standard error about 0.4c, more in truth because moments in one window move together) and the 1 s price 0.6c lower. Take about 1c off any thin edge. That check was at moments during the window. Before the open the gap looks smaller: 0.4c in the same recording (3 windows, 38 to 4 s before the open) and 0.1c in another thread's check (6 windows, 90 to 40 s before the open).
- Fee: 0.05 x p x (1 - p) a share, read from each market. A window with a different fee is flagged, not counted.
- Results are Polymarket's own.

## Files the recorder writes (append-only)
`calls.jsonl` calls, prices, results · `books/*.jsonl.gz` order books · `checks-DATE.jsonl` every model check · `health-DATE.jsonl` one line a minute · `gaps.jsonl` book gaps over 5 s · `runs.jsonl` starts and stops, with a fingerprint of the model files · `page-storage.json` the page's own saved record.

A new model version starts a new count: calls are stored under rule and version.
