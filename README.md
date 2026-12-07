# Screenshots MCP

Local-first MCP server for screenshots. Lets an MCP agent capture a URL, one DOM element, or raw HTML; extract page text; and start or stop the browser.

No cloud, no API keys, no screenshot service. The URL is loaded by Chromium on your machine.


https://github.com/user-attachments/assets/fb2bf83f-174b-4694-9ad3-1f97734376b5


## Why this one

- **The URL stays local.** Chromium runs on your host. Nothing is uploaded to a screenshot API.
- **SSRF is blocked by default.** Schemes are restricted to `http`/`https`. Loopback, RFC1918, CGNAT, link-local, cloud metadata, ULA and other special ranges are denied. DNS is resolved and every address checked. Every redirect and subresource is re-checked. Cloud metadata stays blocked even when private-network access is enabled.
- **One browser, not one per call.** The browser is launched lazily, shared across calls, auto-relaunched after a crash, and closed after 60 s idle. `browser_stop` frees RAM while the MCP server keeps running.
- **Bounded calls.** FIFO queue, configurable concurrency, hard per-call deadline, full-page height cap, output-byte cap, and automatic downscale/recompression before an `output_too_large` error.
- **Token-efficient defaults.** JPEG quality 70, longest edge resized to 2048 px, and `saveToDisk: true` returns a path instead of base64.
- **Two transports.** stdio for a client that owns the process; streamable HTTP on `127.0.0.1` with bearer auth for a detached daemon.
- **Measured here:** ~150–175 ms cold start (spawn + MCP initialize), ~91 MB idle server RSS, ~0.3–0.7 s browser launch. See [DOCS/performance.md](DOCS/performance.md).

It is not a PDF renderer, video recorder, visual-diff service, or cross-browser lab. See [DOCS/comparison.md](DOCS/comparison.md) for the exact scope.

## Quick start

### Set up with your AI coding agent

Copy and paste this prompt to your coding agent or CLI (Claude Code, OpenCode, Codex, Cursor, etc.):

```text
Set up screenshots-mcp (https://github.com/r2hu1/screenshots-mcp) as an MCP server for me:
1. Clone https://github.com/r2hu1/screenshots-mcp.git (or use my existing checkout), run `npm install` and `npm run build`.
2. Ensure Chromium is available (run `npx playwright install chromium` if no system Chrome/Chromium is found).
3. Verify the server with `node dist/bin/cli.js --version` and `npx --yes @modelcontextprotocol/inspector --cli node dist/bin/cli.js serve --method tools/list`.
4. Add the `screenshot` MCP server (stdio: `node <ABSOLUTE_PATH>/dist/bin/cli.js serve`) to my coding agent/CLI config and confirm it is connected.
```

### Manual install

Install from GitHub:

```bash
git clone https://github.com/r2hu1/screenshots-mcp.git
cd screenshots-mcp
npm install
npm run build
node dist/bin/cli.js --version   # 0.1.0
```

Or work from an existing checkout with the same commands.

Install a browser if you do not have Chrome/Chromium:

```bash
npx playwright install chromium
```

The server finds, in order: `SCREENSHOT_MCP_BROWSER_PATH`, `SCREENSHOT_MCP_CHROME_CHANNEL`, Playwright's Chromium cache, then system Chrome/Chromium/Edge (plus Brave and Helium on macOS).

### Claude Desktop (stdio)

Add to `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "screenshot": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/screenshots-mcp/dist/bin/cli.js", "serve"],
      "env": { "SCREENSHOT_MCP_LOG_LEVEL": "warn" }
    }
  }
}
```

### Claude Code (stdio)

```bash
claude mcp add screenshot -- node /ABSOLUTE/PATH/screenshots-mcp/dist/bin/cli.js serve
```

### Any MCP client

Run the stdio command above, or start the HTTP daemon and point the client at `http://127.0.0.1:7331/mcp` with `Authorization: Bearer <token>`:

```bash
node dist/bin/cli.js start --http
node dist/bin/cli.js status --show-token
```

### Verify

```bash
npx --yes @modelcontextprotocol/inspector --cli node dist/bin/cli.js serve --method tools/list
```

Or open the Inspector UI:

```bash
npx --yes @modelcontextprotocol/inspector node dist/bin/cli.js serve
```

## Tools

| Tool                 | What it does                                                        |
| -------------------- | ------------------------------------------------------------------- |
| `screenshot_url`     | Screenshot a page. Viewport or full page.                           |
| `screenshot_element` | Screenshot one CSS selector, with padding, hide and mask selectors. |
| `screenshot_html`    | Render raw HTML/CSS and screenshot it.                              |
| `page_text`          | Return visible text without image bytes.                            |
| `browser_start`      | Pre-warm the shared browser.                                        |
| `browser_stop`       | Close the browser after draining, or immediately with `force`.      |
| `server_status`      | Uptime, browser state, queue, counters, redacted config.            |
| `screenshot_desktop` | OS screen/display capture. Opt-in: `ENABLE_DESKTOP=1`.              |
| `list_displays`      | Display list for desktop capture. Opt-in: `ENABLE_DESKTOP=1`.       |
| `server_shutdown`    | Drain and exit the process. Opt-in: `ALLOW_SHUTDOWN=1`.             |

All tools return structured JSON metadata. Screenshot tools return `image` content unless `saveToDisk` is set. Failures are `isError: true` text results with a short code and hint.

