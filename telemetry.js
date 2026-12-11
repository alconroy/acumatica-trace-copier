// Pure telemetry parsing and formatting for Acumatica Trace Copier.
//
// Shapes verified against Acumatica 2026 R1 Scripts/Trace bundle
// (TraceInfo, TraceIncident, TraceMessage, TraceSqlSample):
//   data = {
//     version, userName, customization, localTime, utcTime,
//     incidents: [{
//       screenId, requestType, command, startTime, duration, issues,
//       companyName, keys,
//       serverTime, cpuTime, sqlTime, waitTime, sqlCount, sqlRows,
//       messages: [{ eventType, startTime, count, category, exceptionType,
//                    dacDescriptorInfo, message, stackTrace }],
//       sqlSamples: [{ tableList, time, executions, rows, sqlText, stackTrace }]
//     }]
//   }
//
// Pure — no DOM, no chrome APIs — so it runs identically in content scripts
// and under Node unit tests via globalThis.AcuTrace.

(function (global, factory) {
  const ns = (global.AcuTrace = global.AcuTrace || {});
  factory(ns);
})(typeof globalThis !== 'undefined' ? globalThis : self, function (AcuTrace) {
  'use strict';

  const DEFAULT_MAX_SQL_SAMPLES = 15;
  const DEFAULT_MAX_REQUESTS = 10;
  const DEFAULT_STACK_LINES = 25;
  const DEFAULT_SLOW_SQL_MS = 100;
  const N_PLUS_ONE_EXECUTIONS = 10;

  function sanitizeThresholds(opts) {
    const o = opts || {};
    const rawSlow = Number(o.slowSqlMs);
    const slowSqlMs = Number.isFinite(rawSlow) && rawSlow >= 0 ? Math.round(rawSlow) : DEFAULT_SLOW_SQL_MS;
    const rawN1 = Number(o.nPlusOneExecutions);
    const nPlusOneExecutions = Number.isFinite(rawN1) && rawN1 >= 2 ? Math.round(rawN1) : N_PLUS_ONE_EXECUTIONS;
    return { slowSqlMs, nPlusOneExecutions };
  }

  function str(v) {
    return v == null ? '' : String(v).trim();
  }

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function trimStack(stack, maxLines) {
    const text = str(stack);
    if (!text) return '';
    const lines = text.split(/\r?\n/);
    if (lines.length <= maxLines) return text;
    return lines.slice(0, maxLines).join('\n') +
      `\n... (${lines.length - maxLines} more stack line(s) trimmed)`;
  }

  /**
   * Derive the same-origin `apiweb/telemetry` URL from an Acumatica Trace page
   * URL, preserving any virtual directory and `(W(n))` window segment.
   * Returns null if the URL is not an HTTP(S) Trace page.
   */
  function telemetryUrlFor(href) {
    try {
      const u = new URL(href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      const m = u.pathname.match(/^(.*?\/)Scripts\/Trace(?:\/.*)?$/i);
      if (!m) return null;
      return u.origin + m[1] + 'apiweb/telemetry';
    } catch (e) {
      return null;
    }
  }

  function incidentContext(inc) {
    const d = num(inc && inc.duration);
    return {
      screenId: str(inc && inc.screenId),
      requestType: str(inc && inc.requestType),
      command: str(inc && inc.command),
      startTime: str(inc && inc.startTime),
      duration: d !== null ? String(d) : '',
      companyName: str(inc && inc.companyName),
      keys: str(inc && inc.keys),
      issues: num(inc && inc.issues) || 0,
    };
  }

  function formatRowContext(ctx) {
    const parts = [];
    if (ctx.screenId) parts.push(`Screen: ${ctx.screenId}`);
    if (ctx.requestType) parts.push(`Request Type: ${ctx.requestType}`);
    if (ctx.command) parts.push(`Command: ${ctx.command}`);
    if (ctx.startTime) parts.push(`Started: ${ctx.startTime}`);
    if (ctx.duration) parts.push(`Duration: ${ctx.duration} ms`);
    return parts.join(' | ');
  }

  function isExceptionMessage(msg) {
    if (!msg || typeof msg !== 'object') return false;
    if (str(msg.exceptionType)) return true;
    return /^(error|fatal|critical|exception)$/i.test(str(msg.eventType));
  }

  function formatExceptionMessage(msg) {
    const type = str(msg.exceptionType) || str(msg.eventType) || '(unknown exception)';
    const headerParts = [type];
    const startTime = str(msg.startTime);
    if (startTime) headerParts.push(startTime);
    const count = num(msg.count);
    if (count !== null && count > 1) headerParts.push(`Count: ${count}`);

    const lines = [];
    if (str(msg.exceptionType)) lines.push(`Exception Type: ${str(msg.exceptionType)}`);
    else if (str(msg.eventType)) lines.push(`Event Type: ${str(msg.eventType)}`);
    if (str(msg.dacDescriptorInfo)) lines.push(`DAC Descriptor: ${str(msg.dacDescriptorInfo)}`);
    if (str(msg.message)) lines.push(`Message: ${str(msg.message)}`);
    if (str(msg.stackTrace)) lines.push(`Stack Trace: ${str(msg.stackTrace)}`);

    return `${headerParts.join(' ')}\n${lines.join('\n')}`.trim();
  }

  /**
   * Extract and format every exception across all incidents in a telemetry
   * payload. Returns `{ count, scannedCount, sections, primaryCtx, text }`
   * or null if `data` is not a valid telemetry payload.
   */
  function extractExceptionsFromTelemetry(data, opts) {
    if (!data || !Array.isArray(data.incidents)) return null;
    const options = opts || {};
    const url = options.url || '';
    const capturedAt = options.capturedAt || new Date().toISOString();
    const incidents = data.incidents;

    const sections = [];
    for (const inc of incidents) {
      const msgs = Array.isArray(inc && inc.messages) ? inc.messages : [];
      const seen = new Set();
      const bodies = [];
      for (const msg of msgs) {
        if (!isExceptionMessage(msg)) continue;
        const formatted = formatExceptionMessage(msg);
        if (seen.has(formatted)) continue;
        seen.add(formatted);
        bodies.push(formatted);
      }
      if (bodies.length > 0) {
        sections.push({ ctx: incidentContext(inc), bodies });
      }
    }

    const totalCount = sections.reduce((sum, s) => sum + s.bodies.length, 0);
    if (totalCount === 0) {
      return {
        count: 0,
        scannedCount: incidents.length,
        sections: [],
        primaryCtx: incidents[0] ? incidentContext(incidents[0]) : null,
        text: '',
      };
    }

    const primaryCtx = sections[0].ctx;
    const headerLines = [
      `Acumatica Trace — ${totalCount} exception(s)`,
      `Scanned ${incidents.length} request(s); ${sections.length} had exceptions (source: trace telemetry)`,
    ];
    if (str(data.version)) headerLines.push(`Acumatica Version: ${str(data.version)}`);
    if (str(data.customization)) headerLines.push(`Customizations: ${str(data.customization)}`);
    if (url) headerLines.push(`URL: ${url}`);
    headerLines.push(`Captured: ${capturedAt}`);

    let n = 0;
    const bodyText = sections
      .map(s => {
        const head = `=== Request — ${formatRowContext(s.ctx) || '(unknown request)'} ===`;
        const ex = s.bodies.map(b => `--- Exception ${++n} of ${totalCount} ---\n${b}`);
        return `${head}\n${ex.join('\n\n')}`;
      })
      .join('\n\n');

    return {
      count: totalCount,
      scannedCount: incidents.length,
      sections,
      primaryCtx,
      text: `${headerLines.join('\n')}\n\n${bodyText}`,
    };
  }

  function formatPerfMetrics(inc) {
    const parts = [];
    const dur = num(inc.duration);
    const srv = num(inc.serverTime);
    const cpu = num(inc.cpuTime);
    const sql = num(inc.sqlTime);
    const wait = num(inc.waitTime);
    const cnt = num(inc.sqlCount);
    const rows = num(inc.sqlRows);
    if (dur !== null) parts.push(`Total: ${dur} ms`);
    if (srv !== null) parts.push(`Server: ${srv} ms`);
    if (cpu !== null) parts.push(`CPU: ${cpu} ms`);
    if (sql !== null) parts.push(`SQL: ${sql} ms`);
    if (wait !== null && wait > 0) parts.push(`Wait: ${wait} ms`);
    if (cnt !== null) parts.push(`SQL Queries: ${cnt}`);
    if (rows !== null) parts.push(`SQL Rows: ${rows}`);
    return parts.join(' | ');
  }

  /**
   * Summarize request timing and slowest SQL queries across a telemetry
   * payload. Returns `{ requestCount, sqlSampleCount, primaryCtx, text }`
   * or null if `data` is invalid.
   */
  function extractPerformanceFromTelemetry(data, opts) {
    if (!data || !Array.isArray(data.incidents)) return null;
    const options = opts || {};
    const url = options.url || '';
    const capturedAt = options.capturedAt || new Date().toISOString();
    const maxSql = options.maxSqlSamples || DEFAULT_MAX_SQL_SAMPLES;
    const maxReq = options.maxRequests || DEFAULT_MAX_REQUESTS;
    const maxStackLines = options.maxStackLines || DEFAULT_STACK_LINES;
    const thresholds = sanitizeThresholds(options);
    const incidents = data.incidents;

    if (incidents.length === 0) {
      return { requestCount: 0, sqlSampleCount: 0, primaryCtx: null, text: '' };
    }

    const rankedRequests = incidents
      .map((inc, idx) => ({
        inc,
        idx,
        ctx: incidentContext(inc),
        sortMs: num(inc.duration) ?? num(inc.serverTime) ?? num(inc.sqlTime) ?? 0,
      }))
      .sort((a, b) => b.sortMs - a.sortMs);

    const allSql = [];
    for (const { inc, ctx } of rankedRequests) {
      const samples = Array.isArray(inc && inc.sqlSamples) ? inc.sqlSamples : [];
      for (const s of samples) {
        const time = num(s && s.time) ?? 0;
        const executions = num(s && s.executions) ?? 1;
        const rows = num(s && s.rows) ?? 0;
        const sqlText = str(s && s.sqlText);
        const tableList = str(s && s.tableList);
        if (!sqlText && !tableList && time === 0) continue;
        allSql.push({
          ctx,
          time,
          executions,
          rows,
          tableList,
          sqlText,
          stackTrace: trimStack(s && s.stackTrace, maxStackLines),
        });
      }
    }

    allSql.sort((a, b) => (b.time - a.time) || (b.executions - a.executions) || (b.rows - a.rows));
    const topSql = allSql.slice(0, maxSql);
    const topReq = rankedRequests.slice(0, maxReq);
    const primaryCtx = rankedRequests[0].ctx;

    const totalSqlMs = allSql.reduce((sum, s) => sum + s.time, 0);
    const nPlusOneCount = allSql.filter(s => s.executions >= thresholds.nPlusOneExecutions).length;
    const slowSqlCount = thresholds.slowSqlMs > 0
      ? allSql.filter(s => s.time >= thresholds.slowSqlMs).length
      : 0;

    const headerLines = [
      `Acumatica Trace Performance & SQL Summary — ${incidents.length} request(s), ${allSql.length} SQL sample(s)`,
    ];
    if (str(data.version)) headerLines.push(`Acumatica Version: ${str(data.version)}`);
    if (str(data.customization)) headerLines.push(`Customizations: ${str(data.customization)}`);
    if (allSql.length > 0) {
      const notes = [];
      if (slowSqlCount > 0) notes.push(`${slowSqlCount} slow query sample(s) (>=${thresholds.slowSqlMs} ms)`);
      if (nPlusOneCount > 0) notes.push(`${nPlusOneCount} repeated query group(s) (>=${thresholds.nPlusOneExecutions}x)`);
      const extra = notes.length ? ` | ${notes.join(' | ')}` : '';
      headerLines.push(`Sampled SQL Time Total: ${Math.round(totalSqlMs)} ms${extra}`);
    }
    if (url) headerLines.push(`URL: ${url}`);
    headerLines.push(`Captured: ${capturedAt}`);

    const sections = [];

    const reqLines = topReq.map((r, i) => {
      const label = [r.ctx.screenId || '(no screen)', r.ctx.requestType, r.ctx.command].filter(Boolean).join(' · ');
      const perf = formatPerfMetrics(r.inc);
      const issues = r.ctx.issues > 0 ? ` | Issues: ${r.ctx.issues}` : '';
      return `${i + 1}. ${label}${perf ? ` — ${perf}` : ''}${issues}`;
    });
    sections.push(`=== Slowest Requests (top ${topReq.length} of ${incidents.length}) ===\n${reqLines.join('\n')}`);

    if (topSql.length > 0) {
      const sqlBlocks = topSql.map((s, i) => {
        const reqLabel = [s.ctx.screenId || '(no screen)', s.ctx.command].filter(Boolean).join(' · ');
        const flagParts = [];
        if (s.executions >= thresholds.nPlusOneExecutions) flagParts.push('[HIGH EXECUTIONS / POSSIBLE N+1]');
        if (thresholds.slowSqlMs > 0 && s.time >= thresholds.slowSqlMs) flagParts.push(`[SLOW >=${thresholds.slowSqlMs}ms]`);
        const flag = flagParts.length ? ' ' + flagParts.join(' ') : '';
        const meta = [
          `--- SQL #${i + 1} of ${topSql.length} (${s.time} ms, ${s.executions} exec, ${s.rows} row(s))${flag} ---`,
          `Request: ${reqLabel}`,
          s.tableList ? `Tables: ${s.tableList}` : '',
          s.sqlText ? `SQL:\n${s.sqlText}` : '',
          s.stackTrace ? `Stack Trace:\n${s.stackTrace}` : '',
        ].filter(Boolean);
        return meta.join('\n');
      });
      sections.push(`=== Slowest SQL Queries (top ${topSql.length} of ${allSql.length}) ===\n\n${sqlBlocks.join('\n\n')}`);
    } else {
      sections.push('=== SQL Queries ===\nNo SQL samples were recorded in this trace. (Enable SQL profiling on Request Profiler SM205070 if needed.)');
    }

    return {
      requestCount: incidents.length,
      sqlSampleCount: allSql.length,
      nPlusOneCount,
      slowSqlCount,
      thresholds,
      primaryCtx,
      text: `${headerLines.join('\n')}\n\n${sections.join('\n\n')}`,
    };
  }

  const PERF_AI_PROMPT =
    'I captured the Acumatica request performance and SQL trace below (primary screen: {screenId}, command: {command}). ' +
    'Identify the main performance bottlenecks — such as slow SQL queries, missing indexes, N+1 loops inside row events or graph extensions, or excessive row counts — ' +
    'point out whether the stack traces indicate standard Acumatica code or a customization, and suggest the highest-impact fixes first.';

  function formatPerformanceForAi(perf) {
    const ctx = (perf && perf.primaryCtx) || {};
    const prompt = PERF_AI_PROMPT
      .replace(/\{screenId\}/g, ctx.screenId || 'unknown')
      .replace(/\{command\}/g, ctx.command || 'unknown');
    return `${prompt}\n\n${perf.text}`;
  }

  // ---------- enterprise AI redaction ----------
  // Strips hostnames/tenants/record query params, emails, GUIDs, IPv4s,
  // labeled user/company/key metadata, and SQL string literals locally before
  // copying for AI — preserving exception types, Screen IDs, SQL tables and
  // columns, timings, execution counts, and C# stack frames.

  function redactUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '[URL]';
      const cleanedPath = u.pathname.replace(/\/\(W\(\d+\)\)/gi, '');
      const screenId = u.searchParams.get('ScreenId') || u.searchParams.get('screenId');
      const query = screenId && /^[A-Za-z0-9]{8}$/.test(screenId) ? `?ScreenId=${screenId.toUpperCase()}` : '';
      return `${u.protocol}//[HOST]${cleanedPath}${query}`;
    } catch (e) {
      return '[URL]';
    }
  }

  function redactForAi(inputText) {
    let text = String(inputText == null ? '' : inputText);
    const counts = { urls: 0, emails: 0, guids: 0, ips: 0, sqlLiterals: 0, metadata: 0 };

    const makeMap = prefix => {
      const map = new Map();
      return key => {
        const norm = key.toLowerCase();
        if (!map.has(norm)) map.set(norm, `${prefix}_${map.size + 1}`);
        return map.get(norm);
      };
    };
    const userId = makeMap('USER');
    const tenantId = makeMap('TENANT');
    const guidId = makeMap('GUID');

    // 1. Labeled metadata lines (User, Company, CompanyID, Record Keys, DAC Descriptor values).
    text = text.replace(/^(\s*(?:User(?:Name)?|Username)\s*:\s*)(.+)$/gim, (_, pre, val) => {
      const clean = val.trim();
      if (!clean || /^USER_\d+$/i.test(clean)) return pre + val;
      counts.metadata++;
      return pre + userId(clean);
    });
    text = text.replace(/^(\s*(?:Company(?:Name|ID)?|Tenant)\s*:\s*)(.+)$/gim, (_, pre, val) => {
      const clean = val.trim();
      if (!clean || /^TENANT_\d+$/i.test(clean)) return pre + val;
      counts.metadata++;
      return pre + tenantId(clean);
    });
    text = text.replace(/^(\s*(?:Record\s+)?Keys\s*:\s*)(.+)$/gim, (_, pre, val) => {
      if (!val.trim()) return pre + val;
      counts.metadata++;
      return pre + '[REDACTED_KEYS]';
    });

    // 2. HTTP(S) URLs — keep path & ScreenId, drop host, (W(n)), CompanyID and record params.
    // Supports nested parentheses inside Acumatica paths like /(W(12))/ while stopping before a wrapping ")".
    text = text.replace(/https?:\/\/(?:[^\s"'<>()\[\]]|\([^()\s"'<>]*(?:\([^()\s"'<>]*\)[^()\s"'<>]*)*\))+/gi, match => {
      counts.urls++;
      return redactUrl(match);
    });

    // 3. Email addresses -> consistent USER_N pseudonyms.
    text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, match => {
      counts.emails++;
      return userId(match);
    });

    // 4. GUIDs -> consistent GUID_N pseudonyms.
    text = text.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, match => {
      counts.guids++;
      return guidId(match);
    });

    // 5. IPv4 addresses -> [IP].
    text = text.replace(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, () => {
      counts.ips++;
      return '[IP]';
    });

    // 6. SQL string literals (N'...' or '...') -> '<STR>' (preserves empty '' and SQL structure).
    text = text.replace(/(^|[^A-Za-z0-9_])N?'((?:''|[^'\r\n])+)'/g, (match, pre, inner) => {
      // Keep tiny 1-2 char flag/type codes like 'Y', 'N', 'SO', 'AP' that carry schema meaning.
      if (inner.length <= 2 && /^[A-Z0-9]+$/.test(inner)) return match;
      counts.sqlLiterals++;
      return `${pre}'<STR>'`;
    });

    const total = counts.urls + counts.emails + counts.guids + counts.ips + counts.sqlLiterals + counts.metadata;
    const summaryParts = [
      counts.urls ? `${counts.urls} URL${counts.urls === 1 ? '' : 's'}` : '',
      counts.emails ? `${counts.emails} email${counts.emails === 1 ? '' : 's'}` : '',
      counts.metadata ? `${counts.metadata} metadata field${counts.metadata === 1 ? '' : 's'}` : '',
      counts.guids ? `${counts.guids} GUID${counts.guids === 1 ? '' : 's'}` : '',
      counts.ips ? `${counts.ips} IP${counts.ips === 1 ? '' : 's'}` : '',
      counts.sqlLiterals ? `${counts.sqlLiterals} literal${counts.sqlLiterals === 1 ? '' : 's'}` : '',
    ].filter(Boolean);
    const note = total
      ? `[Redacted locally for AI: ${summaryParts.join(', ')} masked]`
      : '[Redacted locally for AI: no sensitive patterns detected]';

    return {
      text: `${note}\n\n${text}`,
      counts,
      total,
      note,
    };
  }

  // ---------- formula-safe CSV export ----------
  function csvCell(value) {
    let s = value == null ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function telemetryCsvFilename(data, now) {
    const d = now instanceof Date ? now : new Date();
    const stamp = d.toISOString().slice(0, 10);
    const firstScreen = (data && Array.isArray(data.incidents) && data.incidents.find(i => str(i && i.screenId)))
      ? str(data.incidents.find(i => str(i && i.screenId)).screenId)
      : 'trace';
    const safe = firstScreen.replace(/[^A-Za-z0-9_-]/g, '') || 'trace';
    return `acumatica-trace-${safe}-${stamp}.csv`;
  }

  /**
   * Build a formula-safe RFC 4180 CSV containing all exceptions and SQL samples
   * from a telemetry payload, applying configured slowSqlMs & nPlusOneExecutions
   * thresholds for the Flags column.
   */
  function extractCsvFromTelemetry(data, opts) {
    if (!data || !Array.isArray(data.incidents)) return null;
    const options = opts || {};
    const thresholds = sanitizeThresholds(options);
    const maxStackLines = options.maxStackLines || DEFAULT_STACK_LINES;
    const headers = [
      'Type',
      'Screen ID',
      'Request Type',
      'Command',
      'Started',
      'Request Duration (ms)',
      'SQL Time (ms)',
      'Executions',
      'Rows',
      'Flags',
      'Exception Type / Tables',
      'Message / SQL',
      'Stack Trace',
    ];

    const rows = [];
    let exceptionCount = 0;
    let sqlCount = 0;

    for (const inc of data.incidents) {
      const ctx = incidentContext(inc);
      const msgs = Array.isArray(inc && inc.messages) ? inc.messages : [];
      const seenEx = new Set();
      for (const msg of msgs) {
        if (!isExceptionMessage(msg)) continue;
        const key = `${str(msg.exceptionType)}|${str(msg.message)}|${str(msg.stackTrace)}`;
        if (seenEx.has(key)) continue;
        seenEx.add(key);
        exceptionCount++;
        const exType = str(msg.exceptionType) || str(msg.eventType) || '(unknown exception)';
        const dac = str(msg.dacDescriptorInfo);
        const msgText = dac ? `[${dac}] ${str(msg.message)}`.trim() : str(msg.message);
        rows.push([
          'Exception',
          ctx.screenId,
          ctx.requestType,
          ctx.command,
          str(msg.startTime) || ctx.startTime,
          ctx.duration,
          '',
          num(msg.count) ?? 1,
          '',
          'Exception',
          exType,
          msgText,
          trimStack(msg.stackTrace, maxStackLines),
        ]);
      }

      const samples = Array.isArray(inc && inc.sqlSamples) ? inc.sqlSamples : [];
      for (const s of samples) {
        const time = num(s && s.time) ?? 0;
        const executions = num(s && s.executions) ?? 1;
        const rowCount = num(s && s.rows) ?? 0;
        const sqlText = str(s && s.sqlText);
        const tableList = str(s && s.tableList);
        if (!sqlText && !tableList && time === 0) continue;
        sqlCount++;
        const flags = [];
        if (executions >= thresholds.nPlusOneExecutions) flags.push(`N+1 (>=${thresholds.nPlusOneExecutions}x)`);
        if (thresholds.slowSqlMs > 0 && time >= thresholds.slowSqlMs) flags.push(`Slow (>=${thresholds.slowSqlMs}ms)`);
        rows.push([
          'SQL',
          ctx.screenId,
          ctx.requestType,
          ctx.command,
          ctx.startTime,
          ctx.duration,
          time,
          executions,
          rowCount,
          flags.join('; '),
          tableList,
          sqlText,
          trimStack(s && s.stackTrace, maxStackLines),
        ]);
      }
    }

    const lines = [headers.map(csvCell).join(',')].concat(
      rows.map(r => r.map(csvCell).join(','))
    );
    return {
      rowCount: rows.length,
      exceptionCount,
      sqlCount,
      thresholds,
      filename: telemetryCsvFilename(data, options.now),
      csv: lines.join('\r\n') + '\r\n',
    };
  }

  AcuTrace.telemetry = {
    telemetryUrlFor,
    incidentContext,
    formatRowContext,
    isExceptionMessage,
    formatExceptionMessage,
    extractExceptionsFromTelemetry,
    extractPerformanceFromTelemetry,
    formatPerformanceForAi,
    extractCsvFromTelemetry,
    telemetryCsvFilename,
    csvCell,
    sanitizeThresholds,
    redactUrl,
    redactForAi,
    PERF_AI_PROMPT,
    DEFAULT_SLOW_SQL_MS,
    N_PLUS_ONE_EXECUTIONS,
  };
});
