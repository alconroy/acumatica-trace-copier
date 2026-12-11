// Unit tests for MAIN-world bridge.js (in-memory telemetry read, same-origin
// apiweb/telemetry fallback, cross-origin refusal, probe helper).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgeSource = readFileSync(path.join(root, 'bridge.js'), 'utf8');

function mountBridge({ telemetryData, traceViews = [], fetchImpl } = {}) {
  const listeners = [];
  const posted = [];
  let fetchCalls = 0;

  const sandbox = {
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    location: { href: 'https://erp.example/Scripts/Trace/index.html', origin: 'https://erp.example' },
    document: {
      body: {},
      querySelector(sel) { return sel === 'trace-view' ? traceViews[0] || null : null; },
      querySelectorAll(sel) { return sel === 'trace-view' ? traceViews : []; },
    },
    fetch: async (...args) => {
      fetchCalls++;
      if (!fetchImpl) throw new Error('unexpected fetch');
      return fetchImpl(...args);
    },
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    postMessage(msg) { posted.push(msg); },
  };
  if (telemetryData !== undefined) sandbox.telemetryData = telemetryData;
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(bridgeSource, ctx, { filename: 'bridge.js' });
  const vmWindow = vm.runInContext('window', ctx);

  async function request(telemetryUrl) {
    posted.length = 0;
    for (const fn of listeners) {
      await fn({
        source: vmWindow,
        data: { channel: 'acu-trace-request', id: 'req-1', telemetryUrl },
      });
    }
    return posted[0] && posted[0].result;
  }

  return {
    request,
    probe: () => sandbox.window.__acuTraceProbe(),
    get fetchCalls() { return fetchCalls; },
  };
}

test('bridge reads window.telemetryData from memory with zero network calls', async () => {
  const b = mountBridge({ telemetryData: { incidents: [{ screenId: 'SO301000' }] } });
  const res = await b.request('https://erp.example/apiweb/telemetry');
  assert.equal(res.ok, true);
  assert.equal(res.via, 'window-telemetry-data');
  assert.equal(res.data.incidents.length, 1);
  assert.equal(b.fetchCalls, 0);
  assert.equal(b.probe().inMemory, true);
});

test('bridge reads <trace-view> RemoteService cached data with zero network calls', async () => {
  const fakeTraceView = {
    au: {
      controller: {
        viewModel: {
          service: {
            service: { data: { version: '26.100.0175', incidents: [{ screenId: 'AR301000' }, { screenId: 'PO301000' }] } },
          },
        },
      },
    },
  };
  const b = mountBridge({ traceViews: [fakeTraceView] });
  const res = await b.request('https://erp.example/apiweb/telemetry');
  assert.equal(res.ok, true);
  assert.equal(res.via, 'trace-view-memory');
  assert.equal(res.data.incidents.length, 2);
  assert.equal(b.fetchCalls, 0);
  assert.equal(b.probe().via, 'trace-view-memory');
});

test('bridge falls back to one same-origin apiweb/telemetry fetch when memory has no data', async () => {
  const b = mountBridge({
    fetchImpl: async url => {
      assert.equal(url, 'https://erp.example/apiweb/telemetry');
      return {
        ok: true,
        redirected: false,
        headers: { get: k => (k.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
        json: async () => ({ version: '26.100.0175', incidents: [{ screenId: 'IN202500' }] }),
      };
    },
  });
  const res = await b.request('https://erp.example/apiweb/telemetry');
  assert.equal(res.ok, true);
  assert.equal(res.via, 'apiweb-telemetry');
  assert.equal(res.data.incidents[0].screenId, 'IN202500');
  assert.equal(b.fetchCalls, 1);
});

test('bridge refuses cross-origin URLs and login redirects', async () => {
  const b1 = mountBridge();
  const cross = await b1.request('https://other.example/apiweb/telemetry');
  assert.equal(cross.ok, false);
  assert.equal(cross.reason, 'cross-origin-refused');
  assert.equal(b1.fetchCalls, 0);

  const b2 = mountBridge({
    fetchImpl: async () => ({ ok: true, redirected: true, headers: { get: () => 'text/html' } }),
  });
  const redir = await b2.request('https://erp.example/apiweb/telemetry');
  assert.equal(redir.ok, false);
  assert.equal(redir.reason, 'redirected-to-login');
});
