import { ShuttingDownError } from "../util/errors.js";
import type { Logger } from "../util/logger.js";

type Cleanup = { name: string; run: () => Promise<void> | void };
type Phase = "running" | "draining" | "closed";

export interface LifecycleOptions {
  log: Logger;
  drainMs: number;
  serverIdleExitMs: number;
}

/**
 * Tracks accepting/draining/closed state, idle-exit timer and ordered cleanup.
 * New tool calls are rejected once shutdown starts; in-flight jobs get `drainMs`.
 */
export class Lifecycle {
  private phase: Phase = "running";
  private readonly cleanups: Cleanup[] = [];
  private drain: (() => Promise<void>) | undefined;
  private shutdownPromise: Promise<void> | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private readonly log: Logger;
  private readonly drainMs: number;
  private readonly idleExitMs: number;
  private startedAt = Date.now();
  private lastActivityAt = Date.now();
  /** Runs after cleanup; CLI uses it to exit the process. */
  onShutdownComplete: ((reason: string) => void) | undefined;

  constructor(opts: LifecycleOptions) {
    this.log = opts.log;
    this.drainMs = opts.drainMs;
    this.idleExitMs = opts.serverIdleExitMs;
  }

  get shuttingDown(): boolean {
    return this.phase !== "running";
  }

  get state(): Phase {
    return this.phase;
  }

  get uptimeMs(): number {
    return Date.now() - this.startedAt;
  }

  get lastActivityMs(): number {
    return this.lastActivityAt;
  }

  get idleForMs(): number {
    return Date.now() - this.lastActivityAt;
  }

  assertAccepting(): void {
    if (this.phase !== "running") throw new ShuttingDownError();
  }

  setDrain(fn: () => Promise<void>): void {
    this.drain = fn;
  }

  registerCleanup(name: string, fn: () => Promise<void> | void): void {
    this.cleanups.push({ name, run: fn });
  }

  /** Call at the start of every tool invocation. Resets the idle-exit timer. */
  touchActivity(): void {
    this.lastActivityAt = Date.now();
    if (this.idleExitMs <= 0 || this.phase !== "running") return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.phase !== "running") return;
      this.log.info("idle exit", { idleMs: this.idleExitMs });
      void this.shutdown("idle-exit");
    }, this.idleExitMs);
    this.idleTimer.unref?.();
  }

  async shutdown(reason: string): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.phase = "draining";
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    this.log.info("shutdown starting", { reason, drainMs: this.drainMs });

    this.shutdownPromise = (async () => {
      try {
        if (this.drain) {
          await Promise.race([this.drain(), sleep(this.drainMs).then(() => undefined)]);
        }
      } catch (error) {
        this.log.warn("drain failed", { error: String(error) });
      }
      this.phase = "closed";
      for (const cleanup of this.cleanups) {
        const started = performance.now();
        try {
          await Promise.race([Promise.resolve(cleanup.run()), sleep(10_000).then(() => undefined)]);
          this.log.debug("cleanup complete", { name: cleanup.name, ms: Math.round(performance.now() - started) });
        } catch (error) {
          this.log.warn("cleanup failed", { name: cleanup.name, error: String(error) });
        }
      }
      this.log.info("shutdown complete", { reason });
      this.onShutdownComplete?.(reason);
    })();

    return this.shutdownPromise;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
