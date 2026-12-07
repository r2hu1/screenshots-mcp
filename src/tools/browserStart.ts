import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AppContext } from "../types.js";
import { jsonResult } from "../util/result.js";
import { resolveTimeout, runTool } from "./common.js";

export function registerBrowserStart(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "browser_start",
    {
      title: "Start Browser",
      description:
        "Pre-warm the shared Chromium instance. Idempotent: reuses a running browser. Returns running state, pid and version.",
      inputSchema: {},
      annotations: { readOnlyHint: false },
    },
    async () => {
      const timeoutMs = resolveTimeout(ctx);
      return runTool(ctx, "browser_start", timeoutMs, async () => {
        const result = await ctx.pool.prewarm();
        return jsonResult({
          running: result.status.running,
          pid: result.status.pid ?? null,
          browserVersion: result.status.version ?? null,
          launchMs: result.launchMs,
          alreadyRunning: result.alreadyRunning,
        });
      });
    },
  );
}
