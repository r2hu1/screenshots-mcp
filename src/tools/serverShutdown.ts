import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AppContext } from "../types.js";
import { jsonResult } from "../util/result.js";

/**
 * Opt-in: registered only when ALLOW_SHUTDOWN=1.
 * The response is sent before the process drains and exits, so stdio clients
 * will observe a disconnect shortly after this tool returns.
 */
export function registerServerShutdown(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "server_shutdown",
    {
      title: "Shutdown Server",
      description:
        "Gracefully drain active jobs and exit the whole MCP server process. Opt-in (ALLOW_SHUTDOWN=1). stdio clients will see a disconnect.",
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async () => {
      ctx.log.info("shutdown tool invoked");
      setTimeout(() => {
        ctx.requestShutdown("server_shutdown tool", 0);
      }, 200);
      return jsonResult({
        shuttingDown: true,
        note: "Draining in-flight jobs, then exiting. Clients will see the connection close.",
      });
    },
  );
}
