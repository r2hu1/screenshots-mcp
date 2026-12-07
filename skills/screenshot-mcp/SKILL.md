---
name: screenshot-mcp
description: Clone, build, configure, and use the screenshot-mcp server (GitHub r2hu1/screenshots-mcp, also called screenshots-api). Use when a task needs to install or run screenshot-mcp, capture a web page, DOM element, or raw HTML as an image, extract visible page text, or manage a shared Chromium browser through MCP tools.
---

# screenshot-mcp

Local-first MCP server for screenshots and page text. The agent can clone it from GitHub, build it, connect it to any MCP client, and capture pages with Chromium on the host. No cloud API, no API key, no screenshot upload.

Repository: <https://github.com/r2hu1/screenshots-mcp>

Use this skill when:

- screenshot-mcp is not installed and the task needs it
- the task needs an image of a web page or one DOM element
- the task needs raw HTML rendered to an image
- the task needs page text without image tokens
- the task needs to start or stop a shared browser to control memory

Do not use it for PDFs, video, visual diffs, cross-browser rendering, or interactive clicking/typing.

## 1. Install

The skill ships an idempotent installer. It clones or updates the repo, installs dependencies, builds, and prints the client command.

```bash
bash /path/to/this/skill/install.sh
```

Default install directory: `~/.local/share/screenshot-mcp`, unless the script is run from an existing screenshot-mcp checkout, in which case that checkout is used. Override it:

```bash
SCREENSHOT_MCP_HOME="$HOME/Projects/screenshots-mcp" bash /path/to/this/skill/install.sh
```

Install a browser at the same time if the host has no Chrome/Chromium:

```bash
SCREENSHOT_MCP_INSTALL_BROWSER=1 bash /path/to/this/skill/install.sh
```

The installer requires Node.js 20 or newer, npm, and git. It skips `git pull` when the checkout has local changes, and it is safe to rerun.

If the script is unavailable, use the manual steps below.

## 2. Manual clone and build

```bash
INSTALL_DIR="${SCREENSHOT_MCP_HOME:-$HOME/.local/share/screenshot-mcp}"

if [ -d "$INSTALL_DIR/.git" ]; then
  git -C "$INSTALL_DIR" pull --ff-only
else
  mkdir -p "$(dirname "$INSTALL_DIR")"
  git clone https://github.com/r2hu1/screenshots-mcp.git "$INSTALL_DIR"
fi

cd "$INSTALL_DIR"
npm install
npm run build
node dist/bin/cli.js --version
```

Expected version: `0.1.0`.

If the checkout already exists but has local changes, do not pull over them. Build the current tree instead.

Windows PowerShell equivalent:

```powershell
$InstallDir = "$env:USERPROFILE\screenshots-mcp"
if (Test-Path "$InstallDir\.git") { git -C $InstallDir pull --ff-only }
else { git clone https://github.com/r2hu1/screenshots-mcp.git $InstallDir }
Set-Location $InstallDir
npm install
npm run build
node dist/bin/cli.js --version
```

## 3. Browser

The server does not bundle or download a browser during install. It finds, in order:

1. `SCREENSHOT_MCP_BROWSER_PATH`
2. `SCREENSHOT_MCP_CHROME_CHANNEL`
3. Playwright's Chromium cache
4. system Chrome, Chromium, Edge (plus Brave and Helium on macOS)

If no browser is available:

```bash
cd "$INSTALL_DIR"
npx --yes playwright install chromium
```

Or point at an existing executable:

```bash
export SCREENSHOT_MCP_BROWSER_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```

A missing browser appears as `browser_failed: Browser executable not found` on the first capture, not at server startup.

## 4. Verify

```bash
cd "$INSTALL_DIR"
npx --yes @modelcontextprotocol/inspector --cli node dist/bin/cli.js serve --method tools/list
```

Default tools:

```text
screenshot_url
screenshot_element
screenshot_html
page_text
browser_start
browser_stop
server_status
```

Opt-in only:

```text
screenshot_desktop   # ENABLE_DESKTOP=1
list_displays        # ENABLE_DESKTOP=1
server_shutdown      # ALLOW_SHUTDOWN=1
```

Call a tool without the Inspector UI:

```bash
npx --yes @modelcontextprotocol/inspector --cli node dist/bin/cli.js serve \
  --method tools/call --tool-name screenshot_url \
  --tool-arg url=https://example.com --tool-arg fullPage=true
```

If the call returns an image block or JSON metadata, setup is complete.

## 5. Connect a client

### Claude Code

```bash
claude mcp add screenshot -- node "$INSTALL_DIR/dist/bin/cli.js" serve
```

### OpenCode

```bash
opencode mcp add screenshot -- node "$INSTALL_DIR/dist/bin/cli.js" serve
```

