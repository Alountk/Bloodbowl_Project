import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const permissionMock = vi.hoisted(() => vi.fn());
const prismaMock = vi.hoisted(() => ({ league: { findFirst: vi.fn(), update: vi.fn() } }));
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/devGuard", () => ({ requirePermission: permissionMock, getDbRole: vi.fn() }));

import { PATCH } from "./route";

const patch = (body: unknown) =>
  PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: "l1" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  authMock.mockResolvedValue({ user: { id: "owner" } });
  permissionMock.mockResolvedValue({ ok: false });
  prismaMock.league.findFirst.mockResolvedValue({ id: "l1", ownerId: "owner" });
});

describe("PATCH /api/leagues/[id] publicMatches", () => {
  it("lets the owner turn public matches on", async () => {
    const response = await patch({ publicMatches: true, name: "ignored" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ publicMatches: true });
    expect(prismaMock.league.update).toHaveBeenCalledWith({ where: { id: "l1" }, data: { publicMatches: true } });
  });

  it("lets a leagues.manage holder change another user's league", async () => {
    authMock.mockResolvedValue({ user: { id: "admin" } });
    permissionMock.mockResolvedValue({ ok: true });
    expect((await patch({ publicMatches: false })).status).toBe(200);
    expect(prismaMock.league.update).toHaveBeenCalledWith({ where: { id: "l1" }, data: { publicMatches: false } });
  });

  it.each([
    ["no session", 401, () => authMock.mockResolvedValue(null)],
    ["another user", 404, () => authMock.mockResolvedValue({ user: { id: "other" } })],
    ["a missing league", 404, () => prismaMock.league.findFirst.mockResolvedValue(null)],
  ])("refuses %s with %i", async (_name, status, arrange) => {
    arrange();
    expect((await patch({ publicMatches: true })).status).toBe(status);
    expect(prismaMock.league.update).not.toHaveBeenCalled();
  });

  it("refuses a non-boolean value", async () => {
    expect((await patch({ publicMatches: "yes" })).status).toBe(400);
    expect(prismaMock.league.update).not.toHaveBeenCalled();
  });
});
