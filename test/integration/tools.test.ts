import { existsSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult, ImageContent, TextContent } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { locateBrowser } from "../../src/browser/locate.js";
import { loadConfig } from "../../src/config/load.js";
import { createAppContext, createServer } from "../../src/server/createServer.js";
import type { AppContext } from "../../src/types.js";
import { nullLogger } from "../../src/util/logger.js";
import { startFixtureServer, type FixtureServer } from "../fixtures/server.js";

const browserAvailable = locateBrowser() !== null;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let fixture: FixtureServer;
let ctx: AppContext;
let client: Client;
let server: ReturnType<typeof createServer>;
let tmpRoot: string;

function baseEnv(stateDir: string, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    SCREENSHOT_MCP_STATE_DIR: stateDir,
    SCREENSHOT_MCP_OUTPUT_DIR: path.join(stateDir, "shots"),
    SCREENSHOT_MCP_LOG_LEVEL: "silent",
    SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK: "1",
    SCREENSHOT_MCP_MAX_DIMENSION: "300",
    SCREENSHOT_MCP_MAX_FULLPAGE_HEIGHT: "600",
    ...overrides,
  };
}

async function connectContext(env: Record<string, string>): Promise<{ ctx: AppContext; client: Client; server: ReturnType<typeof createServer> }> {
  const config = loadConfig({ env, configPath: path.join(env.SCREENSHOT_MCP_STATE_DIR!, "missing.json") });
  const context = createAppContext(config, nullLogger, { transport: "stdio" });
  const mcpServer = createServer(context);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  const mcpClient = new Client({ name: "test-client", version: "1.0.0" });
  await mcpClient.connect(clientTransport);
  return { ctx: context, client: mcpClient, server: mcpServer };
}

function textOf(result: CallToolResult): TextContent {
  const block = result.content.find((c) => c.type === "text");
  if (!block) throw new Error("no text block in result");
  return block as TextContent;
}

function metaOf(result: CallToolResult): Record<string, unknown> {
  return JSON.parse(textOf(result).text) as Record<string, unknown>;
}

function imageOf(result: CallToolResult): ImageContent {
  const block = result.content.find((c) => c.type === "image");
  if (!block) throw new Error("no image block in result");
  return block as ImageContent;
}

function errorText(result: CallToolResult): string {
  return textOf(result).text;
}

beforeAll(async () => {
  if (!browserAvailable) return;
  tmpRoot = await mkdtemp(path.join(os.tmpdir(), "screenshot-mcp-tools-"));
  fixture = await startFixtureServer();
  const connected = await connectContext(baseEnv(path.join(tmpRoot, "main")));
  ctx = connected.ctx;
  client = connected.client;
  server = connected.server;
});

afterAll(async () => {
  if (!browserAvailable) return;
  await client.close().catch(() => undefined);
  await server.close().catch(() => undefined);
  await ctx.limiter.close();
  await ctx.pool.close();
  await fixture.close();
  await rm(tmpRoot, { recursive: true, force: true });
});

