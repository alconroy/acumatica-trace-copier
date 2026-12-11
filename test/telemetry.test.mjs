// Pure unit tests for telemetry.js (URL derivation, exception extraction,
// SQL/performance ranking, N+1 flagging, stack trimming, AI prompt formatting).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(root, 'telemetry.js'), 'utf8');
const sandbox = { URL };
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
vm.runInNewContext(src, sandbox, { filename: 'telemetry.js' });
const T = sandbox.AcuTrace.telemetry;

test('telemetryUrlFor derives same-origin apiweb/telemetry URLs preserving virtual dirs and (W(n))', () => {
  assert.equal(
    T.telemetryUrlFor('https://erp.example/Scripts/Trace/index.html'),
    'https://erp.example/apiweb/telemetry'
  );
  assert.equal(
    T.telemetryUrlFor('https://erp.example/(W(12))/Scripts/Trace/index.html'),
    'https://erp.example/(W(12))/apiweb/telemetry'
  );
  assert.equal(
    T.telemetryUrlFor('https://erp.example/SiteA/(W(4))/scripts/trace/index.html?x=1'),
    'https://erp.example/SiteA/(W(4))/apiweb/telemetry'
  );
  assert.equal(T.telemetryUrlFor('https://erp.example/Main?ScreenId=SO301000'), null);
  assert.equal(T.telemetryUrlFor('file:///C:/temp/sample-trace-page.html'), null);
});

test('extractExceptionsFromTelemetry captures first-chance & error messages across >40 requests with metadata', () => {
  const quiet = Array.from({ length: 45 }, (_, i) => ({
    screenId: 'SO301000',
    requestType: 'Screen',
    command: `Step${i}`,
    duration: 50,
    issues: 0,
    messages: [{ eventType: 'Information', message: 'ok' }],
  }));
  const payload = {
    version: '26.100.0175',
    customization: 'NorthwindExt, ShippingHelper',
    incidents: [
      ...quiet,
      {
        screenId: 'SO301000',
        requestType: 'Screen',
        command: 'RecalculatePackages',
        startTime: '2026-12-11T10:00:00Z',
        duration: 822,
        issues: 0, // first-chance: issues is 0!
        messages: [
          {
            eventType: 'Error',
            startTime: '2026-12-11 10:00:00 UTC',
            count: 3,
            exceptionType: 'System.InvalidCastException',
            dacDescriptorInfo: 'SOLine',
            message: 'Specified cast is not valid.',
            stackTrace: 'at NorthwindExt.SOOrderEntryExt.Recalc()',
          },
          // Duplicate within same incident should be deduped
          {
            eventType: 'Error',
            startTime: '2026-12-11 10:00:00 UTC',
            count: 3,
            exceptionType: 'System.InvalidCastException',
            dacDescriptorInfo: 'SOLine',
            message: 'Specified cast is not valid.',
            stackTrace: 'at NorthwindExt.SOOrderEntryExt.Recalc()',
          },
          {
            eventType: 'Error',
            startTime: '2026-12-11 10:00:01 UTC',
            message: 'Non-exception error log entry.',
          },
        ],
      },
    ],
  };

  const out = T.extractExceptionsFromTelemetry(payload, {
    url: 'https://erp.example/Scripts/Trace/index.html',
    capturedAt: '2026-12-11T10:05:00.000Z',
  });

  assert.equal(out.scannedCount, 46);
  assert.equal(out.count, 2);
  assert.equal(out.sections.length, 1);
  assert.equal(out.primaryCtx.screenId, 'SO301000');
  assert.equal(out.primaryCtx.command, 'RecalculatePackages');
  assert.match(out.text, /Acumatica Version: 26\.100\.0175/);
  assert.match(out.text, /Customizations: NorthwindExt, ShippingHelper/);
  assert.match(out.text, /DAC Descriptor: SOLine/);
  assert.match(out.text, /Count: 3/);
  assert.match(out.text, /Non-exception error log entry\./);
});

test('extractExceptionsFromTelemetry returns count 0 cleanly when no exceptions exist', () => {
  const out = T.extractExceptionsFromTelemetry({
    incidents: [{ screenId: 'AR303000', messages: [{ eventType: 'Information', message: 'loaded' }] }],
  });
  assert.equal(out.count, 0);
  assert.equal(out.scannedCount, 1);
  assert.equal(out.text, '');
  assert.equal(T.extractExceptionsFromTelemetry(null), null);
});

