# Development

## Requirements

- Node.js 20 or newer
- npm
- Chromium for integration tests: `npx playwright install chromium` (or a system Chrome)

## Setup

```bash
npm install
npm run build
npm test
```

`npm install` does not download a browser. Tests that need one skip when no Chromium is discoverable.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run the source directly with `tsx`: `serve` over stdio |
| `npm run build` | Bundle `src/bin/cli.ts` to `dist/` with tsup |
| `npm run typecheck` | `tsc --noEmit`, strict |
| `npm run lint` | ESLint over the repository |
| `npm test` | Vitest, all tests |
| `npm run test:unit` | Unit tests only |
| `npm run test:integration` | Integration tests only |
| `npm run test:watch` | Vitest watch mode |
| `npm run bench` | Cold start, memory and shutdown benchmark |
| `npm run inspector` | Inspector UI against the built CLI |

The build target is `node20`, ESM, with `sharp` and `playwright-core` marked external so their native binaries are not bundled.

## Test layout

```text
test/
├── fixtures/server.ts       local HTTP fixture server
├── unit/
│   ├── auth.test.ts         token generation, constant-time comparison
│   ├── limiter.test.ts      FIFO, concurrency, timeout, close
│   ├── logger.test.ts       redaction and depth limits
│   ├── schema.test.ts       config defaults, env parsing, example config
│   ├── state.test.ts        daemon state read/write, stale detection
│   └── urlGuard.test.ts     scheme, IPv4/IPv6, DNS, domain policy
└── integration/
    ├── http.test.ts         auth, Host/Origin, routes, health
    ├── lifecycle.test.ts    start/stop, stale state, signals
    └── tools.test.ts        screenshots, element, HTML, text, status
```

At version 0.1.0: 9 files, 107 tests. Integration tests start real processes and, when a browser is present, real captures.

Run one file:

```bash
npx vitest run test/unit/urlGuard.test.ts
```

Run one test by name:

```bash
npx vitest run -t "blocks private addresses"
```

## Adding a tool

1. Create `src/tools/<name>.ts` with a `register<Name>(server, ctx)` function.
2. Define `inputSchema` with zod and a `description` that tells the model when to use it.
3. Wrap work in `runTool(ctx, "<name>", timeoutMs, handler)` so the lifecycle gate, limiter, deadline, stats and error normalization apply.
4. Return `jsonResult`, `imageResult`, `textResult` or `errorResult` from `src/util/result.ts`.
5. Register it in `src/tools/index.ts`. Gate it behind a feature flag if it expands the attack surface.
6. Add unit tests for the schema or policy and an integration test for the call.
7. Update [tools.md](tools.md) and the README table.

Use `withPage` from `src/browser/context.ts` for anything that needs a page. It installs the route guard, applies cookies, and guarantees context cleanup on success, error or abort.

Do not return a raw exception. `runTool` normalizes errors into `isError` results with a stable code and a single-line message.

## Adding a config option

1. Add the field and default to `ConfigSchema` in `src/config/schema.ts`.
2. Add the environment name to `ENV_MAP`.
3. If it is a boolean, number or list, add it to the matching coercion set in `src/config/load.ts`.
4. If it should be visible in `server_status`, add it to `redactConfig`.
5. Add it to `config.example.json`; a test validates that the example parses.
6. Update [configuration.md](configuration.md).

Unknown keys are rejected, so the schema and the docs must stay in sync.

## Changing security policy

The URL guard is security-sensitive. Changes need:

- A unit test for the new allowed or blocked case.
- A check that the IP parsing handles IPv4-mapped, NAT64 and 6to4 forms.
- A confirmation that the route guard still runs on redirects and subresources.
- An update to [security.md](security.md), including limitations.

Do not add a bypass that skips DNS or the per-request guard without documenting it.

## CI

`.github/workflows/ci.yml` runs on pushes to `main` and on pull requests.

Test job, Node 20 and 22:

```text
npm ci
npx playwright install --with-deps chromium
npm run lint
npm run typecheck
npm test
npm run build
node dist/bin/cli.js --version
node dist/bin/cli.js --help
npm pack --dry-run
```

Docker job, after the test job:

```text
npm ci
npm run build
docker build -t screenshot-mcp:ci .
run container with a generated token
poll /health with the bearer token
```

The package contains `dist`, `README.md` and `config.example.json`. `DOCS/` and `skills/` are not published by `npm pack` at 0.1.0; they live in the repository.

## Benchmarking changes

```bash
npm run build
npm run bench
```

Run it more than once. Browser launch varies with page cache and machine load. Compare cold start, idle RSS, RSS with browser, post-stop RSS and shutdown. A change that imports `playwright-core` at startup will raise idle RSS by roughly 70 MB.

## Code style

- TypeScript strict, ESM, `NodeNext` resolution.
- Two-space indentation, double quotes, semicolons.
- No `any` without a reason; prefer `unknown` plus narrowing.
- Errors use `AppError` with a stable `ErrorCode`.
- Logs are structured JSON; never log tokens, cookies or full headers.
- Comments explain non-obvious behavior, not the obvious.

## Release checklist

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

Then verify the Inspector tool list and one capture against the built artifact. Update the version in `package.json` and `src/server/createServer.ts` together; `server_status` reports the version from the context.
