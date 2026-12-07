# Agent usage

Practical call patterns for an MCP agent. The portable skill at [`skills/screenshot-mcp/SKILL.md`](../skills/screenshot-mcp/SKILL.md) condenses this page.

## Pick the transport

| Situation | Use |
| --- | --- |
| One client starts and stops the server | stdio: `serve` |
| Several clients, or the agent shell needs start/stop/status | HTTP daemon: `start --http` |
| Long-running agent that must free browser RAM between tasks | Daemon + `browser_stop` |
| Ephemeral one-shot task | stdio; the process exits when the client closes stdin |

For the daemon, the agent needs shell access to run `start`, `status` and `stop`. MCP tool calls alone cannot start a stopped process.

## Preflight

Before the first call:

```bash
node /path/to/screenshots-mcp/dist/bin/cli.js --version
node /path/to/screenshots-mcp/dist/bin/cli.js status --json
```

For stdio, the client owns the process; skip `status`.

If the first capture returns `browser_failed`, install a browser or set `SCREENSHOT_MCP_BROWSER_PATH`.

## Tool selection

| Goal | Tool | Why |
| --- | --- | --- |
| Read page content | `page_text` | No image tokens |
| Capture what a user sees | `screenshot_url` | Viewport is usually enough |
| Capture a component or card | `screenshot_element` | Small, focused output |
| Render generated markup | `screenshot_html` | No file or server needed |
| Keep a file for later | any screenshot tool + `saveToDisk` | Avoids base64 in context |
| Pre-warm before a burst | `browser_start` | Moves launch cost out of the first capture |
| Free RAM after a burst | `browser_stop` | Server and MCP connection stay alive |
| Diagnose queue or failures | `server_status` | Counters, last error, redacted config |

## Recipes

### Screenshot a public page

```json
{
  "url": "https://example.com",
  "viewport": { "width": 1440, "height": 900 },
  "fullPage": false
}
```

Use `fullPage: true` only when the whole document matters. The height is capped at 20,000 px and may be downscaled to the 2,048 px maximum edge.

### Wait for a client-rendered page

```json
{
  "url": "https://example.com",
  "waitUntil": "networkidle",
  "delayMs": 2000
}
```

`load` can fire before hydration, font loading or entrance animations finish. Playwright disables CSS animations during capture, but JavaScript-driven visibility still needs `waitUntil` and/or `delayMs`.

Observed case: `https://r2hu1.is-a.dev` rendered a dark frame with the default `load`; `networkidle` plus a 4,000 ms delay produced the full page.

### Screenshot a local dev server

```bash
SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK=1 node dist/bin/cli.js serve
```

```json
{
  "url": "http://localhost:3000",
  "selector": "#app",
  "padding": 16,
  "hide": [".cookie-banner", "[data-testid='toast']"]
}
```

Private access is off by default because it turns the server into a request proxy for loopback and LAN services. Enable it only on a trusted machine.

### Capture a single component

```json
{
  "url": "http://localhost:3000/components/button",
  "selector": "[data-testid='primary-button']",
  "padding": 8,
  "viewport": { "width": 800, "height": 600, "deviceScaleFactor": 2 }
}
```

`deviceScaleFactor: 2` produces a retina image. The output is then resized if it exceeds `maxDimension`.

### Render a social card or report header

```json
{
  "html": "<style>body{margin:0;font-family:sans-serif;background:#0b1020;color:#fff}</style><body><h1 style='font-size:64px;padding:80px'>Release 1.4</h1></body>",
  "viewport": { "width": 1200, "height": 630 },
  "format": "png",
  "saveToDisk": true
}
```

`screenshot_html` defaults to full page. Set `fullPage: false` for an exact viewport card.

### Hide or mask unstable regions

```json
{
  "url": "https://example.com/dashboard",
  "selector": "main",
  "hide": [".live-clock"],
  "mask": ["#chart", ".avatar"]
}
```

