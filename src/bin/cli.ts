import { Command } from "commander";
import { loadConfig } from "../config/load.js";
import type { Config } from "../config/schema.js";
import { daemonStatus, stopDaemon } from "../daemon/kill.js";
import { startDaemon } from "../daemon/spawn.js";
import { logFilePath, removeState, updateState, writeState } from "../daemon/state.js";
import { generateToken } from "../security/auth.js";
import { createAppContext, VERSION } from "../server/createServer.js";
import { startHttpServer } from "../server/http.js";
import { runStdioServer } from "../server/stdio.js";
import type { AppContext } from "../types.js";
import { AppError } from "../util/errors.js";
import { createLogger, type Logger } from "../util/logger.js";

interface CommonOptions {
  config?: string;
}

interface StartOptions extends CommonOptions {
  port?: string;
  token?: string;
  detach?: boolean;
}

interface StatusOptions extends CommonOptions {
  json?: boolean;
  showToken?: boolean;
}

interface ServeOptions extends CommonOptions {
  http?: boolean;
  port?: string;
  token?: string;
}

const program = new Command();

program
  .name("screenshot-mcp")
  .description("Local-first MCP server for screenshots and browser lifecycle")
  .version(VERSION);

program
  .command("serve")
  .description("Run the MCP server in the foreground (stdio by default, --http for streamable HTTP)")
  .option("--http", "serve streamable HTTP on 127.0.0.1 instead of stdio")
  .option("--port <port>", "HTTP port (default from config, 7331)")
  .option("--token <token>", "bearer token for HTTP mode")
  .option("--config <path>", "config file path")
  .action(async (opts: ServeOptions) => {
    const config = loadConfig({ configPath: opts.config });
    if (opts.port) config.http.port = parsePort(opts.port);
    const log = createLogger(config.logLevel).child({ app: "screenshot-mcp", cmd: "serve" });
    await runServer(config, log, {
      http: Boolean(opts.http),
      port: config.http.port,
      token: opts.token ?? config.token,
      daemon: process.env.SCREENSHOT_MCP_DAEMON === "1",
    });
  });

program
  .command("start")
  .description("Start the HTTP daemon in the background (idempotent). Writes pid/port/token to the state file.")
  .option("--http", "HTTP mode (default for start)")
  .option("--port <port>", "HTTP port (default 7331)")
  .option("--token <token>", "bearer token (default: generated, stored 0600 in the state file)")
  .option("--config <path>", "config file path")
  .option("--no-detach", "run in the foreground instead of detaching")
  .action(async (opts: StartOptions) => {
    const config = loadConfig({ configPath: opts.config });
    if (opts.port) config.http.port = parsePort(opts.port);
    const log = createLogger(config.logLevel).child({ app: "screenshot-mcp", cmd: "start" });

    if (opts.detach === false) {
      await runServer(config, log, {
        http: true,
        port: config.http.port,
        token: opts.token ?? config.token,
        daemon: true,
      });
      return;
    }

    const result = await startDaemon(config, log, { port: config.http.port, configPath: opts.config });
    const state = result.state;
    out(
      [
        result.reused ? "screenshot-mcp: already running (reused healthy instance)" : "screenshot-mcp: started",
        `  pid:    ${state.pid}`,
        `  url:    http://${state.host}:${state.port}/mcp`,
        `  token:  stored 0600 in ${stateFilePathHint(config)} (use \`screenshot-mcp status --show-token\`)`,
        `  log:    ${logFilePath(config.stateDir)}`,
        `  stop:   screenshot-mcp stop`,
      ].join("\n"),
    );
  });

program
  .command("stop")
  .description("Stop the daemon (SIGTERM, then SIGKILL after a timeout), clear state and orphaned browsers")
  .option("--config <path>", "config file path")
  .option("--timeout <ms>", "grace period before SIGKILL", "10000")
  .action(async (opts: CommonOptions & { timeout?: string }) => {
    const config = loadConfig({ configPath: opts.config });
    const log = createLogger(config.logLevel).child({ app: "screenshot-mcp", cmd: "stop" });
    const timeoutMs = Number(opts.timeout ?? 10_000);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1000) {
      throw new AppError("config", `Invalid timeout: ${opts.timeout}`, {
        hint: "Use milliseconds, e.g. --timeout 10000.",
      });
    }
    const result = await stopDaemon(config, log, { timeoutMs });
    if (!result.running) {
      out(result.stale ? "screenshot-mcp: not running (stale state cleaned)" : "screenshot-mcp: not running");
      return;
    }
    out(`screenshot-mcp: stopped${result.forced ? " (forced)" : ""}${result.browserKilled ? " (browser cleaned)" : ""}`);
  });

program
  .command("status")
  .description("Show daemon status. Exit code 2 when not running.")
  .option("--json", "machine-readable output")
  .option("--show-token", "include the bearer token in output")
  .option("--config <path>", "config file path")
  .action(async (opts: StatusOptions) => {
    const config = loadConfig({ configPath: opts.config });
    const result = await daemonStatus(config);
    if (!result.running) {
      if (opts.json) {
        out(JSON.stringify({ running: false, stale: result.stale, state: result.state ? redactState(result.state) : null }));
      } else {
        out(`screenshot-mcp: not running${result.stale ? " (stale state)" : ""}`);
      }
      process.exitCode = 2;
      return;
    }
    const state = result.state!;
    const health = result.health!;
    const payload = {
      running: true,
      pid: state.pid,
      port: state.port,
      url: `http://${state.host}:${state.port}/mcp`,
      startedAt: state.startedAt,
      uptimeMs: health.uptimeMs,
      browserRunning: health.browserRunning,
      browserPid: health.browserPid,
      activeJobs: health.activeJobs,
      queuedJobs: health.queuedJobs,
      shuttingDown: health.shuttingDown,
      logFile: state.logFile ?? logFilePath(config.stateDir),
      ...(opts.showToken ? { token: state.token } : {}),
    };
    if (opts.json) {
      out(JSON.stringify(payload, null, 2));
      return;
    }
    out(
      [
        "screenshot-mcp: running",
        `  pid:      ${payload.pid}`,
        `  url:      ${payload.url}`,
        `  uptime:   ${formatDuration(payload.uptimeMs)}`,
        `  browser:  ${payload.browserRunning ? `running (pid ${payload.browserPid})` : "stopped"}`,
        `  jobs:     ${payload.activeJobs} active, ${payload.queuedJobs} queued`,
        ...(opts.showToken ? [`  token:    ${state.token}`] : [`  token:    hidden (--show-token)`]),
      ].join("\n"),
    );
  });

