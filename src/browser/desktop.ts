import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { AppError } from "../util/errors.js";

const exec = promisify(execFile);

export interface DisplayInfo {
  index: number;
  id: string;
  name: string;
  width: number;
  height: number;
  primary: boolean;
}

export type DesktopMode = "screen" | "display" | "window";

export interface DesktopCaptureOptions {
  mode: DesktopMode;
  display?: number;
  window?: string;
}

export function desktopSupported(): boolean {
  return process.platform === "darwin" || process.platform === "linux" || process.platform === "win32";
}

export async function listDisplays(): Promise<DisplayInfo[]> {
  switch (process.platform) {
    case "darwin":
      return listDisplaysMac();
    case "linux":
      return listDisplaysLinux();
    case "win32":
      return listDisplaysWindows();
    default:
      throw unsupported();
  }
}

export async function captureDesktop(opts: DesktopCaptureOptions): Promise<Buffer> {
  if (!desktopSupported()) throw unsupported();
  if (opts.mode === "window") {
    throw new AppError("unsupported", "Window capture is not supported on this platform.", {
      hint: "Use mode=screen or mode=display, or capture the page with screenshot_url.",
    });
  }

  const dir = await mkdtemp(path.join(os.tmpdir(), "screenshot-mcp-"));
  const file = path.join(dir, "desktop.png");
  try {
    if (process.platform === "darwin") {
      const args = ["-x", "-t", "png"];
      if (opts.mode === "display") {
        const index = opts.display ?? 1;
        await assertDisplayExists(index);
        args.push("-D", String(index));
      }
      await exec("screencapture", [...args, file], { timeout: 20_000 });
    } else if (process.platform === "linux") {
      await captureLinux(file);
    } else {
      const index = opts.mode === "display" ? (opts.display ?? 1) : 0;
      await captureWindows(file, index);
    }
    return await readFile(file);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("browser_failed", `Desktop capture failed: ${errorMessage(error)}`, {
      hint: "Desktop capture requires an interactive session and platform tools (screencapture / ImageMagick / PowerShell).",
      cause: error,
    });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function assertDisplayExists(index: number): Promise<void> {
  const displays = await listDisplays().catch(() => []);
  if (displays.length > 0 && !displays.some((d) => d.index === index)) {
    throw new AppError("invalid_input", `Display ${index} does not exist (found ${displays.length}).`, {
      hint: "Call list_displays for valid display numbers.",
    });
  }
}

async function listDisplaysMac(): Promise<DisplayInfo[]> {
  try {
    const { stdout } = await exec("system_profiler", ["SPDisplaysDataType", "-json"], { timeout: 15_000 });
    const parsed = JSON.parse(stdout) as {
      SPDisplaysDataType?: Array<{
        spdisplays_ndrvs?: Array<Record<string, unknown>>;
      }>;
    };
    const items = (parsed.SPDisplaysDataType ?? []).flatMap((gpu) => gpu.spdisplays_ndrvs ?? []);
    const displays: DisplayInfo[] = [];
    for (const item of items) {
      const name = String(item._name ?? item.spdisplays_name ?? `Display ${displays.length + 1}`);
      const resolution = String(item._spdisplays_resolution ?? item.spdisplays_resolution ?? "");
      const dims = /(\d+)\s*[x×]\s*(\d+)/.exec(resolution);
      const pixels = String(item._spdisplays_pixels ?? "");
      const pixelDims = /(\d+)\s*[x×]\s*(\d+)/.exec(pixels);
      const primary = /yes|spdisplays_yes/i.test(String(item.spdisplays_main ?? ""));
      displays.push({
        index: displays.length + 1,
        id: `display-${displays.length + 1}`,
        name,
        width: dims ? Number(dims[1]) : pixelDims ? Number(pixelDims[1]) : 0,
        height: dims ? Number(dims[2]) : pixelDims ? Number(pixelDims[2]) : 0,
        primary,
      });
    }
    if (displays.length > 0) {
      if (!displays.some((d) => d.primary)) displays[0]!.primary = true;
      return displays;
    }
  } catch {
    /* fall through to text parsing */
  }

  try {
    const { stdout } = await exec("system_profiler", ["SPDisplaysDataType"], { timeout: 15_000 });
    const lines = stdout.split("\n");
    const displays: DisplayInfo[] = [];
    for (const line of lines) {
      const match = /Resolution:\s*(\d+)\s*x\s*(\d+)/i.exec(line) ?? /UI Looks like:\s*(\d+)\s*x\s*(\d+)/i.exec(line);
      if (match) {
        displays.push({
          index: displays.length + 1,
          id: `display-${displays.length + 1}`,
          name: `Display ${displays.length + 1}`,
          width: Number(match[1]),
          height: Number(match[2]),
          primary: displays.length === 0,
        });
      }
    }
    return displays;
  } catch {
    return [];
  }
}

async function listDisplaysLinux(): Promise<DisplayInfo[]> {
  try {
    const { stdout } = await exec("xrandr", ["--query"], { timeout: 10_000 });
    const displays: DisplayInfo[] = [];
    const re = /^(\S+)\s+connected\s+(primary\s+)?(\d+)x(\d+)\+(-?\d+)\+(-?\d+)/gm;
    let match: RegExpExecArray | null;
    while ((match = re.exec(stdout)) !== null) {
      displays.push({
        index: displays.length + 1,
        id: match[1]!,
        name: match[1]!,
        width: Number(match[3]),
        height: Number(match[4]),
        primary: Boolean(match[2]),
      });
    }
    return displays;
  } catch {
    return [];
  }
}

async function listDisplaysWindows(): Promise<DisplayInfo[]> {
  const script = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "$screens = [System.Windows.Forms.Screen]::AllScreens",
    "$out = @()",
    "$i = 1",
    "foreach ($s in $screens) {",
    "  $out += [pscustomobject]@{ index = $i; name = $s.DeviceName; width = $s.Bounds.Width; height = $s.Bounds.Height; primary = $s.Primary }",
    "  $i++",
    "}",
    "$out | ConvertTo-Json -Compress",
  ].join("\n");
  try {
    const { stdout } = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      timeout: 15_000,
    });
    const parsed = JSON.parse(stdout) as
      | { index: number; name: string; width: number; height: number; primary: boolean }
      | Array<{ index: number; name: string; width: number; height: number; primary: boolean }>;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.map((d, i) => ({
      index: i + 1,
      id: d.name,
      name: d.name,
      width: d.width,
      height: d.height,
      primary: d.primary,
    }));
  } catch {
    return [];
  }
}

