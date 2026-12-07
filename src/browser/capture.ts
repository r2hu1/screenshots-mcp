import type { Locator, Page } from "playwright-core";
import type { ScreenshotFormat, ViewportOptions } from "../types.js";

export interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageCaptureOptions {
  fullPage: boolean;
  format: ScreenshotFormat;
  quality: number;
  maxFullPageHeight: number;
  viewport: ViewportOptions;
  clip?: Clip;
  mask?: Locator[];
  timeoutMs: number;
}

export interface RawCapture {
  buffer: Buffer;
  truncated: boolean;
}

export async function capturePage(page: Page, opts: PageCaptureOptions): Promise<RawCapture> {
  let clip = opts.clip;
  let truncated = false;

  if (!clip && opts.fullPage) {
    const height = await page.evaluate(() => {
      const doc = document.documentElement;
      const body = document.body;
      return Math.max(doc?.scrollHeight ?? 0, body?.scrollHeight ?? 0, window.innerHeight);
    });
    if (height > opts.maxFullPageHeight) {
      truncated = true;
      clip = { x: 0, y: 0, width: opts.viewport.width, height: opts.maxFullPageHeight };
    }
  }

  const options: Parameters<Page["screenshot"]>[0] = {
    type: opts.format,
    animations: "disabled",
    caret: "hide",
    timeout: opts.timeoutMs,
    mask: opts.mask,
  };
  if (opts.format !== "png") options.quality = opts.quality;

  const buffer = clip
    ? await page.screenshot({ ...options, clip })
    : await page.screenshot({ ...options, fullPage: opts.fullPage });

  return { buffer, truncated };
}

/** Expand an element box by padding, clamped to the document bounds. */
export async function elementClip(
  page: Page,
  box: { x: number; y: number; width: number; height: number },
  padding: number,
): Promise<Clip> {
  const doc = await page.evaluate(() => ({
    width: Math.max(document.documentElement?.scrollWidth ?? 0, document.body?.scrollWidth ?? 0, window.innerWidth),
    height: Math.max(document.documentElement?.scrollHeight ?? 0, document.body?.scrollHeight ?? 0, window.innerHeight),
  }));
  const x = Math.max(0, Math.floor(box.x - padding));
  const y = Math.max(0, Math.floor(box.y - padding));
  const width = Math.max(1, Math.min(Math.ceil(box.width + padding * 2), Math.ceil(doc.width - x)));
  const height = Math.max(1, Math.min(Math.ceil(box.height + padding * 2), Math.ceil(doc.height - y)));
  return { x, y, width, height };
}
