// Runs in the page's MAIN world so it can read Acumatica's Trace telemetry
// directly from browser memory (window.telemetryData or <trace-view>'s Aurelia
// service) — zero extra server round-trips — or fall back to one same-origin
// GET to apiweb/telemetry using the page's own session and (W(n)) window.
//
// Talks to the isolated-world content.js over window.postMessage. Does nothing
// at all until content.js explicitly asks for telemetry.

(function () {
  'use strict';
  if (window.__acuTraceBridge) return;
  window.__acuTraceBridge = true;

  const REQUEST = 'acu-trace-request';
  const RESPONSE = 'acu-trace-response';

  function looksLikeTelemetry(d) {
    return !!(d && typeof d === 'object' && Array.isArray(d.incidents));
  }

  /**
   * Read the telemetry JSON that Acumatica's Trace page already loaded into
   * memory, avoiding any extra server call.
   */
  function readFromMemory() {
    if (looksLikeTelemetry(window.telemetryData)) {
      return { via: 'window-telemetry-data', data: window.telemetryData };
    }

    const traceViews = document.querySelectorAll('trace-view');
    for (const el of traceViews) {
      const au = el && el.au;
      if (!au) continue;
      for (const key of Object.keys(au)) {
        const vm = au[key] && au[key].viewModel;
        if (!vm || !vm.service) continue;
        // LocalService holds `.data`; RemoteService holds `.service.data`
        // once its initial fetch completes.
        const candidates = [
          vm.service.data,
          vm.service.service && vm.service.service.data,
        ];
        for (const c of candidates) {
          if (looksLikeTelemetry(c)) {
            return { via: 'trace-view-memory', data: c };
          }
        }
      }
    }

    // Fallback walk on [aurelia-app] root in case <trace-view> is nested
    // differently on another Acumatica build.
    const host = document.querySelector('[aurelia-app]') || document.body;
    const rootVm = host && host.aurelia && host.aurelia.root && host.aurelia.root.viewModel;
    if (rootVm && looksLikeTelemetry(rootVm.src)) {
      return { via: 'aurelia-root-src', data: rootVm.src };
    }

    return null;
  }

  async function fetchFromSite(url) {
    if (!url) return { ok: false, reason: 'no-telemetry-url' };
    try {
      const parsed = new URL(url, location.href);
      if (parsed.origin !== location.origin) {
        return { ok: false, reason: 'cross-origin-refused' };
      }
    } catch (e) {
      return { ok: false, reason: 'invalid-url' };
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;
    try {
      const res = await fetch(url, {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller ? controller.signal : undefined,
        headers: { Accept: 'application/json' },
      });
      if (res.redirected) return { ok: false, reason: 'redirected-to-login' };
      if (!res.ok) return { ok: false, reason: 'http-' + res.status };
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('application/json')) return { ok: false, reason: 'not-json' };
      const data = await res.json();
      if (!looksLikeTelemetry(data)) return { ok: false, reason: 'unexpected-shape' };
      return { ok: true, via: 'apiweb-telemetry', data };
    } catch (e) {
      return { ok: false, reason: 'fetch-failed: ' + (e && e.message) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function collect(telemetryUrl) {
    const inMem = readFromMemory();
    if (inMem) {
      return { ok: true, via: inMem.via, data: inMem.data };
    }
    return fetchFromSite(telemetryUrl);
  }

  window.addEventListener('message', async event => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.channel !== REQUEST) return;

    let result;
    try {
      result = await collect(msg.telemetryUrl);
    } catch (e) {
      result = { ok: false, reason: 'bridge-error: ' + (e && e.message) };
    }
    try {
      window.postMessage({ channel: RESPONSE, id: msg.id, result }, '*');
    } catch (e) {
      window.postMessage({
        channel: RESPONSE,
        id: msg.id,
        result: { ok: false, reason: 'clone-error: ' + (e && e.message) },
      }, '*');
    }
  });

  // Callable from DevTools on a live trace page to inspect which acquisition
  // path resolves without triggering a copy.
  window.__acuTraceProbe = function () {
    const inMem = readFromMemory();
    return {
      inMemory: !!inMem,
      via: inMem ? inMem.via : null,
      incidents: inMem ? inMem.data.incidents.length : 0,
      hasTraceView: !!document.querySelector('trace-view'),
    };
  };
})();
