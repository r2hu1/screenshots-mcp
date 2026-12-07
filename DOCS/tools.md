# Tool reference

Ten tools exist. Seven are always registered. Three are opt-in and absent from `tools/list` when disabled.

Every successful result carries JSON metadata in a `text` block. Screenshot tools add an `image` block unless `saveToDisk: true`. Failures are `isError: true` with one text block:

```
blocked_url: Blocked scheme "file:". Hint: Only http and https URLs are allowed.
```

## Common capture parameters

Accepted by `screenshot_url`, `screenshot_element` and (where noted) `screenshot_html`.

| Parameter | Type | Default | Notes |
| --- | --- | --- | --- |
| `viewport.width` | integer 64–10000 | `1280` | CSS pixels; rejected if above server limit |
| `viewport.height` | integer 64–10000 | `800` | CSS pixels; rejected if above server limit |
| `viewport.deviceScaleFactor` | number 1–4 | `1` | Scales output pixels |
| `format` | `jpeg\|png\|webp` | config `jpeg` | |
| `quality` | integer 1–100 | config `70` | JPEG/WebP; PNG uses it for palette effort |
| `fullPage` | boolean | tool-specific | `screenshot_url`: false; `screenshot_html`: true; accepted but ignored by `screenshot_element` |
| `waitUntil` | `load\|domcontentloaded\|networkidle\|commit` | `load` | `screenshot_url` and `screenshot_element`; `screenshot_html` uses `load` |
| `waitForSelector` | string | none | Waits for visible element after navigation |
| `delayMs` | integer 0–60000 | `0` | Capped by `limits.maxDelayMs` (5000) |
| `timeoutMs` | integer 1000–180000 | config `30000` | Hard call deadline |
| `colorScheme` | `light\|dark\|no-preference` | none | Emulated `prefers-color-scheme` |
| `userAgent` | string 1–512 chars | browser default | `screenshot_url`/`screenshot_element` only |
| `headers` | object of strings | none | Extra headers for every request |
| `cookies` | array, max 50 | none | Each cookie needs `domain` or `url`; otherwise the page URL is used |
| `saveToDisk` | boolean | `false` | Returns `savedPath` instead of image bytes |

Cookie fields: `name` (required), `value` (required), `domain`, `path`, `url`, `expires`, `httpOnly`, `secure`, `sameSite` (`Strict|Lax|None`). Unknown cookie fields are rejected.

Viewport limits are checked against the configured maximum; they are not silently clamped.

Timeout semantics: the deadline is set when the call enters the queue, not when execution starts. Queue wait therefore counts toward `timeoutMs`.

---

## `screenshot_url`

Capture an `http`/`https` page.

| Parameter | Type | Required | Default |
| --- | --- | --- | --- |
| `url` | absolute http(s) URL | yes | — |
| common capture parameters | — | no | see above |
| `fullPage` | boolean | no | `false` |

Returns metadata:

```json
{
  "ok": true,
  "width": 1440,
  "height": 900,
  "format": "jpeg",
  "bytes": 57536,
  "mimeType": "image/jpeg",
  "savedPath": "/home/me/.screenshot-mcp/screenshots/shot-...jpg",
  "url": "https://example.com/",
  "title": "Example Domain",
  "truncated": false,
  "viewport": { "width": 1440, "height": 900, "deviceScaleFactor": 1 }
}
```

- `savedPath` appears only when saving.
- `title` can be absent if the page closes during capture.
- `truncated` is true when a full-page capture exceeded `maxFullPageHeight`.
- The final URL after redirects is re-checked by the SSRF guard.

Example:

```json
{
  "url": "https://example.com",
  "viewport": { "width": 1440, "height": 900 },
  "waitUntil": "networkidle",
  "delayMs": 2000
}
```

---

## `screenshot_element`

Capture the first element matching a CSS selector.

| Parameter | Type | Required | Default |
| --- | --- | --- | --- |
| `url` | absolute http(s) URL | yes | — |
| `selector` | CSS selector | yes | — |
| `padding` | integer 0–200 | no | `0` |
| `hide` | string[] max 100 | no | — |
| `mask` | string[] max 100 | no | — |
| common capture parameters | — | no | see above |

Behavior:

- Waits up to 10 s (or `timeoutMs - 500`, whichever is smaller) for the element to be visible.
- `hide` sets `visibility: hidden` on all matches before capture.
- `mask` passes selectors to Playwright's mask option, which covers them with an opaque box.
- `padding` expands the clip box and clamps it to the document bounds.

Returns metadata:

