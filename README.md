# Acumatica Trace Copier

Browser extension that captures Acumatica trace exceptions (or any panel) and copies clean text to the clipboard for pasting into Claude or any AI assistant for debugging.

Built and supported by Acugen Consulting, an Acumatica Services Partner. Not an Acumatica product.

## Install

### Chrome

[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/acumatica-trace-copier/emccpcookggdgpihjoniaajoknmlhhmb)

**From source (developer mode):**

1. Clone or download this repo.
2. Open `chrome://extensions`
3. Enable **Developer mode** (top right)
4. Click **Load unpacked** and select the repo folder

**Packaged zip:** grab the latest `acumatica-trace-copier-chrome-vX.Y.Z.zip` from [Releases](../../releases), unzip it, then follow the same "Load unpacked" steps pointing at the unzipped folder.

### Microsoft Edge

[Install from Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/acumatica-trace-copier/eoogiibhkdmpiidnnldnbnpodphpmnmb)

**From source (developer mode):**

1. Clone or download this repo.
2. Open `edge://extensions`
3. Enable **Developer mode** (left-hand panel)
4. Click **Load unpacked** and select the repo folder

**Packaged zip:** grab the latest `acumatica-trace-copier-edge-vX.Y.Z.zip` from [Releases](../../releases), unzip it, then follow the same "Load unpacked" steps.

