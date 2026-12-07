import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger, nullLogger } from "../../src/util/logger.js";

const SECRET = "super-secret-value-0123456789";

function capture(run: () => void): string[] {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return lines;
}

function parse(line: string): Record<string, unknown> {
  return JSON.parse(line) as Record<string, unknown>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("logger redaction", () => {
  it("redacts top-level secrets", () => {
    const log = createLogger("debug");
    const [line] = capture(() =>
      log.info("call", {
        token: SECRET,
        authorization: `Bearer ${SECRET}`,
        cookie: `sid=${SECRET}`,
        password: SECRET,
        apiKey: SECRET,
      }),
    );
    const record = parse(line!);
    expect(record.token).toBe("[redacted]");
    expect(record.authorization).toBe("[redacted]");
    expect(record.cookie).toBe("[redacted]");
    expect(record.password).toBe("[redacted]");
    expect(record.apiKey).toBe("[redacted]");
    expect(line).not.toContain(SECRET);
  });

  it("redacts nested headers and cookies entirely", () => {
    const log = createLogger("debug");
    const [line] = capture(() =>
      log.info("request", {
        url: "https://example.com/",
        headers: {
          Authorization: `Bearer ${SECRET}`,
          Cookie: `sid=${SECRET}`,
          "X-Api-Key": SECRET,
        },
        cookies: [{ name: "sid", value: SECRET, domain: "example.com" }],
      }),
    );
    const record = parse(line!);
    expect(record.headers).toBe("[redacted]");
    expect(record.cookies).toBe("[redacted]");
    expect(record.url).toBe("https://example.com/");
    expect(line).not.toContain(SECRET);
  });

  it("redacts secrets nested inside ordinary objects and arrays", () => {
    const log = createLogger("debug");
    const [line] = capture(() =>
      log.info("deep", {
        request: { session: [{ token: SECRET, ok: 1 }] },
      }),
    );
    const record = parse(line!);
    const session = (record.request as Record<string, unknown>).session as Array<Record<string, unknown>>;
    expect(session[0]!.token).toBe("[redacted]");
    expect(session[0]!.ok).toBe(1);
    expect(line).not.toContain(SECRET);
  });

  it("keeps child bindings and redacts them too", () => {
    const log = createLogger("debug").child({ app: "test", authorization: SECRET });
    const [line] = capture(() => log.warn("hi"));
    const record = parse(line!);
    expect(record.app).toBe("test");
    expect(record.authorization).toBe("[redacted]");
    expect(line).not.toContain(SECRET);
  });

  it("writes JSON lines to stderr and silences at level=error", () => {
    const log = createLogger("error");
    const lines = capture(() => {
      log.debug("nope");
      log.info("nope");
      log.error("boom", { detail: "x" });
    });
    expect(lines).toHaveLength(1);
    const record = parse(lines[0]!);
    expect(record.level).toBe("error");
    expect(record.msg).toBe("boom");
  });

  it("nullLogger writes nothing", () => {
    const lines = capture(() => {
      nullLogger.debug("d");
      nullLogger.info("i");
      nullLogger.warn("w");
      nullLogger.error("e");
    });
    expect(lines).toEqual([]);
  });
});
