/* Time display (Dec 23 2026): one place that formats clock times, so the Settings time-zone choice applies everywhere.
 * Saved in this browser under 'btc5m.settings.v1' (tz: '' = this device's zone, or an IANA name such as 'America/Chicago').
 */
(function (root) {
  'use strict';
  const KEY = 'btc5m.settings.v1';
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } };
  let cache = {};
  function fmt(opts) {
    const tz = root.TZFMT.tz || '';
    const k = tz + JSON.stringify(opts);
    if (!cache[k]) { try { cache[k] = new Intl.DateTimeFormat('en-US', tz ? { ...opts, timeZone: tz } : opts); } catch (e) { cache[k] = new Intl.DateTimeFormat('en-US', opts); } }
    return cache[k];
  }
  root.TZFMT = {
    tz: load().tz || '',
    set(tz) { this.tz = tz || ''; cache = {}; },
    hm: t => fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t)),
    hms: t => fmt({ hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(t)),
    hm12: t => fmt({ hour: 'numeric', minute: '2-digit' }).format(new Date(t)),
    hms12: t => fmt({ hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(new Date(t)),
    dayKey: t => fmt({ year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t)),
    zoneLabel() { const tz = this.tz; if (!tz) return 'this device'; try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date()).find(p => p.type === 'timeZoneName').value; } catch (e) { return tz; } },
  };
})(window);
