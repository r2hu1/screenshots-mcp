import { describe, expect, it } from "vitest";
import { checkBearer, extractBearer, generateToken, safeEqual } from "../../src/security/auth.js";

describe("auth", () => {
  it("generates URL-safe tokens with sufficient entropy", () => {
    const token = generateToken();
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(generateToken()).not.toBe(token);
  });

  it("compares in constant time semantics", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });

  it("extracts bearer tokens case-insensitively", () => {
    expect(extractBearer("Bearer abc123")).toBe("abc123");
    expect(extractBearer("bearer  abc123  ")).toBe("abc123");
    expect(extractBearer("Basic abc123")).toBeNull();
    expect(extractBearer(undefined)).toBeNull();
    expect(extractBearer("Bearer ")).toBeNull();
  });

  it("validates authorization headers", () => {
    const token = generateToken();
    expect(checkBearer(`Bearer ${token}`, token)).toBe(true);
    expect(checkBearer(`Bearer ${token}x`, token)).toBe(false);
    expect(checkBearer(undefined, token)).toBe(false);
    expect(checkBearer(`Basic ${token}`, token)).toBe(false);
  });
});
