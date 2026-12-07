import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { AppError } from "../util/errors.js";

export interface UrlPolicy {
  allowPrivateNetwork: boolean;
  allowedDomains: string[];
  deniedDomains: string[];
}

export type LookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const BLOCKED_V4: Array<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const METADATA_HOST_SUFFIXES = ["metadata.google.internal", "metadata", "instance-data"];

const LOCAL_HOST_SUFFIXES = ["localhost", "localhost.localdomain", "local", "internal", "home.arpa"];

export function parseIPv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = (value << 8) | n;
  }
  return value >>> 0;
}

function inCidr4(ip: number, base: string, bits: number): boolean {
  const baseInt = parseIPv4(base);
  if (baseInt === null) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return ((ip & mask) >>> 0) === ((baseInt & mask) >>> 0);
}

export function isBlockedIPv4(ip: string): boolean {
  const value = parseIPv4(ip);
  if (value === null) return true; // unparseable → treat as unsafe
  return BLOCKED_V4.some(([base, bits]) => inCidr4(value, base, bits));
}

export function parseIPv6(raw: string): bigint | null {
  let s = raw.trim().toLowerCase();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(":")) return null;

  const halves = s.split("::");
  if (halves.length > 2) return null;

  const splitGroups = (part: string | undefined): string[] | null => {
    if (!part) return [];
    const groups = part.split(":");
    if (groups.some((g) => g === "")) return null;
    return groups;
  };

  const expandTrailingV4 = (groups: string[]): string[] | null => {
    if (groups.length === 0) return groups;
    const last = groups[groups.length - 1];
    if (!last || !last.includes(".")) return groups;
    const v4 = parseIPv4(last);
    if (v4 === null) return null;
    return [...groups.slice(0, -1), ((v4 >>> 16) & 0xffff).toString(16), (v4 & 0xffff).toString(16)];
  };

  const headRaw = splitGroups(halves[0]);
  const tailRaw = halves.length === 2 ? splitGroups(halves[1]) : [];
  if (!headRaw || !tailRaw) return null;
  const head = expandTrailingV4(headRaw);
  const tail = expandTrailingV4(tailRaw);
  if (!head || !tail) return null;

  const headLen = head.length;
  const tailLen = tail.length;
  let groups: string[];
  if (halves.length === 1) {
    if (headLen !== 8) return null;
    groups = head;
  } else {
    if (headLen + tailLen > 7) return null;
    groups = [...head, ...new Array<string>(8 - headLen - tailLen).fill("0"), ...tail];
  }

  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

function embeddedV4(value: bigint): number {
  return Number(value & 0xffffffffn);
}

export function isBlockedIPv6(raw: string): boolean {
  const value = parseIPv6(raw);
  if (value === null) return true;

  const isZero = value === 0n;
  const isLoopback = value === 1n;
  const isMapped = value >> 32n === 0xffffn; // ::ffff:0:0/96
  const isNat64 = value >> 32n === 0x0064ff9b0000000000000000n; // 64:ff9b::/96
  const isSixToFour = value >> 112n === 0x2002n;
  const isTeredo = value >> 96n === 0x20010000n;
  const isUla = value >> 121n === 0b1111110n; // fc00::/7
  const isLinkLocal = value >> 118n === 0b1111111010n; // fe80::/10
  const isMulticast = value >> 120n === 0xffn; // ff00::/8
  const isDoc = value >> 96n === 0x20010db8n;

  if (isZero || isLoopback || isUla || isLinkLocal || isMulticast || isDoc || isTeredo) return true;
  if (isMapped || isNat64 || isSixToFour) {
    if (isSixToFour) {
      const v4 = Number((value >> 80n) & 0xffffffffn);
      return isBlockedIPv4(intToV4(v4));
    }
    return isBlockedIPv4(intToV4(embeddedV4(value)));
  }
  return false;
}

function intToV4(value: number): string {
  const v = value >>> 0;
  return [v >>> 24, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff].join(".");
}

export function isBlockedAddress(address: string, allowPrivate = false): boolean {
  const family = isIP(address);
  if (family === 4) return allowPrivate ? false : isBlockedIPv4(address);
  if (family === 6) return allowPrivate ? false : isBlockedIPv6(address);
  return true; // not an IP
}

const METADATA_ADDRESSES = new Set([
  "169.254.169.254", // AWS / GCP / Azure / OpenStack
  "100.100.100.200", // Alibaba Cloud
  "192.0.0.192", // Oracle Cloud
]);

/** Cloud metadata endpoints are blocked even when private-network access is opted in. */
export function isMetadataAddress(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (METADATA_ADDRESSES.has(normalized)) return true;
  if (isIP(normalized) === 6) {
    const value = parseIPv6(normalized);
    return value === 0xfd00ec20000000000000000000000254n; // fd00:ec2::254 (AWS IMDSv6)
  }
  return false;
}

export function hostMatches(pattern: string, hostname: string): boolean {
  let patternHost = pattern.trim().toLowerCase();
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (patternHost.endsWith(".")) patternHost = patternHost.slice(0, -1);
  if (patternHost === "*") return true;
  if (patternHost.startsWith("*.")) {
    const base = patternHost.slice(2);
    return host === base || host.endsWith(`.${base}`);
  }
  return host === patternHost || host.endsWith(`.${patternHost}`);
}

