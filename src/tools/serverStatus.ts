import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { redactConfig } from "../config/load.js";
import type { AppContext } from "../types.js";
import { normalizeError } from "../util/errors.js";
import { errorResult, jsonResult } from "../util/result.js";

export function registerServerStatus(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "server_status",
    {
      title: "Server Status",
      description:
        "Report process uptime, browser state, active/queued jobs, call counters, last error and redacted config. Does not launch the browser.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        ctx.lifecycle.assertAccepting();
      } catch (error) {
        return errorResult(normalizeError(error));
      }
      ctx.lifecycle.touchActivity();
      const browser = ctx.pool.status();
      return jsonResult({
        running: true,
        pid: process.pid,
        version: ctx.version,
        transport: ctx.transport,
        uptimeMs: ctx.lifecycle.uptimeMs,
        shuttingDown: ctx.lifecycle.shuttingDown,
        idleForMs: ctx.lifecycle.idleForMs,
        browserRunning: browser.running,
        browserPid: browser.pid ?? null,
        browserVersion: browser.version ?? null,
        activeJobs: ctx.limiter.activeCount,
        queuedJobs: ctx.limiter.queuedCount,
        totalCalls: ctx.stats.totalCalls,
        totalErrors: ctx.stats.totalErrors,
        bytesReturned: ctx.stats.bytesReturned,
        lastError: ctx.stats.lastError ?? null,
        config: redactConfig(ctx.config),
      });
    },
  );
}
