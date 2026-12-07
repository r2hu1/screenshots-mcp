/* eslint-disable no-console -- CLI benchmark reports to stdout. */
/**
 * Cold-start / memory benchmark for the built CLI.
 *
 *   npm run build && npm run bench
 *
 * Prints JSON plus a human summary. Measures:
 *   - cold start: spawn `node dist/bin/cli.js serve` + MCP initialize round-trip
 *   - browser start: launch time reported by browser_start
 *   - RSS with server idle and with the browser running
 *   - shutdown time after stdin closes
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult, TextContent } from "@modelcontextprotocol/sdk/types.js";

const CLI = path.resolve("dist/bin/cli.js");
if (!existsSync(CLI)) {
  console.error("dist/bin/cli.js missing; run `npm run build` first.");
  process.exit(1);
}

interface PsRow {
  pid: number;
  ppid: number;
  rssKb: number;
}

function psRows(): PsRow[] {
  const out = execFileSync("ps", ["-axo", "pid=,ppid=,rss="], { encoding: "utf8" });
  return out
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 3)
    .map((parts) => ({ pid: Number(parts[0]), ppid: Number(parts[1]), rssKb: Number(parts[2]) }));
}

function processTreeRssMb(rootPid: number | undefined): number {
  if (!rootPid) return 0;
  const rows = psRows();
  const children = new Map<number, number[]>();
  const rss = new Map<number, number>();
  for (const row of rows) {
    rss.set(row.pid, row.rssKb);
    const list = children.get(row.ppid) ?? [];
    list.push(row.pid);
    children.set(row.ppid, list);
  }
  const seen = new Set<number>();
  const stack = [rootPid];
  let totalKb = 0;
  while (stack.length > 0) {
    const pid = stack.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    totalKb += rss.get(pid) ?? 0;
    for (const child of children.get(pid) ?? []) stack.push(child);
  }
  return Math.round(totalKb / 102.4) / 10;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const stateDir = await mkdtemp(path.join(os.tmpdir(), "screenshot-mcp-bench-"));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [CLI, "serve"],
  env: {
    ...process.env,
    SCREENSHOT_MCP_STATE_DIR: stateDir,
    SCREENSHOT_MCP_OUTPUT_DIR: path.join(stateDir, "shots"),
    SCREENSHOT_MCP_LOG_LEVEL: "silent",
    SCREENSHOT_MCP_BROWSER_IDLE_MS: "0",
  },
  stderr: "ignore",
});

const client = new Client({ name: "bench", version: "1.0.0" });

const coldStart0 = performance.now();
await client.connect(transport);
const coldStartMs = Math.round(performance.now() - coldStart0);

await sleep(500);
const serverPid = transport.pid ?? undefined;
const rssIdleMb = processTreeRssMb(serverPid);
const tools = await client.listTools();

const startResult = (await client.callTool({ name: "browser_start", arguments: {} })) as CallToolResult;
const startText = startResult.content.find((block) => block.type === "text") as TextContent;
const startMeta = JSON.parse(startText.text) as {
  pid?: number;
  launchMs?: number;
  browserVersion?: string;
};
const browserPid = startMeta.pid;

await sleep(1000);
const rssWithBrowserMb = processTreeRssMb(serverPid);
const browserTreeMb = processTreeRssMb(browserPid);

const stop0 = performance.now();
await client.callTool({ name: "browser_stop", arguments: { force: true } });
const browserStopMs = Math.round(performance.now() - stop0);
await sleep(500);
const rssAfterStopMb = processTreeRssMb(serverPid);

const shutdown0 = performance.now();
await client.close();
const shutdownMs = Math.round(performance.now() - shutdown0);

await rm(stateDir, { recursive: true, force: true });

const report = {
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  tools: tools.tools.length,
  coldStartMs,
  browserLaunchMs: startMeta.launchMs ?? null,
  browserVersion: startMeta.browserVersion ?? null,
  rssIdleMb,
  rssWithBrowserMb,
  browserTreeMb,
  rssAfterStopMb,
  browserStopMs,
  shutdownMs,
};

console.log(JSON.stringify(report, null, 2));
console.log(
  [
    "",
    `cold start (spawn + initialize): ${report.coldStartMs} ms`,
    `browser launch:                 ${report.browserLaunchMs} ms`,
    `RSS idle server:                ${report.rssIdleMb} MB`,
    `RSS server + browser:           ${report.rssWithBrowserMb} MB (browser tree ${report.browserTreeMb} MB)`,
    `RSS after browser_stop:         ${report.rssAfterStopMb} MB`,
    `browser_stop:                   ${report.browserStopMs} ms`,
    `shutdown after stdin close:     ${report.shutdownMs} ms`,
  ].join("\n"),
);
