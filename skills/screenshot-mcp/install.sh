#!/usr/bin/env bash
# Clone, update, build and verify screenshot-mcp.
#
#   bash install.sh
#   SCREENSHOT_MCP_HOME=~/Projects/screenshots-mcp bash install.sh
#   SCREENSHOT_MCP_INSTALL_BROWSER=1 bash install.sh
#
# The script is idempotent: an existing clean checkout is updated, then built.
set -euo pipefail

REPO_URL="${SCREENSHOT_MCP_REPO_URL:-https://github.com/r2hu1/screenshots-mcp.git}"

if [ -n "${SCREENSHOT_MCP_HOME:-}" ]; then
  TARGET="$SCREENSHOT_MCP_HOME"
elif [ -f "$PWD/package.json" ] && grep -q '"name"[[:space:]]*:[[:space:]]*"screenshot-mcp"' "$PWD/package.json"; then
  TARGET="$PWD"
elif [ -f "$(cd "$(dirname "$0")/../.." 2>/dev/null && pwd)/package.json" ] \
  && grep -q '"name"[[:space:]]*:[[:space:]]*"screenshot-mcp"' \
    "$(cd "$(dirname "$0")/../.." 2>/dev/null && pwd)/package.json"; then
  TARGET="$(cd "$(dirname "$0")/../.." && pwd)"
else
  TARGET="$HOME/.local/share/screenshot-mcp"
fi

say() {
  printf '%s\n' "$*"
}

fail() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

command -v git >/dev/null 2>&1 || fail "git is required"
command -v node >/dev/null 2>&1 || fail "Node.js is required"
command -v npm >/dev/null 2>&1 || fail "npm is required"

node -e '
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 20) {
    console.error(`Node.js 20 or newer is required; found ${process.version}`);
    process.exit(1);
  }
'

if [ -d "$TARGET/.git" ]; then
  say "Using existing checkout: $TARGET"
  if [ -z "$(git -C "$TARGET" status --porcelain)" ]; then
    git -C "$TARGET" pull --ff-only || say "Could not fast-forward; using the current checkout."
  else
    say "Local changes present; skipping git pull."
  fi
elif [ -e "$TARGET" ]; then
  fail "$TARGET exists but is not a git checkout. Move it aside or set SCREENSHOT_MCP_HOME."
else
  say "Cloning $REPO_URL"
  mkdir -p "$(dirname "$TARGET")"
  git clone "$REPO_URL" "$TARGET"
fi

cd "$TARGET"

if [ -d node_modules ] && [ -f package-lock.json ]; then
  npm install --no-audit --no-fund
elif [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund
else
  npm install --no-audit --no-fund
fi

npm run build
VERSION="$(node dist/bin/cli.js --version)"

if [ "${SCREENSHOT_MCP_INSTALL_BROWSER:-0}" = "1" ]; then
  say "Installing Playwright Chromium"
  npx --yes playwright install chromium
fi

say ""
say "screenshot-mcp $VERSION installed"
say "  repo: $TARGET"
say "  cli:  $TARGET/dist/bin/cli.js"
say ""
say "Connect a client:"
say "  claude mcp add screenshot -- node $TARGET/dist/bin/cli.js serve"
say "  opencode mcp add screenshot -- node $TARGET/dist/bin/cli.js serve"
say ""
say "If the first capture returns browser_failed, install a browser:"
say "  cd $TARGET && npx playwright install chromium"
