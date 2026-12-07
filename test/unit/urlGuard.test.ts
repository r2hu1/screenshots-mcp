import { describe, expect, it } from "vitest";
import {
  UrlGuard,
  hostMatches,
  isBlockedAddress,
  isBlockedIPv6,
  parseIPv6,
  type LookupFn,
} from "../../src/security/urlGuard.js";

const PUBLIC_DNS: LookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
const LOOPBACK_DNS: LookupFn = async () => [{ address: "127.0.0.1", family: 4 }];
const MIXED_DNS: LookupFn = async () => [
  { address: "93.184.216.34", family: 4 },
  { address: "10.0.0.5", family: 4 },
];

function makeGuard(overrides: Partial<{ allowPrivate: boolean; allowed: string[]; denied: string[] }> = {}, lookup: LookupFn = PUBLIC_DNS) {
  return new UrlGuard(
    {
      allowPrivateNetwork: overrides.allowPrivate ?? false,
      allowedDomains: overrides.allowed ?? [],
      deniedDomains: overrides.denied ?? [],
    },
    { lookup },
  );
}

async function blocked(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "ALLOWED";
  } catch (error) {
    return (error as { code?: string }).code ?? "UNKNOWN";
  }
}

describe("urlGuard: schemes", () => {
  it.each(["file:///etc/passwd", "ftp://example.com/x", "javascript:alert(1)", "data:text/html,hi", "ws://example.com"])(
    "blocks %s",
    async (url) => {
      expect(await blocked(makeGuard().assertAllowed(url))).toBe("blocked_url");
    },
  );

  it("rejects malformed URLs", async () => {
    expect(await blocked(makeGuard().assertAllowed("not a url"))).toBe("invalid_input");
  });

  it("allows public http/https", async () => {
    const guard = makeGuard();
    await expect(guard.assertAllowed("https://example.com/a?b=1")).resolves.toMatchObject({
      hostname: "example.com",
    });
    await expect(guard.assertAllowed("http://example.com")).resolves.toBeTruthy();
  });
});

describe("urlGuard: literal private addresses", () => {
  it.each([
    "http://127.0.0.1/",
    "http://127.0.0.1:8080/",
    "http://127.255.255.254/",
    "http://10.0.0.1/",
    "http://10.255.255.255/",
    "http://172.16.0.1/",
    "http://172.31.255.1/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data",
    "http://0.0.0.0/",
    "http://100.64.0.1/",
    "http://[::1]/",
    "http://[::]/",
    "http://[fd00::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:10.0.0.1]/",
    "http://[64:ff9b::a00:1]/",
    "http://[2002:0a00:0001::]/",
  ])("blocks %s", async (url) => {
    expect(await blocked(makeGuard().assertAllowed(url))).toBe("blocked_url");
  });

  it.each(["http://localhost/", "http://localhost:7331/", "http://metadata.google.internal/", "http://foo.internal/", "http://printer.local/"])(
    "blocks local hostname %s",
    async (url) => {
      expect(await blocked(makeGuard().assertAllowed(url))).toBe("blocked_url");
    },
  );

  it.each([
    "http://2130706433/",
    "http://0x7f000001/",
    "http://0177.0.0.1/",
    "http://127.1/",
    "http://0x7f.0.0.1/",
  ])("blocks encoded IPv4 form %s", async (url) => {
    expect(await blocked(makeGuard().assertAllowed(url))).toBe("blocked_url");
  });

  it("blocks public IPv6 mapped to public IPv4? no — allows public", async () => {
    await expect(makeGuard().assertAllowed("http://[::ffff:93.184.216.34]/")).resolves.toBeTruthy();
  });

  it("allows private when opted in", async () => {
    const guard = makeGuard({ allowPrivate: true });
    await expect(guard.assertAllowed("http://127.0.0.1:8080/")).resolves.toBeTruthy();
    await expect(guard.assertAllowed("http://[::1]/")).resolves.toBeTruthy();
    await expect(guard.assertAllowed("http://localhost:7331/")).resolves.toBeTruthy();
  });

  it("keeps metadata hostnames blocked even when private network is allowed", async () => {
    const guard = makeGuard({ allowPrivate: true });
    expect(await blocked(guard.assertAllowed("http://metadata.google.internal/"))).toBe("blocked_url");
    expect(await blocked(guard.assertAllowed("http://instance-data/"))).toBe("blocked_url");
    expect(await blocked(guard.assertAllowed("http://169.254.169.254/"))).toBe("blocked_url");
  });
});

