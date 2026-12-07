# Quickstart

From zero to a screenshot through MCP.

## Prerequisites

- Node.js 20 or newer (`node --version`)
- npm
- A Chromium-family browser: Google Chrome, Chromium, Microsoft Edge, or Playwright Chromium (Brave and Helium on macOS also work)

## 1. Install and build

Clone the repository, or use an existing checkout:

```bash
git clone https://github.com/r2hu1/screenshots-mcp.git
cd screenshots-mcp
npm install
npm run build
node dist/bin/cli.js --version
```

Expected: `0.1.0`.

If you do not have a supported browser:

```bash
npx playwright install chromium
```

The server does not download or bundle a browser during `npm install`.

## 2. Check browser discovery

Browser selection order:

1. `SCREENSHOT_MCP_BROWSER_PATH` — explicit executable path
2. `SCREENSHOT_MCP_CHROME_CHANNEL` — Playwright channel, for example `chrome`
3. Playwright Chromium cache, including `PLAYWRIGHT_BROWSERS_PATH`
4. System installs: Chrome, Chromium, Edge (plus Brave and Helium on macOS)

If none is found, the first capture returns:

```
browser_failed: Browser executable not found.
Hint: Install Google Chrome, or run `npx playwright install chromium`, or set SCREENSHOT_MCP_BROWSER_PATH ...
```

## 3. Connect a client

### Claude Desktop

Edit the client config:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "screenshot": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/screenshots-mcp/dist/bin/cli.js", "serve"],
      "env": {
        "SCREENSHOT_MCP_LOG_LEVEL": "warn"
      }
    }
  }
}
```

Restart the client. The seven default tools appear under the `screenshot` server.

### Claude Code

```bash
claude mcp add screenshot -- node /ABSOLUTE/PATH/screenshots-mcp/dist/bin/cli.js serve
```

### Any stdio MCP client

Use the same command and arguments:

```
node /ABSOLUTE/PATH/screenshots-mcp/dist/bin/cli.js serve
```

stdout is reserved for MCP frames. Logs go to stderr as JSON.

### HTTP daemon

Use this when several clients connect to one long-lived server:

```bash
node dist/bin/cli.js start --http --port 7331
node dist/bin/cli.js status --show-token
```

Point the client at:

```
http://127.0.0.1:7331/mcp
Authorization: Bearer <token>
```

`start` generates a token and stores it in `~/.screenshot-mcp/state.json` with mode `0600`. See [operations.md](operations.md#daemon-lifecycle) for stop/restart and stale-state behavior.

## 4. Verify

List tools without a UI:

```bash
npx --yes @modelcontextprotocol/inspector --cli node dist/bin/cli.js serve --method tools/list
```

Call a tool:

```bash
npx --yes @modelcontextprotocol/inspector --cli node dist/bin/cli.js serve \
  --method tools/call --tool-name screenshot_url \
  --tool-arg url=https://example.com --tool-arg fullPage=true
```

Open the Inspector UI:

```bash
npx --yes @modelcontextprotocol/inspector node dist/bin/cli.js serve
```

Expected tools: `screenshot_url`, `screenshot_element`, `screenshot_html`, `page_text`, `browser_start`, `browser_stop`, `server_status`.

## 5. First calls

Page screenshot, viewport only, JPEG:

```json
{ "url": "https://example.com" }
```

Element screenshot on a local dev server:

```json
{
  "url": "http://localhost:3000",
  "selector": "#app",
  "padding": 16,
  "hide": [".cookie-banner"]
}
```

Local targets are blocked by default. Start the server with:

```bash
SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK=1 node dist/bin/cli.js serve
```

Raw HTML:

```json
{
  "html": "<body style='margin:0;background:#0b1020'><h1 style='color:#fff;font:48px sans-serif'>Hello</h1></body>",
  "viewport": { "width": 1200, "height": 630 }
}
```

Text without image bytes:

```json
{ "url": "https://example.com", "maxChars": 20000 }
```

Save instead of returning base64:

```json
{ "url": "https://example.com", "saveToDisk": true }
```

The result metadata contains `savedPath`. Files are written under the output directory with mode `0600`.

## 6. Stop

stdio frontends stop the process themselves. For the daemon:

```bash
node dist/bin/cli.js stop
```

`stop` sends `SIGTERM`, waits up to 10 s, then `SIGKILL`, removes the state file and kills a recorded orphan browser if it still matches a browser process.

## Next

- [configuration.md](configuration.md) — defaults, limits, feature flags
- [tools.md](tools.md) — every parameter
- [agent-usage.md](agent-usage.md) — recipes and error recovery
- [security.md](security.md) — what is blocked and why
