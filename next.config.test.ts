// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

/** The config reads the environment at import time, so each case reloads it. */
async function load(env: Record<string, string>) {
  vi.resetModules();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  const { default: config } = await import("./next.config");
  const [rule] = await config.headers!();
  const headers = Object.fromEntries(rule.headers.map((h) => [h.key, h.value]));
  const csp = headers["Content-Security-Policy"];
  const scriptSrc = csp?.split("; ").find((d) => d.startsWith("script-src "));
  return { config, rule, headers, scriptSrc };
}

afterEach(() => vi.unstubAllEnvs());

describe("security headers", () => {
  it("does not allow eval in production scripts", async () => {
    const { scriptSrc } = await load({ NODE_ENV: "production" });
    expect(scriptSrc).toBe("script-src 'self' 'unsafe-inline'");
  });

  it("keeps eval in development, which next dev needs", async () => {
    const { scriptSrc } = await load({ NODE_ENV: "development" });
    expect(scriptSrc).toBe("script-src 'self' 'unsafe-inline' 'unsafe-eval'");
  });

  it("does not advertise the framework", async () => {
    const { config } = await load({ NODE_ENV: "production" });
    expect(config.poweredByHeader).toBe(false);
  });

  it("keeps the other protections on every route", async () => {
    const { rule, headers } = await load({ NODE_ENV: "production" });
    expect(rule.source).toBe("/:path*");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
  });

  it("still honours CSP=off", async () => {
    const { headers } = await load({ NODE_ENV: "production", CSP: "off" });
    expect(headers["Content-Security-Policy"]).toBeUndefined();
    expect(headers["X-Frame-Options"]).toBe("DENY");
  });
});
