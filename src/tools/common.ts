import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Page } from "playwright-core";
import { z } from "zod";
import { AppError, normalizeError } from "../util/errors.js";
import { errorResult, resultBytes } from "../util/result.js";
import type {
  AppContext,
  CaptureTuning,
  CookieInput,
  ScreenshotFormat,
  ViewportOptions,
  WaitUntil,
} from "../types.js";

export const DEFAULTS = {
  viewport: { width: 1280, height: 800 },
  quality: 70,
  waitUntil: "load" as WaitUntil,
  maxTimeoutMs: 180_000,
};

export const cookieSchema = z
  .object({
    name: z.string().min(1),
    value: z.string(),
    domain: z.string().min(1).optional(),
    path: z.string().optional(),
    url: z.string().optional(),
    expires: z.number().optional(),
    httpOnly: z.boolean().optional(),
    secure: z.boolean().optional(),
    sameSite: z.enum(["Strict", "Lax", "None"]).optional(),
  })
  .strict();

export const viewportSchema = z
  .object({
    width: z.number().int().min(64).max(10_000).optional(),
    height: z.number().int().min(64).max(10_000).optional(),
    deviceScaleFactor: z.number().min(1).max(4).optional(),
  })
  .strict();

export const captureFields = {
  viewport: viewportSchema
    .describe("Viewport in CSS pixels. Defaults to 1280x800, deviceScaleFactor 1. Clamped by server limits.")
    .optional(),
  format: z.enum(["jpeg", "png", "webp"]).describe("Image format. Default jpeg (smallest).").optional(),
  quality: z.number().int().min(1).max(100).describe("JPEG/WebP quality, 1-100. Default 70.").optional(),
  fullPage: z.boolean().describe("Capture the full scrollable page. Default false.").optional(),
  waitUntil: z
    .enum(["load", "domcontentloaded", "networkidle", "commit"])
    .describe("Navigation readiness event. Default load.")
    .optional(),
  waitForSelector: z.string().min(1).describe("Wait for this CSS selector to be visible after navigation.").optional(),
  delayMs: z.number().int().min(0).max(60_000).describe("Extra wait after load, capped by the server.").optional(),
  timeoutMs: z.number().int().min(1000).max(180_000).describe("Hard timeout for this call in ms.").optional(),
  colorScheme: z.enum(["light", "dark", "no-preference"]).describe("Emulated prefers-color-scheme.").optional(),
  userAgent: z.string().min(1).max(512).describe("Override the User-Agent.").optional(),
  headers: z.record(z.string(), z.string()).describe("Extra HTTP headers for every request.").optional(),
  cookies: z.array(cookieSchema).max(50).describe("Cookies to seed the isolated context.").optional(),
  saveToDisk: z
    .boolean()
    .describe("Write the image under the server output dir and return the path instead of image bytes.")
    .optional(),
};

export interface CommonCaptureArgs {
  viewport?: { width?: number; height?: number; deviceScaleFactor?: number };
  format?: ScreenshotFormat;
  quality?: number;
  fullPage?: boolean;
  waitUntil?: WaitUntil;
  waitForSelector?: string;
  delayMs?: number;
  timeoutMs?: number;
  colorScheme?: "light" | "dark" | "no-preference";
  userAgent?: string;
  headers?: Record<string, string>;
  cookies?: CookieInput[];
  saveToDisk?: boolean;
}

export interface ToolJob {
  signal: AbortSignal;
  requestId: string;
}

export function resolveTimeout(ctx: AppContext, requested?: number): number {
  const timeout = requested ?? ctx.config.limits.callTimeoutMs;
  return Math.min(Math.max(timeout, 1000), DEFAULTS.maxTimeoutMs);
}

export function resolveViewport(ctx: AppContext, viewport?: CommonCaptureArgs["viewport"]): ViewportOptions {
  const { limits } = ctx.config;
  const width = viewport?.width ?? DEFAULTS.viewport.width;
  const height = viewport?.height ?? DEFAULTS.viewport.height;
  const deviceScaleFactor = viewport?.deviceScaleFactor ?? 1;
  if (width > limits.maxViewportWidth || height > limits.maxViewportHeight) {
    throw new AppError(
      "invalid_input",
      `Viewport ${width}x${height} exceeds the ${limits.maxViewportWidth}x${limits.maxViewportHeight} limit.`,
      { hint: "Reduce viewport dimensions or raise SCREENSHOT_MCP_MAX_VIEWPORT_WIDTH/HEIGHT." },
    );
  }
  return { width, height, deviceScaleFactor };
}

