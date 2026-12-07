import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { BrowserPool, type PoolHooks } from "../browser/pool.js";
import type { Config } from "../config/schema.js";
import { Limiter } from "../queue/limiter.js";
import { UrlGuard } from "../security/urlGuard.js";
import { registerTools } from "../tools/index.js";
import type { AppContext, Stats } from "../types.js";
import type { Logger } from "../util/logger.js";
import { Lifecycle } from "./lifecycle.js";

export const VERSION = "0.1.0";
export const SERVER_NAME = "screenshot-mcp";

const INSTRUCTIONS = [
  "Local-first screenshot server.",
  "Use screenshot_url for pages, screenshot_element for one DOM node, screenshot_html for generated markup, page_text for cheap text extraction.",
  "Lifecycle: browser_start pre-warms, browser_stop frees RAM without stopping the server, server_status reports health.",
  "Images default to JPEG q70 resized to fit; use saveToDisk=true to get a file path instead of inline bytes.",
  "Private/loopback/metadata addresses are blocked unless the operator opted in. Errors are isError results with a short code and hint.",
].join(" ");

export function createServer(ctx: AppContext): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: ctx.version },
    { instructions: INSTRUCTIONS },
  );
  registerTools(server, ctx);
  return server;
}

export interface CreateContextOptions extends PoolHooks {
  transport?: "stdio" | "http";
  version?: string;
}

export function createAppContext(
  config: Config,
  log: Logger,
  opts: CreateContextOptions = {},
): AppContext {
  const lifecycle = new Lifecycle({
    log: log.child({ component: "lifecycle" }),
    drainMs: config.drainMs,
    serverIdleExitMs: config.serverIdleExitMs,
  });

  const limiter = new Limiter({
    concurrency: config.limits.concurrency,
    queueMax: config.limits.queueMax,
  });
  lifecycle.setDrain(() => limiter.idle());

  const guard = new UrlGuard({
    allowPrivateNetwork: config.fetch.allowPrivateNetwork,
    allowedDomains: config.fetch.allowedDomains,
    deniedDomains: config.fetch.deniedDomains,
  });

  const pool = new BrowserPool(config, log.child({ component: "browser" }), {
    onBrowserPid: opts.onBrowserPid,
  });

  const stats: Stats = { totalCalls: 0, totalErrors: 0, bytesReturned: 0 };

  const ctx: AppContext = {
    config,
    log,
    guard,
    pool,
    limiter,
    lifecycle,
    stats,
    version: opts.version ?? VERSION,
    startedAt: Date.now(),
    transport: opts.transport ?? "stdio",
    token: config.token,
    requestShutdown: () => {
      log.warn("shutdown requested before handler was wired");
    },
  };
  return ctx;
}