```json
{
  "ok": true,
  "width": 232,
  "height": 132,
  "format": "jpeg",
  "bytes": 8123,
  "mimeType": "image/jpeg",
  "url": "https://example.com/",
  "selector": "#card",
  "padding": 10,
  "element": { "width": 200, "height": 100 }
}
```

`element` is the bounding box before padding; output dimensions include padding.

Missing element:

```
selector_not_found: Selector "#missing" not found or not visible.
Hint: Inspect the page with page_text, or wait for it explicitly.
```

---

## `screenshot_html`

Render a raw HTML string with `page.setContent`, then capture.

| Parameter | Type | Required | Default |
| --- | --- | --- | --- |
| `html` | string | yes | — |
| `waitForSelector` | string | no | — |
| `delayMs` | integer 0–60000 | no | `0` |
| `timeoutMs` | integer 1000–180000 | no | config |
| `viewport` | object | no | `1280x800` |
| `format` | `jpeg\|png\|webp` | no | config |
| `quality` | integer 1–100 | no | config |
| `fullPage` | boolean | no | `true` |
| `colorScheme` | enum | no | — |
| `saveToDisk` | boolean | no | `false` |

Notes:

- `html` is capped by `limits.maxHtmlBytes` (default 2,000,000 bytes).
- Subresources such as images, fonts, scripts and CSS still go through the SSRF guard.
- `headers`, `cookies`, `userAgent` and `waitUntil` are not accepted; content is set with `load`.
- Full page is the default because generated cards often need the whole document.

Returns metadata with `source: "html"`, plus `truncated`, `viewport`, dimensions and bytes.

---

## `page_text`

Return visible text without an image.

| Parameter | Type | Required | Default |
| --- | --- | --- | --- |
| `url` | absolute http(s) URL | yes | — |
| `selector` | CSS selector | no | body |
| `maxChars` | integer 100–100000 | no | `20000` |
| `waitForSelector` | string | no | — |
| `delayMs` | integer 0–60000 | no | `0` |
| `timeoutMs` | integer 1000–180000 | no | config |

Result content has two text blocks:

1. JSON metadata
2. The text itself

```json
{
  "ok": true,
  "url": "https://example.com/",
  "title": "Example Domain",
  "chars": 125,
  "truncated": false,
  "selector": "main"
}
```

If `chars` exceeds `maxChars`, the second block ends with `…[truncated]` and metadata sets `truncated: true`. A missing selector returns `selector_not_found`.

Use this before screenshotting when the agent only needs to read the page. It avoids image tokens entirely.

---

## `browser_start`

No parameters. Launches the shared browser if it is not running.

```json
{
  "ok": true,
  "running": true,
  "pid": 12345,
  "browserVersion": "159.0.8154.6",
  "launchMs": 278,
  "alreadyRunning": false
}
```

- Idempotent when the browser is already connected.
- Goes through the normal queue and deadline.
- Resets the browser idle timer.

---

## `browser_stop`

Close the shared browser without stopping the MCP server.

| Parameter | Type | Required | Default |
| --- | --- | --- | --- |
| `force` | boolean | no | `false` |
| `drainMs` | integer 0–120000 | no | config `10000` |

Behavior:

- Without `force`, waits for active and queued jobs to finish, up to `drainMs`.
- If the drain times out, the browser is closed anyway and `force` is reported as true.
- With `force`, closes immediately and aborts captures.
- Concurrent calls share one in-flight stop.
- The next capture relaunches the browser.

```json
{
  "ok": true,
  "stopped": true,
  "wasRunning": true,
  "pid": 12345,
  "version": "159.0.8154.6",
  "force": false,
  "drained": true,
  "durationMs": 23
}
```

---

## `server_status`

No parameters. Does not launch the browser.

Returns:

```json
{
  "ok": true,
  "running": true,
  "pid": 49020,
  "version": "0.1.0",
  "transport": "http",
  "uptimeMs": 453,
  "shuttingDown": false,
  "idleForMs": 120,
  "browserRunning": false,
  "browserPid": null,
  "browserVersion": null,
  "activeJobs": 0,
  "queuedJobs": 0,
  "totalCalls": 3,
  "totalErrors": 0,
  "bytesReturned": 91234,
  "lastError": null,
  "config": {
    "http": { "host": "127.0.0.1", "port": 7331 },
    "browser": { "executablePath": null, "channel": null, "headless": true, "idleMs": 60000 },
    "limits": {
      "concurrency": 2,
      "queueMax": 50,
      "callTimeoutMs": 30000,
      "maxViewportWidth": 3840,
      "maxViewportHeight": 2160,
      "maxFullPageHeight": 20000,
      "maxOutputBytes": 4000000,
      "maxDimension": 2048,
      "maxDelayMs": 5000,
      "maxHtmlBytes": 2000000
    },
    "fetch": { "allowPrivateNetwork": false, "allowedDomains": [], "deniedDomains": [] },
    "features": { "allowShutdown": false, "enableDesktop": false, "saveToDisk": true },
    "capture": { "defaultFormat": "jpeg", "defaultQuality": 70 },
    "serverIdleExitMs": 0,
    "drainMs": 10000,
    "logLevel": "warn"
  }
}
```

