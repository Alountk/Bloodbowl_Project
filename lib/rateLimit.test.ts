import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_RATE_LIMITS,
  clientIp,
  rateLimit,
  resetRateLimits,
  tooManyRequests,
} from "./rateLimit";

afterEach(() => {
  resetRateLimits();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("rateLimit (sliding window)", () => {
  it("allows hits under the limit and rejects once the limit is reached", () => {
    const t = 1_000_000;
    const now = () => t;
    const key = "test:allows";

    for (let i = 0; i < 3; i++) {
      expect(rateLimit(key, 3, 60_000, now).ok).toBe(true);
    }
    const denied = rateLimit(key, 3, 60_000, now);
    expect(denied.ok).toBe(false);
    expect(denied.retryAfterMs).toBeGreaterThan(0);
    expect(denied.retryAfterMs).toBeLessThanOrEqual(60_000);
  });

  it("frees a slot once the window slides past the oldest hit", () => {
    let t = 0;
    const now = () => t;
    const key = "test:slide";

    expect(rateLimit(key, 1, 100, now).ok).toBe(true);
    expect(rateLimit(key, 1, 100, now).ok).toBe(false);

    t = 101;
    expect(rateLimit(key, 1, 100, now).ok).toBe(true);
  });

  it("tracks keys independently", () => {
    const now = () => 0;
    expect(rateLimit("a", 1, 1_000, now).ok).toBe(true);
    expect(rateLimit("a", 1, 1_000, now).ok).toBe(false);
    expect(rateLimit("b", 1, 1_000, now).ok).toBe(true);
  });

  it("reset clears a single key", () => {
    const now = () => 0;
    expect(rateLimit("c", 1, 1_000, now).ok).toBe(true);
    expect(rateLimit("c", 1, 1_000, now).ok).toBe(false);
    resetRateLimits("c");
    expect(rateLimit("c", 1, 1_000, now).ok).toBe(true);
  });
});

describe("clientIp", () => {
  it("uses the first x-forwarded-for hop", () => {
    const req = new Request("http://x", {
      headers: { "x-forwarded-for": "10.0.0.1, 1.2.3.4" },
    });
    expect(clientIp(req)).toBe("10.0.0.1");
  });

  it("prefers cf-connecting-ip over the other headers", () => {
    const req = new Request("http://x", {
      headers: {
        "cf-connecting-ip": "203.0.113.7",
        "x-forwarded-for": "10.0.0.1, 203.0.113.7",
        "x-real-ip": "9.9.9.9",
      },
    });
    expect(clientIp(req)).toBe("203.0.113.7");
  });

  it("keeps one key when the caller rotates x-forwarded-for behind Cloudflare", () => {
    const keys = ["1.1.1.1", "2.2.2.2"].map((spoofed) =>
      clientIp(
        new Request("http://x", {
          headers: {
            "cf-connecting-ip": "203.0.113.7",
            "x-forwarded-for": `${spoofed}, 203.0.113.7`,
          },
        }),
      ),
    );
    expect(keys).toEqual(["203.0.113.7", "203.0.113.7"]);
  });

  it("trims cf-connecting-ip and ignores it when blank", () => {
    const padded = new Request("http://x", {
      headers: { "cf-connecting-ip": "  203.0.113.7  " },
    });
    expect(clientIp(padded)).toBe("203.0.113.7");

    const blank = new Request("http://x", {
      headers: { "cf-connecting-ip": "   ", "x-forwarded-for": "10.0.0.1" },
    });
    expect(clientIp(blank)).toBe("10.0.0.1");
  });

  it("falls back to x-real-ip then local", () => {
    expect(clientIp(new Request("http://x", { headers: { "x-real-ip": "9.9.9.9" } }))).toBe(
      "9.9.9.9",
    );
    expect(clientIp(new Request("http://x"))).toBe("local");
  });
});

describe("tooManyRequests", () => {
  it("returns 429 with a Retry-After header in whole seconds", () => {
    const res = tooManyRequests(1_500);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("2");
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("never returns a Retry-After below 1 second", () => {
    expect(tooManyRequests(1).headers.get("retry-after")).toBe("1");
  });
});

describe("AUTH_RATE_LIMITS", () => {
  it("keeps the documented policy shape", () => {
    expect(AUTH_RATE_LIMITS.signup.limit).toBe(5);
    expect(AUTH_RATE_LIMITS.login.limit).toBe(10);
    expect(AUTH_RATE_LIMITS.passwordChange.limit).toBe(10);
    expect(AUTH_RATE_LIMITS.login.windowMs).toBe(15 * 60 * 1000);
    // Issue #197: verify = attempt cap over the code TTL, resend = 1 mail /
    // 60s cooldown (defaults sourced from lib/verification.ts).
    expect(AUTH_RATE_LIMITS.verify.limit).toBe(5);
    expect(AUTH_RATE_LIMITS.verify.windowMs).toBe(15 * 60 * 1000);
    expect(AUTH_RATE_LIMITS.resend.limit).toBe(1);
    expect(AUTH_RATE_LIMITS.resend.windowMs).toBe(60 * 1000);
  });
});

/**
 * The limits are read at module load, so the override is exercised through a
 * fresh import with a stubbed environment. The point of the second case is that
 * a bad value must NOT widen the policy: a typo has to keep the default, never
 * disable the protection.
 */
describe("AUTH_RATE_LIMITS env overrides (e2e)", () => {
  async function limitsWith(env: Record<string, string>) {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    vi.resetModules();
    return (await import("./rateLimit")).AUTH_RATE_LIMITS;
  }

  it("applies a positive integer override and leaves the other limits alone", async () => {
    const limits = await limitsWith({ AUTH_RATE_LIMIT_SIGNUP: "42" });
    expect(limits.signup.limit).toBe(42);
    expect(limits.login.limit).toBe(10);
    expect(limits.passwordChange.limit).toBe(10);
    // Windows are not overridable: only the count is a test concern.
    expect(limits.signup.windowMs).toBe(60 * 60 * 1000);
  });

  it("keeps the default for a malformed or non-positive override", async () => {
    for (const bad of ["", "abc", "0", "-5", "3.7"]) {
      const limits = await limitsWith({ AUTH_RATE_LIMIT_SIGNUP: bad });
      expect(limits.signup.limit).toBe(5);
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
