# Why this design

This page compares approaches, not brands. The goal is to make the trade-offs explicit so you can decide whether `screenshot-mcp` fits.

## The problem it solves

An MCP agent needs to see a web page. The common options are:

1. Send the URL to a hosted screenshot API.
2. Write a Playwright/Puppeteer script per task.
3. Install a general browser-automation MCP server.
4. Use a full visual testing platform.

Each has a cost. `screenshot-mcp` is built for one case: a local agent that needs a screenshot, text, or element capture through MCP, on a machine the operator controls.

## What is different here

These are properties of the implementation, not marketing claims.

### The URL is rendered locally

Chromium runs on the host. The URL, cookies and page content are not sent to a screenshot service. There is no API key, account, quota or per-image billing.

### Private and metadata addresses are blocked by default

Most screenshot tools pass the URL straight to a browser. This one checks:

- scheme (`http`/`https` only)
- hostname and domain policy
- every resolved IPv4 and IPv6 address
- every redirect and subresource through Playwright routing
- the final URL after navigation
- WebSockets, which are closed with code `1008`

Cloud metadata endpoints stay blocked even when private-network access is enabled. See [security.md](security.md#ssrf-rules).

### One lazy browser, not one per call

The first capture launches Chromium. Later calls reuse it. Contexts are isolated per call, so cookies and storage do not leak between calls. After `browser.idleMs` with no contexts, the browser closes. `browser_stop` frees it on demand while the MCP server and connection stay alive.

A crash is detected and the next call relaunches. There is no separate browser daemon to supervise.

### Resources are bounded on every axis

| Axis | Bound |
| --- | --- |
| Concurrent calls | `limits.concurrency`, default 2 |
| Waiting calls | `limits.queueMax`, default 50 |
| Call duration | Deadline starts at enqueue |
| Viewport | Server maximum, default 3840 × 2160 |
| Full-page height | Default 20,000 px, reported as `truncated` |
| Output bytes | Default 4 MB, with recompression/downscale |
| HTML input | Default 2,000,000 bytes |
| Delay | Default maximum 5,000 ms |
| HTTP body | 1,000,000 bytes |

A caller cannot ask for an unbounded capture and exhaust the host by accident.

### Output is token-efficient by default

JPEG quality 70, longest edge 2048 px, and `saveToDisk` available for images the model will not read. An agent can call `page_text` and spend no image tokens at all.

### Two transports, one implementation

stdio for a client that owns the process. Loopback streamable HTTP with bearer auth for a detached daemon shared by several clients. The same tools and limits apply in both.

The CLI adds `start`, `stop`, `status` and `restart`, with a state file, stale-state recovery and orphan-browser cleanup. An agent with shell access can manage the server, not just call tools.

### Opt-in tools are absent, not rejected

`ENABLE_DESKTOP=1` registers the desktop tools. `ALLOW_SHUTDOWN=1` registers `server_shutdown`. Without the flag, those tools do not appear in `tools/list`, so the model cannot call them by mistake.

### Small dependency surface, no bundled browser

Five runtime dependencies: MCP SDK, zod, playwright-core, sharp, commander. No Chromium download at install time. It uses an existing Chrome/Chromium-family browser or Playwright's cache.

## Comparison by approach

### Hosted screenshot API

| Dimension | Hosted API | screenshot-mcp |
| --- | --- | --- |
| Where the page is loaded | Vendor infrastructure | Your machine |
| Credentials | API key/account | None |
| Cost | Per request or plan | None beyond your hardware |
| Private/local URLs | Usually unreachable | Reachable only if you opt in |
| Data leaving the host | URL and possibly cookies | None |
| Setup | Sign up, key, network | Local process |
| Availability | Vendor uptime and quota | Your machine |
| Maintenance | Vendor | You update Chromium and Node |

Choose a hosted API when you need rendering from many regions, no local browser, or someone else to operate it. Choose this when the URL is private, the data must stay local, or you do not want an account and quota.

### Ad-hoc Playwright script

| Dimension | Script | screenshot-mcp |
| --- | --- | --- |
| Flexibility | Unlimited | Ten fixed tools |
| MCP integration | You write it | Built in |
| Lifecycle | You write launch/close/relaunch | Built in |
| SSRF protection | You write it | Built in |
| Concurrency and deadlines | You write them | Built in |
| Output limits | You write them | Built in |
| Best for | Custom one-off automation | Reusable agent capability |

A script is the right tool for a pipeline with custom logic. `screenshot-mcp` is the right tool when the capability should be a stable MCP tool with safety and limits already handled.

### General browser-automation MCP server

General servers expose clicking, typing, navigation and inspection. That is useful for driving a real session. It is a different job from "give me an image of this URL".

`screenshot-mcp` deliberately does not expose arbitrary clicking or typing. It opens an isolated context, captures, and closes it. The smaller surface is easier to bound and reason about. If you need interactive automation, use a browser-driving server; if you need a screenshot or text, this one does less and costs less context.

### Full visual testing platform

Platforms for visual diffs, cross-browser matrices, recordings and test orchestration solve a different problem. They typically require a test suite, baselines, accounts and CI integration.

This server has no baselines, no diffing and no cross-browser engine. It captures what Chromium renders on one machine. That is enough for an agent that needs to see a page; it is not a replacement for visual regression testing.

## Why "only one" for its scope

For the scope below, this server is the only screenshot tool an MCP agent needs:

- The page is public or on a trusted private network.
- The agent runs on the same machine as the browser.
- The output is a screenshot, an element image, raw HTML, or visible text.
- The caller wants MCP tools, not a scripting API.
- The operator wants SSRF protection, bounded resources and a way to free browser memory.

Within that scope, adding a second screenshot server does not add capability. It adds another browser, another set of limits and another failure mode.

Outside that scope, use the right tool. The next section lists the cases.

## When not to use it

| Need | Use instead |
| --- | --- |
| PDF generation | A PDF renderer or Chromium print pipeline |
| Video or animated capture | A screen recorder or video tool |
| Visual regression / pixel diff | A visual testing platform |
| Firefox or WebKit rendering | A cross-browser test runner |
| Interactive login, clicking, typing | A browser-automation MCP server |
| Hosted multi-tenant screenshot service | A hosted API or your own queue/worker service |
| Capturing a specific native window | An OS-specific window capture tool; `window` mode here is `unsupported` |
| Pages that require WebSockets | Another browser setup; WebSockets are blocked here |
| Non-loopback HTTP exposure | A reverse proxy with TLS and its own auth; this server binds `127.0.0.1` only |

## Honest limitations

- Chromium only. Rendering differs from Firefox and WebKit.
- The browser process is shared. Context isolation is not process isolation; a browser crash affects active calls.
- DNS is resolved by the guard and again by Chromium. A rebinding race is theoretically possible; see [security.md](security.md#known-limitations).
- The HTTP endpoint has no rate limit beyond concurrency and queue limits.
- There is no persistent audit log and no hosted multi-user mode.
- Desktop capture records the screen, not a page, and requires OS permission.
- There is no PDF, video, diff or cross-browser support.

These are scope choices, not hidden behavior.