`config` excludes the token, `stateDir` and `outputDir`. `lastError` contains `{code, message, at}` from the most recent failed call. `bytesReturned` is an estimate of result payload size.

---

## `screenshot_desktop` (opt-in)

Registered only with `ENABLE_DESKTOP=1` or `screenshot_mcp_enable_desktop`.

| Parameter | Type | Required | Default |
| --- | --- | --- | --- |
| `mode` | `screen\|display\|window` | yes | — |
| `display` | integer 1–16 | for `mode=display` | `1` |
| `window` | string | no | — |
| `format` | `jpeg\|png\|webp` | no | config |
| `quality` | integer 1–100 | no | config |
| `timeoutMs` | integer 1000–180000 | no | config |
| `saveToDisk` | boolean | no | `false` |

Platform implementations:

| OS | Capture | Display list |
| --- | --- | --- |
| macOS | `screencapture -x -t png`, optional `-D <index>` | `system_profiler SPDisplaysDataType` |
| Linux | `import -window root`, `scrot -o`, or `gnome-screenshot -f` | `xrandr --query` |
| Windows | PowerShell `System.Windows.Forms` + .NET screen capture | PowerShell `Screen.AllScreens` |

`window` mode returns `unsupported` on all platforms. Use `screen` or `display`.

Requirements: an interactive desktop session and OS screen-recording permission. Headless servers, SSH sessions without a display, and locked screens may fail with `browser_failed`.

---

## `list_displays` (opt-in)

Registered with the desktop tools. Returns:

```json
{
  "ok": true,
  "displays": [
    { "index": 1, "id": "display-1", "name": "Built-in Retina Display", "width": 1728, "height": 1117, "primary": true }
  ],
  "count": 1
}
```

On Linux, `id` and `name` are the `xrandr` output name. On Windows, both are the device name. Resolution can be `0` when the platform does not report it.

---

## `server_shutdown` (opt-in)

Registered only with `ALLOW_SHUTDOWN=1` or `SCREENSHOT_MCP_ALLOW_SHUTDOWN=1`.

No parameters. Returns immediately:

```json
{
  "ok": true,
  "shuttingDown": true,
  "note": "Draining in-flight jobs, then exiting. Clients will see the connection close."
}
```

The process exits 200 ms later, after draining up to `drainMs`. For stdio clients this appears as a disconnect. A daemon that exits this way removes its state file and leaves the server stopped.

---

## Error codes

| Code | Meaning | Typical fix |
| --- | --- | --- |
| `invalid_input` | Bad URL syntax, oversized HTML, invalid cookie | Fix the argument |
| `blocked_url` | Scheme, host, domain policy or IP blocked | Change URL, allow list, or private-network flag |
| `navigation_failed` | DNS, connection or navigation error | Check URL and network |
| `timeout` | Deadline exceeded, including queue wait | Raise `timeoutMs` or simplify the page |
| `selector_not_found` | Element absent, hidden or zero-sized | Check selector; use `page_text` |
| `queue_full` | Wait queue is full | Retry or raise `queueMax`/`concurrency` |
| `shutting_down` | Server is draining | Retry after restart |
| `browser_failed` | Launch, crash or desktop capture failure | Check browser install and logs |
| `output_too_large` | Image still over byte cap after 10 attempts | Lower quality, shrink viewport, use JPEG or `saveToDisk` |
| `unsupported` | Feature unavailable on this platform | Use a supported mode |
| `config` | Invalid config or CLI values | Fix env/file/flag |
| `internal` | Unexpected failure | Check daemon log; report with URL |

Error messages are single-line, capped at 300 characters. Stacks are logged, not returned.

---

## Result sizes and saving

Inline image results are base64, which is roughly 33% larger than the file. For large screenshots, set `saveToDisk: true`; the image block is omitted and only the path is returned.

Saved files:

- Directory: `outputDir`, created recursively with mode `0700`
- File: `shot-<ISO timestamp>-<8 hex>.<jpg|png|webp>`, mode `0600`
- No cleanup policy: files persist until you delete them

`saveToDisk` returns inline bytes if `features.saveToDisk` is false. The server logs a warning; it does not return an error.
