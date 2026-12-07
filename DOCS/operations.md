# Operations

The CLI has five commands: `serve`, `start`, `stop`, `status`, `restart`.

Binary path in this checkout: `dist/bin/cli.js`. After a global install or `npm link`, the command is `screenshot-mcp`.

## `serve` — foreground server

```bash
node dist/bin/cli.js serve
node dist/bin/cli.js serve --http --port 7331 --token <token>
```

| Flag | Meaning |
| --- | --- |
| `--http` | Streamable HTTP instead of stdio |
| `--port <port>` | HTTP port; overrides config |
| `--token <token>` | HTTP bearer token; overrides config |
| `--config <path>` | Config file |

stdio mode exits when stdin closes, and on `SIGINT`, `SIGTERM` or `SIGHUP`. HTTP mode runs until a signal or `server_shutdown`.

HTTP mode requires a token from `--token`, `SCREENSHOT_MCP_TOKEN` or config. There is no unauthenticated HTTP mode.

## `start` — detached daemon

```bash
node dist/bin/cli.js start --http --port 7331
node dist/bin/cli.js start --token <token>
node dist/bin/cli.js start --no-detach
```

Behavior:

1. Reads config and ensures `stateDir` exists with mode `0700`.
2. Reads `state.json`.
3. If the recorded process is alive and `/health` responds with the recorded token, reuses it. A different requested port is ignored with a warning.
4. If the state is stale, terminates the recorded pid only when its command matches `cli.js`/`cli.ts` or `screenshot-mcp serve|start`, kills a recorded orphan browser only when its command looks like a browser, and removes state.
5. Generates a 32-byte base64url token unless one is configured.
6. Spawns `serve --http` detached with stdout ignored and stderr appended to `daemon.log`.
7. Polls `/health` every 200 ms for up to 15 s.
8. Writes `state.json` from the daemon after it listens, then prints pid, URL, token location, log path and stop command.

If the daemon exits during startup and the log contains `EADDRINUSE`, the CLI reports the port conflict.

`--no-detach` runs the same HTTP server in the foreground and still writes state.

## `stop` — stop the daemon

```bash
node dist/bin/cli.js stop
node dist/bin/cli.js stop --timeout 30000
```

Behavior:

1. Reads state. No state → prints `not running`, exit `0`.
2. If the pid is dead, kills a recorded orphan browser if it matches, removes state, reports stale cleanup.
3. If the pid is alive but its command does not look like this server, clears state without signaling it.
4. Sends `SIGTERM`, waits up to `--timeout` (default 10,000 ms), then `SIGKILL`.
5. Kills a recorded orphan browser if still running.
6. Removes `state.json`.

The daemon's own shutdown drains active jobs up to `drainMs`, closes the browser and HTTP server, removes state, and exits.

## `status` — health and state

```bash
node dist/bin/cli.js status
node dist/bin/cli.js status --json
node dist/bin/cli.js status --show-token
```

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Running and healthy |
| `2` | Not running, or stale state |
| `1` | CLI/config error |

JSON example:

```json
{
  "running": true,
  "pid": 49020,
  "port": 7401,
  "url": "http://127.0.0.1:7401/mcp",
  "startedAt": "2026-12-07T14:54:57.802Z",
  "uptimeMs": 453,
  "browserRunning": false,
  "browserPid": null,
  "activeJobs": 0,
  "queuedJobs": 0,
  "shuttingDown": false,
  "logFile": "/Users/me/.screenshot-mcp/daemon.log"
}
```

`--show-token` adds `token`. Without it, the token is hidden.

## `restart`

```bash
node dist/bin/cli.js restart --port 7331
```

Equivalent to `stop` (tolerant of "not running") then `start`. Prints the new pid and URL.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success, including `stop`/`status` when not running |
| `1` | Error: invalid config, failed start, bad port, uncaught failure |
| `2` | `status` only: not running |

## Files

Default state directory: `~/.screenshot-mcp` (mode `0700`).

| File | Mode | Purpose |
| --- | --- | --- |
| `state.json` | `0600` | pid, port, token, start time, version, host, optional browser pid, log path |
| `daemon.log` | `0600` | Detached daemon stdout/stderr; JSON lines |
| `daemon.log.1` | `0600` | Previous log after the 5 MB rotation |
| `config.json` | user-created | Optional config |
| `screenshots/` | `0700` | Default `saveToDisk` output |

`state.json` is written atomically with a temporary file, mode `0600`, then renamed. The state directory is chmodded to `0700` when ensured.

## Logs

Logs are newline-delimited JSON on stderr. stdout is reserved for MCP frames in stdio mode and CLI text in command mode.

Example:

```json
{"ts":"2026-12-07T14:41:51.214Z","level":"info","msg":"browser launched","app":"screenshot-mcp","cmd":"serve","component":"browser","version":"159.0.8154.6","pid":47253,"launchMs":2097,"headless":true}
```

