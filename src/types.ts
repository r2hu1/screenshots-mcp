import type { BrowserContext, Page } from "playwright-core";
import type { BrowserPool } from "./browser/pool.js";
import type { Config } from "./config/schema.js";
import type { Limiter } from "./queue/limiter.js";
import type { UrlGuard } from "./security/urlGuard.js";
import type { Lifecycle } from "./server/lifecycle.js";
import type { Logger } from "./util/logger.js";

export type ScreenshotFormat = "jpeg" | "png" | "webp";

export type WaitUntil = "load" | "domcontentloaded" | "networkidle" | "commit";

export interface ViewportOptions {
  width: number;
  height: number;
  deviceScaleFactor: number;
}

export interface CookieInput {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  url?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "Strict" | "Lax" | "None";
}

export interface CaptureTuning {
  format: ScreenshotFormat;
  quality: number;
  maxDimension: number;
  maxBytes: number;
}

export interface ImageOutcome {
  data: Buffer;
  mimeType: string;
  format: ScreenshotFormat;
  width: number;
  height: number;
  bytes: number;
}

export interface ScreenshotStats {
  width: number;
  height: number;
  bytes: number;
  format: ScreenshotFormat;
  truncated?: boolean;
}

export interface BrowserStatus {
  running: boolean;
  pid?: number;
  version?: string;
}

export interface PageSession {
  context: BrowserContext;
  page: Page;
  close: () => Promise<void>;
}

export const MIME_BY_FORMAT: Record<ScreenshotFormat, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export interface LastError {
  code: string;
  message: string;
  at: string;
}

export interface Stats {
  totalCalls: number;
  totalErrors: number;
  bytesReturned: number;
  lastError?: LastError;
}

export interface AppContext {
  config: Config;
  log: Logger;
  guard: UrlGuard;
  pool: BrowserPool;
  limiter: Limiter;
  lifecycle: Lifecycle;
  stats: Stats;
  version: string;
  startedAt: number;
  transport: "stdio" | "http";
  token?: string;
  /** Schedule a graceful shutdown; resolves when shutdown has been initiated. */
  requestShutdown: (reason: string, exitCode?: number) => void;
}
