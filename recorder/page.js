/* Loads the terminal page's own scripts, unchanged, in Node: the same files in the same order as index.html, inside
 * one context that has just enough of a browser (inert page elements, a file-backed localStorage) for them to run.
 * Nothing here knows about models, thresholds or prices; those all come from ../js.
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');

// ---- file-backed localStorage: this recorder's own copy, never shared with any browser ------------------------------
function fileStorage(file, onSet) {
  let data = {};
  if (fs.existsSync(file)) {
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { fs.renameSync(file, `${file}.unreadable-${Date.now()}`); } // keep it, never delete a record
  }
  const flush = () => { fs.writeFileSync(`${file}.tmp`, JSON.stringify(data)); fs.renameSync(`${file}.tmp`, file); };
  let timer = null;
  return {
    getItem: k => (k in data ? data[k] : null),
    setItem(k, v) { data[k] = String(v); if (onSet) onSet(k); if (!timer) timer = setTimeout(() => { timer = null; flush(); }, 250); },
    removeItem(k) { delete data[k]; },
    flush,
  };
}

// ---- inert page elements -------------------------------------------------------------------------------------------
function makeDocument() {
  const noop = () => {};
  const canvasCtx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : k === 'measureText' ? () => ({ width: 0 }) : /^create.*Gradient$/.test(String(k)) ? () => ({ addColorStop: noop }) : noop),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const el = () => {
    const kids = new Map(); let parent = null;
    const e = {
      get parentNode() { return (parent = parent || el()); }, get parentElement() { return (parent = parent || el()); },
      value: '', checked: false, textContent: '', innerHTML: '', className: '', hidden: false, disabled: false, title: '', href: '',
      dataset: {}, children: [], clientWidth: 0, clientHeight: 0, offsetWidth: 0, offsetHeight: 0,
      style: { setProperty: noop, removeProperty: noop }, classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
      addEventListener: noop, removeEventListener: noop, setAttribute: noop, getAttribute: () => null, removeAttribute: noop,
      appendChild: noop, append: noop, prepend: noop, remove: noop, click: noop, focus: noop, blur: noop, select: noop, scrollIntoView: noop, animate: noop,
      insertAdjacentHTML: noop, replaceChildren: noop, closest: () => null, matches: () => false,
      getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
      getContext: () => canvasCtx,
      querySelector(q) { if (!kids.has(q)) kids.set(q, el()); return kids.get(q); },
      querySelectorAll: () => [],
    };
    return e;
  };
  const byId = new Map(), body = el(), root = el();
  return {
    hidden: false, visibilityState: 'visible', title: '', body, documentElement: root, head: el(), activeElement: null,
    getElementById(id) { if (!byId.has(id)) byId.set(id, el()); return byId.get(id); },
    querySelector: q => root.querySelector(q), querySelectorAll: () => [], createElement: el, addEventListener: noop, removeEventListener: noop, execCommand: () => false,
  };
}

/* load({ fetch, storageFile, onStorage, hook, log })
 * hook(window, scriptName) runs after each script, so the recorder can listen to calls before app.js starts. */
function load({ root, fetch, storageFile, onStorage, hook, log }) {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const files = [...html.matchAll(/<script src="(js\/[a-z0-9_-]+\.js)/gi)].map(m => m[1]);
  if (files[files.length - 1] !== 'js/app.js') throw new Error('index.html does not end with js/app.js: the page changed, check the recorder');
  const storage = fileStorage(storageFile, onStorage), session = new Map();
  const document = makeDocument();
  const w = {
    document, fetch, localStorage: storage,
    sessionStorage: { getItem: k => session.get(k) ?? null, setItem: (k, v) => session.set(k, String(v)), removeItem: k => session.delete(k) },
    location: { protocol: 'file:', hash: '', href: 'file:///recorder', host: '', reload() { log('page asked to reload: ignored'); } }, // file: turns the page's auto-update off
    navigator: { userAgent: 'recorder', vibrate() {}, clipboard: { writeText: async () => {} } },
    console: { log: (...a) => log('page:', ...a), warn: (...a) => log('page:', ...a), error: (...a) => log('page:', ...a), info() {}, debug() {} },
    // The page's 0.4 s check timer runs in a small worker; this one just fires the same timer.
    Worker: class { constructor() { this.onmessage = null; setInterval(() => { if (this.onmessage) this.onmessage({ data: 0 }); }, 400); } postMessage() {} terminate() {} },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    WebSocket: globalThis.WebSocket, AbortController, Blob, URL, URLSearchParams, TextEncoder, TextDecoder,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, performance,
    requestAnimationFrame: () => 0, cancelAnimationFrame() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1, innerWidth: 1200, innerHeight: 800, isSecureContext: true,
  };
  w.window = w; w.self = w; w.globalThis = w;
  vm.createContext(w);
  const hash = {};
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    hash[f] = crypto.createHash('sha256').update(src).digest('hex').slice(0, 12);
    vm.runInContext(src, w, { filename: f });
    if (hook) hook(w, f);
  }
  return { window: w, storage, hash };
}
module.exports = { load, fileStorage };
