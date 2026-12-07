import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { capturePage } from "../browser/capture.js";
import { withPage } from "../browser/context.js";
import type { AppContext } from "../types.js";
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
  url: z.string().min(1).describe("Absolute http(s) URL to capture."),
  ...captureFields,
};

type Args = CommonCaptureArgs & { url: string };

export function registerScreenshotUrl(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "screenshot_url",
    {
      title: "Screenshot URL",
      description:
        "Capture a screenshot of a web page. Isolated browser context per call, SSRF-guarded, returns an image block or a saved file path. Defaults to viewport-only JPEG q70.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args: Args) => {
      const timeoutMs = resolveTimeout(ctx, args.timeoutMs);
      return runTool(ctx, "screenshot_url", timeoutMs, async ({ signal }) => {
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
            const raw = await capturePage(page, {
              fullPage: args.fullPage ?? false,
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
            if (args.saveToDisk && !ctx.config.features.saveToDisk) {
              ctx.log.warn("saveToDisk requested but disabled by config");
            }
            return imageResult({
              outcome,
              savedPath,
              extra: {
                url: page.url(),
                title: await page.title().catch(() => undefined),
                truncated: raw.truncated,
                viewport,
              },
            });
          },
        );
      });
    },
  );
}
