import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AppContext } from "../types.js";
import { registerBrowserStart } from "./browserStart.js";
import { registerBrowserStop } from "./browserStop.js";
import { registerPageText } from "./pageText.js";
import { registerScreenshotDesktop } from "./screenshotDesktop.js";
import { registerScreenshotElement } from "./screenshotElement.js";
import { registerScreenshotHtml } from "./screenshotHtml.js";
import { registerScreenshotUrl } from "./screenshotUrl.js";
import { registerListDisplays } from "./listDisplays.js";
import { registerServerShutdown } from "./serverShutdown.js";
import { registerServerStatus } from "./serverStatus.js";

/** Conditional registration keeps opt-in capabilities completely absent from tools/list. */
export function registerTools(server: McpServer, ctx: AppContext): void {
  registerScreenshotUrl(server, ctx);
  registerScreenshotElement(server, ctx);
  registerScreenshotHtml(server, ctx);
  registerPageText(server, ctx);
  registerBrowserStart(server, ctx);
  registerBrowserStop(server, ctx);
  registerServerStatus(server, ctx);

  if (ctx.config.features.enableDesktop) {
    registerScreenshotDesktop(server, ctx);
    registerListDisplays(server, ctx);
  }
  if (ctx.config.features.allowShutdown) {
    registerServerShutdown(server, ctx);
  }
}
