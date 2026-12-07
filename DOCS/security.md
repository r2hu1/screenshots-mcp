# Security

The server loads untrusted web content and exposes it to an MCP client. The design assumes the client is trusted, the host is trusted, and the page is not.

## Threat model

In scope:

- A page or redirect tries to reach loopback, LAN, link-local or cloud metadata services.
- A subresource or WebSocket tries the same after the top-level URL passed.
- A client tries to reach the HTTP endpoint from another origin or with a stolen/absent token.
- A caller floods the server or requests unbounded output.
- Logs or error messages leak tokens, cookies or headers.

Out of scope:

- A compromised host or browser binary.
- A malicious MCP client with legitimate access.
- OS-level desktop capture of sensitive windows when `ENABLE_DESKTOP=1`.
- Denial of service by a caller that is allowed to consume CPU or disk.

## URL and SSRF policy

### Schemes

Top-level URLs must be `http:` or `https:`. Everything else is rejected with `blocked_url`:

```
file:, data:, blob:, about:, ftp:, ws:, wss:, javascript:, chrome:, ...
```

Inside an already-loaded page, `data:`, `blob:` and `about:` subresources are allowed to continue; all other requests are checked.

### Blocked IPv4 ranges

| Range | Purpose |
| --- | --- |
| `0.0.0.0/8` | "This" network |
| `10.0.0.0/8` | Private |
| `100.64.0.0/10` | Carrier-grade NAT |
| `127.0.0.0/8` | Loopback |
| `169.254.0.0/16` | Link-local |
| `172.16.0.0/12` | Private |
| `192.0.0.0/24` | Special / metadata |
| `192.0.2.0/24` | Documentation |
| `192.88.99.0/24` | 6to4 relay anycast |
| `192.168.0.0/16` | Private |
| `198.18.0.0/15` | Benchmarking |
| `198.51.100.0/24` | Documentation |
| `203.0.113.0/24` | Documentation |
| `224.0.0.0/4` | Multicast |
| `240.0.0.0/4` | Reserved |

### Blocked IPv6 forms

| Range or form | Treatment |
| --- | --- |
| `::`, `::1` | Blocked |
| `fc00::/7` | Unique local, blocked |
| `fe80::/10` | Link-local, blocked |
| `ff00::/8` | Multicast, blocked |
| `2001:db8::/32` | Documentation, blocked |
| `2001::/32` | Teredo, blocked |
| `::ffff:0:0/96` | IPv4-mapped; embedded IPv4 checked |
| `64:ff9b::/96` | NAT64; embedded IPv4 checked |
| `2002::/16` | 6to4; embedded IPv4 checked |

Zone identifiers such as `fe80::1%en0` are parsed by stripping the zone before classification.

### Cloud metadata

These are blocked even when `allowPrivateNetwork` is true:

| Address / host | Service |
| --- | --- |
| `169.254.169.254` | AWS, GCP, Azure, OpenStack |
| `100.100.100.200` | Alibaba Cloud |
| `192.0.0.192` | Oracle Cloud |
| `fd00:ec2::254` | AWS IMDS over IPv6 |
| `metadata.google.internal`, `metadata`, `instance-data` and subdomains | Metadata hostnames |

### Local hostnames

Blocked when private-network access is disabled:

`localhost`, `localhost.localdomain`, `local`, `internal`, `home.arpa`, and subdomains.

### DNS

For hostnames, the guard resolves all addresses and checks every one. If any address is blocked, the URL is blocked, even if another address is public. DNS results are cached for 60 s. Lookup timeout is 5 s. DNS failure returns `navigation_failed`.

### Redirects and subresources

Playwright routes every request through `assertAllowed`. Redirect hops are separate requests, so a public URL that redirects to `127.0.0.1` is blocked before the private request is sent. After navigation, the final URL is validated again.

WebSockets are routed and immediately closed with code `1008`; no WebSocket connection reaches a server. This avoids a WebSocket-based SSRF path.

### Domain policy

- Deny list wins.
- A non-empty allow list requires a suffix match.
- `example.com` also allows `api.example.com`.
- `*.example.com` also allows the apex `example.com`.
- `*` allows everything.
- Matching is case-insensitive and ignores a trailing dot.

This suffix behavior is intentional but broad. Use exact subdomains when the scope must be narrow.

## Browser isolation

Each call:

1. Creates a new `BrowserContext`.
2. Clears permissions with `grantPermissions([])`.
3. Disables downloads (`acceptDownloads: false`).
4. Blocks service workers.
5. Does not ignore HTTPS errors.
6. Dismisses dialogs and closes pages that start a download.
7. Installs the request guard before navigation.
8. Closes the context in `finally`, including on timeout or abort.

