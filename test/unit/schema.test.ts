import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/load.js";
import { ConfigSchema } from "../../src/config/schema.js";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "screenshot-mcp-config-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("config defaults", () => {
  it("applies documented defaults", () => {
    const config = ConfigSchema.parse({});
    expect(config.limits.concurrency).toBe(2);
    expect(config.limits.callTimeoutMs).toBe(30_000);
    expect(config.capture.defaultFormat).toBe("jpeg");
    expect(config.capture.defaultQuality).toBe(70);
    expect(config.browser.headless).toBe(true);
    expect(config.browser.idleMs).toBe(60_000);
    expect(config.fetch.allowPrivateNetwork).toBe(false);
    expect(config.features.allowShutdown).toBe(false);
    expect(config.features.enableDesktop).toBe(false);
    expect(config.http.host).toBe("127.0.0.1");
    expect(config.http.port).toBe(7331);
    expect(config.serverIdleExitMs).toBe(0);
  });

  it("rejects unknown keys and out-of-range values", () => {
    expect(() => ConfigSchema.parse({ limits: { concurrency: 0 } })).toThrow();
    expect(() => ConfigSchema.parse({ nope: true })).toThrow();
    expect(() => ConfigSchema.parse({ limits: { queueMax: -1 } })).toThrow();
    expect(() => ConfigSchema.parse({ http: { host: "0.0.0.0" } })).toThrow();
    expect(() => ConfigSchema.parse({ capture: { defaultQuality: 101 } })).toThrow();
  });

  it("ships a config.example.json that validates against the schema", async () => {
    const configPath = path.resolve("config.example.json");
    const config = loadConfig({ configPath, env: {} });
    // Keep the example in lockstep with documented defaults.
    expect(config).toEqual(loadConfig({ env: { SCREENSHOT_MCP_LOG_LEVEL: "warn" } }));
  });
});

describe("config env loading", () => {
  it("maps env vars with correct types (regression: strings must not be coerced to numbers)", async () => {
    const stateDir = await tempDir();
    const config = loadConfig({
      env: {
        SCREENSHOT_MCP_STATE_DIR: stateDir,
        SCREENSHOT_MCP_OUTPUT_DIR: path.join(stateDir, "shots"),
        SCREENSHOT_MCP_LOG_LEVEL: "debug",
        SCREENSHOT_MCP_CONCURRENCY: "3",
        SCREENSHOT_MCP_QUEUE_MAX: "10",
        SCREENSHOT_MCP_BROWSER_IDLE_MS: "0",
        ALLOW_SHUTDOWN: "1",
        ENABLE_DESKTOP: "true",
        SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK: "yes",
        SCREENSHOT_MCP_ALLOWED_DOMAINS: "example.com, *.test.dev",
        SCREENSHOT_MCP_DENIED_DOMAINS: "blocked.example.com",
        SCREENSHOT_MCP_DEFAULT_FORMAT: "png",
        SCREENSHOT_MCP_DEFAULT_QUALITY: "55",
        SCREENSHOT_MCP_HTTP_PORT: "8123",
      },
    });
    expect(config.stateDir).toBe(stateDir);
    expect(config.outputDir).toContain("shots");
    expect(config.logLevel).toBe("debug");
    expect(config.limits.concurrency).toBe(3);
    expect(config.browser.idleMs).toBe(0);
    expect(config.features.allowShutdown).toBe(true);
    expect(config.features.enableDesktop).toBe(true);
    expect(config.fetch.allowPrivateNetwork).toBe(true);
    expect(config.fetch.allowedDomains).toEqual(["example.com", "*.test.dev"]);
    expect(config.fetch.deniedDomains).toEqual(["blocked.example.com"]);
    expect(config.capture.defaultFormat).toBe("png");
    expect(config.capture.defaultQuality).toBe(55);
    expect(config.http.port).toBe(8123);
  });

  it("rejects invalid booleans and numbers", async () => {
    await tempDir();
    expect(() =>
      loadConfig({ env: { SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK: "maybe" } }),
    ).toThrow(/Invalid boolean/);
    expect(() => loadConfig({ env: { SCREENSHOT_MCP_CONCURRENCY: "lots" } })).toThrow(/Invalid number/);
  });

  it("merges a config file and lets env override it", async () => {
    const dir = await tempDir();
    const configPath = path.join(dir, "config.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(
      configPath,
      JSON.stringify({
        limits: { concurrency: 4 },
        browser: { headless: false },
        features: { enableDesktop: true },
      }),
    );
    const config = loadConfig({ configPath, env: { SCREENSHOT_MCP_CONCURRENCY: "1" } });
    expect(config.limits.concurrency).toBe(1);
    expect(config.browser.headless).toBe(false);
    expect(config.features.enableDesktop).toBe(true);
  });

  it("fails fast on invalid config file JSON", async () => {
    const dir = await tempDir();
    const configPath = path.join(dir, "config.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(configPath, "{not json");
    expect(() => loadConfig({ configPath, env: {} })).toThrow(/Cannot read config file/);
  });
});
