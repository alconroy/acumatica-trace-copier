// Verifies the URL/DOM pre-gate, telemetry-first copy + green button feedback,
// clipboard failure handling, and Firefox globalThis hygiene in content.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const promptsSrc = readFileSync(path.join(root, 'prompts.js'), 'utf8');
const telemetrySrc = readFileSync(path.join(root, 'telemetry.js'), 'utf8');
const contentSrc = readFileSync(path.join(root, 'content.js'), 'utf8');

function makeEl(tag) {
  const classes = new Set();
  return {
    tagName: tag,
    id: '',
    textContent: '',
    children: [],
    style: {},
    offsetWidth: 150,
    listeners: {},
    set className(v) {
      classes.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    },
    get className() { return Array.from(classes).join(' '); },
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      contains(c) { return classes.has(c); },
    },
    addEventListener(evt, fn) { this.listeners[evt] = fn; },
    appendChild(child) { this.children.push(child); return child; },
    remove() {},
    click() { if (this.listeners.click) return this.listeners.click({ target: this }); },
  };
}

function runContent({
  pathname = '/',
  search = '',
  selectors = [],
  bodyText = '',
  bridgeResult = null,
  clipboardFails = false,
} = {}) {
  let observers = 0;
  let disconnected = false;
  let innerReads = 0;
  let textReads = 0;
  let msgListener = null;
  let copiedText = null;
  const appended = [];
  const timers = [];
  const msgHandlers = [];
  const set = new Set(selectors);

  const body = {
    get innerText() { innerReads++; return bodyText; },
    get textContent() { textReads++; return bodyText; },
    appendChild(n) { appended.push(n); },
  };

  let obsCb = null;
  class FakeMO {
    constructor(cb) { obsCb = cb; observers++; }
    observe() {}
    disconnect() { disconnected = true; }
  }

  const pageWindow = {
    addEventListener(type, fn) { if (type === 'message') msgHandlers.push(fn); },
    removeEventListener(type, fn) {
      const i = msgHandlers.indexOf(fn);
      if (i !== -1) msgHandlers.splice(i, 1);
    },
    postMessage(msg) {
      if (msg && msg.channel === 'acu-trace-request' && bridgeResult) {
        queueMicrotask(() => {
          msgHandlers.slice().forEach(fn => fn({
            source: pageWindow,
            data: { channel: 'acu-trace-response', id: msg.id, result: bridgeResult },
          }));
        });
      }
    },
  };

  const sandbox = {
    URL,
    location: { pathname, search, href: 'https://erp.example' + pathname + search },
    document: {
      body,
      documentElement: {},
      querySelector(sel) { return sel.split(',').some(p => set.has(p.trim())) ? {} : null; },
      querySelectorAll() { return []; },
      createElement: makeEl,
      execCommand() { return false; },
    },
    navigator: {
      clipboard: {
        writeText(text) {
          if (clipboardFails) return Promise.reject(new Error('denied'));
          copiedText = text;
          return Promise.resolve();
        },
      },
    },
    MutationObserver: FakeMO,
    chrome: {
      runtime: { onMessage: { addListener(fn) { msgListener = fn; } } },
      storage: { sync: { get(_d, cb) { cb({}); } } },
    },
    window: pageWindow,
    setTimeout(fn, ms) { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimeout(t) { if (t) t.cleared = true; },
  };
  // Deliberately separate globalThis from window, matching Firefox isolated world!
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  vm.runInNewContext(promptsSrc + '\n' + telemetrySrc + '\n' + contentSrc, sandbox, { filename: 'content.js' });

  const fab = () => appended.find(n => n.id === 'acu-copy-fab-root');
  return {
    get observers() { return observers; },
    get disconnected() { return disconnected; },
    get innerReads() { return innerReads; },
    get textReads() { return textReads; },
    get fab() { return fab(); },
    get copiedText() { return copiedText; },
    get hasMsg() { return typeof msgListener === 'function'; },
    timers,
    mutate() { if (obsCb) obsCb(); },
    addSel(s) { set.add(s); },
  };
}

test('non-Acumatica sites attach no observer and never read body text', () => {
  const env = runContent({ pathname: '/mail/u/0/', bodyText: 'Exception Type: Stack Trace:' });
  assert.equal(env.observers, 0);
  assert.equal(env.innerReads, 0);
  assert.equal(env.textReads, 0);
  assert.equal(env.fab, undefined);
  assert.equal(env.hasMsg, true);
});

test('Classic Error.aspx mounts immediately using textContent and never innerText', () => {
  const env = runContent({
    pathname: '/Frames/Error.aspx',
    search: '?exceptionID=123',
    bodyText: 'Exception Type: PX.Data.PXException',
  });
  assert.ok(env.fab);
  assert.equal(env.observers, 0);
  assert.equal(env.innerReads, 0);
  assert.equal(env.textReads, 1);
});

test('ordinary Acumatica Aurelia screens never read body text and auto-disconnect observer', () => {
  const env = runContent({
    pathname: '/Main',
    search: '?ScreenId=SO301000',
    selectors: ['[aurelia-app]'],
    bodyText: 'Last Requests',
  });
  assert.equal(env.fab, undefined);
  assert.equal(env.observers, 1);
  assert.equal(env.innerReads, 0);
  assert.equal(env.textReads, 0);
  env.timers.find(t => t.ms === 30000).fn();
  assert.equal(env.disconnected, true);
});

test('Modern Trace screen copies exceptions and SQL/Perf via bridge and flashes green Copied ✓', async () => {
  const bridgeResult = {
    ok: true,
    via: 'trace-view-memory',
    data: {
      version: '26.100.0175',
      customization: 'NorthwindExt',
      incidents: [{
        screenId: 'SO301000',
        requestType: 'Screen',
        command: 'Save',
        duration: 1500,
        sqlTime: 1100,
        sqlCount: 25,
        messages: [{ exceptionType: 'System.NullReferenceException', message: 'Boom', stackTrace: 'at Ext.Save()' }],
        sqlSamples: [{ tableList: 'SOLine', time: 950, executions: 12, rows: 120, sqlText: 'SELECT * FROM SOLine' }],
      }],
    },
  };
  const env = runContent({
    pathname: '/Scripts/Trace/index.html',
    selectors: ['trace-view'],
    bridgeResult,
  });
  assert.ok(env.fab);
  const buttons = env.fab.children;
  const copyExBtn = buttons[0];
  const copyPerfBtn = buttons[2];

  await copyExBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.match(env.copiedText, /System\.NullReferenceException/);
  assert.equal(copyExBtn.textContent, 'Copied \u2713');
  assert.equal(copyExBtn.classList.contains('acu-copied'), true);

  await copyPerfBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.match(env.copiedText, /HIGH EXECUTIONS \/ POSSIBLE N\+1/);
  assert.equal(copyPerfBtn.textContent, 'Copied \u2713');
  assert.equal(copyPerfBtn.classList.contains('acu-copied'), true);

  // Reset timers restore original labels
  env.timers.filter(t => t.ms === 2000 && !t.cleared).forEach(t => t.fn());
  assert.equal(copyExBtn.textContent, '📋 Copy Exceptions');
  assert.equal(copyPerfBtn.textContent, '🐢 Copy SQL / Perf');
  assert.equal(copyExBtn.classList.contains('acu-copied'), false);
});

test('a failed clipboard write never flashes green Copied ✓', async () => {
  const env = runContent({
    pathname: '/Scripts/Trace/index.html',
    selectors: ['trace-view'],
    clipboardFails: true,
    bridgeResult: {
      ok: true,
      via: 'trace-view-memory',
      data: {
        incidents: [{
          screenId: 'SO301000',
          messages: [{ exceptionType: 'System.Exception', message: 'Err' }],
        }],
      },
    },
  });
  const copyExBtn = env.fab.children[0];
  await copyExBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(copyExBtn.textContent, '📋 Copy Exceptions');
  assert.equal(copyExBtn.classList.contains('acu-copied'), false);
});

test('isolated-world scripts never share state on window (Firefox sandbox rule)', () => {
  for (const file of ['prompts.js', 'telemetry.js', 'content.js']) {
    const text = readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(text, /\bwindow\.(AcuTrace|__acuCopyInjected)\b/, `${file} must use globalThis`);
  }
});
