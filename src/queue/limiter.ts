import { AppError, QueueFullError, ShuttingDownError, TimeoutError } from "../util/errors.js";

export interface RunOptions {
  timeoutMs: number;
  label: string;
}

type Job<T> = {
  run: (signal: AbortSignal) => Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
  controller: AbortController;
  timer: NodeJS.Timeout;
  label: string;
  settled: boolean;
};

export interface LimiterOptions {
  concurrency: number;
  queueMax: number;
}

/**
 * FIFO concurrency limiter with a hard per-call deadline that starts at enqueue time.
 * Closing rejects queued jobs and aborts active ones.
 */
export class Limiter {
  private readonly concurrency: number;
  private readonly queueMax: number;
  private active = 0;
  private closed = false;
  private readonly queue: Job<unknown>[] = [];
  private readonly running = new Set<Job<unknown>>();
  private idleWaiters: Array<() => void> = [];

  constructor(opts: LimiterOptions) {
    this.concurrency = opts.concurrency;
    this.queueMax = opts.queueMax;
  }

  get activeCount(): number {
    return this.active;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  run<T>(fn: (signal: AbortSignal) => Promise<T>, opts: RunOptions): Promise<T> {
    if (this.closed) return Promise.reject(new ShuttingDownError());

    return new Promise<T>((resolve, reject) => {
      if (this.active >= this.concurrency && this.queue.length >= this.queueMax) {
        reject(new QueueFullError(this.queue.length));
        return;
      }

      const controller = new AbortController();
      const job: Job<T> = {
        run: fn,
        resolve: resolve as (value: unknown) => void,
        reject,
        controller,
        label: opts.label,
        settled: false,
        timer: setTimeout(() => {
          if (job.settled) return;
          job.settled = true;
          const err = new TimeoutError(`"${opts.label}" timed out after ${opts.timeoutMs}ms.`);
          controller.abort(err);
          reject(err);
          this.remove(job as Job<unknown>);
          this.finishJob(job as Job<unknown>);
        }, opts.timeoutMs),
      };
      job.timer.unref?.();

      this.queue.push(job as Job<unknown>);
      this.drainQueue();
    });
  }

  private drainQueue(): void {
    while (!this.closed && this.active < this.concurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      if (job.settled) continue;
      this.start(job);
    }
    this.checkIdle();
  }

  private start<T>(job: Job<T>): void {
    this.active++;
    this.running.add(job as Job<unknown>);
    Promise.resolve()
      .then(() => job.run(job.controller.signal))
      .then(
        (value) => {
          if (job.settled) return;
          job.settled = true;
          clearTimeout(job.timer);
          job.resolve(value);
        },
        (error: unknown) => {
          if (job.settled) return;
          job.settled = true;
          clearTimeout(job.timer);
          job.reject(error);
        },
      )
      .finally(() => {
        clearTimeout(job.timer);
        this.finishJob(job as Job<unknown>);
      })
      .catch(() => {
        /* rejections are already delivered */
      });
  }

  private finishJob(job: Job<unknown>): void {
    if (!this.running.delete(job)) return;
    this.active = Math.max(0, this.active - 1);
    this.drainQueue();
  }

  private remove(job: Job<unknown>): void {
    const idx = this.queue.indexOf(job);
    if (idx >= 0) this.queue.splice(idx, 1);
  }

  private checkIdle(): void {
    if (this.active === 0 && this.queue.length === 0 && this.idleWaiters.length > 0) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const resolve of waiters) resolve();
    }
  }

  /** Resolves when nothing is running or queued. */
  idle(): Promise<void> {
    if (this.active === 0 && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  async close(): Promise<void> {
    this.closed = true;
    const pending = this.queue.splice(0);
    for (const job of pending) {
      if (job.settled) continue;
      job.settled = true;
      clearTimeout(job.timer);
      job.reject(new ShuttingDownError());
    }
    for (const job of this.running) {
      if (!job.settled) {
        job.controller.abort(new AppError("shutting_down", "Shutdown aborted the call."));
      }
    }
    this.checkIdle();
  }

  /** Test/debug snapshot. */
  snapshot(): { active: number; queued: number; closed: boolean } {
    return { active: this.active, queued: this.queue.length, closed: this.closed };
  }
}