program
  .command("restart")
  .description("Stop (if running) and start the daemon")
  .option("--port <port>", "HTTP port")
  .option("--config <path>", "config file path")
  .action(async (opts: CommonOptions & { port?: string }) => {
    const config = loadConfig({ configPath: opts.config });
    if (opts.port) config.http.port = parsePort(opts.port);
    const log = createLogger(config.logLevel).child({ app: "screenshot-mcp", cmd: "restart" });
    await stopDaemon(config, log);
    const result = await startDaemon(config, log, { port: config.http.port, configPath: opts.config });
    out(
      [
        "screenshot-mcp: restarted",
        `  pid:    ${result.state.pid}`,
        `  url:    http://${result.state.host}:${result.state.port}/mcp`,
        `  log:    ${logFilePath(config.stateDir)}`,
      ].join("\n"),
    );
  });

interface RunServerOptions {
  http: boolean;
  port: number;
  token?: string;
  daemon: boolean;
}

async function runServer(config: Config, log: Logger, opts: RunServerOptions): Promise<void> {
  const daemon = opts.daemon;
  const ctx: AppContext = createAppContext(config, log, {
    transport: opts.http ? "http" : "stdio",
    onBrowserPid: daemon
      ? (pid) => {
          void updateState(config.stateDir, pid ? { browserPid: pid } : { browserPid: undefined }).catch((error) => {
            log.debug("failed to record browser pid", { error: String(error) });
          });
        }
      : undefined,
  });

  let exitCode = 0;
  ctx.requestShutdown = (reason, code = 0) => {
    exitCode = code;
    void ctx.lifecycle.shutdown(reason);
  };
  ctx.lifecycle.onShutdownComplete = () => {
    process.exit(exitCode);
  };

  const onSignal = (signal: NodeJS.Signals): void => {
    log.info("signal received", { signal });
    void ctx.lifecycle.shutdown(signal);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  process.on("SIGHUP", onSignal);
  process.on("uncaughtException", (error) => {
    log.error("uncaught exception", { error });
    exitCode = 1;
    void ctx.lifecycle.shutdown("uncaughtException");
  });
  process.on("unhandledRejection", (reason) => {
    log.error("unhandled rejection", { error: reason });
    exitCode = 1;
    void ctx.lifecycle.shutdown("unhandledRejection");
  });

  ctx.lifecycle.registerCleanup("limiter", () => ctx.limiter.close());
  ctx.lifecycle.registerCleanup("browser", () => ctx.pool.close());

  if (opts.http) {
    const token = opts.token ?? config.token ?? (daemon ? generateToken() : undefined);
    if (!token) {
      throw new AppError("config", "HTTP mode requires a bearer token.", {
        hint: "Pass --token, set SCREENSHOT_MCP_TOKEN, or use `screenshot-mcp start --http` which generates one.",
      });
    }
    config.token = token;
    const handle = await startHttpServer(ctx, { token, port: opts.port });
    ctx.token = token;
    ctx.lifecycle.registerCleanup("http", () => handle.close());

    if (daemon) {
      await writeState(config.stateDir, {
        pid: process.pid,
        port: handle.port,
        token,
        startedAt: new Date().toISOString(),
        version: VERSION,
        host: "127.0.0.1",
        logFile: logFilePath(config.stateDir),
      });
      ctx.lifecycle.registerCleanup("state", () => removeState(config.stateDir));
    }

    ctx.lifecycle.touchActivity();
    out(`screenshot-mcp: serving http://127.0.0.1:${handle.port}/mcp (pid ${process.pid})`);
    return;
  }

  const handle = await runStdioServer(ctx);
  ctx.lifecycle.registerCleanup("stdio", () => handle.close());
  process.stdin.on("end", () => ctx.requestShutdown("stdin closed"));
  process.stdin.on("close", () => ctx.requestShutdown("stdin closed"));
  ctx.lifecycle.touchActivity();
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AppError("config", `Invalid port: ${value}`);
  }
  return port;
}

function stateFilePathHint(config: Config): string {
  return `${config.stateDir}/state.json`;
}

function redactState(state: { token: string } & Record<string, unknown>): Record<string, unknown> {
  return { ...state, token: "[redacted]" };
}

function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function out(text: string): void {
  process.stdout.write(text + "\n");
}

function fail(error: unknown): never {
  const appError = error instanceof AppError ? error : null;
  const message = appError
    ? `${appError.code}: ${appError.message}${appError.hint ? `\nHint: ${appError.hint}` : ""}`
    : error instanceof Error
      ? error.message
      : String(error);
  process.stderr.write(`screenshot-mcp: ${message}\n`);
  process.exit(1);
}

program.parseAsync(process.argv).catch(fail);