Add `--global` to write the global config instead of the project config.

### Claude Desktop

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

Replace `/ABSOLUTE/PATH` with `$INSTALL_DIR`. Restart the client after editing.

### Any stdio client

Run:

```text
node /ABSOLUTE/PATH/screenshots-mcp/dist/bin/cli.js serve
```

stdout is reserved for MCP frames; logs go to stderr as JSON.

### Shared HTTP daemon

Use this when several clients connect to one long-lived server:

```bash
cd "$INSTALL_DIR"
node dist/bin/cli.js start --http --port 7331
node dist/bin/cli.js status --show-token
```

Point clients at `http://127.0.0.1:7331/mcp` with:

```text
Authorization: Bearer <token>
```

The token is generated by `start` and stored in `~/.screenshot-mcp/state.json` with mode `0600`.

Lifecycle:

```bash
node dist/bin/cli.js status --json   # exit 2 when stopped
node dist/bin/cli.js stop
node dist/bin/cli.js restart
```

## 6. Tool selection

| Goal | Tool | Notes |
| --- | --- | --- |
| Read page content | `page_text` | No image bytes; cheapest |
| Capture a page | `screenshot_url` | Viewport by default, `fullPage` optional |
| Capture one component | `screenshot_element` | CSS selector, padding, hide/mask |
| Render generated markup | `screenshot_html` | Full page by default |
| Save a file | any screenshot tool + `saveToDisk: true` | Returns `savedPath`, no image block |
| Pre-warm | `browser_start` | Moves launch cost out of first capture |
| Free RAM | `browser_stop` | Server and MCP connection stay alive |
| Diagnose | `server_status` | Counters, queue, last error |

## 7. Common calls

Page screenshot:

```json
{ "url": "https://example.com" }
```

Full page:

```json
{ "url": "https://example.com", "fullPage": true }
```

Exact viewport:

```json
{
  "url": "https://example.com",
  "viewport": { "width": 1440, "height": 900 }
}
```

Client-rendered or animated page:

```json
{
  "url": "https://example.com",
  "waitUntil": "networkidle",
  "delayMs": 2000
}
```

Element with padding and hidden overlays:

```json
{
  "url": "https://example.com",
  "selector": "#card",
  "padding": 16,
  "hide": [".cookie-banner"],
  "mask": [".live-clock"]
}
```

Raw HTML card:

```json
{
  "html": "<body style='margin:0;background:#0b1020'><h1 style='color:#fff;font:48px sans-serif'>Hello</h1></body>",
  "viewport": { "width": 1200, "height": 630 },
  "fullPage": false
}
```

Text only:

```json
{ "url": "https://example.com/docs", "selector": "main", "maxChars": 20000 }
```

Save without inline base64:

```json
{ "url": "https://example.com", "fullPage": true, "saveToDisk": true }
```

Authenticated page (cookies are call-scoped, never persisted):

```json
{
  "url": "https://app.example.com/dashboard",
  "cookies": [
    { "name": "session", "value": "...", "domain": "app.example.com", "httpOnly": true, "secure": true }
  ]
}
```

Local development server:

```bash
cd "$INSTALL_DIR"
SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK=1 node dist/bin/cli.js serve
```

```json
{
  "url": "http://localhost:3000",
  "selector": "#app",
  "padding": 16
}
```

## 8. Defaults

| Setting | Default |
| --- | --- |
| Viewport | 1280 × 800, device scale 1 |
| Format | JPEG |
| Quality | 70 |
| Longest output edge | 2048 px |
| Full-page height cap | 20,000 px |
| Output byte cap | 4 MB |
| Call timeout | 30 s, counted from enqueue |
| Concurrency | 2 active, 50 queued |
| Browser idle close | 60 s |
| HTTP port | 7331 |

Full-page captures taller or wider than `maxDimension` are downscaled. Metadata reports final dimensions and `truncated`.

## 9. Configuration

Precedence: defaults → `~/.screenshot-mcp/config.json` or `--config` → environment variables → CLI flags.

Frequently used variables:

| Variable | Default | Effect |
| --- | --- | --- |
| `SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK` | `false` | Allow loopback/LAN/private targets |
| `SCREENSHOT_MCP_ALLOWED_DOMAINS` | empty | Comma-separated allow list |
| `SCREENSHOT_MCP_DENIED_DOMAINS` | empty | Comma-separated deny list; wins over allow |
| `SCREENSHOT_MCP_BROWSER_PATH` | auto | Explicit browser executable |
| `SCREENSHOT_MCP_CHROME_CHANNEL` | none | Playwright channel, e.g. `chrome` |
| `SCREENSHOT_MCP_HEADLESS` | `true` | `0` for headed browser |
| `SCREENSHOT_MCP_BROWSER_IDLE_MS` | `60000` | Close browser after idle; `0` disables |
| `SCREENSHOT_MCP_CONCURRENCY` | `2` | Active captures |
| `SCREENSHOT_MCP_QUEUE_MAX` | `50` | Waiting captures |
| `SCREENSHOT_MCP_TIMEOUT_MS` | `30000` | Default call deadline |
| `SCREENSHOT_MCP_MAX_DIMENSION` | `2048` | Longest output edge |
| `SCREENSHOT_MCP_MAX_OUTPUT_BYTES` | `4000000` | Output cap |
| `SCREENSHOT_MCP_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`, `silent` |
| `ENABLE_DESKTOP` | `false` | Registers desktop tools |
| `ALLOW_SHUTDOWN` | `false` | Registers `server_shutdown` |

Full list and JSON schema: `$INSTALL_DIR/DOCS/configuration.md`.

Recommended profiles:

```bash
# Public pages, laptop
SCREENSHOT_MCP_LOG_LEVEL=warn node dist/bin/cli.js serve

# Local UI work, trusted machine
SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK=1 node dist/bin/cli.js serve

# Shared daemon
node dist/bin/cli.js start --http --port 7331
```

## 10. Errors and recovery

Errors are `isError: true` text results with a code and hint.

| Code | Action |
| --- | --- |
| `blocked_url` | Fix the URL or opt into private network; do not retry blindly |
| `invalid_input` | Fix the argument |
| `selector_not_found` | Read with `page_text`, fix the selector, or wait for it |
| `timeout` | Raise `timeoutMs`, simplify the page, retry once |
| `queue_full` | Back off; raise `concurrency`/`queueMax` if persistent |
| `navigation_failed` | Check URL, DNS and network; retry once |
| `browser_failed` | Check browser install; retry, it relaunches automatically |
| `output_too_large` | Lower quality, shrink viewport, use JPEG, or `saveToDisk` |
| `shutting_down` | Wait, then restart the server |
| `unsupported` | Change mode; `screenshot_desktop` `window` mode is unsupported |

Blank or partial screenshot: the page likely had not hydrated. Use `waitUntil: "networkidle"` plus `delayMs`, or `waitForSelector`.

Browser not found:

```bash
cd "$INSTALL_DIR"
npx --yes playwright install chromium
# or
SCREENSHOT_MCP_BROWSER_PATH=/path/to/chrome node dist/bin/cli.js serve
```

Daemon not starting:

```bash
cd "$INSTALL_DIR"
node dist/bin/cli.js status --json
tail -n 100 ~/.screenshot-mcp/daemon.log
```

`status` exits `2` when the daemon is not running.

Reinstall or update:

```bash
bash /path/to/this/skill/install.sh
```

## 11. Token and memory discipline

1. Use `page_text` when text is enough.
2. Capture an element instead of the whole page.
3. Keep the viewport no larger than needed.
4. Keep JPEG quality at 70 unless text is unreadable.
5. Use `saveToDisk: true` when the model will not read the image.
6. Avoid `fullPage` on very long pages.
7. Call `browser_stop` after a burst if RAM matters. The next capture relaunches the browser.

Measured on one Apple Silicon machine with the built CLI: ~91 MB idle server RSS before any browser use, ~425 MB with Chromium running, ~152 MB after `browser_stop` because the imported Playwright module stays loaded. Restart the daemon to return to ~91 MB.

## 12. Safety

- Leave private-network access off unless the target is local and the host is trusted.
- Do not enable `ALLOW_SHUTDOWN` unless the caller should be able to stop the process.
- Do not pass `--no-sandbox` outside a container or an environment that requires it.
- Cookies and headers are call-scoped but still sensitive; do not put secrets in prompts or logs.
- Desktop capture records the screen, not just the page. Use it only with the operator's consent.
- The HTTP endpoint is loopback-only, token-authenticated, and has no TLS or rate limit.

## 13. Repository documentation

After install, documentation lives under `$INSTALL_DIR/DOCS/`:

| Page | Contents |
| --- | --- |
| `DOCS/quickstart.md` | Install and first calls |
| `DOCS/configuration.md` | Every field and env var |
| `DOCS/tools.md` | Full tool reference |
| `DOCS/agent-usage.md` | Recipes and error recovery |
| `DOCS/security.md` | SSRF rules and limitations |
| `DOCS/operations.md` | CLI, daemon, Docker, troubleshooting |
| `DOCS/architecture.md` | Internals |
| `DOCS/performance.md` | Benchmark method and numbers |
| `DOCS/comparison.md` | Scope and when not to use it |
| `DOCS/development.md` | Build, tests, adding tools |

License: MIT.
