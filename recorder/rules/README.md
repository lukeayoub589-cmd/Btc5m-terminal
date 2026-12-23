# Extra paper rules

Drop one file per rule in this folder; the recorder loads it at start. Nothing else has to change.

```js
module.exports = {
  id: 'my-rule', version: '1',   // a new version starts a new count
  every: 1000,                   // how often to run, in ms
  async tick(api) {
    // api.page        the page's own modules: INWIN, FADE, POLY, ENGINE, IND
    // api.now()       time in ms;  api.windowStart()  start of the current 5-minute window
    // api.quote(w, dir)  a fresh order-book price for window w (dir 1 = UP, -1 = DOWN)
    // api.call(w, dir, { p, max })  log a paper call: one per rule per window
  },
};
```

The recorder prices each call from books read after it (at once, 600 ms and 12 s later), adds the taker fee and settles
it on Polymarket's official result. Each rule and version has its own count.
