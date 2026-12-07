import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { AppError } from "../util/errors.js";
import type { LogLevel } from "../util/logger.js";
import {
  ConfigSchema,
  ENV_MAP,
  defaultStateDir,
  type Config,
  type ConfigOverride,
  type EnvVarName,
} from "./schema.js";

export interface LoadOptions {
  env?: NodeJS.ProcessEnv;
  configPath?: string;
}

const TRUTHY = new Set(["1", "true", "yes", "on"]);
const FALSY = new Set(["0", "false", "no", "off"]);

function parseBool(name: string, raw: string): boolean {
  const normalized = raw.trim().toLowerCase();
  if (TRUTHY.has(normalized)) return true;
  if (FALSY.has(normalized)) return false;
  throw new AppError("config", `Invalid boolean for ${name}: "${raw}".`, {
    hint: "Use 1/0, true/false, yes/no or on/off.",
  });
}

function setPath(target: ConfigOverride, dotted: string, value: unknown): void {
  const parts = dotted.split(".");
  let node = target as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]!;
    const next = node[key];
    if (next === undefined || typeof next !== "object" || next === null) {
      node[key] = {};
    }
    node = node[key] as Record<string, unknown>;
  }
  node[parts[parts.length - 1]!] = value;
}

const BOOL_ENV = new Set<EnvVarName>([
  "SCREENSHOT_MCP_HEADLESS",
  "SCREENSHOT_MCP_NO_SANDBOX",
  "SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK",
  "ALLOW_SHUTDOWN",
  "SCREENSHOT_MCP_ALLOW_SHUTDOWN",
  "ENABLE_DESKTOP",
  "SCREENSHOT_MCP_ENABLE_DESKTOP",
  "SCREENSHOT_MCP_SAVE_TO_DISK",
]);

const LIST_ENV = new Set<EnvVarName>([
  "SCREENSHOT_MCP_ALLOWED_DOMAINS",
  "SCREENSHOT_MCP_DENIED_DOMAINS",
  "SCREENSHOT_MCP_BROWSER_ARGS",
]);

const NUM_ENV = new Set<EnvVarName>([
  "SCREENSHOT_MCP_SERVER_IDLE_EXIT_MS",
  "SCREENSHOT_MCP_DRAIN_MS",
  "SCREENSHOT_MCP_BROWSER_IDLE_MS",
  "SCREENSHOT_MCP_CONCURRENCY",
  "SCREENSHOT_MCP_QUEUE_MAX",
  "SCREENSHOT_MCP_TIMEOUT_MS",
  "SCREENSHOT_MCP_MAX_VIEWPORT_WIDTH",
  "SCREENSHOT_MCP_MAX_VIEWPORT_HEIGHT",
  "SCREENSHOT_MCP_MAX_FULLPAGE_HEIGHT",
  "SCREENSHOT_MCP_MAX_OUTPUT_BYTES",
  "SCREENSHOT_MCP_MAX_DIMENSION",
  "SCREENSHOT_MCP_MAX_DELAY_MS",
  "SCREENSHOT_MCP_MAX_HTML_BYTES",
  "SCREENSHOT_MCP_HTTP_PORT",
  "SCREENSHOT_MCP_DEFAULT_QUALITY",
]);

function coerceEnv(name: EnvVarName, raw: string): unknown {
  if (BOOL_ENV.has(name)) return parseBool(name, raw);
  if (LIST_ENV.has(name)) {
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (NUM_ENV.has(name)) {
    const n = Number(raw);
    if (!Number.isFinite(n)) {
      throw new AppError("config", `Invalid number for ${name}: "${raw}".`);
    }
    return n;
  }
  return raw.trim();
}

function deepMerge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const current = out[key];
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      current !== null &&
      typeof current === "object" &&
      !Array.isArray(current)
    ) {
      out[key] = deepMerge(current as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function defaultConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.SCREENSHOT_MCP_STATE_DIR ?? defaultStateDir(), "config.json");
}

export function loadConfig(opts: LoadOptions = {}): Config {
  const env = opts.env ?? process.env;

  const filePath = opts.configPath ?? env.SCREENSHOT_MCP_CONFIG ?? defaultConfigPath(env);
  let fileConfig: Record<string, unknown> = {};
  if (existsSync(filePath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("config file must contain a JSON object");
      }
      fileConfig = parsed as Record<string, unknown>;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new AppError("config", `Cannot read config file ${filePath}: ${message}`, {
        hint: "Fix or delete the file, or pass --config <path>.",
      });
    }
  }

  const envConfig: ConfigOverride = {};
  for (const [name, dotted] of Object.entries(ENV_MAP) as Array<[EnvVarName, string]>) {
    const raw = env[name];
    if (raw === undefined || raw === "") continue;
    setPath(envConfig, dotted, coerceEnv(name, raw));
  }

  const merged = deepMerge(fileConfig, envConfig as Record<string, unknown>);
  const parsed = ConfigSchema.safeParse(merged);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new AppError("config", `Invalid configuration: ${issues}`, {
      hint: `Check environment variables and ${filePath}.`,
    });
  }

  const config = parsed.data;
  return {
    ...config,
    logLevel: config.logLevel as LogLevel,
    stateDir: path.resolve(expandHome(config.stateDir)),
    outputDir: path.resolve(expandHome(config.outputDir)),
  };
}

function expandHome(value: string): string {
  if (value === "~") return process.env.HOME ?? value;
  if (value.startsWith("~/")) return path.join(process.env.HOME ?? "", value.slice(2));
  return value;
}

/** Config safe to expose in tool responses: no token, no user paths. */
export function redactConfig(config: Config): Record<string, unknown> {
  return {
    http: { host: config.http.host, port: config.http.port },
    browser: {
      executablePath: config.browser.executablePath ?? null,
      channel: config.browser.channel ?? null,
      headless: config.browser.headless,
      idleMs: config.browser.idleMs,
    },
    limits: config.limits,
    fetch: config.fetch,
    features: config.features,
    capture: config.capture,
    serverIdleExitMs: config.serverIdleExitMs,
    drainMs: config.drainMs,
    logLevel: config.logLevel,
  };
}
