import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { elementClip } from "../browser/capture.js";
import { withPage } from "../browser/context.js";
import type { AppContext } from "../types.js";
import { AppError } from "../util/errors.js";
import { finalizeImage } from "../util/image.js";
import { imageResult, saveImageToDisk } from "../util/result.js";
import {
  captureFields,
  navigate,
  resolveTimeout,
  resolveTuning,
  resolveViewport,
  runTool,
  type CommonCaptureArgs,
} from "./common.js";

const inputSchema = {
  url: z.string().min(1).describe("Absolute http(s) URL containing the element."),
  selector: z.string().min(1).describe("CSS selector for the element to capture (first match)."),
  padding: z.number().int().min(0).max(200).describe("Extra pixels around the element. Default 0.").optional(),
  hide: z.array(z.string().min(1)).max(100).describe("Selectors to hide (visibility:hidden) before capture.").optional(),
  mask: z.array(z.string().min(1)).max(100).describe("Selectors to mask with an opaque box.").optional(),
  ...captureFields,
};

type Args = CommonCaptureArgs & {
  url: string;
  selector: string;
  padding?: number;
  hide?: string[];
  mask?: string[];
};

export function registerScreenshotElement(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "screenshot_element",
    {
      title: "Screenshot Element",
      description:
        "Capture a single DOM element by CSS selector, with optional padding, hidden or masked page regions.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args: Args) => {
      const timeoutMs = resolveTimeout(ctx, args.timeoutMs);
      return runTool(ctx, "screenshot_element", timeoutMs, async ({ signal }) => {
        await ctx.guard.assertAllowed(args.url);
        const viewport = resolveViewport(ctx, args.viewport);
        const tuning = resolveTuning(ctx, args);

        return withPage(
          ctx,
          {
            viewport,
            colorScheme: args.colorScheme,
            userAgent: args.userAgent,
            headers: args.headers,
            cookies: args.cookies,
            cookiesUrl: args.url,
            timeoutMs,
            signal,
          },
          async (page) => {
            await navigate(ctx, page, args);
            const locator = page.locator(args.selector).first();
            try {
              // Leave headroom so a missing element reports selector_not_found before the hard call deadline.
              const waitTimeout = Math.max(500, Math.min(timeoutMs - 500, 10_000));
              await locator.waitFor({ state: "visible", timeout: waitTimeout });
            } catch (error) {
              throw new AppError("selector_not_found", `Selector "${args.selector}" not found or not visible.`, {
                hint: "Inspect the page with page_text, or wait for it explicitly.",
                cause: error,
              });
            }

            if (args.hide && args.hide.length > 0) {
              await page.evaluate((selectors: string[]) => {
                for (const selector of selectors) {
                  document.querySelectorAll(selector).forEach((node) => {
                    (node as HTMLElement).style.visibility = "hidden";
                  });
                }
              }, args.hide);
            }

            const mask = args.mask?.map((selector) => page.locator(selector));
            const padding = args.padding ?? 0;
            const box = await locator.boundingBox();
            if (!box) {
              throw new AppError("selector_not_found", `Selector "${args.selector}" has no visible box.`, {
                hint: "The element may be hidden, zero-sized, or off-screen.",
              });
            }

            const clip = await elementClip(page, box, padding);
            const raw = await page.screenshot({
              type: tuning.format,
              ...(tuning.format === "png" ? {} : { quality: tuning.quality }),
              clip,
              mask,
              animations: "disabled",
              caret: "hide",
              timeout: timeoutMs,
            });

            const outcome = await finalizeImage(raw, tuning);
            const savedPath =
              args.saveToDisk && ctx.config.features.saveToDisk
                ? await saveImageToDisk(ctx.config.outputDir, outcome)
                : undefined;

            return imageResult({
              outcome,
              savedPath,
              extra: {
                url: page.url(),
                selector: args.selector,
                padding,
                element: { width: Math.round(box.width), height: Math.round(box.height) },
              },
            });
          },
        );
      });
    },
  );
}
