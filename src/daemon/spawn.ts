import { spawn } from "node:child_process";
import { openSync, closeSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { generateToken } from "../security/auth.js";
import type { Config } from "../config/schema.js";
import { AppError } from "../util/errors.js";
import type { Logger } from "../util/logger.js";
import {
  ensureStateDir,
  isBrowserProcess,
  isOurProcess,
  isPidAlive,
  logFilePath,
  probeHealth,
  readState,
  removeState,
  sleep,
  type DaemonState,
  type HealthPayload,
} from "./state.js";

export interface StartOptions {
  port?: number;
  configPath?: string;
  startTimeoutMs?: number;
}

export interface StartResult {
  reused: boolean;
  state: DaemonState;
  health: HealthPayload;
}

/**
 * Detached start with health verification and idempotency:
 * - healthy instance → reuse
 * - stale/unhealthy recorded pid → terminate and replace
 * - otherwise spawn `serve --http`, wait for /health, then report the state file
 */
export async function startDaemon(config: Config, log: Logger, opts: StartOptions = {}): Promise<StartResult> {
  const port = opts.port ?? config.http.port;
  const stateDir = config.stateDir;
  await ensureStateDir(stateDir);

  const existing = await readState(stateDir);
  if (existing) {
    const health = await probeHealth(existing.port, existing.token);
    if (health && isPidAlive(existing.pid)) {
      if (existing.port !== port) {
        log.warn("daemon already running on a different port; reusing it", {
          requestedPort: port,
          actualPort: existing.port,
        });
      }
      log.info("daemon already running", { pid: existing.pid, port: existing.port });
      return { reused: true, state: existing, health };
    }

    log.warn("clearing stale daemon state", { pid: existing.pid, port: existing.port });
    if (isPidAlive(existing.pid) && (await isOurProcess(existing.pid))) {
      await terminate(existing.pid, 5000, log);
    }
    await cleanupOrphanBrowser(existing, log);
    await removeState(stateDir);
  }

  const token = config.token ?? generateToken();
  const cliPath = process.argv[1];
  if (!cliPath) {
    throw new AppError("internal", "Cannot determine CLI entry path for daemon spawn.");
  }
  const isTypeScript = /\.(ts|mts|cts)$/.test(cliPath);
  const args = isTypeScript
    ? ["--import", "tsx", cliPath, "serve", "--http", "--port", String(port)]
    : [cliPath, "serve", "--http", "--port", String(port)];

  const logFile = logFilePath(stateDir);
  rotateLog(logFile);
  const logFd = openSync(logFile, "a", 0o600);
  let childPid: number | undefined;

  try {
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: ["ignore", "ignore", logFd],
      cwd: process.cwd(),
      env: {
        ...process.env,
        SCREENSHOT_MCP_TOKEN: token,
        SCREENSHOT_MCP_STATE_DIR: stateDir,
        SCREENSHOT_MCP_HTTP_PORT: String(port),
        ...(opts.configPath ? { SCREENSHOT_MCP_CONFIG: opts.configPath } : {}),
        SCREENSHOT_MCP_DAEMON: "1",
      },
    });
    childPid = child.pid;
    const exitState: { info: { code: number | null; signal: string | null } | null } = { info: null };
    child.once("exit", (code, signal) => {
      exitState.info = { code, signal };
    });
    child.unref();

    const deadline = Date.now() + (opts.startTimeoutMs ?? 15_000);
    while (Date.now() < deadline) {
      if (exitState.info) {
        const tail = logTail(logFile);
        if (/EADDRINUSE|address already in use/i.test(tail)) {
          throw new AppError("config", `Port ${port} is already in use.`, {
            hint: "Choose another --port, or stop the process using it.",
            details: { logTail: tail },
          });
        }
        throw new AppError("browser_failed", `Daemon exited during startup (code ${exitState.info.code}).`, {
          hint: `Check ${logFile}`,
          details: { logTail: tail },
        });
      }
      const health = await probeHealth(port, token, 1000);
      if (health) {
        const state = await readState(stateDir);
        if (state) {
          log.info("daemon started", { pid: state.pid, port: state.port });
          return { reused: false, state, health };
        }
      }
      await sleep(200);
    }

    throw new AppError("timeout", `Daemon did not become healthy within ${opts.startTimeoutMs ?? 15_000}ms.`, {
      hint: `Check ${logFile}; the port may be in use.`,
      details: { logTail: logTail(logFile) },
    });
  } catch (error) {
    if (childPid && isPidAlive(childPid)) {
      await terminate(childPid, 3000, log);
    }
    await removeState(stateDir).catch(() => undefined);
    throw error;
  } finally {
    closeSync(logFd);
  }
}

async function terminate(pid: number, timeoutMs: number, log: Logger): Promise<void> {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return;
    await sleep(100);
  }
  log.warn("SIGTERM timed out; sending SIGKILL", { pid });
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}

async function cleanupOrphanBrowser(state: DaemonState, log: Logger): Promise<void> {
  if (!state.browserPid || !isPidAlive(state.browserPid)) return;
  if (!(await isBrowserProcess(state.browserPid))) return;
  try {
    process.kill(state.browserPid, "SIGKILL");
    log.warn("killed orphaned browser", { pid: state.browserPid });
  } catch {
    /* ignore */
  }
}

function logTail(file: string, lines = 12): string {
  try {
    return readFileSync(file, "utf8").split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

/** Keep daemon logs bounded across restarts. */
function rotateLog(file: string): void {
  try {
    if (statSync(file).size > 5_000_000) {
      rmSync(`${file}.1`, { force: true });
      renameSync(file, `${file}.1`);
    }
  } catch {
    /* no log yet */
  }
}
