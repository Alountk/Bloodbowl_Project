import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const prismaMock = vi.hoisted(() => ({
  league: { findMany: vi.fn() },
  team: { findMany: vi.fn() },
}));
vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { GET, type HomePayload } from "./route";

const team = (id: string, userId: string, coach: string | null) => ({
  id,
  name: `Team ${id}`,
  userId,
  user: { name: coach },
});

const LEAGUE = {
  id: "l1",
  name: "Harbour",
  teams: [team("t1", "me", "vex"), team("t2", "rival", null)],
  fixtures: [
    {
      id: "f1",
      round: 1,
      scheduledAt: null,
      homeTeamId: "t1",
      awayTeamId: "t2",
      winnerId: "t1",
      homeScore: 2,
      awayScore: 1,
      result: null,
      liveMatch: null,
      proposals: [],
    },
    {
      id: "f2",
      round: 2,
      scheduledAt: null,
      homeTeamId: "t2",
      awayTeamId: "t1",
      winnerId: null,
      homeScore: null,
      awayScore: null,
      result: null,
      liveMatch: null,
      proposals: [{ id: "p1", date: new Date("2027-01-10T18:00:00Z"), userId: "rival" }],
    },
  ],
};

const get = async () => (await (await GET()).json()) as HomePayload;

beforeEach(() => {
  authMock.mockResolvedValue({ user: { id: "me" } });
  prismaMock.league.findMany.mockResolvedValue([LEAGUE]);
  prismaMock.team.findMany.mockResolvedValue([
    {
      id: "t1",
      name: "Team t1",
      leagueId: "l1",
      raceId: "unknown-race",
      roster: [],
      coaching: {},
      treasury: 0,
      startingTreasury: 1_000_000,
      players: [
        { id: "a", name: "Ready", pe: 99, alive: true, missNextMatch: false, improvements: [] },
        { id: "b", name: "Hurt", pe: 0, alive: true, missNextMatch: true, improvements: [] },
        { id: "c", name: "Gone", pe: 0, alive: false, missNextMatch: true, improvements: [] },
      ],
    },
  ]);
});

describe("GET /api/me/home", () => {
  it("answers 401 without a session", async () => {
    authMock.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect(prismaMock.league.findMany).not.toHaveBeenCalled();
  });

  it("reads only the started leagues the viewer plays in and never an email", async () => {
    await get();
    const leagueQuery = prismaMock.league.findMany.mock.calls.at(-1)![0];
    expect(leagueQuery.where).toEqual({ status: "started", teams: { some: { userId: "me" } } });
    expect(JSON.stringify(leagueQuery)).not.toContain("email");
    expect(prismaMock.team.findMany.mock.calls.at(-1)![0].where).toEqual({
      userId: "me",
      leagueId: { in: ["l1"] },
    });
  });

  it("lists the viewer's matches with their state and coach names", async () => {
    const { matches } = await get();
    expect(matches.map((m) => [m.fixtureId, m.state])).toEqual([
      ["f2", "confirm"],
      ["f1", "report"],
    ]);
    expect(matches[0]).toMatchObject({
      leagueName: "Harbour",
      date: "2027-01-10T18:00:00.000Z",
      proposalId: "p1",
      home: { team: "Team t2", coach: null },
      away: { team: "Team t1", coach: "vex" },
    });
  });

  it("summarises the viewer's team and the standings of the league", async () => {
    const [league] = (await get()).leagues;
    expect(league.standings.map((row) => [row.name, row.points])).toEqual([
      ["Team t1", 3],
      ["Team t2", 0],
    ]);
    expect(league.team).toMatchObject({ id: "t1", casualties: 1 });
    expect(league.team!.ready).toEqual([{ id: "a", name: "Ready", pe: 99 }]);
  });

  it("computes team value and spendable treasury from the roster and staff", async () => {
    prismaMock.team.findMany.mockResolvedValue([
      {
        id: "t1",
        name: "Team t1",
        leagueId: "l1",
        raceId: "human",
        roster: [{ id: "a", name: "One", positionalKey: "lineman" }],
        coaching: { rerolls: 0, dedicatedFans: 1, assistantCoaches: 1, cheerleaders: 0, apothecary: false },
        treasury: 20_000,
        startingTreasury: 1_000_000,
        players: [],
      },
    ]);
    const [league] = (await get()).leagues;
    expect(league.team).toMatchObject({ value: 60_000, treasury: 960_000 });
  });
});