function matchesSuffix(hostname: string, suffixes: string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return suffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

export interface GuardOptions {
  /** Skip allow/deny list evaluation (used internally for fixture tests). */
  skipDomainPolicy?: boolean;
  /** Cache DNS results this long. Default 60s. */
  dnsCacheTtlMs?: number;
}

export interface AllowedUrl {
  url: URL;
  hostname: string;
  addresses: string[];
}

const DNS_TIMEOUT_MS = 5000;

/**
 * SSRF guard. Validates scheme, hostname policy, literal IPs and every DNS-resolved address.
 * Call on navigation and again on every subresource/redirect.
 */
export class UrlGuard {
  private readonly policy: UrlPolicy;
  private readonly lookupFn: LookupFn;
  private readonly dnsCache = new Map<string, { expiresAt: number; addresses: string[] }>();
  private readonly ttlMs: number;

  constructor(policy: UrlPolicy, opts: { lookup?: LookupFn; dnsCacheTtlMs?: number } = {}) {
    this.policy = policy;
    this.lookupFn =
      opts.lookup ??
      (async (hostname) => {
        const results = await dnsLookup(hostname, { all: true, verbatim: true });
        return results.map((r) => ({ address: r.address, family: r.family }));
      });
    this.ttlMs = opts.dnsCacheTtlMs ?? 60_000;
  }

  async assertAllowed(raw: string, opts: GuardOptions = {}): Promise<AllowedUrl> {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new AppError("invalid_input", `Invalid URL: ${truncate(raw)}`, {
        hint: "Pass an absolute http(s) URL.",
      });
    }

    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new AppError("blocked_url", `Blocked scheme "${url.protocol}".`, {
        hint: "Only http and https URLs are allowed.",
      });
    }

    const hostname = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
    if (!hostname) {
      throw new AppError("blocked_url", "URL has no hostname.");
    }

    if (!opts.skipDomainPolicy) {
      this.assertDomainPolicy(hostname);
    }

    if (matchesSuffix(hostname, METADATA_HOST_SUFFIXES)) {
      throw new AppError("blocked_url", `Blocked metadata hostname "${hostname}".`, {
        hint: "Cloud metadata endpoints are always blocked.",
      });
    }

    if (!this.policy.allowPrivateNetwork && matchesSuffix(hostname, LOCAL_HOST_SUFFIXES)) {
      throw new AppError("blocked_url", `Blocked hostname "${hostname}" (local/private name).`, {
        hint: "Set SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK=1 only in trusted environments.",
      });
    }

    const literalFamily = isIP(hostname);
    if (literalFamily !== 0) {
      if (isMetadataAddress(hostname)) {
        throw new AppError("blocked_url", `Blocked cloud metadata address "${hostname}".`, {
          hint: "Metadata endpoints are always blocked.",
        });
      }
      if (!this.policy.allowPrivateNetwork && isBlockedAddress(hostname)) {
        throw new AppError("blocked_url", `Blocked private/special IP "${hostname}".`, {
          hint: "Set SCREENSHOT_MCP_ALLOW_PRIVATE_NETWORK=1 to allow local targets.",
        });
      }
      return { url, hostname, addresses: [hostname] };
    }

    const addresses = await this.resolve(hostname);
    for (const address of addresses) {
      if (isMetadataAddress(address)) {
        throw new AppError("blocked_url", `Host "${hostname}" resolves to a cloud metadata address.`, {
          hint: "Metadata endpoints are always blocked.",
        });
      }
    }
    if (!this.policy.allowPrivateNetwork) {
      for (const address of addresses) {
        if (isBlockedAddress(address)) {
          throw new AppError("blocked_url", `Host "${hostname}" resolves to blocked address "${address}".`, {
            hint: "Private, loopback, link-local and metadata addresses are blocked by default.",
          });
        }
      }
    }
    return { url, hostname, addresses };
  }

  private assertDomainPolicy(hostname: string): void {
    const denied = this.policy.deniedDomains;
    if (denied.some((pattern) => hostMatches(pattern, hostname))) {
      throw new AppError("blocked_url", `Host "${hostname}" is denied by configuration.`, {
        hint: "Remove it from SCREENSHOT_MCP_DENIED_DOMAINS to allow.",
      });
    }
    const allowed = this.policy.allowedDomains;
    if (allowed.length > 0 && !allowed.some((pattern) => hostMatches(pattern, hostname))) {
      throw new AppError("blocked_url", `Host "${hostname}" is not in SCREENSHOT_MCP_ALLOWED_DOMAINS.`, {
        hint: "Add the host (or a parent domain) to the allow list.",
      });
    }
  }

  private async resolve(hostname: string): Promise<string[]> {
    const cached = this.dnsCache.get(hostname);
    if (cached && cached.expiresAt > Date.now()) return cached.addresses;

    let results: Array<{ address: string }>;
    try {
      results = await withTimeout(this.lookupFn(hostname), DNS_TIMEOUT_MS, `DNS lookup for ${hostname}`);
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      throw new AppError("navigation_failed", `DNS lookup failed for "${hostname}".`, {
        hint: "Check the hostname and this machine's network/DNS.",
        details: { cause },
      });
    }
    const addresses = [...new Set(results.map((r) => r.address))];
    if (addresses.length === 0) {
      throw new AppError("navigation_failed", `DNS returned no addresses for "${hostname}".`);
    }
    this.dnsCache.set(hostname, { expiresAt: Date.now() + this.ttlMs, addresses });
    return addresses;
  }

  clearCache(): void {
    this.dnsCache.clear();
  }
}

function truncate(value: string): string {
  return value.length > 120 ? `${value.slice(0, 120)}…` : value;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new AppError("timeout", `${label} timed out after ${ms}ms.`)), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
