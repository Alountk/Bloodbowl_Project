import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const requirePermissionMock = vi.hoisted(() => vi.fn());
const prismaMock = vi.hoisted(() => ({
  fixture: { findFirst: vi.fn() },
  liveMatch: { updateMany: vi.fn() },
}));

vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("@/lib/devGuard", () => ({ requirePermission: requirePermissionMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { POST } from "./route";

const fixture = {
  id: "f1",
  league: { ownerId: "owner", teams: [{ userId: "owner" }, { userId: "coach" }] },
  liveMatch: { id: "lm1" },
};

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/leagues/l1/fixtures/f1/flow", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "l1", fixtureId: "f1" }) },
  );
}

describe("POST /api/leagues/[id]/fixtures/[fixtureId]/flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ user: { id: "owner" } });
    requirePermissionMock.mockResolvedValue({ ok: false, status: 403 });
    prismaMock.fixture.findFirst.mockResolvedValue(fixture);
  });

  it("moves a running match back to version 1 for the league owner", async () => {
    const res = await post({ version: 1 });
    expect(res.status).toBe(200);
    expect(prismaMock.liveMatch.updateMany).toHaveBeenCalledWith({
      where: { fixtureId: "f1" },
      data: { flowVersion: 1 },
    });
  });

  it("also allows a live.manage holder", async () => {
    authMock.mockResolvedValue({ user: { id: "dev" } });
    requirePermissionMock.mockResolvedValue({ ok: true });
    expect((await post({ version: 1 })).status).toBe(200);
    expect(requirePermissionMock).toHaveBeenCalledWith("live.manage");
  });

  it.each([
    ["coach", 403],
    ["stranger", 404],
  ])("refuses %s with %i and writes nothing", async (id, status) => {
    authMock.mockResolvedValue({ user: { id } });
    expect((await post({ version: 1 })).status).toBe(status);
    expect(prismaMock.liveMatch.updateMany).not.toHaveBeenCalled();
  });

  it("returns 401 when the session has no user any more, like reset", async () => {
    authMock.mockResolvedValue({ user: { id: "coach" } });
    requirePermissionMock.mockResolvedValue({ ok: false, status: 401 });
    expect((await post({ version: 1 })).status).toBe(401);
    expect(prismaMock.liveMatch.updateMany).not.toHaveBeenCalled();
  });

  it("returns 401 without a session", async () => {
    authMock.mockResolvedValue(null);
    expect((await post({ version: 1 })).status).toBe(401);
    expect(prismaMock.liveMatch.updateMany).not.toHaveBeenCalled();
  });

  it.each([{ version: 2 }, {}, "not json"])("returns 400 for %j", async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(prismaMock.liveMatch.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    [null, 404],
    [{ ...fixture, liveMatch: null }, 409],
  ])("fails without a match to move", async (found, status) => {
    prismaMock.fixture.findFirst.mockResolvedValue(found);
    expect((await post({ version: 1 })).status).toBe(status);
    expect(prismaMock.liveMatch.updateMany).not.toHaveBeenCalled();
  });
});
