import { describe, expect, it } from "vitest";
import { Limiter } from "../../src/queue/limiter.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("Limiter", () => {
  it("enforces concurrency", async () => {
    const limiter = new Limiter({ concurrency: 2, queueMax: 10 });
    let active = 0;
    let maxActive = 0;

    const jobs = Array.from({ length: 6 }, (_, i) =>
      limiter.run(
        async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await sleep(20);
          active--;
          return i;
        },
        { timeoutMs: 5000, label: `job-${i}` },
      ),
    );

    const results = await Promise.all(jobs);
    expect(results.sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(maxActive).toBe(2);
    expect(limiter.activeCount).toBe(0);
    expect(limiter.queuedCount).toBe(0);
  });

  it("runs FIFO", async () => {
    const limiter = new Limiter({ concurrency: 1, queueMax: 10 });
    const order: number[] = [];
    await Promise.all(
      [0, 1, 2].map((i) =>
        limiter.run(
          async () => {
            order.push(i);
            await sleep(5);
          },
          { timeoutMs: 2000, label: `job-${i}` },
        ),
      ),
    );
    expect(order).toEqual([0, 1, 2]);
  });

  it("rejects when the queue is full", async () => {
    const limiter = new Limiter({ concurrency: 1, queueMax: 1 });
    const first = deferred<void>();
    const running = limiter.run(() => first.promise, { timeoutMs: 5000, label: "first" });
    const queued = limiter.run(async () => undefined, { timeoutMs: 5000, label: "queued" });
    await expect(limiter.run(async () => undefined, { timeoutMs: 5000, label: "rejected" })).rejects.toMatchObject({
      code: "queue_full",
    });
    first.resolve();
    await running;
    await queued;
  });

  it("times out a hung job and frees the slot", async () => {
    const limiter = new Limiter({ concurrency: 1, queueMax: 1 });
    const never = new Promise<void>(() => undefined);
    await expect(limiter.run(() => never, { timeoutMs: 50, label: "hang" })).rejects.toMatchObject({
      code: "timeout",
    });
    await sleep(20);
    expect(limiter.activeCount).toBe(0);
    await expect(limiter.run(async () => "ok", { timeoutMs: 1000, label: "after" })).resolves.toBe("ok");
  });

  it("aborts active jobs and rejects queued ones on close", async () => {
    const limiter = new Limiter({ concurrency: 1, queueMax: 5 });
    let aborted = false;
    const running = limiter.run(
      (signal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
      { timeoutMs: 10_000, label: "active" },
    );
    await sleep(10);
    const queued = limiter.run(async () => undefined, { timeoutMs: 10_000, label: "waiting" });
    await limiter.close();

    await expect(running).rejects.toBeTruthy();
    await expect(queued).rejects.toMatchObject({ code: "shutting_down" });
    expect(aborted).toBe(true);
    await expect(limiter.run(async () => undefined, { timeoutMs: 100, label: "late" })).rejects.toMatchObject({
      code: "shutting_down",
    });
  });

  it("counts queue wait against the deadline", async () => {
    const limiter = new Limiter({ concurrency: 1, queueMax: 5 });
    const blocker = deferred<void>();
    const running = limiter.run(() => blocker.promise, { timeoutMs: 10_000, label: "blocker" });
    const queued = limiter.run(async () => "never", { timeoutMs: 60, label: "short" });
    await expect(queued).rejects.toMatchObject({ code: "timeout" });
    blocker.resolve();
    await running;
  });
});
