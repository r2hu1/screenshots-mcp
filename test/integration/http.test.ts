import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/load.js";
import { startHttpServer, type HttpHandle } from "../../src/server/http.js";
import { createAppContext } from "../../src/server/createServer.js";
import type { AppContext } from "../../src/types.js";
import { nullLogger } from "../../src/util/logger.js";

const TOKEN = "test-token-0123456789abcdef";
let handle: HttpHandle;
let ctx: AppContext;
let tmpDir: string;

interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function httpRequest(
  port: number,
  opts: { method: string; path: string; headers?: Record<string, string>; body?: string },
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

const initBody = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "http-test", version: "1.0.0" },
  },
});

const mcpHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
  Authorization: `Bearer ${TOKEN}`,
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
  ...extra,
});

beforeAll(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "screenshot-mcp-http-"));
  const config = loadConfig({
    env: {
      SCREENSHOT_MCP_STATE_DIR: tmpDir,
      SCREENSHOT_MCP_LOG_LEVEL: "silent",
      SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK: "1",
    },
    configPath: path.join(tmpDir, "missing.json"),
  });
  ctx = createAppContext(config, nullLogger, { transport: "http" });
  handle = await startHttpServer(ctx, { token: TOKEN, port: 0 });
});

afterAll(async () => {
  await handle.close();
  await ctx.limiter.close();
  await ctx.pool.close();
  await rm(tmpDir, { recursive: true, force: true });
});

describe("streamable HTTP", () => {
  it("rejects missing and wrong bearer tokens", async () => {
    const noAuth = await httpRequest(handle.port, {
      method: "POST",
      path: "/mcp",
      headers: { "Content-Type": "application/json" },
      body: initBody,
    });
    expect(noAuth.status).toBe(401);
    expect(String(noAuth.headers["www-authenticate"])).toContain("Bearer");

    const wrong = await httpRequest(handle.port, {
      method: "POST",
      path: "/mcp",
      headers: mcpHeaders({ Authorization: "Bearer nope" }),
      body: initBody,
    });
    expect(wrong.status).toBe(401);

    const basic = await httpRequest(handle.port, {
      method: "POST",
      path: "/mcp",
      headers: mcpHeaders({ Authorization: `Basic ${TOKEN}` }),
      body: initBody,
    });
    expect(basic.status).toBe(401);
  });

  it("rejects DNS-rebinding Host and cross-origin requests", async () => {
    const badHost = await httpRequest(handle.port, {
      method: "POST",
      path: "/mcp",
      headers: mcpHeaders({ Host: "evil.example.com" }),
      body: initBody,
    });
    expect(badHost.status).toBe(403);

    const badOrigin = await httpRequest(handle.port, {
      method: "POST",
      path: "/mcp",
      headers: mcpHeaders({ Origin: "https://evil.example.com" }),
      body: initBody,
    });
    expect(badOrigin.status).toBe(403);

    const fileOrigin = await httpRequest(handle.port, {
      method: "POST",
      path: "/mcp",
      headers: mcpHeaders({ Origin: "null" }),
      body: initBody,
    });
    expect(fileOrigin.status).toBe(403);

    const goodOrigin = await httpRequest(handle.port, {
      method: "POST",
      path: "/mcp",
      headers: mcpHeaders({ Origin: `http://127.0.0.1:${handle.port}` }),
      body: initBody,
    });
    expect(goodOrigin.status).toBe(200);
  });

  it("serves initialize and tools/list statelessly", async () => {
    const init = await httpRequest(handle.port, {
      method: "POST",
      path: "/mcp",
      headers: mcpHeaders(),
      body: initBody,
    });
    expect(init.status).toBe(200);
    expect(String(init.headers["content-type"])).toContain("application/json");
    const initJson = JSON.parse(init.body) as { result?: { serverInfo?: { name?: string } } };
    expect(initJson.result?.serverInfo?.name).toBe("screenshot-mcp");

    const list = await httpRequest(handle.port, {
      method: "POST",
      path: "/mcp",
      headers: mcpHeaders(),
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    expect(list.status).toBe(200);
    const listJson = JSON.parse(list.body) as { result?: { tools?: Array<{ name: string }> } };
    expect(listJson.result?.tools?.map((t) => t.name)).toContain("screenshot_url");

    const health = await httpRequest(handle.port, {
      method: "GET",
      path: "/health",
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(health.status).toBe(200);
    const healthJson = JSON.parse(health.body) as Record<string, unknown>;
    expect(healthJson.ok).toBe(true);
    expect(healthJson.pid).toBe(process.pid);
    expect(healthJson).not.toHaveProperty("token");
  });

  it("rejects bad methods, content types and paths", async () => {
    const get = await httpRequest(handle.port, {
      method: "GET",
      path: "/mcp",
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(get.status).toBe(405);
    expect(String(get.headers.allow)).toBe("POST");

    const form = await httpRequest(handle.port, {
      method: "POST",
      path: "/mcp",
      headers: mcpHeaders({ "Content-Type": "text/plain" }),
      body: initBody,
    });
    expect(form.status).toBe(415);

    const notFound = await httpRequest(handle.port, {
      method: "GET",
      path: "/nope",
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(notFound.status).toBe(404);

    const invalidJson = await httpRequest(handle.port, {
      method: "POST",
      path: "/mcp",
      headers: mcpHeaders(),
      body: "{not json",
    });
    expect(invalidJson.status).toBe(400);
    const parsed = JSON.parse(invalidJson.body) as { error?: { code?: number } };
    expect(parsed.error?.code).toBe(-32700);
  });

  it("does not advertise CORS", async () => {
    const response = await httpRequest(handle.port, {
      method: "OPTIONS",
      path: "/mcp",
      headers: { Origin: "https://evil.example.com" },
    });
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
