import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({ $queryRaw: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { GET } from "./route";

describe("GET /api/health/ready", () => {
  beforeEach(() => vi.clearAllMocks());

  it("answers 200 when the database answers, without caching", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ "?column?": 1 }]);

    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("answers 503 without leaking the database error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    prismaMock.$queryRaw.mockRejectedValue(
      new Error("password authentication failed for bloodbowl"),
    );

    const res = await GET();

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "unavailable" });
  });
});
