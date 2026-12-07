import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { listDisplays } from "../browser/desktop.js";
import type { AppContext } from "../types.js";
import { normalizeError } from "../util/errors.js";
import { errorResult, jsonResult } from "../util/result.js";

export function registerListDisplays(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "list_displays",
    {
      title: "List Displays",
      description: "List physical displays available to desktop capture (index, name, resolution, primary).",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        ctx.lifecycle.assertAccepting();
      } catch (error) {
        return errorResult(normalizeError(error));
      }
      try {
        const displays = await listDisplays();
        return jsonResult({ displays, count: displays.length });
      } catch (error) {
        return errorResult(normalizeError(error));
      }
    },
  );
}
