import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/load.js";
import { createAppContext, createServer } from "../../src/server/createServer.js";
import { nullLogger } from "../../src/util/logger.js";
import { getFreePort } from "../fixtures/server.js";

const CLI = path.resolve("src/bin/cli.ts");
const dirs: string[] = [];
const runningDaemons: Array<{ stateDir: string; env: Record<string, string> }> = [];

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], env: Record<string, string>, timeoutMs = 60_000): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", CLI, ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`CLI timed out: ${args.join(" ")}\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

async function makeEnv(): Promise<{ stateDir: string; env: Record<string, string> }> {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), "screenshot-mcp-lifecycle-"));
  dirs.push(stateDir);
  const env = {
    SCREENSHOT_MCP_STATE_DIR: stateDir,
    SCREENSHOT_MCP_OUTPUT_DIR: path.join(stateDir, "shots"),
    SCREENSHOT_MCP_LOG_LEVEL: "warn",
    SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK: "1",
  };
  return { stateDir, env };
}

async function readStateFile(stateDir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path.join(stateDir, "state.json"), "utf8")) as Record<string, unknown>;
}

afterEach(async () => {
  for (const daemon of runningDaemons.splice(0)) {
    await runCli(["stop"], daemon.env, 30_000).catch(() => undefined);
  }
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("daemon lifecycle", () => {
  it(
    "start → status → idempotent start → HTTP → stop",
    async () => {
      const { stateDir, env } = await makeEnv();
      runningDaemons.push({ stateDir, env });
      const port = await getFreePort();

      const notRunning = await runCli(["status"], env);
      expect(notRunning.code).toBe(2);
      expect(notRunning.stdout).toContain("not running");

      const started = await runCli(["start", "--http", "--port", String(port)], env);
      expect(started.code, started.stderr).toBe(0);
      expect(started.stdout).toContain("started");

      const state = await readStateFile(stateDir);
      expect(Number(state.port)).toBe(port);
      expect(String(state.token).length).toBeGreaterThanOrEqual(16);
      const mode = (await stat(path.join(stateDir, "state.json"))).mode & 0o777;
      expect(mode).toBe(0o600);

      const status = await runCli(["status", "--json"], env);
      expect(status.code).toBe(0);
      const statusJson = JSON.parse(status.stdout) as Record<string, unknown>;
      expect(statusJson.running).toBe(true);
      expect(statusJson.pid).toBe(state.pid);
      expect(statusJson.url).toBe(`http://127.0.0.1:${port}/mcp`);
      expect(statusJson).not.toHaveProperty("token");

      const restarted = await runCli(["start", "--http", "--port", String(port)], env);
      expect(restarted.code, restarted.stderr).toBe(0);
      expect(restarted.stdout).toContain("already running");
      const state2 = await readStateFile(stateDir);
      expect(state2.pid).toBe(state.pid);

      const initResponse = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${String(state.token)}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "lifecycle-test", version: "1.0.0" },
          },
        }),
      });
      expect(initResponse.status).toBe(200);
      const initJson = (await initResponse.json()) as { result?: { serverInfo?: { name?: string } } };
      expect(initJson.result?.serverInfo?.name).toBe("screenshot-mcp");

      const listResponse = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${String(state.token)}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      expect(listResponse.status).toBe(200);
      const listJson = (await listResponse.json()) as { result?: { tools?: Array<{ name: string }> } };
      expect(listJson.result?.tools?.map((t) => t.name)).toContain("screenshot_url");

      const unauthorized = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
      });
      expect(unauthorized.status).toBe(401);

      const stopped = await runCli(["stop"], env);
      expect(stopped.code, stopped.stderr).toBe(0);
      expect(stopped.stdout).toContain("stopped");
      expect(existsSync(path.join(stateDir, "state.json"))).toBe(false);

      const after = await runCli(["status"], env);
      expect(after.code).toBe(2);
    },
    120_000,
  );

  it(
    "recovers from a stale state file without killing an unrelated process",
    async () => {
      const { stateDir, env } = await makeEnv();
      runningDaemons.push({ stateDir, env });
      const deadPort = await getFreePort();
      await writeFile(
        path.join(stateDir, "state.json"),
        JSON.stringify({
          pid: process.pid, // our own (vitest) process: alive but not a screenshot-mcp server
          port: deadPort,
          token: "stale-token-0123456789abcdef",
          startedAt: new Date().toISOString(),
          version: "0.0.0",
        }),
        { mode: 0o600 },
      );

      const port = await getFreePort();
      const started = await runCli(["start", "--http", "--port", String(port)], env);
      expect(started.code, started.stderr).toBe(0);

      const state = await readStateFile(stateDir);
      expect(Number(state.pid)).not.toBe(process.pid);
      expect(Number(state.port)).toBe(port);
      // The test runner must still be alive.
      expect(process.pid).toBeGreaterThan(0);

      const stopped = await runCli(["stop"], env);
      expect(stopped.code, stopped.stderr).toBe(0);
      runningDaemons.pop();
    },
    120_000,
  );

  it("restart replaces the daemon", async () => {
    const { stateDir, env } = await makeEnv();
    runningDaemons.push({ stateDir, env });
    const port = await getFreePort();

    const first = await runCli(["start", "--http", "--port", String(port)], env);
    expect(first.code, first.stderr).toBe(0);
    const before = await readStateFile(stateDir);

    const restarted = await runCli(["restart", "--port", String(port)], env);
    expect(restarted.code, restarted.stderr).toBe(0);
    expect(restarted.stdout).toContain("restarted");
    const after = await readStateFile(stateDir);
    expect(after.pid).not.toBe(before.pid);

    await runCli(["stop"], env);
    runningDaemons.pop();
  }, 120_000);
});