describe("urlGuard: DNS resolution", () => {
  it("blocks hostnames resolving to loopback (DNS rebinding)", async () => {
    const guard = makeGuard({}, LOOPBACK_DNS);
    expect(await blocked(guard.assertAllowed("http://evil.example.com/"))).toBe("blocked_url");
  });

  it("blocks if any resolved address is private", async () => {
    const guard = makeGuard({}, MIXED_DNS);
    expect(await blocked(guard.assertAllowed("http://mixed.example.com/"))).toBe("blocked_url");
  });

  it("surfaces DNS failures as navigation_failed", async () => {
    const guard = makeGuard({}, async () => {
      throw new Error("ENOTFOUND");
    });
    expect(await blocked(guard.assertAllowed("http://nope.invalid/"))).toBe("navigation_failed");
  });

  it("caches DNS results", async () => {
    let calls = 0;
    const guard = makeGuard({}, async () => {
      calls++;
      return [{ address: "93.184.216.34", family: 4 }];
    });
    await guard.assertAllowed("https://example.com/");
    await guard.assertAllowed("https://example.com/other");
    expect(calls).toBe(1);
  });
});

describe("urlGuard: domain policy", () => {
  it("deny list wins over allow list", async () => {
    const guard = makeGuard({ allowed: ["example.com"], denied: ["evil.example.com"] });
    expect(await blocked(guard.assertAllowed("https://evil.example.com/"))).toBe("blocked_url");
    await expect(guard.assertAllowed("https://api.example.com/")).resolves.toBeTruthy();
  });

  it("allow list requires a match when set", async () => {
    const guard = makeGuard({ allowed: ["example.com"] });
    expect(await blocked(guard.assertAllowed("https://other.com/"))).toBe("blocked_url");
    await expect(guard.assertAllowed("https://example.com/")).resolves.toBeTruthy();
    await expect(guard.assertAllowed("https://sub.example.com/")).resolves.toBeTruthy();
  });

  it("wildcards and suffix matching", () => {
    expect(hostMatches("*.example.com", "a.example.com")).toBe(true);
    expect(hostMatches("*.example.com", "example.com")).toBe(true);
    expect(hostMatches("example.com", "a.example.com")).toBe(true);
    expect(hostMatches("example.com", "notexample.com")).toBe(false);
    expect(hostMatches("*", "anything.test")).toBe(true);
  });
});

describe("IPv6 parsing", () => {
  it("parses canonical and compressed forms", () => {
    expect(parseIPv6("::1")).toBe(1n);
    expect(parseIPv6("::")).toBe(0n);
    expect(parseIPv6("2001:db8::1")).toBe(0x20010db8000000000000000000000001n);
    expect(parseIPv6("::ffff:127.0.0.1")).toBe(0xffff7f000001n);
    expect(parseIPv6("fe80::1%en0")).toBe(0xfe800000000000000000000000000001n);
    expect(parseIPv6("gggg::1")).toBeNull();
    expect(parseIPv6("1:2:3:4:5:6:7:8:9")).toBeNull();
  });

  it("flags special ranges", () => {
    expect(isBlockedIPv6("::1")).toBe(true);
    expect(isBlockedIPv6("fc00::1")).toBe(true);
    expect(isBlockedIPv6("fe80::1")).toBe(true);
    expect(isBlockedIPv6("ff02::1")).toBe(true);
    expect(isBlockedIPv6("2001:db8::1")).toBe(true);
    expect(isBlockedIPv6("2606:4700:4700::1111")).toBe(false);
    expect(isBlockedIPv6("::ffff:8.8.8.8")).toBe(false);
    expect(isBlockedIPv6("64:ff9b::8.8.8.8")).toBe(false);
  });

  it("address classification covers IPv4 ranges", () => {
    expect(isBlockedAddress("169.254.169.254")).toBe(true);
    expect(isBlockedAddress("172.15.255.255")).toBe(false);
    expect(isBlockedAddress("172.32.0.1")).toBe(false);
    expect(isBlockedAddress("8.8.8.8")).toBe(false);
    expect(isBlockedAddress("not-an-ip")).toBe(true);
  });
});