`hide` keeps layout and removes visibility. `mask` draws an opaque box over the region.

### Read before capturing

```json
{ "url": "https://example.com/docs", "selector": "main", "maxChars": 20000 }
```

Returns two text blocks: JSON metadata, then the text. If the agent only needs information, stop here.

### Save a file instead of inline bytes

```json
{ "url": "https://example.com", "fullPage": true, "saveToDisk": true }
```

The result contains `savedPath` and no image block. Use this when the screenshot will be attached to a report or written to a repository. The file is mode `0600`.

### Authenticated page

```json
{
  "url": "https://app.example.com/dashboard",
  "cookies": [
    { "name": "session", "value": "...", "domain": "app.example.com", "httpOnly": true, "secure": true }
  ],
  "headers": { "X-Tenant": "acme" }
}
```

Cookies are scoped to the call's isolated context and discarded when it closes. They are not persisted. Do not put secrets in prompts or logs; pass them from a secret store.

### Pre-warm, burst, free RAM

```text
browser_start
screenshot_url × N
browser_stop
```

`browser_stop` drains active and queued calls first. With `force: true`, it aborts them. The next capture relaunches lazily.

### Daemon lifecycle from an agent shell

```bash
node dist/bin/cli.js start --http --port 7331
node dist/bin/cli.js status --json
node dist/bin/cli.js stop
```

`status` exits `0` when running and `2` when not running, so shell logic can branch without parsing text.

## Token and latency budget

Order of impact:

1. Use `page_text` when text is enough.
2. Capture an element instead of the whole page.
3. Keep the viewport at the size you need; do not default to 4K.
4. Use JPEG (default) rather than PNG for photographic pages.
5. Keep quality at 70 unless text is unreadable.
6. Use `saveToDisk` when the image will not be read by the model.
7. Avoid `fullPage` on very long pages; the server truncates and downscales, but the raw capture still costs time.

The server's output cap is 4 MB by default. If compression cannot reach it, the call fails with `output_too_large`.

## Error handling

Do not retry these blindly:

| Error | Action |
| --- | --- |
| `blocked_url` | Fix URL or configuration; retrying is pointless |
| `invalid_input` | Fix the argument |
| `selector_not_found` | Read the page with `page_text`, then fix the selector |
| `unsupported` | Change mode or platform |
| `output_too_large` | Lower quality, shrink viewport, use JPEG, or save to disk |

Safe to retry with backoff:

| Error | Action |
| --- | --- |
| `timeout` | Raise `timeoutMs` or simplify; retry once |
| `queue_full` | Back off; raise `queueMax`/`concurrency` if persistent |
| `navigation_failed` | Check network/DNS; retry once |
| `browser_failed` | Retry; the browser relaunches automatically |
| `shutting_down` | Wait, then restart the server |

`server_status.lastError` keeps the most recent failure.

## Concurrency

Default: 2 active captures, 50 waiting. Calls start in FIFO order. A queued call's deadline runs while it waits, so a large burst with short timeouts can time out before execution.

For CI or multi-agent use, raise `concurrency` modestly. Each active call opens a browser context; more concurrency costs memory. Chromium itself is shared.

## Isolation and cleanup

Each call gets a fresh browser context. On completion or timeout:

- context is closed
- downloads are cancelled
- permissions were cleared at creation
- dialogs are dismissed
- service workers are blocked

Cookies, storage and cache do not carry across calls.

## What not to do

- Do not set `SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK=1` on a shared or untrusted host.
- Do not enable `ALLOW_SHUTDOWN` unless the client should be able to stop the process.
- Do not pass `--no-sandbox` outside a container or an environment that requires it.
- Do not assume the desktop tools work over SSH or on a locked screen.
- Do not expect `window` mode in `screenshot_desktop`; it is always `unsupported`.
- Do not use this for PDFs, video, visual diffs or cross-browser matrices.
