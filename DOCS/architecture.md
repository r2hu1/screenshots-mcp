# Architecture

One Node process, one shared Chromium process, isolated contexts per call.

## Process model

```text
MCP client
   │ stdio or POST /mcp
   ▼
Node process: screenshot-mcp
   ├── Lifecycle      accepting / draining / closed, idle exit, cleanup
   ├── Limiter        FIFO queue, concurrency, per-call deadline
   ├── UrlGuard       scheme, IP, DNS and domain policy
   ├── BrowserPool    lazy shared Chromium, idle close, relaunch
   └── Stats          call and byte counters, last error
          │ launchServer + connect
          ▼
   Chromium process tree
          ├── context for call A
          ├── context for call B
          └── ...
```

There is no per-call browser process. Chromium starts on the first call that needs it, is reused by later calls, and is closed after `browser.idleMs` with no open contexts. A crash is detected via the `disconnected` event; the next acquire launches a fresh instance.

`playwright-core` is imported dynamically only when a browser is needed. This keeps an idle server small; the package is not loaded to answer `server_status`, `browser_stop` when nothing is running, or `tools/list`.

## Startup

### stdio

`serve` without `--http`:

1. Load config.
2. Create logger, `Lifecycle`, `Limiter`, `UrlGuard`, `BrowserPool`, stats and `AppContext`.
3. Create one `McpServer`, register tools, connect `StdioServerTransport`.
4. Wait for stdin to close or a signal.

stdout carries MCP frames only. Logs go to stderr as JSON.

### HTTP

`serve --http` or `start`:

1. Same context creation.
2. Require a token of at least 16 characters.
3. Bind `127.0.0.1:<port>`.
4. Accept `POST /mcp` and `GET /health` with bearer auth.
5. For each `/mcp` POST, create a new `McpServer` and `StreamableHTTPServerTransport`, handle one request, then close both.

The HTTP transport is stateless. There is no session table, SSE stream or resumability. Limits live in the shared `AppContext`, so concurrency is enforced across all HTTP requests.

### Detached daemon

`start` spawns `serve --http` with `detached: true`, stdout ignored and stderr appended to `daemon.log`. The parent polls `/health` every 200 ms for up to 15 s, then reads the state file written by the child and prints pid, URL, token location and log path.

The state file carries pid, port, host, token, start time, version, optional browser pid and the log path. It is written atomically with mode `0600`; the state directory is `0700`.

## Tool call flow

Every data tool uses `runTool`:

1. `lifecycle.assertAccepting()` rejects calls during drain with `shutting_down`.
2. `lifecycle.touchActivity()` resets the optional idle-exit timer.
3. `limiter.run()` enqueues the job. The deadline starts now, not when the job reaches the front of the queue.
4. The handler runs with an `AbortSignal`.
5. The result updates stats and is logged.
6. Any thrown error is normalized into an `isError` result; raw exceptions never cross the MCP boundary.

`browser_stop` is a deliberate exception: it bypasses the normal limiter queue so a stop can proceed while queued captures are waiting, then waits for the limiter to become idle and closes the browser.

## Capture flow

For `screenshot_url`, `screenshot_element`, `screenshot_html` and `page_text`:

1. Resolve viewport, timeout and image tuning from args plus config limits.
2. `withPage` opens a new `BrowserContext`:
   - `acceptDownloads: false`
   - `serviceWorkers: "block"`
   - `ignoreHTTPSErrors: false`
   - permissions cleared with `grantPermissions([])`
   - dialog handler dismisses dialogs
   - pages that start a download are closed
3. Install the route guard before navigation.
4. Add cookies, if provided.
5. Navigate (`goto` or `setContent`), optionally wait for a selector, optionally wait `delayMs`.
6. Capture:
   - viewport screenshot, or
   - full page, capped at `maxFullPageHeight`, or
   - element clip expanded by `padding`
7. `finalizeImage` decodes with sharp, scales to `maxDimension`, encodes, and retries with lower quality or scale until the output fits `maxOutputBytes`.
8. Save to disk or return base64.
9. Close the context in `finally`, including on abort or timeout.

