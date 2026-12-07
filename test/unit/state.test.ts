import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DaemonStateSchema,
  isPidAlive,
  readState,
  removeState,
  stateFilePath,
  updateState,
  writeState,
  type DaemonState,
} from "../../src/daemon/state.js";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "screenshot-mcp-state-"));
  dirs.push(dir);
  return dir;
}

function fakeState(overrides: Partial<DaemonState> = {}): DaemonState {
  return {
    pid: process.pid,
    port: 7331,
    token: "0123456789abcdef0123456789abcdef",
    startedAt: new Date().toISOString(),
    version: "0.1.0",
    host: "127.0.0.1",
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("daemon state", () => {
  it("round-trips with 0600 permissions and no temp files", async () => {
    const dir = await tempDir();
    const state = fakeState();
    await writeState(dir, state);

    const file = stateFilePath(dir);
    const info = await stat(file);
    expect(info.mode & 0o777).toBe(0o600);

    const parsed = await readState(dir);
    expect(parsed).toEqual(state);

    const leftovers = (await import("node:fs")).readdirSync(dir).filter((name) => name.endsWith(".tmp"));
    expect(leftovers).toEqual([]);
  });

  it("updates fields atomically", async () => {
    const dir = await tempDir();
    await writeState(dir, fakeState());
    await updateState(dir, { browserPid: 1234 });
    const updated = await readState(dir);
    expect(updated?.browserPid).toBe(1234);
    expect(updated?.pid).toBe(process.pid);
  });

  it("update is a no-op without a state file", async () => {
    const dir = await tempDir();
    await updateState(dir, { browserPid: 99 });
    expect(await readState(dir)).toBeNull();
  });

  it("returns null for corrupt state", async () => {
    const dir = await tempDir();
    await writeFile(stateFilePath(dir), "{oops", { mode: 0o600 });
    expect(await readState(dir)).toBeNull();
  });

  it("removes state idempotently", async () => {
    const dir = await tempDir();
    await writeState(dir, fakeState());
    await removeState(dir);
    expect(await readState(dir)).toBeNull();
    await expect(removeState(dir)).resolves.toBeUndefined();
  });

  it("validates the state schema strictly", () => {
    expect(DaemonStateSchema.safeParse(fakeState()).success).toBe(true);
    expect(DaemonStateSchema.safeParse({ ...fakeState(), port: 0 }).success).toBe(false);
    expect(DaemonStateSchema.safeParse({ ...fakeState(), extra: true }).success).toBe(false);
    expect(DaemonStateSchema.safeParse({ pid: 1 }).success).toBe(false);
  });

  it("detects live and dead pids", () => {
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(2 ** 22 + 12345)).toBe(false);
    expect(isPidAlive(-1)).toBe(false);
  });

  it("keeps state content readable JSON", async () => {
    const dir = await tempDir();
    await writeState(dir, fakeState());
    const parsed = JSON.parse(await readFile(stateFilePath(dir), "utf8")) as DaemonState;
    expect(parsed.token).toHaveLength(32);
  });
});
