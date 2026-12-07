import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { withPage } from "../browser/context.js";
import type { AppContext } from "../types.js";
import { AppError } from "../util/errors.js";
import { navigate, resolveTimeout, resolveViewport, runTool } from "./common.js";

const inputSchema = {
  url: z.string().min(1).describe("Absolute http(s) URL."),
  selector: z.string().min(1).describe("Optional CSS selector to extract text from.").optional(),
  maxChars: z.number().int().min(100).max(100_000).describe("Max characters returned. Default 20000.").optional(),
  timeoutMs: z.number().int().min(1000).max(180_000).describe("Hard timeout for this call.").optional(),
  waitForSelector: z.string().min(1).describe("Wait for this selector before extracting.").optional(),
  delayMs: z.number().int().min(0).max(60_000).describe("Extra wait after load.").optional(),
};

type Args = {
  url: string;
  selector?: string;
  maxChars?: number;
  timeoutMs?: number;
  waitForSelector?: string;
  delayMs?: number;
};

export function registerPageText(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "page_text",
    {
      title: "Page Text",
      description:
        "Extract visible text from a page (or a selector) without returning an image. Cheap way to inspect content before screenshotting.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args: Args) => {
      const timeoutMs = resolveTimeout(ctx, args.timeoutMs);
      return runTool(ctx, "page_text", timeoutMs, async ({ signal }) => {
        await ctx.guard.assertAllowed(args.url);
        const viewport = resolveViewport(ctx, undefined);
        const maxChars = Math.min(args.maxChars ?? 20_000, 100_000);

        return withPage(ctx, { viewport, timeoutMs, signal }, async (page) => {
          await navigate(ctx, page, args);
          let text: string;
          if (args.selector) {
            const locator = page.locator(args.selector).first();
            try {
              text = (await locator.innerText()).trim();
            } catch (error) {
              throw new AppError("selector_not_found", `Selector "${args.selector}" not found.`, { cause: error });
            }
          } else {
            text = (await page.evaluate(() => document.body?.innerText ?? "")).trim();
          }

          const truncated = text.length > maxChars;
          const body = truncated ? `${text.slice(0, maxChars)}\n…[truncated]` : text;
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  ok: true,
                  url: page.url(),
                  title: await page.title().catch(() => undefined),
                  chars: text.length,
                  truncated,
                  selector: args.selector,
                }),
              },
              { type: "text" as const, text: body },
            ],
          };
        });
      });
    },
  );
}