describe("tool gating", () => {
  it("registers shutdown and desktop tools only when opted in", async () => {
    const stateDir = await mkdtemp(path.join(os.tmpdir(), "screenshot-mcp-gating-"));
    dirs.push(stateDir);
    const config = loadConfig({
      env: {
        SCREENSHOT_MCP_STATE_DIR: stateDir,
        SCREENSHOT_MCP_LOG_LEVEL: "silent",
        ALLOW_SHUTDOWN: "1",
        ENABLE_DESKTOP: "1",
      },
      configPath: path.join(stateDir, "missing.json"),
    });
    const ctx = createAppContext(config, nullLogger);
    const server = createServer(ctx);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "gating", version: "1.0.0" });
    await client.connect(clientTransport);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name);
      expect(names).toContain("server_shutdown");
      expect(names).toContain("screenshot_desktop");
      expect(names).toContain("list_displays");
      const shutdown = tools.find((t) => t.name === "server_shutdown");
      expect(shutdown?.description).toMatch(/disconnect/i);
    } finally {
      await client.close();
      await server.close();
      await ctx.limiter.close();
      await ctx.pool.close();
    }
  });

  it("rejects new calls once shutdown starts", async () => {
    const stateDir = await mkdtemp(path.join(os.tmpdir(), "screenshot-mcp-drain-"));
    dirs.push(stateDir);
    const config = loadConfig({
      env: {
        SCREENSHOT_MCP_STATE_DIR: stateDir,
        SCREENSHOT_MCP_LOG_LEVEL: "silent",
        SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK: "1",
      },
      configPath: path.join(stateDir, "missing.json"),
    });
    const ctx = createAppContext(config, nullLogger);
    const server = createServer(ctx);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "drain", version: "1.0.0" });
    await client.connect(clientTransport);
    try {
      void ctx.lifecycle.shutdown("test");
      const result = (await client.callTool({
        name: "server_status",
        arguments: {},
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect((result.content[0] as { text: string }).text).toMatch(/^shutting_down/);
    } finally {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
      await ctx.limiter.close();
      await ctx.pool.close();
    }
  });
});