async function captureLinux(file: string): Promise<void> {
  const candidates: Array<[string, string[]]> = [
    ["import", ["-window", "root", file]],
    ["scrot", ["-o", file]],
    ["gnome-screenshot", ["-f", file]],
  ];
  let lastError: unknown;
  for (const [cmd, args] of candidates) {
    try {
      await exec(cmd, args, { timeout: 20_000 });
      return;
    } catch (error) {
      lastError = error;
      if (!isMissingBinary(error)) throw error;
    }
  }
  throw new AppError("browser_failed", "No Linux screenshot tool found.", {
    hint: "Install ImageMagick (import), scrot, or gnome-screenshot.",
    cause: lastError,
  });
}

async function captureWindows(file: string, screenIndex: number): Promise<void> {
  const script = [
    "Add-Type -AssemblyName System.Windows.Forms,System.Drawing",
    `$i = ${Number.isInteger(screenIndex) ? screenIndex : 1}`,
    "if ($i -le 0) { $b = [System.Windows.Forms.SystemInformation]::VirtualScreen } else { $b = ([System.Windows.Forms.Screen]::AllScreens[$i - 1]).Bounds }",
    "$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height",
    "$g = [System.Drawing.Graphics]::FromImage($bmp)",
    "$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)",
    `$bmp.Save('${file.replace(/\\/g, "\\\\").replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    "$g.Dispose(); $bmp.Dispose()",
  ].join("\n");
  await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 20_000 });
}

function isMissingBinary(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message.split("\n")[0] ?? error.message : String(error);
}

function unsupported(): AppError {
  return new AppError("unsupported", `Desktop capture is not supported on ${process.platform}.`, {
    hint: "Enable desktop tools only on macOS, Linux or Windows with an interactive session.",
  });
}