describe.skipIf(!browserAvailable)("tools", () => {
  it("registers expected tools and hides opt-ins by default", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        "browser_start",
        "browser_stop",
        "page_text",
        "screenshot_element",
        "screenshot_html",
        "screenshot_url",
        "server_status",
      ].sort(),
    );
    expect(names).not.toContain("server_shutdown");
    expect(names).not.toContain("screenshot_desktop");
    expect(names).not.toContain("list_displays");
  });

  it("screenshot_url returns a JPEG with capped dimensions", async () => {
    const result = (await client.callTool({
      name: "screenshot_url",
      arguments: { url: `${fixture.url}/`, viewport: { width: 640, height: 480 } },
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const image = imageOf(result);
    expect(image.mimeType).toBe("image/jpeg");
    expect(image.data.length).toBeGreaterThan(500);
    const meta = metaOf(result);
    expect(meta.format).toBe("jpeg");
    expect(Number(meta.width)).toBeLessThanOrEqual(300);
    expect(meta.title).toBe("Fixture Page");
  });

  it("honours png format", async () => {
    const result = (await client.callTool({
      name: "screenshot_url",
      arguments: { url: `${fixture.url}/`, format: "png", viewport: { width: 320, height: 200 } },
    })) as CallToolResult;
    expect(imageOf(result).mimeType).toBe("image/png");
    expect(metaOf(result).format).toBe("png");
  });

  it("resizes oversized deviceScaleFactor output", async () => {
    const result = (await client.callTool({
      name: "screenshot_url",
      arguments: { url: `${fixture.url}/`, viewport: { width: 300, height: 200, deviceScaleFactor: 2 } },
    })) as CallToolResult;
    const meta = metaOf(result);
    expect(Number(meta.width)).toBe(300);
    expect(Number(meta.height)).toBe(200);
  });

  it("caps fullPage height and reports truncation", async () => {
    const result = (await client.callTool({
      name: "screenshot_url",
      arguments: { url: `${fixture.url}/tall`, fullPage: true, viewport: { width: 640, height: 480 } },
    })) as CallToolResult;
    const meta = metaOf(result);
    expect(meta.truncated).toBe(true);
    expect(Number(meta.width)).toBe(300);
  });

  it("screenshot_element captures an element with padding", async () => {
    const result = (await client.callTool({
      name: "screenshot_element",
      arguments: { url: `${fixture.url}/`, selector: "#card", padding: 10 },
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const meta = metaOf(result);
    expect(meta.selector).toBe("#card");
    expect(meta.element).toMatchObject({ width: 200, height: 100 });
    expect(Number(meta.width)).toBeGreaterThanOrEqual(220);
    expect(imageOf(result).data.length).toBeGreaterThan(100);
  });

  it("screenshot_element returns selector_not_found", async () => {
    const result = (await client.callTool({
      name: "screenshot_element",
      arguments: { url: `${fixture.url}/`, selector: "#missing", timeoutMs: 1500 },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(errorText(result)).toMatch(/^selector_not_found/);
  });

  it("screenshot_html renders raw markup", async () => {
    const result = (await client.callTool({
      name: "screenshot_html",
      arguments: { html: "<body style='background:#ec0'><h1>Inline</h1></body>" },
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const meta = metaOf(result);
    expect(meta.source).toBe("html");
    expect(meta.width).toBe(300);
    expect(imageOf(result).mimeType).toBe("image/jpeg");
  });

  it("page_text extracts visible text", async () => {
    const result = (await client.callTool({
      name: "page_text",
      arguments: { url: `${fixture.url}/`, selector: "#title" },
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const blocks = result.content.filter((c) => c.type === "text") as TextContent[];
    expect(blocks).toHaveLength(2);
    expect(blocks[1]!.text).toContain("Hello Fixture");
    const meta = JSON.parse(blocks[0]!.text) as Record<string, unknown>;
    expect(meta.chars).toBe(13);
  });

  it("saveToDisk returns a path with 0600 permissions", async () => {
    const result = (await client.callTool({
      name: "screenshot_url",
      arguments: { url: `${fixture.url}/`, saveToDisk: true },
    })) as CallToolResult;
    const meta = metaOf(result);
    expect(result.content.some((c) => c.type === "image")).toBe(false);
    const savedPath = String(meta.savedPath);
    expect(existsSync(savedPath)).toBe(true);
    expect(statSync(savedPath).mode & 0o777).toBe(0o600);
    expect(savedPath.startsWith(ctx.config.outputDir)).toBe(true);
  });

  it("blocks file:// URLs", async () => {
    const result = (await client.callTool({
      name: "screenshot_url",
      arguments: { url: "file:///etc/passwd" },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(errorText(result)).toMatch(/^blocked_url/);
  });

  it("reports navigation failures", async () => {
    const result = (await client.callTool({
      name: "screenshot_url",
      arguments: { url: "http://127.0.0.1:1/", timeoutMs: 5000 },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(errorText(result)).toMatch(/^navigation_failed/);
  });

  it("enforces the per-call timeout", async () => {
    const result = (await client.callTool({
      name: "screenshot_url",
      arguments: { url: `${fixture.url}/slow`, timeoutMs: 1000 },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(errorText(result)).toMatch(/^timeout/);
  });

  it("blocks private subresources when private network access is disabled", async () => {
    const strict = await connectContext(
      baseEnv(path.join(tmpRoot, "strict"), { SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK: "0" }),
    );
    try {
      const before = fixture.requests.length;
      const result = (await strict.client.callTool({
        name: "screenshot_html",
        arguments: { html: `<body><img src="${fixture.url}/pixel.png"><h1>strict</h1></body>` },
      })) as CallToolResult;
      expect(result.isError).toBeFalsy();
      await sleep(200);
      const seen = fixture.requests.slice(before);
      expect(seen).not.toContain("/pixel.png");
    } finally {
      await strict.client.close();
      await strict.server.close();
      await strict.ctx.limiter.close();
      await strict.ctx.pool.close();
    }
  });

  it("allows the same subresource when private network access is enabled", async () => {
    const before = fixture.requests.length;
    await client.callTool({
      name: "screenshot_html",
      arguments: { html: `<body><img src="${fixture.url}/pixel.png"><h1>open</h1></body>` },
    });
    await sleep(200);
    expect(fixture.requests.slice(before)).toContain("/pixel.png");
  });

  it("browser_start/stop/status round trip and lazy relaunch", async () => {
    const started = (await client.callTool({ name: "browser_start", arguments: {} })) as CallToolResult;
    const startMeta = metaOf(started);
    expect(startMeta.running).toBe(true);
    expect(typeof startMeta.pid).toBe("number");

    const stopped = (await client.callTool({ name: "browser_stop", arguments: { force: true } })) as CallToolResult;
    expect(metaOf(stopped).stopped).toBe(true);

    const statusStopped = (await client.callTool({ name: "server_status", arguments: {} })) as CallToolResult;
    expect(metaOf(statusStopped).browserRunning).toBe(false);

    const again = (await client.callTool({ name: "browser_start", arguments: {} })) as CallToolResult;
    expect(metaOf(again).running).toBe(true);

    const status = (await client.callTool({ name: "server_status", arguments: {} })) as CallToolResult;
    const statusMeta = metaOf(status);
    expect(statusMeta.totalCalls).toBeGreaterThan(0);
    expect(statusMeta.activeJobs).toBe(0);
    expect(statusMeta.config).toBeTruthy();
    expect(JSON.stringify(statusMeta)).not.toMatch(/token/i);
  });

  it("closes the browser after the idle window", async () => {
    const idle = await connectContext(
      baseEnv(path.join(tmpRoot, "idle"), { SCREENSHOT_MCP_BROWSER_IDLE_MS: "150" }),
    );
    try {
      const started = (await idle.client.callTool({ name: "browser_start", arguments: {} })) as CallToolResult;
      expect(metaOf(started).running).toBe(true);
      await sleep(1200);
      const status = (await idle.client.callTool({ name: "server_status", arguments: {} })) as CallToolResult;
      expect(metaOf(status).browserRunning).toBe(false);

      // Next capture relaunches lazily.
      const capture = (await idle.client.callTool({
        name: "screenshot_html",
        arguments: { html: "<h1>relaunch</h1>" },
      })) as CallToolResult;
      expect(capture.isError).toBeFalsy();
      const after = (await idle.client.callTool({ name: "server_status", arguments: {} })) as CallToolResult;
      expect(metaOf(after).browserRunning).toBe(true);
    } finally {
      await idle.client.close();
      await idle.server.close();
      await idle.ctx.limiter.close();
      await idle.ctx.pool.close();
    }
  });
});
