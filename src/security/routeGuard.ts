import type { Page } from "playwright-core";
import type { Logger } from "../util/logger.js";
import type { UrlGuard } from "./urlGuard.js";

const LOCAL_SCHEMES = ["data:", "blob:", "about:"];

/**
 * Re-validates every request the page makes, including redirect chains and subresources.
 * Playwright routes each redirect hop separately, so a public → private redirect is blocked.
 * WebSockets are routed but never connected to their server (prevents WS-based SSRF).
 */
export async function installRouteGuard(page: Page, guard: UrlGuard, log: Logger): Promise<void> {
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = request.url();
    if (LOCAL_SCHEMES.some((scheme) => url.startsWith(scheme))) {
      await route.continue().catch(() => undefined);
      return;
    }
    try {
      await guard.assertAllowed(url);
      await route.continue();
    } catch (error) {
      log.warn("blocked request", {
        url: redactUrl(url),
        reason: error instanceof Error ? error.message : String(error),
        resourceType: request.resourceType(),
      });
      await route.abort("blockedbyclient").catch(() => undefined);
    }
  });

  try {
    await page.routeWebSocket(/.*/, (ws) => {
      try {
        ws.close({ code: 1008, reason: "WebSocket access disabled by screenshot-mcp" });
      } catch {
        /* already closed */
      }
    });
  } catch (error) {
    log.debug("websocket routing unavailable", { error: String(error) });
  }
}

export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    parsed.search = parsed.search ? "?…" : "";
    return parsed.toString();
  } catch {
    return "<invalid url>";
  }
}
