import type {
  Browser,
  BrowserContext,
  BrowserServer,
  LaunchOptions,
} from "playwright-core";
import type { Config } from "../config/schema.js";
import type { BrowserStatus, ViewportOptions } from "../types.js";
import { AppError } from "../util/errors.js";
import type { Logger } from "../util/logger.js";
import { requireBrowserLocation } from "./locate.js";

type PlaywrightModule = typeof import("playwright-core");

let playwrightPromise: Promise<PlaywrightModule> | undefined;

/**
 * `playwright-core` costs ~70 MB RSS on import. Load it only when a browser is
 * actually needed so an idle stdio/HTTP server stays small.
 */
async function loadPlaywright(): Promise<PlaywrightModule> {
  playwrightPromise ??= import("playwright-core");
  try {
    return await playwrightPromise;
  } catch (error) {
    playwrightPromise = undefined;
    throw error;
  }
}

export interface NewContextOptions {
  viewport: ViewportOptions;
  colorScheme?: "light" | "dark" | "no-preference";
  userAgent?: string;
  extraHTTPHeaders?: Record<string, string>;
  locale?: string;
  timezoneId?: string;
  reducedMotion?: "reduce" | "no-preference";
}

export interface PoolHooks {
  onBrowserPid?: (pid: number | undefined) => void;
}

/**
 * One shared Chromium instance, launched lazily, relaunched after crashes,
 * closed after `browser.idleMs` of no contexts.
 *
 * Uses launchServer + connect so the OS pid is available for daemon cleanup
 * (Playwright's `Browser` does not expose the child process).
 */
export class BrowserPool {
  private browser: Browser | null = null;
  private server: BrowserServer | null = null;
  private launching: Promise<Browser> | null = null;
  private readonly contexts = new Set<BrowserContext>();
  private idleTimer: NodeJS.Timeout | undefined;
  private closing = false;
  private lastVersion: string | undefined;

  constructor(
    private readonly config: Config,
    private readonly log: Logger,
    private readonly hooks: PoolHooks = {},
  ) {}

  get contextCount(): number {
    return this.contexts.size;
  }

  status(): BrowserStatus {
    return {
      running: this.browser?.isConnected() ?? false,
      pid: this.server?.process()?.pid ?? undefined,
      version: this.lastVersion,
    };
  }

  async prewarm(): Promise<{ status: BrowserStatus; launchMs: number; alreadyRunning: boolean }> {
    const wasRunning = this.browser?.isConnected() ?? false;
    const started = performance.now();
    await this.acquire();
    this.scheduleIdleClose();
    return {
      status: this.status(),
      launchMs: Math.round(performance.now() - started),
      alreadyRunning: wasRunning,
    };
  }

  async acquire(): Promise<Browser> {
    // A concurrent browser_stop() wins; wait for it to finish, then relaunch.
    while (this.closing) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    this.clearIdleTimer();
    if (this.browser?.isConnected()) return this.browser;
    if (this.launching) return this.launching;

    this.launching = this.launch()
      .then((browser) => {
        this.browser = browser;
        this.lastVersion = browser.version();
        this.hooks.onBrowserPid?.(this.server?.process()?.pid ?? undefined);
        browser.on("disconnected", () => {
          if (this.browser === browser) {
            this.browser = null;
            this.server = null;
            this.hooks.onBrowserPid?.(undefined);
            this.log.warn("browser disconnected");
          }
        });
        return browser;
      })
      .catch((error: unknown) => {
        this.browser = null;
        this.server = null;
        throw error instanceof AppError
          ? error
          : new AppError("browser_failed", error instanceof Error ? error.message : "Browser launch failed.", {
              hint: "Check that Chrome/Chromium is installed and runnable.",
              cause: error,
            });
      })
      .finally(() => {
        this.launching = null;
      });

    return this.launching;
  }