export function resolveTuning(ctx: AppContext, args: CommonCaptureArgs): CaptureTuning {
  const { limits, capture } = ctx.config;
  return {
    format: args.format ?? capture.defaultFormat,
    quality: args.quality ?? capture.defaultQuality,
    maxDimension: limits.maxDimension,
    maxBytes: limits.maxOutputBytes,
  };
}

export function resolveDelay(ctx: AppContext, delayMs?: number): number {
  if (!delayMs || delayMs <= 0) return 0;
  return Math.min(delayMs, ctx.config.limits.maxDelayMs);
}

export function resolveWaitUntil(args: CommonCaptureArgs): WaitUntil {
  return args.waitUntil ?? DEFAULTS.waitUntil;
}

/**
 * Single entry point for every tool call: state gate, FIFO limiter, hard timeout,
 * structured logging, stats, and typed isError results (never raw exceptions).
 */
export async function runTool(
  ctx: AppContext,
  tool: string,
  timeoutMs: number,
  fn: (job: ToolJob) => Promise<CallToolResult>,
): Promise<CallToolResult> {
  const requestId = randomUUID().slice(0, 8);
  const log = ctx.log.child({ requestId, tool });
  const started = performance.now();
  ctx.lifecycle.touchActivity();

  try {
    ctx.lifecycle.assertAccepting();
    ctx.stats.totalCalls += 1;
    const result = await ctx.limiter.run((signal) => fn({ signal, requestId }), {
      label: tool,
      timeoutMs,
    });
    const bytes = resultBytes(result);
    ctx.stats.bytesReturned += bytes;
    log.info("tool call", {
      durationMs: Math.round(performance.now() - started),
      bytes,
      ok: !result.isError,
      active: ctx.limiter.activeCount,
      queued: ctx.limiter.queuedCount,
    });
    return result;
  } catch (error) {
    const appError = normalizeError(error);
    ctx.stats.totalErrors += 1;
    ctx.stats.lastError = { code: appError.code, message: appError.message, at: new Date().toISOString() };
    log.error("tool call failed", {
      code: appError.code,
      message: appError.message,
      durationMs: Math.round(performance.now() - started),
      error,
    });
    return errorResult(appError);
  }
}

export interface NavigationArgs {
  url: string;
  waitUntil?: WaitUntil;
  waitForSelector?: string;
  delayMs?: number;
  timeoutMs?: number;
}

/** Navigate, check readiness and re-validate the final URL. */
export async function navigate(ctx: AppContext, page: Page, args: NavigationArgs): Promise<void> {
  const waitUntil = resolveWaitUntil(args as CommonCaptureArgs);
  const timeout = args.timeoutMs ?? ctx.config.limits.callTimeoutMs;
  const response = await page.goto(args.url, { waitUntil, timeout });
  if (response && response.status() >= 400) {
    ctx.log.debug("navigation returned error status", { status: response.status(), url: args.url });
  }

  if (args.waitForSelector) {
    try {
      await page.waitForSelector(args.waitForSelector, { state: "visible", timeout });
    } catch (error) {
      throw new AppError("selector_not_found", `Selector "${args.waitForSelector}" not found or not visible.`, {
        hint: "Check the selector; use page_text to inspect the page.",
        cause: error,
      });
    }
  }

  const delay = resolveDelay(ctx, args.delayMs);
  if (delay > 0) await page.waitForTimeout(delay);

  const finalUrl = page.url();
  if (finalUrl.startsWith("http://") || finalUrl.startsWith("https://")) {
    await ctx.guard.assertAllowed(finalUrl);
  }
}

export function registerJsonTool(
  server: McpServer,
  name: string,
  config: {
    title: string;
    description: string;
    inputSchema?: Record<string, z.ZodType>;
    annotations?: Record<string, unknown>;
  },
  handler: (args: Record<string, unknown>) => Promise<CallToolResult>,
): void {
  server.registerTool(
    name,
    {
      title: config.title,
      description: config.description,
      inputSchema: config.inputSchema as never,
      annotations: config.annotations as never,
    },
    handler as never,
  );
}
