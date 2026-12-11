## Privacy Policy — Acumatica Trace Copier

Last updated: 2026-12-11

This extension does not collect, transmit, or share any user data, browsing history, or page content with any server, developer, or third party.

- All processing happens locally in your browser.
- The only action the extension takes is reading trace data from the current Acumatica trace page (when you click "Copy Exceptions", "Copy for AI", "Copy SQL / Perf", "Export CSV", or use "Pick element") and writing formatted text to your local clipboard or downloading a local CSV file directly from browser memory.
- On the Modern Acumatica Trace screen, the extension first reads the trace JSON already loaded into browser memory by the page itself (making no network request). If in-memory data is not available, clicking a copy or export button falls back to a single read-only, same-origin GET request to your own Acumatica site's `apiweb/telemetry` endpoint — the same endpoint the Trace screen itself loads — using your existing browser session. Nothing is ever sent to the developer or any third party.
- When **Redact sensitive data for AI** is enabled (off by default, or enforced by your IT administrator via browser managed policy `chrome.storage.managed`), the extension masks site hostnames, window/tenant/record URL parameters, usernames, email addresses, company/tenant labels, record keys, GUIDs, IPv4 addresses, and SQL string literals locally before writing **Copy for AI** or **Copy Perf for AI** text to your clipboard.
- The only things stored are your own AI prompt template, your **Redact sensitive data for AI** preference, your Slow SQL / N+1 thresholds, and your light/dark appearance choice, kept in the browser's own extension storage (`chrome.storage.sync`, synced by your browser across your own signed-in profiles: a Google account in Chrome, a Microsoft account in Microsoft Edge, a Firefox Account in Firefox). The extension may also read optional read-only enterprise policy settings from `chrome.storage.managed` if configured by your IT administrator. No trace content or browsing activity is ever stored.
- No external network requests, analytics, tracking, or telemetry of any kind are included. Firefox declares `data_collection_permissions: none`.

Host page access (`<all_urls>`) is used only so the floating "Copy Exceptions" button can detect and appear on Acumatica trace pages automatically; it is not used to read or transmit data from other sites.

Built and supported by Acugen Consulting, an Acumatica Services Partner. Not an Acumatica product, and not affiliated with, endorsed by, or sponsored by Acumatica, Inc.

Contact: support@acugenconsulting.com, or open an issue at https://github.com/alconroy/acumatica-trace-copier/issues