  private async launch(): Promise<Browser> {
    const started = performance.now();
    const options: LaunchOptions = {
      headless: this.config.browser.headless,
      args: [
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-default-apps",
        "--disable-dev-shm-usage",
        "--disable-extensions",
        "--disable-sync",
        "--hide-scrollbars",
        "--mute-audio",
        "--no-default-browser-check",
        "--no-first-run",
        "--disable-features=Translate,MediaRouter,OptimizationHints",
        ...(this.config.browser.noSandbox ? ["--no-sandbox"] : []),
        ...this.config.browser.args,
      ],
      timeout: 30_000,
    };

    if (this.config.browser.executablePath) {
      options.executablePath = this.config.browser.executablePath;
    } else if (this.config.browser.channel) {
      options.channel = this.config.browser.channel;
    } else {
      const located = requireBrowserLocation();
      options.executablePath = located.path;
      this.log.debug("browser located", { source: located.source });
    }

    const { chromium } = await loadPlaywright();
    const server = await chromium.launchServer(options);
    this.server = server;
    try {
      const browser = await chromium.connect(server.wsEndpoint());
      this.log.info("browser launched", {
        version: browser.version(),
        pid: server.process()?.pid,
        launchMs: Math.round(performance.now() - started),
        headless: options.headless,
      });
      server.on("close", () => {
        if (this.server === server) {
          this.server = null;
          this.browser = null;
          this.hooks.onBrowserPid?.(undefined);
        }
      });
      return browser;
    } catch (error) {
      this.server = null;
      await server.close().catch(() => undefined);
      throw error;
    }
  }

  async newContext(opts: NewContextOptions): Promise<BrowserContext> {
    const browser = await this.acquire();
    const context = await browser.newContext({
      viewport: { width: opts.viewport.width, height: opts.viewport.height },
      deviceScaleFactor: opts.viewport.deviceScaleFactor,
      acceptDownloads: false,
      serviceWorkers: "block",
      ignoreHTTPSErrors: false,
      colorScheme: opts.colorScheme,
      userAgent: opts.userAgent,
      extraHTTPHeaders: opts.extraHTTPHeaders,
      locale: opts.locale,
      timezoneId: opts.timezoneId,
      reducedMotion: opts.reducedMotion,
      javaScriptEnabled: true,
    });

    // No permissions (notifications, geolocation, camera, clipboard write, ...).
    await context.grantPermissions([]).catch(() => undefined);
    context.on("page", (page) => {
      page.on("download", () => {
        void page.close().catch(() => undefined);
      });
      page.on("dialog", (dialog) => {
        void dialog.dismiss().catch(() => undefined);
      });
    });

    this.contexts.add(context);
    context.on("close", () => {
      this.contexts.delete(context);
      this.scheduleIdleClose();
    });
    this.log.debug("context opened", { viewport: opts.viewport, contexts: this.contexts.size });
    return context;
  }

  /** Close all contexts and the browser process. Safe to call when nothing is running. */
  async close(): Promise<void> {
    this.closing = true;
    this.clearIdleTimer();
    const browser = this.browser;
    const server = this.server;
    this.browser = null;
    this.server = null;

    const contexts = [...this.contexts];
    this.contexts.clear();
    for (const context of contexts) {
      await context.close().catch(() => undefined);
    }

    if (browser) {
      await Promise.race([browser.close().catch(() => undefined), delay(3000)]);
    }
    if (server) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        server.close().catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            this.log.warn("browser close timed out; killing process");
            void server.kill().catch(() => undefined).finally(resolve);
          }, 5000);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }

    this.hooks.onBrowserPid?.(undefined);
    this.closing = false;
  }

  private scheduleIdleClose(): void {
    const idleMs = this.config.browser.idleMs;
    if (idleMs <= 0 || this.closing) return;
    if (this.contexts.size > 0) return;
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      if (this.contexts.size > 0 || !this.browser) return;
      this.log.info("closing idle browser", { idleMs });
      void this.close();
    }, idleMs);
    this.idleTimer.unref?.();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}
