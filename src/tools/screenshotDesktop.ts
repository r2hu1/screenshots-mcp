import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { captureDesktop } from "../browser/desktop.js";
import type { AppContext } from "../types.js";
import { finalizeImage } from "../util/image.js";
import { imageResult, saveImageToDisk } from "../util/result.js";
import { resolveTimeout, resolveTuning, runTool, type CommonCaptureArgs } from "./common.js";

const inputSchema = {
  mode: z.enum(["screen", "display", "window"]).describe("screen = primary display, display = numbered display."),
  display: z.number().int().min(1).max(16).describe("1-based display index for mode=display.").optional(),
  window: z.string().min(1).describe("Window identifier (not supported on all platforms).").optional(),
  format: z.enum(["jpeg", "png", "webp"]).describe("Image format. Default jpeg.").optional(),
  quality: z.number().int().min(1).max(100).describe("JPEG/WebP quality. Default 70.").optional(),
  timeoutMs: z.number().int().min(1000).max(180_000).describe("Hard timeout for this call.").optional(),
  saveToDisk: z.boolean().describe("Save to disk and return the path instead of image bytes.").optional(),
};

type Args = CommonCaptureArgs & {
  mode: "screen" | "display" | "window";
  display?: number;
  window?: string;
};

export function registerScreenshotDesktop(server: McpServer, ctx: AppContext): void {
  server.registerTool(
    "screenshot_desktop",
    {
      title: "Screenshot Desktop",
      description:
        "Opt-in desktop capture using the OS (screencapture / ImageMagick / PowerShell). Disabled unless ENABLE_DESKTOP=1.",
      inputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args: Args) => {
      const timeoutMs = resolveTimeout(ctx, args.timeoutMs);
      return runTool(ctx, "screenshot_desktop", timeoutMs, async () => {
        const tuning = resolveTuning(ctx, args);
        const raw = await captureDesktop({ mode: args.mode, display: args.display, window: args.window });
        const outcome = await finalizeImage(raw, tuning);
        const savedPath =
          args.saveToDisk && ctx.config.features.saveToDisk
            ? await saveImageToDisk(ctx.config.outputDir, outcome)
            : undefined;
        return imageResult({
          outcome,
          savedPath,
          extra: { mode: args.mode, display: args.display ?? null },
        });
      });
    },
  );
}