Levels: `debug`, `info`, `warn`, `error`, `silent`. `silent` writes nothing.

Sensitive keys are redacted, including nested `headers` and `cookies`. See [security.md](security.md#data-handling).

## HTTP endpoint

| Route | Method | Auth | Purpose |
| --- | --- | --- | --- |
| `/mcp` | `POST` | Bearer | Streamable HTTP MCP |
| `/health` | `GET` | Bearer | Liveness and counters |
| anything else | any | — | `404` |

`/mcp` is stateless. Each POST creates a new MCP server and transport, handles one request, and closes. There is no SSE stream and no session id.

Health payload:

```json
{
  "ok": true,
  "pid": 49020,
  "version": "0.1.0",
  "uptimeMs": 453,
  "shuttingDown": false,
  "browserRunning": false,
  "browserPid": null,
  "activeJobs": 0,
  "queuedJobs": 0
}
```

Status codes:

| Code | Cause |
| --- | --- |
| `200` | OK |
| `400` | Invalid JSON |
| `401` | Missing or wrong bearer token |
| `403` | Bad `Host` or `Origin` |
| `404` | Unknown path |
| `405` | Non-POST on `/mcp` |
| `413` | Body over 1 MB |
| `415` | Content type is not JSON |
| `500` | Unhandled handler error |

Server timeouts: 5 s keep-alive, 30 s headers, 300 s request.

## Docker

```bash
npm run build
docker build -t screenshot-mcp .
docker run --rm \
  -e SCREENSHOT_MCP_TOKEN="$(openssl rand -hex 24)" \
  -p 127.0.0.1:7331:7331 \
  screenshot-mcp
```

Image details:

- Base: `node:20-bookworm-slim`
- Chromium from Debian packages; no Playwright download
- Runs as user `node`
- `SCREENSHOT_MCP_BROWSER_PATH=/usr/bin/chromium`
- `SCREENSHOT_MCP_NO_SANDBOX=1`
- `SCREENSHOT_MCP_HEADLESS=1`
- State at `/home/node/.screenshot-mcp`
- Entrypoint `node dist/bin/cli.js`, default command `serve --http`
- `EXPOSE 7331`

The token is not baked into the image. The container exits if it is missing.

Health check:

```bash
curl -fsS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:7331/health
```

## Troubleshooting

| Symptom | Check | Fix |
| --- | --- | --- |
| `browser_failed: Browser executable not found` | `SCREENSHOT_MCP_BROWSER_PATH`, Playwright cache, system Chrome | Install Chrome or `npx playwright install chromium` |
| `blocked_url` for a local page | `fetch.allowPrivateNetwork` | Set `SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK=1` on a trusted host |
| `navigation_failed` | URL, DNS, network | Verify the page loads in Chrome |
| `timeout` | Queue depth, page weight, `timeoutMs` | Raise deadline or simplify; check `server_status` |
| `queue_full` | `activeJobs`, `queuedJobs` | Back off or raise `concurrency`/`queueMax` |
| `output_too_large` | Viewport, format, quality | Use JPEG, lower quality, smaller viewport, or `saveToDisk` |
| Blank or partial screenshot | `load` fired before hydration | Use `waitUntil: networkidle` and a `delayMs` |
| Element missing | Selector, visibility | Use `page_text`, wait for the selector, check hidden/zero-size |
| Daemon start times out | `daemon.log`, port conflict | Stop the process on the port; use another `--port` |
| Daemon says running but calls fail | `status --json`, token, port | Restart; confirm the token matches |
| HTTP `401` | Header | Send `Authorization: Bearer <token>` |
| HTTP `403` | `Host`/`Origin` | Use `127.0.0.1:<port>` or `localhost:<port>` |
| Container exits immediately | `SCREENSHOT_MCP_TOKEN` | Pass a token of at least 16 characters |
| Container browser crash | Sandbox | Keep `SCREENSHOT_MCP_NO_SANDBOX=1` |
| Desktop capture fails | Session, permission, tool | Run in an interactive session; grant screen recording; install ImageMagick/scrot |
| State is stale after `kill -9` | `state.json` | Run `status` or `start`; stale state is cleaned automatically |

Log location for a detached daemon: `~/.screenshot-mcp/daemon.log` unless `stateDir` is overridden.

## CI

`.github/workflows/ci.yml` runs:

- Node 20 and 22 matrix
- `npm ci`
- `npx playwright install --with-deps chromium`
- `npm run lint`
- `npm run typecheck`
- `npm test`
- `npm run build`
- CLI version/help smoke and `npm pack --dry-run`
- Docker build and an authenticated `/health` smoke test

Integration tests skip browser cases when no Chromium is found locally.