test('extractPerformanceFromTelemetry ranks slowest requests and SQL queries, flags N+1, and trims stacks', () => {
  const longStack = Array.from({ length: 40 }, (_, i) => `at Frame${i}()`).join('\n');
  const payload = {
    version: '26.100.0175',
    customization: 'NorthwindExt',
    incidents: [
      {
        screenId: 'AR303000',
        requestType: 'Screen',
        command: 'Open',
        duration: 120,
        serverTime: 100,
        sqlTime: 25,
        sqlCount: 3,
        sqlRows: 12,
        sqlSamples: [
          { tableList: 'Customer', time: 15, executions: 1, rows: 1, sqlText: 'SELECT * FROM Customer' },
        ],
      },
      {
        screenId: 'SO301000',
        requestType: 'Screen',
        command: 'Save',
        duration: 4250,
        serverTime: 4100,
        cpuTime: 900,
        sqlTime: 3200,
        waitTime: 50,
        sqlCount: 142,
        sqlRows: 8500,
        sqlSamples: [
          {
            tableList: 'InventoryItem, INSiteStatus',
            time: 2150,
            executions: 48,
            rows: 4800,
            sqlText: 'SELECT * FROM INSiteStatus WHERE InventoryID = @P0',
            stackTrace: longStack,
          },
          {
            tableList: 'SOLine',
            time: 400,
            executions: 2,
            rows: 30,
            sqlText: 'SELECT * FROM SOLine',
            stackTrace: 'at PX.Objects.SO.SOOrderEntry.Persist()',
          },
        ],
      },
    ],
  };

  const perf = T.extractPerformanceFromTelemetry(payload, {
    url: 'https://erp.example/Scripts/Trace/index.html',
    capturedAt: '2026-12-11T10:10:00.000Z',
  });

  assert.equal(perf.requestCount, 2);
  assert.equal(perf.sqlSampleCount, 3);
  assert.equal(perf.nPlusOneCount, 1);
  assert.equal(perf.primaryCtx.screenId, 'SO301000');
  assert.equal(perf.primaryCtx.command, 'Save');

  // Slowest request (SO301000 Save) listed first
  assert.ok(perf.text.indexOf('1. SO301000 · Screen · Save') !== -1);
  assert.ok(perf.text.indexOf('2. AR303000 · Screen · Open') !== -1);
  // Slowest SQL listed first with N+1 flag and trimmed stack
  assert.match(perf.text, /SQL #1 of 3 \(2150 ms, 48 exec, 4800 row\(s\)\) \[HIGH EXECUTIONS \/ POSSIBLE N\+1\]/);
  assert.match(perf.text, /15 more stack line\(s\) trimmed/);

  const ai = T.formatPerformanceForAi(perf);
  assert.match(ai, /primary screen: SO301000, command: Save/);
  assert.ok(ai.includes(perf.text));
});

test('extractPerformanceFromTelemetry handles traces with no SQL samples gracefully', () => {
  const perf = T.extractPerformanceFromTelemetry({
    incidents: [{ screenId: 'IN202500', command: 'Load', duration: 210, sqlSamples: [] }],
  });
  assert.equal(perf.requestCount, 1);
  assert.equal(perf.sqlSampleCount, 0);
  assert.match(perf.text, /SM205070/);
});

test('redactForAi masks hosts, tenants, users, emails, GUIDs, IPs and SQL literals while preserving stack traces and SQL structure', () => {
  const sample = [
    'URL: https://acme-prod.acumatica.example/(W(12))/Scripts/Trace/index.html?CompanyID=AcmeLive&OrderNbr=SO004417&ScreenId=SO301000',
    'User: jsmith@acme.example',
    'Company: Acme Live Production',
    'Keys: SO|SO004417',
    'Exception Type: PX.Data.PXDatabaseException',
    "Message: Customer 'Acme Holdings LLC' (jsmith@acme.example) failed for note 12345678-1234-4123-8123-123456789abc from 10.20.30.40",
    "SQL: SELECT * FROM SOOrder WHERE OrderType = 'SO' AND CustomerName = N'Acme Holdings LLC' AND NoteID = '12345678-1234-4123-8123-123456789abc'",
    'Stack Trace: at PX.Objects.SO.SOOrderEntry.Persist()',
  ].join('\n');

  const res = T.redactForAi(sample);
  assert.ok(res.total >= 6);
  assert.match(res.text, /^\[Redacted locally for AI:/);
  // Sensitive values are completely gone.
  assert.doesNotMatch(res.text, /acme-prod|AcmeLive|SO004417|jsmith@acme|Acme Live|Acme Holdings|12345678-1234|10\.20\.30\.40/);
  // Diagnostic signal is preserved intact.
  assert.match(res.text, /https:\/\/\[HOST\]\/Scripts\/Trace\/index\.html\?ScreenId=SO301000/);
  assert.match(res.text, /User: USER_1/);
  assert.match(res.text, /Company: TENANT_1/);
  assert.match(res.text, /Keys: \[REDACTED_KEYS\]/);
  assert.match(res.text, /PX\.Data\.PXDatabaseException/);
  assert.match(res.text, /OrderType = 'SO'/); // tiny 2-char schema code preserved
  assert.match(res.text, /CustomerName = '<STR>'/);
  assert.match(res.text, /at PX\.Objects\.SO\.SOOrderEntry\.Persist\(\)/);
  // Same email maps to the same consistent USER_1 pseudonym.
  const userMatches = res.text.match(/USER_1/g) || [];
  assert.equal(userMatches.length, 2);
});

test('extractPerformanceFromTelemetry respects custom slowSqlMs and nPlusOneExecutions thresholds', () => {
  const payload = {
    incidents: [
      {
        screenId: 'SO301000',
        command: 'Save',
        duration: 800,
        sqlSamples: [
          { tableList: 'SOLine', time: 65, executions: 6, rows: 120, sqlText: 'SELECT * FROM SOLine' },
          { tableList: 'Customer', time: 20, executions: 1, rows: 1, sqlText: 'SELECT * FROM Customer' },
        ],
      },
    ],
  };

  // Under defaults (100ms, 10x), neither query is flagged.
  const def = T.extractPerformanceFromTelemetry(payload);
  assert.equal(def.nPlusOneCount, 0);
  assert.equal(def.slowSqlCount, 0);
  assert.doesNotMatch(def.text, /POSSIBLE N\+1|SLOW >=/);

  // Under stricter custom thresholds (50ms, 5x), the SOLine query triggers both flags.
  const custom = T.extractPerformanceFromTelemetry(payload, { slowSqlMs: 50, nPlusOneExecutions: 5 });
  assert.equal(custom.nPlusOneCount, 1);
  assert.equal(custom.slowSqlCount, 1);
  assert.match(custom.text, /\[HIGH EXECUTIONS \/ POSSIBLE N\+1\] \[SLOW >=50ms\]/);
});

test('extractCsvFromTelemetry builds a formula-safe RFC 4180 CSV of exceptions and SQL samples', () => {
  const payload = {
    incidents: [
      {
        screenId: 'SO301000',
        requestType: 'Screen',
        command: 'Save',
        startTime: '2026-12-11T10:00:00Z',
        duration: 1200,
        messages: [
          {
            eventType: 'Error',
            exceptionType: 'PX.Data.PXException',
            dacDescriptorInfo: 'SOOrder',
            message: '=HYPERLINK("http://evil.example"), bad value',
            stackTrace: 'at Line1\nat Line2',
          },
        ],
        sqlSamples: [
          {
            tableList: 'SOLine',
            time: 250,
            executions: 12,
            rows: 500,
            sqlText: 'SELECT "OrderNbr" FROM SOLine',
            stackTrace: 'at PX.Objects.SO.SOOrderEntry.Persist()',
          },
        ],
      },
    ],
  };

  const out = T.extractCsvFromTelemetry(payload, {
    slowSqlMs: 100,
    nPlusOneExecutions: 10,
    now: new Date('2026-12-11T12:00:00Z'),
  });
  assert.equal(out.rowCount, 2);
  assert.equal(out.exceptionCount, 1);
  assert.equal(out.sqlCount, 1);
  assert.equal(out.filename, 'acumatica-trace-SO301000-2026-12-11.csv');
  assert.match(out.csv, /^Type,Screen ID,Request Type,Command,/);
  // Formula-guard check for direct cell
  assert.equal(T.csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(T.csvCell('+cmd'), "'+cmd");
  assert.equal(T.csvCell('-10'), "'-10");
  assert.equal(T.csvCell('@mention'), "'@mention");
  // Quoted SQL and flags present
  assert.match(out.csv, /N\+1 \(>=10x\); Slow \(>=100ms\)/);
  assert.match(out.csv, /""OrderNbr""/);
});

test('redactForAi is disabled by default (opt-in) across popup, options and content script', () => {
  const popupHtml = readFileSync(path.join(root, 'popup.html'), 'utf8');
  const optionsHtml = readFileSync(path.join(root, 'options.html'), 'utf8');
  const contentJs = readFileSync(path.join(root, 'content.js'), 'utf8');
  assert.doesNotMatch(popupHtml, /id="redactForAi"[^>]*checked/);
  assert.doesNotMatch(optionsHtml, /id="redact-for-ai"[^>]*checked/);
  assert.match(contentJs, /redactForAi:\s*false/);
  assert.match(contentJs, /chrome\.storage\.managed/);
});
