export type ErrorCode =
  | "invalid_input"
  | "blocked_url"
  | "navigation_failed"
  | "timeout"
  | "selector_not_found"
  | "queue_full"
  | "shutting_down"
  | "browser_failed"
  | "output_too_large"
  | "unsupported"
  | "config"
  | "internal";

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly hint?: string;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, opts: { hint?: string; details?: Record<string, unknown>; cause?: unknown } = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = "AppError";
    this.code = code;
    this.hint = opts.hint;
    this.details = opts.details;
  }
}

export class TimeoutError extends AppError {
  constructor(message: string, hint = "Increase timeoutMs or simplify the page.") {
    super("timeout", message, { hint });
    this.name = "TimeoutError";
  }
}

export class ShuttingDownError extends AppError {
  constructor() {
    super("shutting_down", "Server is shutting down; no new jobs accepted.", {
      hint: "Wait a moment, then retry. Start the daemon again if it exited.",
    });
    this.name = "ShuttingDownError";
  }
}

export class QueueFullError extends AppError {
  constructor(queued: number) {
    super("queue_full", `Queue full (${queued} waiting).`, {
      hint: "Retry shortly, or raise SCREENSHOT_MCP_QUEUE_MAX.",
    });
    this.name = "QueueFullError";
  }
}

const PW_TIMEOUT = /Timeout \d+ms exceeded|timeout of \d+ms exceeded|TimeoutError/i;
const SELECTOR_MISS = /waiting for (locator|selector)|strict mode violation|resolved to \d+ elements/i;
const NAV_FAIL = /net::ERR_|Navigation failed|frame was detached|ERR_ABORTED|cannot navigate/i;

/** Translate unknown thrown values into a small, actionable AppError. Never leak stacks to clients. */
export function normalizeError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof Error) {
    const msg = error.message;
    if (error.name === "TimeoutError" || PW_TIMEOUT.test(msg)) {
      return new TimeoutError(msg.split("\n")[0] ?? "Operation timed out");
    }
    if (SELECTOR_MISS.test(msg)) {
      return new AppError("selector_not_found", firstLine(msg), {
        hint: "Check the selector, or wait for the element explicitly with waitForSelector.",
        cause: error,
      });
    }
    if (NAV_FAIL.test(msg)) {
      return new AppError("navigation_failed", firstLine(msg), {
        hint: "Verify the URL is reachable and the page loads in Chrome.",
        cause: error,
      });
    }
    if (/Target (page|closed)|has been closed|Browser has been closed|browser has disconnected/i.test(msg)) {
      return new AppError("browser_failed", "Browser or page closed during capture.", {
        hint: "Retry; the browser relaunches automatically.",
        cause: error,
      });
    }
    return new AppError("internal", firstLine(msg) || "Unexpected error.", { cause: error });
  }
  return new AppError("internal", "Unexpected non-Error failure.", { cause: error });
}

function firstLine(text: string): string {
  return (text.split("\n")[0] ?? "").slice(0, 300).trim();
}
