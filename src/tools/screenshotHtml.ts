import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { capturePage } from "../browser/capture.js";
import { withPage } from "../browser/context.js";
import type { AppContext } from "../types.js";
import { AppError } from "../util/errors.js";
import { finalizeImage } from "../util/image.js";
import { imageResult, saveImageToDisk } from "../util/result.js";
import {
  captureFields,
  resolveDelay,
  resolveTimeout,
  resolveTuning,
  resolveViewport,
  resolveWaitUntil,
  runTool,
  type CommonCaptureArgs,
} from "./common.js";

const inputSchema = {
  html: z.string().min(1).describe("Raw HTML (may include <style> and <script>). Max size from config."),
  waitForSelector: z.string().min(1).describe("Wait for this selector to be visible.").optional(),
  delayMs: z.number().int().min(0).max(60_000).describe("Extra wait after rendering.").optional(),
  timeoutMs: z.number().int().min(1000).max(180_000).describe("Hard timeout for this call.").optional(),
  viewport: captureFields.viewport,
  format: captureFields.format,
  quality: captureFields.quality,
  fullPage: z.boolean().describe("Capture the full scrollable page. Default true.").optional(),
  colorScheme: captureFields.colorScheme,
  saveToDisk: captureFields.saveToDisk,
};

type Args = CommonCaptureArgs & { html: string };

export function registerScreenshotHtml(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "screenshot_html",
    {
      title: "Screenshot HTML",
      description:
        "Render a raw HTML/CSS string in an isolated page and screenshot it. Subresources still pass the SSRF guard.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args: Args) => {
      const timeoutMs = resolveTimeout(ctx, args.timeoutMs);
      return runTool(ctx, "screenshot_html", timeoutMs, async ({ signal }) => {
        const bytes = Buffer.byteLength(args.html, "utf8");
        if (bytes > ctx.config.limits.maxHtmlBytes) {
          throw new AppError("invalid_input", `HTML is ${bytes} bytes; limit is ${ctx.config.limits.maxHtmlBytes}.`, {
            hint: "Raise SCREENSHOT_MCP_MAX_HTML_BYTES or serve the page over HTTP.",
          });
        }
        const viewport = resolveViewport(ctx, args.viewport);
        const tuning = resolveTuning(ctx, args);

        return withPage(
          ctx,
          {
            viewport,
            colorScheme: args.colorScheme,
            timeoutMs,
            signal,
          },
          async (page) => {
            await page.setContent(args.html, { waitUntil: resolveWaitUntil(args), timeout: timeoutMs });
            if (args.waitForSelector) {
              try {
                await page.waitForSelector(args.waitForSelector, { state: "visible" });
              } catch (error) {
                throw new AppError(
                  "selector_not_found",
                  `Selector "${args.waitForSelector}" not found or not visible.`,
                  { cause: error },
                );
              }
            }
            const delay = resolveDelay(ctx, args.delayMs);
            if (delay > 0) await page.waitForTimeout(delay);

            const raw = await capturePage(page, {
              fullPage: args.fullPage ?? true,
              format: tuning.format,
              quality: tuning.quality,
              maxFullPageHeight: ctx.config.limits.maxFullPageHeight,
              viewport,
              timeoutMs,
            });
            const outcome = await finalizeImage(raw.buffer, tuning);
            const savedPath =
              args.saveToDisk && ctx.config.features.saveToDisk
                ? await saveImageToDisk(ctx.config.outputDir, outcome)
                : undefined;

            return imageResult({
              outcome,
              savedPath,
              extra: { source: "html", truncated: raw.truncated, viewport },
            });
          },
        );
      });
    },
  );
}
