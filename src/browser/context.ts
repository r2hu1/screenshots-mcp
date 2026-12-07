import type { Page } from "playwright-core";
import { installRouteGuard } from "../security/routeGuard.js";
import type { AppContext, CookieInput, ViewportOptions } from "../types.js";
import { AppError, normalizeError } from "../util/errors.js";

export interface PageOptions {
  viewport: ViewportOptions;
  colorScheme?: "light" | "dark" | "no-preference";
  reducedMotion?: "reduce" | "no-preference";
  userAgent?: string;
  headers?: Record<string, string>;
  cookies?: CookieInput[];
  /** Base URL used to scope cookies that don't declare a domain. */
  cookiesUrl?: string;
  locale?: string;
  timeoutMs: number;
  signal: AbortSignal;
}

/**
 * Opens an isolated context + page, installs the route guard, and guarantees cleanup.
 * An aborted (timed-out) call closes the context to unblock Playwright operations.
 */
export async function withPage<T>(ctx: AppContext, opts: PageOptions, fn: (page: Page) => Promise<T>): Promise<T> {
  ctx.lifecycle.assertAccepting();
  const context = await ctx.pool.newContext({
    viewport: opts.viewport,
    colorScheme: opts.colorScheme,
    userAgent: opts.userAgent,
    extraHTTPHeaders: opts.headers,
    locale: opts.locale,
    reducedMotion: opts.reducedMotion,
  });

  const onAbort = (): void => {
    void context.close().catch(() => undefined);
  };
  opts.signal.addEventListener("abort", onAbort, { once: true });

  try {
    if (opts.signal.aborted) throw normalizeError(opts.signal.reason);
    const page = await context.newPage();
    page.setDefaultTimeout(opts.timeoutMs);
    page.setDefaultNavigationTimeout(opts.timeoutMs);
    await installRouteGuard(page, ctx.guard, ctx.log);

    if (opts.cookies && opts.cookies.length > 0) {
      const cookies = opts.cookies.map((cookie) => {
        if (cookie.url || cookie.domain) return cookie;
        if (!opts.cookiesUrl) {
          throw new AppError("invalid_input", `Cookie "${cookie.name}" needs a domain, url, or a page URL.`);
        }
        return { ...cookie, url: opts.cookiesUrl };
      });
      await context.addCookies(cookies);
    }

    return await fn(page);
  } catch (error) {
    throw normalizeError(error);
  } finally {
    opts.signal.removeEventListener("abort", onAbort);
    await context.close().catch(() => undefined);
  }
}