Edge is Chromium, and every extension API this uses (`storage`, `runtime`, `tabs`, `action`) is on [Edge's supported API list](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/api-support), so the Edge package is byte-identical to the Chrome one. It ships as its own artifact purely so each store submission has an unambiguous file — the repo root loads directly in Edge too.

### Firefox

[Install from Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/acumatica-trace-copier/)

**From source:** run the [build](#building), then open `about:debugging` → **This Firefox** → **Load Temporary Add-on** and select `dist\firefox\manifest.json`. Note that a temporary add-on is removed when Firefox restarts.

Load `dist\firefox\`, **not the repo root** — see the note under [Building](#building) for why.

## Building

You don't need a build to run this in Chrome or Edge — the repo root is the source of truth and is Chrome-shaped, so **Load unpacked** on the repo folder works as-is in both. The build is for producing release zips, and for Firefox.

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\build.ps1
```

That stages `dist\chrome\`, `dist\edge\` and `dist\firefox\` and zips each. Use `-Browser chrome|edge|firefox|all` to build a single target, and `-NoZip` to stage the folders without zipping while iterating.

The `-ExecutionPolicy Bypass` is per-invocation and changes nothing on your machine. Windows blocks unsigned scripts under the default `Restricted` policy, and a script cloned or downloaded from GitHub carries a mark-of-the-web that `RemoteSigned` blocks too — so this form is the one that works everywhere without you having to loosen a machine-wide security setting.

Every `.js`, `.css` and `.html` file is identical in all three builds. The only difference is the manifest: Firefox requires a `browser_specific_settings.gecko` block, which Chrome and Edge report as an unrecognized key. The script injects it into the Firefox build only, so there is one manifest to maintain and the three builds cannot drift. Don't add that key to the root manifest by hand — the build script refuses to run if it finds one.

The Edge build gets the root manifest verbatim, and is gated on the two things Microsoft's [porting guide](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/port-chrome-extension) says will fail Edge certification: an `update_url` key, and the word "Chrome" in the extension `name` or `description` (Partner Center copies both fields straight into the store listing, where they're read-only). Neither is present today; the build refuses to produce an Edge package if either appears, and only the Edge target is gated.

> **Load `dist\firefox\` in Firefox, not the repo root.** The root manifest has no add-on ID, and Firefox keys `storage.sync` on that ID — the extension will load and appear to work, but your saved AI prompt will silently fail to persist.

The Firefox build also carries a `data_collection_permissions` declaration of `none`, which addons.mozilla.org requires, and a floor of Firefox 140 — the release that introduced support for that key.

Desktop Firefox only. There is deliberately no `gecko_android` key, the absence of which is what marks an add-on desktop-only on AMO: the floating button over a trace grid is a desktop-shaped UX and it has never been tested on Firefox for Android.

## Use

On an Acumatica trace page (`Scripts/Trace/index.html`, Classic `Error.aspx`, or any page matching trace markers), a floating button appears bottom-right:

- **📋 Copy Exceptions** — reads every exception across all recorded requests (including first-chance exceptions) and copies them grouped per request, along with the Acumatica version and published customization names when exposed by the trace.
- **🤖 Copy for AI** — same as above, prepending your configurable AI prompt so the result is ready to paste straight into Claude or any AI assistant.
- **🐢 Copy SQL / Perf** — summarizes the slowest requests (Total, Server, CPU, SQL, Wait time, query & row counts) and the slowest SQL queries with table lists, SQL statements, configurable slow-SQL & N+1 execution flags, and trimmed C# stack traces. The toolbar popup also offers **⚡ Copy Perf for AI**.
- **⬇ Export CSV** — downloads a formula-safe CSV of all captured exceptions and SQL samples directly from browser memory for performance-tuning tickets and spreadsheets.
- **🎯 Pick element** — crosshair mode; click any panel (Messages tab, SQL tab, a single exception card, an iframe body, etc.) to copy just that element's text. Press Esc to cancel.

The toolbar icon opens the same actions as a popup, useful if the floating button was dismissed or the trace panel is inside an iframe.

### How trace capture works

On the Modern Acumatica Trace screen (`Scripts/Trace/index.html`), `bridge.js` reads the structured telemetry JSON already loaded into browser memory by Acumatica's `<trace-view>` component (or `window.telemetryData` for exported HTML traces) — instant, zero extra server round-trips, and no 40-row cap. If in-memory data isn't found, it falls back to one same-origin read of `apiweb/telemetry`, and on Classic `Error.aspx` / older builds it falls back to the DOM/row-sweep extractor.

### Request context

Every copied trace header includes the Acumatica version, published customization names (when present in telemetry), and per-request screen ID, request type, command, start time, and duration.

### AI prompt settings

Open **⚙️ AI prompt settings** from the popup (or the extension's options page — it opens in its own tab). Choose one of the built-in presets or write your own prompt; a clipboard preview below the box shows the prompt with sample values filled in, and the chips insert a placeholder at the cursor. The page shares its layout with the Acumatica Developer Toolkit's options page and offers the same System/Light/Dark appearance choice.

Placeholders are filled in from the trace page at copy time:

| Placeholder | Filled with |
|---|---|
| `{screenId}` | Acumatica screen ID, e.g. `SO301000` |
| `{command}` | The action that ran, e.g. `RecalculatePackages` |
| `{requestType}` | Request type, e.g. `Screen` |
| `{count}` | Number of exceptions captured |
| `{url}` | The page URL |

The prompt, performance thresholds, and preferences are saved via `storage.sync`, so they follow you across profiles signed into the same account — a Google account in Chrome, a Microsoft account in Edge, a Firefox Account in Firefox.

### Enterprise managed policy (`storage.managed`)

**Redact sensitive data for AI** is opt-in (off by default). IT administrators deploying across Chrome, Edge, or Firefox can lock redaction on by configuring browser managed storage with:

```json
{
  "redactForAi": true
}
```

When enforced by managed policy, the redaction toggle is locked on in both the popup and options page.

## How detection works

Acumatica's trace panel is an Aurelia app. Exception blocks are `<message-item>` custom elements marked with a `.label-exception` span; field values live in `<pre>` tags next to label text in `td.caption`. The extension targets that structure directly rather than guessing CSS classes, with a generic text-based fallback for older/different markup versions. If a future layout change ever breaks auto-detection, "Pick element" always works as a manual fallback.

Clipboard write tries the modern Clipboard API first, falling back to `document.execCommand('copy')` for reliability when triggered from the popup.

## Privacy

See [PRIVACY.md](PRIVACY.md). Short version: nothing is collected, stored, or transmitted anywhere — all processing is local to your browser.

## License

[MIT](LICENSE)

## Also from Acugen Consulting

- [Acumatica Power Tools](https://github.com/alconroy/acumatica-power-tools): inspect fields, label environments, jump to developer screens, run upgrade tests and inspect customization packages on any Acumatica site. Free for Chrome, Edge and Firefox.
- [Acumatica Audit Trail Analyzer](https://github.com/alconroy/acumatica-audit-trail-analyzer): your audit trail, in English. Free for Chrome, Edge and Firefox.
- [Lumi for Acumatica](https://www.acugenconsulting.com/products/lumi): see what matters, instantly. A licensed product for Acumatica, with a free 30-day trial.
