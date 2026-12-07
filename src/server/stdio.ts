import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { AppContext } from "../types.js";
import { createServer } from "./createServer.js";

export interface StdioHandle {
  close: () => Promise<void>;
}

/** stdio transport. stdout carries only MCP frames; all logs go to stderr. */
export async function runStdioServer(ctx: AppContext): Promise<StdioHandle> {
  const server = createServer(ctx);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  ctx.log.info("server ready", { transport: "stdio", pid: process.pid, version: ctx.version });

  return {
    close: async () => {
      await server.close().catch(() => undefined);
    },
  };
}
