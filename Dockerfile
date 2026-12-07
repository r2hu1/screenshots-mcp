# Local-first screenshot MCP server (stdio + daemon HTTP).
# Uses Debian's Chromium; no browser is downloaded at build time.
FROM node:20-bookworm-slim

ENV NODE_ENV=production \
    HOME=/home/node \
    SCREENSHOT_MCP_BROWSER_PATH=/usr/bin/chromium \
    SCREENSHOT_MCP_NO_SANDBOX=1 \
    SCREENSHOT_MCP_HEADLESS=1 \
    SCREENSHOT_MCP_STATE_DIR=/home/node/.screenshot-mcp \
    SCREENSHOT_MCP_HTTP_PORT=7331

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      chromium \
      ca-certificates \
      fonts-liberation \
      fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force

# dist is produced by `npm run build` before `docker build`.
COPY dist ./dist
COPY README.md ./

RUN mkdir -p /home/node/.screenshot-mcp && chown -R node:node /home/node/.screenshot-mcp /app

USER node

EXPOSE 7331

# Bearer token must be provided by the operator, e.g.
#   docker run --rm -e SCREENSHOT_MCP_TOKEN=$(openssl rand -base64 32) \
#     -p 127.0.0.1:7331:7331 screenshot-mcp
ENTRYPOINT ["node", "dist/bin/cli.js"]
CMD ["serve", "--http"]
