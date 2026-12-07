import { existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppError } from "../util/errors.js";

export interface BrowserLocation {
  path: string;
  source: string;
}

const MAC_CANDIDATES: Array<[string, string]> = [
  ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "Google Chrome"],
  ["/Applications/Chromium.app/Contents/MacOS/Chromium", "Chromium"],
  ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Microsoft Edge"],
  ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "Brave"],
  ["/Applications/Helium.app/Contents/MacOS/Helium", "Helium"],
  ["~/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "Google Chrome (user)"],
];

const LINUX_CANDIDATES: Array<[string, string]> = [
  ["/usr/bin/google-chrome", "google-chrome"],
  ["/usr/bin/google-chrome-stable", "google-chrome-stable"],
  ["/usr/bin/chromium", "chromium"],
  ["/usr/bin/chromium-browser", "chromium-browser"],
  ["/snap/bin/chromium", "snap chromium"],
  ["/usr/bin/microsoft-edge", "microsoft-edge"],
];

const WIN_CANDIDATES: Array<[string, string]> = [
  ["C:/Program Files/Google/Chrome/Application/chrome.exe", "Google Chrome"],
  ["C:/Program Files (x86)/Google/Chrome/Application/chrome.exe", "Google Chrome (x86)"],
  ["C:/Program Files/Microsoft/Edge/Application/msedge.exe", "Microsoft Edge"],
];

const PLAYWRIGHT_CACHE_DIRS = (): string[] => {
  const dirs: string[] = [];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.PLAYWRIGHT_BROWSERS_PATH !== "0") {
    dirs.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  }
  dirs.push(path.join(os.homedir(), ".cache", "ms-playwright"));
  dirs.push(path.join(os.homedir(), "Library", "Caches", "ms-playwright"));
  if (process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, "ms-playwright"));
  }
  return dirs;
};

const PLAYWRIGHT_BINARIES: Record<string, string[]> = {
  darwin: ["chrome-mac/Chromium.app/Contents/MacOS/Chromium", "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium", "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing", "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"],
  linux: ["chrome-linux/chrome", "chrome-linux64/chrome"],
  win32: ["chrome-win/chrome.exe", "chrome-win64/chrome.exe"],
};

/**
 * Find a Chromium-family binary without bundling one.
 * Order: explicit env → Playwright's downloaded Chromium → system browsers.
 */
export function locateBrowser(env: NodeJS.ProcessEnv = process.env): BrowserLocation | null {
  const explicit = env.SCREENSHOT_MCP_BROWSER_PATH;
  if (explicit && isFile(explicit)) return { path: explicit, source: "SCREENSHOT_MCP_BROWSER_PATH" };

  const platform = process.platform;
  const cacheDirs = PLAYWRIGHT_CACHE_DIRS();
  const relPaths = PLAYWRIGHT_BINARIES[platform] ?? [];
  for (const cacheDir of cacheDirs) {
    if (!existsSync(cacheDir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(cacheDir).filter((name) => name.startsWith("chromium-"));
    } catch {
      continue;
    }
    entries.sort().reverse();
    for (const entry of entries) {
      for (const rel of relPaths) {
        const candidate = path.join(cacheDir, entry, rel);
        if (isFile(candidate)) return { path: candidate, source: `playwright cache (${entry})` };
      }
    }
  }

  const candidates = platform === "darwin" ? MAC_CANDIDATES : platform === "linux" ? LINUX_CANDIDATES : WIN_CANDIDATES;
  for (const [candidate, label] of candidates) {
    const expanded = candidate.startsWith("~/") ? path.join(os.homedir(), candidate.slice(2)) : candidate;
    if (isFile(expanded)) return { path: expanded, source: `system browser (${label})` };
  }
  return null;
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function browserInstallHint(): string {
  return [
    "No Chrome/Chromium found.",
    "Install Google Chrome, or run `npx playwright install chromium`,",
    "or set SCREENSHOT_MCP_BROWSER_PATH to a Chromium-family executable,",
    "or set SCREENSHOT_MCP_CHROME_CHANNEL=chrome to use Playwright's channel resolution.",
  ].join(" ");
}

export function requireBrowserLocation(env: NodeJS.ProcessEnv = process.env): BrowserLocation {
  const found = locateBrowser(env);
  if (!found) {
    throw new AppError("browser_failed", "Browser executable not found.", {
      hint: browserInstallHint(),
    });
  }
  return found;
}