Cookies, local storage and cache do not persist across calls. The browser process is shared, so this is context isolation, not process isolation.

## HTTP endpoint

`start --http` and `serve --http` bind `127.0.0.1` only. The schema rejects any other host value. There is no TLS; use a local reverse proxy if you need one.

Request checks, in order:

1. `Host` must be `127.0.0.1:<port>` or `localhost:<port>`.
2. If `Origin` is present, it must be `http://127.0.0.1:<port>` or `http://localhost:<port>`.
3. `Authorization` must be `Bearer <token>`.
4. Path must be `/mcp` or `/health`.
5. Method must be `POST` for `/mcp`; `/health` accepts `GET`.
6. `Content-Type` must contain `application/json`.
7. Body must be valid JSON and at most 1,000,000 bytes.

Responses set `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. No CORS headers are emitted, and preflight requests are not supported.

Token handling:

- `start` generates 32 random bytes as base64url (43 characters) when no token is supplied.
- Tokens must be at least 16 characters.
- Comparison hashes both values with SHA-256 and uses `timingSafeEqual`, so length differences do not short-circuit.
- `/health` also requires the bearer token.
- `server_status` never returns the token.
- `status --show-token` prints it on purpose; use it only in a trusted shell.

The endpoint is stateless: each POST creates a new MCP server and transport. There is no server-side session state, no SSE stream, no resumability.

## Data handling

| Data | Protection |
| --- | --- |
| Daemon token | `state.json`, mode `0600`; redacted from logs and status |
| State directory | Mode `0700` |
| Daemon log | Mode `0600`; rotated at 5 MB to `daemon.log.1` |
| Saved screenshots | Mode `0600` in an output directory created `0700` |
| Logs | JSON on stderr with key-based redaction |
| Tool errors | Code, one-line message, hint; no stack |

Log redaction covers keys named `token`, access/refresh token, `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `cookies`, `headers`, `secret`, `client-secret`, `apikey`, `api_key`, `password`, `credential` and `credentials`, at any nesting depth. Base logger bindings are redacted too. Arrays and objects are depth-limited; values beyond the limit are replaced with `[depth]`.

Redaction is key-based, not content-based. Do not put secrets in URL query strings: the guard redacts userinfo and query strings when it logs blocked requests, but a non-2xx navigation is logged at debug level with the requested URL.

## Opt-ins and their risk

| Setting | Effect | Risk |
| --- | --- | --- |
| `SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK=1` | Allows loopback, LAN and private IPs | The server can reach local services; use only on a trusted host |
| `ENABLE_DESKTOP=1` | Registers desktop capture | Captures whatever is on screen, including other windows |
| `ALLOW_SHUTDOWN=1` | Registers `server_shutdown` | Any tool caller can stop the process |
| `SCREENSHOT_MCP_SAVE_TO_DISK=0` | Disables `saveToDisk` | Forces inline base64; not a security boundary |
| `SCREENSHOT_MCP_NO_SANDBOX=1` | Adds `--no-sandbox` | Weakens Chromium isolation; intended for containers |
| Custom `browser.args` | Arbitrary Chromium flags | Can disable security features or add proxies |

## Known limitations

- **DNS is resolved twice.** The guard resolves the hostname, then Chromium resolves it again. A DNS-rebinding race between the two lookups is theoretically possible. The 60 s cache narrows but does not eliminate the window. Use an allow list or keep private-network access off when rendering hostile pages.
- **The guard checks addresses, not content.** A public page can still display phishing content or run JavaScript. It cannot make Chromium request a blocked address.
- **Chromium is still a browser.** Running it on hostile pages carries normal browser-exploit risk. Keep Chromium updated.
- **WebSockets are blocked, not inspected.** Pages that require WebSockets will not function.
- **Desktop capture is screen capture.** It records the full display, not just the page. OS permissions and privacy are the operator's responsibility.
- **The HTTP endpoint has no rate limit.** Concurrency and queue limits bound work, but a caller with the token can keep the queue busy.
- **Shared browser process.** Context isolation is strong for cookies/storage, but a browser-level crash affects all calls.
- **No proxy allowlist.** `HTTP(S)_PROXY` and custom browser proxy flags are outside the URL guard's model; Chromium may route through a proxy.
- **Desktop `window` mode is unsupported.** The tool returns `unsupported`.
- **No persistent audit log.** JSON logs are operational, not tamper-evident.