## Common calls

```json
{ "url": "https://example.com", "fullPage": true }
```

```json
{
  "url": "http://localhost:3000",
  "selector": "#app",
  "padding": 16,
  "hide": [".cookie-banner"]
}
```

```json
{
  "html": "<h1 style='font: 48px sans-serif'>Hello</h1>",
  "viewport": { "width": 1200, "height": 630 }
}
```

```json
{ "url": "https://example.com/docs", "selector": "main", "maxChars": 20000 }
```

Private targets need `SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK=1`. Desktop capture needs `ENABLE_DESKTOP=1`. Shutdown needs `ALLOW_SHUTDOWN=1`.

## Agent skill

[`skills/screenshot-mcp/SKILL.md`](skills/screenshot-mcp/SKILL.md) is a portable Agent Skill. It can clone the repository, install dependencies, build, verify, connect a client, and use the tools.

Install it into an agent's skill directory:

```bash
git clone https://github.com/r2hu1/screenshots-mcp.git
mkdir -p ~/.config/opencode/skills ~/.claude/skills
cp -R screenshots-mcp/skills/screenshot-mcp ~/.config/opencode/skills/
cp -R screenshots-mcp/skills/screenshot-mcp ~/.claude/skills/
```

The companion installer is idempotent and can be run directly:

```bash
bash screenshots-mcp/skills/screenshot-mcp/install.sh
# or install a browser too
SCREENSHOT_MCP_INSTALL_BROWSER=1 bash screenshots-mcp/skills/screenshot-mcp/install.sh
```

Default install directory: `~/.local/share/screenshot-mcp`. When the script is run from an existing checkout, that checkout is updated instead. Set `SCREENSHOT_MCP_HOME` to choose a path explicitly.

Hosts that do not read `SKILL.md` can use [DOCS/agent-usage.md](DOCS/agent-usage.md) directly.

## Documentation

| Page                                           | Contents                                                 |
| ---------------------------------------------- | -------------------------------------------------------- |
| [DOCS/quickstart.md](DOCS/quickstart.md)       | Install, browser setup, client config, first calls       |
| [DOCS/configuration.md](DOCS/configuration.md) | Every config field and env var, precedence, paths        |
| [DOCS/tools.md](DOCS/tools.md)                 | Full tool reference, parameters, returns, errors         |
| [DOCS/agent-usage.md](DOCS/agent-usage.md)     | Recipes for agents, token strategy, lifecycle            |
| [DOCS/security.md](DOCS/security.md)           | Threat model, SSRF rules, isolation, limitations         |
| [DOCS/operations.md](DOCS/operations.md)       | CLI, daemon, state files, Docker, troubleshooting        |
| [DOCS/architecture.md](DOCS/architecture.md)   | Process model, components, request and shutdown flow     |
| [DOCS/performance.md](DOCS/performance.md)     | Benchmark method and measured numbers                    |
| [DOCS/comparison.md](DOCS/comparison.md)       | Why this design, comparison by approach, when not to use |
| [DOCS/development.md](DOCS/development.md)     | Tests, build, benchmark, adding a tool                   |
| [DOCS/README.md](DOCS/README.md)               | Documentation index and facts at a glance                |

## Configuration

Env vars override `~/.screenshot-mcp/config.json` (or `--config <path>`). Unknown keys are rejected.

```bash
SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK=1 \
SCREENSHOT_MCP_BROWSER_IDLE_MS=30000 \
node dist/bin/cli.js serve
```

Start from [`config.example.json`](config.example.json). Full reference: [DOCS/configuration.md](DOCS/configuration.md).

Defaults: viewport `1280x800` at 1x, JPEG quality 70, maximum edge 2048 px, full-page height cap 20000 px, output cap 4 MB, call timeout 30 s, concurrency 2, queue 50, browser idle close 60 s.

## Security

- `http`/`https` only; `file:`, `data:`, `ws:` and other schemes rejected at the boundary.
- Private, loopback, link-local and cloud metadata addresses blocked by default; allow/deny lists available.
- DNS checked at navigation and on every routed request; final URL re-checked after load; WebSockets closed with code 1008.
- One isolated browser context per call. Downloads cancelled, permissions cleared, dialogs dismissed, service workers blocked.
- HTTP binds `127.0.0.1` only, requires a bearer token, validates `Host` and `Origin`, sends no CORS headers.
- State file and saved images are `0600`; state directory is `0700`; tokens are redacted from logs.

Details and known limitations: [DOCS/security.md](DOCS/security.md).

## Docker

```bash
npm run build
docker build -t screenshot-mcp .
docker run --rm -e SCREENSHOT_MCP_TOKEN="$(openssl rand -hex 24)" \
  -p 127.0.0.1:7331:7331 screenshot-mcp
```

Slim Debian image, non-root `node` user, Debian Chromium, no browser download. Details: [DOCS/operations.md](DOCS/operations.md#docker).

## Development

```bash
npm run dev          # tsx src/bin/cli.ts serve
npm run typecheck
npm run lint
npm test             # 107 tests, 9 files; integration skips without a browser
npm run build
npm run bench        # cold start + RSS, requires build
```

CI runs Node 20 and 22, installs Chromium, runs lint/typecheck/tests/build plus `npm pack --dry-run`, then builds the Docker image. See [DOCS/development.md](DOCS/development.md).

License: MIT.
