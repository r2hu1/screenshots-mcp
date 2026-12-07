# Performance

Numbers below were measured on one machine with `npm run bench` against the built CLI. They are representative, not guarantees.

## Test conditions

| Item | Value |
| --- | --- |
| CPU/OS | Apple Silicon, `darwin-arm64` |
| Node.js | 26.3.0 (the package targets Node 20+) |
| Chromium | 159.0.8154.6 from the Playwright cache |
| Benchmark | `npm run bench` |
| State | Temporary directory, logs silent, browser idle close disabled |
| Runs | Two consecutive runs, reported as a range |

`npm run bench` spawns `node dist/bin/cli.js serve`, performs the MCP initialize handshake, calls `browser_start`, calls `browser_stop` with `force: true`, and closes stdin. RSS is the sum of the process tree from `ps`.

## Measured results

| Metric | Run 1 | Run 2 | What it measures |
| --- | --- | --- | --- |
| Cold start | 171 ms | 151 ms | Spawn process + MCP initialize |
| Idle server RSS | 91.1 MB | 91.4 MB | Node process after initialize, before any browser |
| Browser launch | 673 ms | 345 ms | `browser_start` until Chromium is connected |
| Server + browser RSS | 426.9 MB | 425.0 MB | Node plus the whole Chromium process tree |
| Chromium tree RSS | 274.5 MB | 272.8 MB | Chromium processes alone |
| After `browser_stop` RSS | 152.7 MB | 152.5 MB | Node process after Chromium exits |
| `browser_stop` duration | 38 ms | 27 ms | Forced stop with no active contexts |
| Shutdown after stdin close | 10 ms | 9 ms | Client close until process exit |

Browser launch is the most variable number. A cold page cache or a busy machine can make the first launch several times slower than a warm one. The capture itself is not included in these figures.

## Why idle memory is low

`playwright-core` is imported dynamically inside `BrowserPool.acquire`. A server that has only listed tools or answered `server_status` never loads it. The package was measured at roughly 70 MB of additional RSS when imported, so deferring it is the difference between ~91 MB and ~152 MB idle.

Anything that launches or stops a browser loads the module. The import cannot be unloaded from an ESM process, so RSS stays at the higher level for the rest of the process lifetime. That is why the post-stop figure is ~152 MB rather than returning to ~91 MB.

If that matters, stop the daemon after a burst and start it again. A fresh process returns to the idle figure until the next browser use.

## Where the time goes

A capture call is dominated by:

1. Queue wait, if concurrency is saturated.
2. Navigation: DNS, TLS, server response, subresources covered by `waitUntil`.
3. Any explicit `waitForSelector` or `delayMs`.
4. Screenshot encoding in Chromium.
5. sharp decode, resize, encode and possible retry loop.
6. Base64 encoding if the image is returned inline.

The server does not add a fixed sleep. Defaults keep output small:

| Setting | Default | Effect |
| --- | --- | --- |
| `format` | `jpeg` | Smaller than PNG for photographic pages |
| `quality` | `70` | Lower bytes and lower visual fidelity |
| `maxDimension` | `2048` | Longest output edge |
| `maxOutputBytes` | 4,000,000 | Hard cap after recompression |
| `maxFullPageHeight` | 20,000 | Truncates very long pages |
| `concurrency` | 2 | Parallel contexts, shared browser |
| `callTimeoutMs` | 30,000 | Includes queue wait |

Full-page captures are bounded twice: the height is clipped at `maxFullPageHeight`, then the whole image is scaled to `maxDimension`. A 1440 × 2675 full-page capture becomes 1102 × 2047 by default. The metadata reports the final dimensions and `truncated` when clipping occurred.

## Token and payload size

MCP image content is base64. Base64 is about 33% larger than the binary file.

Example: a 1440 × 900 JPEG at quality 70 was 57,536 bytes. Returned inline, that is roughly 76.7 KB of base64 plus the JSON metadata block.

Options, in order of impact:

1. `page_text` when text is enough. No image block at all.
2. `screenshot_element` instead of the full page.
3. A smaller viewport.
4. `saveToDisk: true` and read the file only if needed.
5. Lower `quality`.
6. `format: "jpeg"` for photographic pages; PNG only for flat graphics or exact pixels.

## Concurrency and throughput

Concurrency is per call, not per browser. Chromium is shared; each active call opens a context. Raising `limits.concurrency` increases parallel captures and memory use. Raising `limits.queueMax` absorbs bursts but does not make them faster, and every queued call is still burning its deadline.

For a single agent, the default of 2 is enough. For a batch job, measure with your page mix before raising it.

## Reproducing

```bash
npm run build
npm run bench
```

The script prints JSON and a human summary. It requires a discoverable Chromium and writes only to a temporary state directory. It does not modify `~/.screenshot-mcp`.

Method and output locations: [`scripts/bench.ts`](../scripts/bench.ts).
