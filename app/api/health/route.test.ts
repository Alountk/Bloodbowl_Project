import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

describe("GET /api/health", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reports the build stamped into the image", async () => {
    vi.stubEnv("APP_VERSION", "2026.12.24-7");
    vi.stubEnv("APP_SHA", "0123456789abcdef");

    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "ok",
      version: "2026.12.24-7",
      sha: "0123456789abcdef",
    });
  });

  it("falls back to the local build names when nothing was stamped", async () => {
    vi.stubEnv("APP_VERSION", "");
    vi.stubEnv("APP_SHA", "");

    expect(await (await GET()).json()).toEqual({ status: "ok", version: "dev", sha: "local" });
  });

  it("forbids caching, so a proxy cannot report a previous build", async () => {
    expect((await GET()).headers.get("Cache-Control")).toBe("no-store");
  });
});