Animation handling is delegated to Playwright (`animations: "disabled"`, `caret: "hide"`). This disables CSS animations and transitions during capture. JavaScript that changes layout after the screenshot call is not covered; use `waitUntil` or `delayMs` for those pages.

## SSRF guard

`UrlGuard` applies at three points:

- Before top-level navigation, for scheme, host, domain policy and resolved IPs.
- On every request via Playwright routing, including subresources, redirects and WebSockets.
- After navigation, for the final URL.

DNS results are cached for 60 s. Every resolved address must pass; one blocked address blocks the hostname. Cloud metadata addresses and hostnames are blocked regardless of `allowPrivateNetwork`.

See [security.md](security.md) for the exact ranges and limitations.

## Limiter and deadlines

The limiter is FIFO. Each job carries an `AbortController` and a timer started at enqueue:

- At most `limits.concurrency` jobs run.
- Up to `limits.queueMax` jobs wait.
- A job beyond that fails immediately with `queue_full`.
- When the deadline fires, the signal aborts, the active context is closed to unblock Playwright, and the call returns `timeout`.
- Closing the limiter rejects queued jobs and aborts active ones.

This means queue time is part of the caller's budget. A burst of 60 s calls with a 30 s timeout and concurrency 2 will time out in the queue rather than run late.

## Shutdown

`Lifecycle.shutdown(reason)` runs once:

1. Phase becomes `draining`; new calls get `shutting_down`.
2. The drain function (`limiter.idle()`) is awaited for at most `drainMs`.
3. Phase becomes `closed`.
4. Registered cleanups run in order, each capped at 10 s: limiter close, browser pool close, HTTP server close, state removal.
5. `onShutdownComplete` lets the CLI exit.

The limiter closes first so queued work is rejected; the browser closes before the HTTP listener is torn down.

Browser close first closes contexts, then the connected browser, then the `BrowserServer`, with a 5 s kill fallback. This ordering avoids leaving an orphan Chromium process when the Node process exits.

## Daemon safety

The daemon only signals a recorded pid when its command line looks like this server (`cli.js`, `cli.ts`, or `screenshot-mcp serve|start`). A recorded browser pid is only killed when its command line looks like a browser. A recycled pid therefore does not get killed by accident.

Stale state (dead pid, failed health check) is cleaned automatically on `start`, `stop` or `status`.

## Module map

| Path | Responsibility |
| --- | --- |
| `src/bin/cli.ts` | Commander CLI, signal wiring, process exit codes |
| `src/config/schema.ts` | Zod config schema, defaults, env map |
| `src/config/load.ts` | File/env merge, validation, path expansion, redaction |
| `src/server/createServer.ts` | `AppContext` and `McpServer` construction |
| `src/server/stdio.ts` | stdio transport |
| `src/server/http.ts` | Loopback HTTP, auth, per-request MCP server |
| `src/server/lifecycle.ts` | Phase tracking, drain, idle exit, cleanup |
| `src/queue/limiter.ts` | FIFO concurrency limiter with deadlines |
| `src/browser/pool.ts` | Lazy Chromium, contexts, idle close, relaunch |
| `src/browser/context.ts` | Isolated context, guard install, cleanup |
| `src/browser/capture.ts` | Viewport, full-page and element clipping |
| `src/browser/locate.ts` | Browser path discovery |
| `src/browser/desktop.ts` | Native OS screen capture |
| `src/security/urlGuard.ts` | Scheme, IP, DNS and domain policy |
| `src/security/routeGuard.ts` | Per-request enforcement |
| `src/security/auth.ts` | Token generation and constant-time comparison |
| `src/util/image.ts` | Downscale, encode, byte-cap loop |
| `src/util/result.ts` | MCP result shapes, disk saving |
| `src/tools/*.ts` | Tool schemas and handlers |
| `src/daemon/*.ts` | State file, spawn, health probe, kill |

## Design constraints

- Node.js 20+, ESM, TypeScript strict.
- Five runtime dependencies: MCP SDK, zod, playwright-core, sharp, commander.
- No bundled browser and no browser download during install.
- Free and open source only.
- Local-first: the HTTP listener cannot bind a non-loopback address.
