import type { Config } from "../config/schema.js";
import type { Logger } from "../util/logger.js";
import {
  isBrowserProcess,
  isOurProcess,
  isPidAlive,
  probeHealth,
  readState,
  removeState,
  sleep,
  type DaemonState,
} from "./state.js";

export interface StopOptions {
  timeoutMs?: number;
}

export interface StopResult {
  running: boolean;
  stale: boolean;
  forced: boolean;
  browserKilled: boolean;
  state: DaemonState | null;
}

/**
 * SIGTERM → wait → SIGKILL, then clean orphaned browsers and the state file.
 * Never signals a pid that no longer looks like our process.
 */
export async function stopDaemon(config: Config, log: Logger, opts: StopOptions = {}): Promise<StopResult> {
  const state = await readState(config.stateDir);
  if (!state) {
    return { running: false, stale: false, forced: false, browserKilled: false, state: null };
  }

  const alive = isPidAlive(state.pid);
  if (!alive) {
    log.info("stale state file removed", { pid: state.pid });
    const browserKilled = await cleanupOrphanBrowser(state, log);
    await removeState(config.stateDir);
    return { running: false, stale: true, forced: false, browserKilled, state };
  }

  if (!(await isOurProcess(state.pid))) {
    log.warn("state pid does not belong to screenshot-mcp; clearing state only", { pid: state.pid });
    await removeState(config.stateDir);
    return { running: false, stale: true, forced: false, browserKilled: false, state };
  }

  const timeoutMs = opts.timeoutMs ?? 10_000;
  let forced = false;
  try {
    process.kill(state.pid, "SIGTERM");
  } catch {
    /* raced with exit */
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isPidAlive(state.pid)) {
    await sleep(100);
  }

  if (isPidAlive(state.pid)) {
    forced = true;
    log.warn("daemon did not exit in time; sending SIGKILL", { pid: state.pid, timeoutMs });
    try {
      process.kill(state.pid, "SIGKILL");
    } catch {
      /* gone */
    }
    const killDeadline = Date.now() + 3000;
    while (Date.now() < killDeadline && isPidAlive(state.pid)) {
      await sleep(100);
    }
  }

  const browserKilled = await cleanupOrphanBrowser(state, log);
  await removeState(config.stateDir);
  log.info("daemon stopped", { pid: state.pid, forced, browserKilled });
  return { running: true, stale: false, forced, browserKilled, state };
}

async function cleanupOrphanBrowser(state: DaemonState, log: Logger): Promise<boolean> {
  if (!state.browserPid || !isPidAlive(state.browserPid)) return false;
  if (!(await isBrowserProcess(state.browserPid))) return false;
  try {
    process.kill(state.browserPid, "SIGKILL");
    log.warn("killed orphaned browser", { pid: state.browserPid });
    return true;
  } catch {
    return false;
  }
}

export interface StatusResult {
  running: boolean;
  stale: boolean;
  state: DaemonState | null;
  health: Awaited<ReturnType<typeof probeHealth>>;
}

export async function daemonStatus(config: Config): Promise<StatusResult> {
  const state = await readState(config.stateDir);
  if (!state) return { running: false, stale: false, state: null, health: null };
  const health = await probeHealth(state.port, state.token);
  const alive = isPidAlive(state.pid);
  if (health && alive) return { running: true, stale: false, state, health };
  return { running: false, stale: true, state: alive ? state : null, health: null };
}
