import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AppContext } from "../types.js";
import { normalizeError } from "../util/errors.js";
import { errorResult, jsonResult } from "../util/result.js";

const inputSchema = {
  force: z.boolean().describe("Kill active captures immediately instead of draining. Default false.").optional(),
  drainMs: z
    .number()
    .int()
    .min(0)
    .max(120_000)
    .describe("How long to wait for active/queued jobs. Defaults to the server drain limit.")
    .optional(),
};

type Args = { force?: boolean; drainMs?: number };

export function registerBrowserStop(server: McpServer, ctx: AppContext): void {
  let stopping: Promise<ReturnType<typeof jsonResult>> | null = null;

  server.registerTool(
    "browser_stop",
    {
      title: "Stop Browser",
      description:
        "Close the shared browser after draining active jobs (or immediately with force). The MCP server stays up; the next capture relaunches lazily.",
      inputSchema,
      annotations: { readOnlyHint: false },
    },
    async (args: Args) => {
      if (stopping) return stopping;

      const started = performance.now();
      const force = args.force ?? false;
      const drainMs = Math.min(args.drainMs ?? ctx.config.drainMs, 120_000);

      stopping = (async () => {
        try {
          ctx.lifecycle.assertAccepting();
          const statusBefore = ctx.pool.status();
          let drained = true;
          if (!force) {
            const idle: Promise<boolean> = ctx.limiter.idle().then(() => true);
            const timedOut: Promise<boolean> = new Promise((resolve) => {
              const timer = setTimeout(() => resolve(false), drainMs);
              timer.unref?.();
            });
            drained = await Promise.race([idle, timedOut]);
          }

          await ctx.pool.close();
          const effectiveForce = force || !drained;
          ctx.log.info("browser stopped", {
            wasRunning: statusBefore.running,
            force: effectiveForce,
            drained,
            drainMs,
            durationMs: Math.round(performance.now() - started),
          });
          return jsonResult({
            stopped: true,
            wasRunning: statusBefore.running,
            pid: statusBefore.pid ?? null,
            version: statusBefore.version ?? null,
            force: effectiveForce,
            drained,
            durationMs: Math.round(performance.now() - started),
          });
        } catch (error) {
          return errorResult(normalizeError(error));
        } finally {
          stopping = null;
        }
      })();

      return stopping;
    },
  );
}
