import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

const exec = promisify(execFile);

export const DaemonStateSchema = z
  .object({
    pid: z.number().int().positive(),
    port: z.number().int().min(1).max(65535),
    token: z.string().min(16),
    startedAt: z.string().min(1),
    version: z.string().min(1),
    host: z.string().default("127.0.0.1"),
    browserPid: z.number().int().positive().optional(),
    logFile: z.string().optional(),
  })
  .strict();

export type DaemonState = z.infer<typeof DaemonStateSchema>;

export interface HealthPayload {
  ok: boolean;
  pid: number;
  version: string;
  uptimeMs: number;
  shuttingDown: boolean;
  browserRunning: boolean;
  browserPid: number | null;
  activeJobs: number;
  queuedJobs: number;
}

export function stateFilePath(stateDir: string): string {
  return path.join(stateDir, "state.json");
}

export function logFilePath(stateDir: string): string {
  return path.join(stateDir, "daemon.log");
}

export async function ensureStateDir(stateDir: string): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await chmod(stateDir, 0o700).catch(() => undefined);
}

export async function readState(stateDir: string): Promise<DaemonState | null> {
  const file = stateFilePath(stateDir);
  if (!existsSync(file)) return null;
  try {
    const raw = await readFile(file, "utf8");
    const parsed = DaemonStateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Atomic write with 0600 permissions. */
export async function writeState(stateDir: string, state: DaemonState): Promise<void> {
  await ensureStateDir(stateDir);
  const target = stateFilePath(stateDir);
  const tmp = path.join(stateDir, `.state-${process.pid}-${Math.random().toString(16).slice(2)}.tmp`);
  const body = JSON.stringify(state, null, 2);
  await writeFile(tmp, body, { mode: 0o600 });
  await chmod(tmp, 0o600).catch(() => undefined);
  await rm(target, { force: true }).catch(() => undefined);
  await rename(tmp, target);
}

export async function updateState(stateDir: string, patch: Partial<DaemonState>): Promise<void> {
  const current = await readState(stateDir);
  if (!current) return;
  await writeState(stateDir, { ...current, ...patch });
}

export async function removeState(stateDir: string): Promise<void> {
  await rm(stateFilePath(stateDir), { force: true }).catch(() => undefined);
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Best-effort identity check so we never signal an unrelated process that reused a pid. */
export async function processCommand(pid: number): Promise<string | null> {
  if (process.platform === "win32") return null;
  try {
    const { stdout } = await exec("ps", ["-p", String(pid), "-o", "command="], { timeout: 3000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function isOurProcess(pid: number): Promise<boolean> {
  const command = await processCommand(pid);
  if (command === null) return true; // cannot verify (Windows) → rely on state file + health check
  // Must look like our CLI invocation, not just any path containing "screenshot".
  return /\bcli\.(?:js|ts)(?:\s|$)/.test(command) || /screenshot-mcp\s+(?:serve|start)\b/.test(command);
}

export async function isBrowserProcess(pid: number): Promise<boolean> {
  const command = await processCommand(pid);
  if (command === null) return true;
  return /chrome|chromium|msedge|brave|helium/i.test(command);
}

export async function probeHealth(
  port: number,
  token: string,
  timeoutMs = 1500,
): Promise<HealthPayload | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as HealthPayload;
    return body?.ok === true ? body : null;
  } catch {
    return null;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
