import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const prismaMock = vi.hoisted(() => ({
  fixture: { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { GET } from "./route";

const NOW = new Date("2027-01-02T20:00:00Z");
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  round: 1,
  scheduledAt: new Date("2027-01-02T21:00:00Z"),
  shareToken: `token-${id}`,
  league: { name: "Harbour" },
  homeTeam: { name: "Reavers" },
  awayTeam: { name: "Fangs" },
  liveMatch: null,
  ...over,
});

const get = (from?: string) =>
  GET(new Request(`http://x/api/watch/today${from ? `?from=${encodeURIComponent(from)}` : ""}`));
const where = () => prismaMock.fixture.findMany.mock.calls.at(-1)![0].where;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.clearAllMocks();
  authMock.mockResolvedValue(null);
  prismaMock.fixture.findMany.mockResolvedValue([row("f1")]);
});

describe("GET /api/watch/today", () => {
  it("answers a visitor with team names only", async () => {
    const response = await get("2027-01-01T23:00:00.000Z");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      matches: [
        {
          fixtureId: "f1",
          leagueName: "Harbour",
          round: 1,
          home: "Reavers",
          away: "Fangs",
          scheduledAt: "2027-01-02T21:00:00.000Z",
          live: null,
          watchToken: "token-f1",
        },
      ],
    });
    const query = JSON.stringify(prismaMock.fixture.findMany.mock.calls.at(-1)![0].select);
    expect(query).not.toMatch(/user|email|owner/i);
  });

  it("reads only unplayed matches of started leagues that opted in", async () => {
    await get("2027-01-01T23:00:00.000Z");
    expect(where()).toMatchObject({
      league: { status: "started", publicMatches: true },
      homeScore: null,
      awayScore: null,
      winnerId: null,
    });
    expect(where().OR).toEqual([
      { liveMatch: { is: { status: "live", startedAt: { gte: new Date("2027-01-02T12:00:00Z") } } } },
      {
        scheduledAt: { gte: new Date("2027-01-01T23:00:00.000Z"), lt: new Date("2027-01-02T23:00:00.000Z") },
        NOT: { liveMatch: { is: { status: "finished" } } },
      },
    ]);
  });

  it.each(["2020-01-01T00:00:00.000Z", "2027-01-04T08:00:00.000Z", "2027-01-01T08:00:00.000Z", "nonsense", undefined])(
    "falls back to the current UTC day for from=%s",
    async (from) => {
      await get(from);
      expect(where().OR[1].scheduledAt.gte).toEqual(new Date("2027-01-02T00:00:00Z"));
    },
  );

  it("leaves out the signed-in viewer's own matches", async () => {
    authMock.mockResolvedValue({ user: { id: "me" } });
    await get();
    expect(where().AND).toEqual([{ homeTeam: { userId: { not: "me" } } }, { awayTeam: { userId: { not: "me" } } }]);
  });

  it("leaves out a match abandoned while live", async () => {
    prismaMock.fixture.findMany.mockResolvedValue([
      row("stale", {
        liveMatch: { status: "live", startedAt: new Date("2027-01-02T09:00:00Z"), homeScore: 0, awayScore: 0, half: 1, turnNumber: 1 },
      }),
      row("f1"),
    ]);
    const { matches } = await (await get()).json();
    expect(matches.map((m: { fixtureId: string }) => m.fixtureId)).toEqual(["f1"]);
  });

  it("does not let the cap drop a live match with a late date", async () => {
    await get();
    expect(prismaMock.fixture.findMany.mock.calls.at(-1)![0].take).toBe(200);
  });

  it("puts live matches first and mints a missing watch token", async () => {
    prismaMock.fixture.findMany.mockResolvedValue([
      row("later"),
      row("live", {
        shareToken: null,
        scheduledAt: null,
        liveMatch: { status: "live", startedAt: new Date("2027-01-02T19:00:00Z"), homeScore: 1, awayScore: 0, half: 2, turnNumber: 3 },
      }),
    ]);
    prismaMock.fixture.findUnique.mockResolvedValue({ shareToken: null });
    prismaMock.fixture.updateMany.mockResolvedValue({ count: 1 });
    const { matches } = await (await get()).json();
    expect(matches.map((m: { fixtureId: string }) => m.fixtureId)).toEqual(["live", "later"]);
    expect(matches[0].live).toEqual({ homeScore: 1, awayScore: 0, half: 2, turnNumber: 3 });
    expect(matches[0].watchToken).toEqual(expect.any(String));
    expect(prismaMock.fixture.updateMany).toHaveBeenCalledTimes(1);
  });
});
