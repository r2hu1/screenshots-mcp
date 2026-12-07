# screenshot-mcp documentation

This directory is the full reference. The root [README](../README.md) is the short setup path.

## Start here

| If you want to | Read |
| --- | --- |
| Install and connect a client in a few minutes | [quickstart.md](quickstart.md) |
| Change defaults, limits or feature flags | [configuration.md](configuration.md) |
| Look up a tool or parameter | [tools.md](tools.md) |
| Give an agent reliable call patterns | [agent-usage.md](agent-usage.md) |
| Understand what is blocked and why | [security.md](security.md) |
| Run the daemon, read logs, fix failures | [operations.md](operations.md) |
| Understand the internals | [architecture.md](architecture.md) |
| See measured speed and memory | [performance.md](performance.md) |
| Decide whether this is the right tool | [comparison.md](comparison.md) |
| Build, test or extend it | [development.md](development.md) |

## Facts at a glance

| Item | Value |
| --- | --- |
| Version | 0.1.0 |
| License | MIT |
| Runtime | Node.js 20 or newer |
| Language | TypeScript, strict mode, ESM |
| Browser | System Chrome/Chromium-family browser or Playwright Chromium; not bundled |
| Transports | stdio (default), streamable HTTP on `127.0.0.1` |
| Tools | 10 total; 7 always on, 3 opt-in |
| Default image | JPEG quality 70, longest edge 2048 px |
| Concurrency | 2 active calls, 50 queued, 30 s deadline |
| SSRF default | Private and metadata addresses blocked |
| State | `~/.screenshot-mcp`, file mode `0600`, directory `0700` |
| Tests at 0.1.0 | 9 files, 107 tests |
| Measured cold start | 151–171 ms |
| Measured idle RSS | 91.1–91.4 MB |
| Measured browser launch | 345–673 ms |

Performance values are from one machine and one run. Method and caveats: [performance.md](performance.md).

## Design in one paragraph

One Node process holds one lazily launched Chromium instance. Every tool call goes through a FIFO limiter with a hard deadline, then opens an isolated browser context, installs a request guard, captures, post-processes with sharp, closes the context, and returns JSON metadata plus an optional image block. stdio and HTTP share the same context. A small CLI manages a detached HTTP daemon with a pid/port/token state file, stale-state recovery, and orphan browser cleanup.

## Scope

Supported: page, element and raw-HTML screenshots; visible text extraction; browser pre-warm/stop; server status; opt-in desktop capture; opt-in process shutdown.

Not supported: PDFs, video, animated GIFs, visual diffing, cross-browser rendering, interactive login flows, hosted multi-user service, desktop window targeting. See [comparison.md](comparison.md#when-not-to-use-it).
