import { describe, expect, it, vi, beforeEach } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const prismaMock = vi.hoisted(() => ({
  league: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    delete: vi.fn(),
  },
  fixture: {
    findMany: vi.fn(),
  },
  team: {
    updateMany: vi.fn(),
  },
  player: {
    findMany: vi.fn(),
  },
}));
// LAC-1/LAC-3: mock the DB role read only; keep the pure `resolveLeagueAccess`
// real so the guard decision itself stays under test.
const getDbRoleMock = vi.hoisted(() => vi.fn());
// LAC-3: the privileged branch authorizes via `requirePermission("leagues.manage")`.
const requirePermissionMock = vi.hoisted(() => vi.fn());

vi.mock("@/auth", () => ({
  auth: authMock,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: prismaMock,
}));

vi.mock("@/lib/leagueAccess", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/leagueAccess")>();
  return { ...actual, getDbRole: getDbRoleMock };
});

vi.mock("@/lib/devGuard", () => ({
  requirePermission: requirePermissionMock,
}));

const liveStoreMock = vi.hoisted(() => ({
  expireStaleLiveMatches: vi.fn().mockResolvedValue(0),
}));

vi.mock("@/lib/liveStore", () => liveStoreMock);

import { GET, DELETE, deriveFixtureStatus, enrichFixture, buildRoundsWithCompletion } from "./route";

describe("GET /api/leagues/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.player.findMany.mockResolvedValue([]);
    // Default to a plain user; privileged tests override explicitly.
    getDbRoleMock.mockResolvedValue("user");
  });

  it("returns 401 when there is no session", async () => {
    authMock.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost:3000/api/leagues/l1"), {
      params: Promise.resolve({ id: "l1" }),
    } as never);
    expect(res.status).toBe(401);
    expect(prismaMock.league.findFirst).not.toHaveBeenCalled();
    // The lazy sweep runs only for an authenticated reader.
    expect(liveStoreMock.expireStaleLiveMatches).not.toHaveBeenCalled();
  });

  it("runs the lazy stale sweep scoped to the league before serving (LMR-3)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-2" } });
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Public League",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: "Owner Coach" },
      status: "open",
      seasonLength: null,
      startedAt: null,
      createdAt: new Date().toISOString(),
      teams: [],
    });

    const res = await GET(new Request("http://localhost:3000/api/leagues/l1"), {
      params: Promise.resolve({ id: "l1" }),
    } as never);

    expect(res.status).toBe(200);
    expect(liveStoreMock.expireStaleLiveMatches).toHaveBeenCalledWith(
      { prisma: prismaMock, hub: expect.anything() },
      { leagueId: "l1" },
    );
  });

  it("returns an OPEN league to any authenticated user, with teams, ownerName and empty fixtures", async () => {
    authMock.mockResolvedValue({ user: { id: "user-2" } });
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Public League",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: "Owner Coach" },
      status: "open",
      seasonLength: null,
      startedAt: null,
      createdAt: new Date().toISOString(),
      teams: [
        {
          id: "t1",
          name: "Reavers",
          raceId: "human",
          userId: "user-1",
          leagueId: "l1",
          archivedAt: null,
          roster: [{ id: "p1", name: "Player 1", positionalKey: "lineman" }],
        },
        { id: "t2", name: "Dwarves", raceId: "dwarf", userId: "user-3", leagueId: "l1", archivedAt: null },
      ],
    });
    prismaMock.player.findMany.mockResolvedValue([
      { teamId: "t1", rosterPlayerId: "p1", pe: 8 },
    ]);

    const res = await GET(new Request("http://localhost:3000/api/leagues/l1"), {
      params: Promise.resolve({ id: "l1" }),
    } as never);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe("l1");
    expect(body.ownerName).toBe("Owner Coach");
    expect(body.status).toBe("open");
    expect(body.teams).toHaveLength(2);
    // RAU-14: member rosters carry the player experience.
    expect(body.teams[0].roster).toEqual([
      expect.objectContaining({ id: "p1", pe: 8 }),
    ]);
    expect(body.fixtures).toEqual([]);
    // Open league visible regardless of owner → query is scoped by id only.
    expect(prismaMock.league.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "l1" } }),
    );
  });

  it("returns a STARTED league with fixtures to its owner", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Started League",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: null },
      status: "started",
      seasonLength: 2,
      startedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      teams: [{ id: "t1", name: "Reavers", raceId: "human", userId: "user-2", leagueId: "l1", archivedAt: null }],
    });
    prismaMock.fixture.findMany.mockResolvedValue([
      { id: "f1", round: 1, homeTeamId: "t1", awayTeamId: "t2", leagueId: "l1" },
      { id: "f2", round: 2, homeTeamId: "t2", awayTeamId: "t1", leagueId: "l1" },
    ]);

    const res = await GET(new Request("http://localhost:3000/api/leagues/l1"), {
      params: Promise.resolve({ id: "l1" }),
    } as never);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("started");
    expect(body.ownerName).toBeNull(); // never falls back to the email
    expect(JSON.stringify(body)).not.toContain("owner@test.local");
    expect(body.teams).toHaveLength(1);
    expect(body.fixtures).toHaveLength(2);
    expect(body.fixtures[0].round).toBe(1);
    expect(prismaMock.fixture.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { leagueId: "l1" } }),
    );
  });

  it("returns a STARTED league with fixtures to a current member (not owner)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-2" } }); // member
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Started League",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: null },
      status: "started",
      seasonLength: 2,
      startedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      teams: [{ id: "t1", name: "Reavers", raceId: "human", userId: "user-2", leagueId: "l1", archivedAt: null }],
    });
    prismaMock.fixture.findMany.mockResolvedValue([]);

    const res = await GET(new Request("http://localhost:3000/api/leagues/l1"), {
      params: Promise.resolve({ id: "l1" }),
    } as never);
    expect(res.status).toBe(200);
    expect((await res.json()).teams).toHaveLength(1);
  });

  it("returns a FINISHED league with fixtures and the champion to its owner (RAU-40)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Finished Cup",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: null },
      status: "finished",
      championTeamId: "t1",
      seasonLength: 1,
      startedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      teams: [{ id: "t1", name: "Reavers", raceId: "human", userId: "user-2", leagueId: "l1", archivedAt: null }],
    });
    prismaMock.fixture.findMany.mockResolvedValue([
      { id: "f1", round: 1, homeTeamId: "t1", awayTeamId: "t2", leagueId: "l1", homeScore: 2, awayScore: 1, winnerId: "t1" },
    ]);

    const res = await GET(new Request("http://localhost:3000/api/leagues/l1"), {
      params: Promise.resolve({ id: "l1" }),
    } as never);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("finished");
    expect(body.championTeamId).toBe("t1");
    // Fixtures remain visible on a finished league (standings/jornadas stay up).
    expect(body.fixtures).toHaveLength(1);
    expect(prismaMock.fixture.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { leagueId: "l1" } }),
    );
  });

  it("returns 404 for a FINISHED league to a foreign non-member (RAU-40 shield)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-9" } }); // not owner, not member
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Finished Cup",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: null },
      status: "finished",
      championTeamId: "t1",
      seasonLength: 1,
      startedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      teams: [{ id: "t1", name: "Reavers", raceId: "human", userId: "user-2", leagueId: "l1", archivedAt: null }],
    });

    const res = await GET(new Request("http://localhost:3000/api/leagues/foreign-finished"), {
      params: Promise.resolve({ id: "foreign-finished" }),
    } as never);
    expect(res.status).toBe(404);
    expect(prismaMock.fixture.findMany).not.toHaveBeenCalled();
  });

  it("returns 404 for a STARTED league to a foreign non-member (no leak, no fixtures)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-9" } }); // not owner, not member
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Started League",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: null },
      status: "started",
      seasonLength: 2,
      startedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      teams: [{ id: "t1", name: "Reavers", raceId: "human", userId: "user-2", leagueId: "l1", archivedAt: null }],
    });

    const res = await GET(new Request("http://localhost:3000/api/leagues/foreign-started"), {
      params: Promise.resolve({ id: "foreign-started" }),
    } as never);
    expect(res.status).toBe(404);
    // No fixture fetch happens for an unauthorized started league.
    expect(prismaMock.fixture.findMany).not.toHaveBeenCalled();
    // The DB role is read (authoritative), and a plain `user` stays foreign.
    expect(getDbRoleMock).toHaveBeenCalledWith("user-9");
  });

  it("returns a foreign STARTED league to a leagues.manage holder with fixtures (LAC-3)", async () => {
    authMock.mockResolvedValue({ user: { id: "dev-1" } });
    getDbRoleMock.mockResolvedValue("developer");
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Foreign Started",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: "Owner" },
      status: "started",
      seasonLength: 2,
      startedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      teams: [{ id: "t1", name: "Reavers", raceId: "human", userId: "user-2", leagueId: "l1", archivedAt: null }],
    });
    prismaMock.fixture.findMany.mockResolvedValue([
      { id: "f1", round: 1, homeTeamId: "t1", awayTeamId: "t2", leagueId: "l1" },
    ]);

    const res = await GET(new Request("http://localhost:3000/api/leagues/foreign-started"), {
      params: Promise.resolve({ id: "foreign-started" }),
    } as never);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("started");
    expect(body.fixtures).toHaveLength(1);
    expect(body.canManage).toBe(true);
    expect(getDbRoleMock).toHaveBeenCalledWith("dev-1");
  });

  it("returns a foreign FINISHED league with fixtures and the champion to a leagues.manage holder (LAC-3)", async () => {
    authMock.mockResolvedValue({ user: { id: "adm-1" } });
    getDbRoleMock.mockResolvedValue("admin");
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Foreign Finished",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: "Owner" },
      status: "finished",
      championTeamId: "t1",
      seasonLength: 1,
      startedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      teams: [{ id: "t1", name: "Reavers", raceId: "human", userId: "user-2", leagueId: "l1", archivedAt: null }],
    });
    prismaMock.fixture.findMany.mockResolvedValue([
      { id: "f1", round: 1, homeTeamId: "t1", awayTeamId: "t2", leagueId: "l1", homeScore: 2, awayScore: 1, winnerId: "t1" },
    ]);

    const res = await GET(new Request("http://localhost:3000/api/leagues/foreign-finished"), {
      params: Promise.resolve({ id: "foreign-finished" }),
    } as never);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("finished");
    expect(body.championTeamId).toBe("t1");
    expect(body.fixtures).toHaveLength(1);
    expect(body.canManage).toBe(true);
  });

  it("flags canManage false for a plain user on a foreign open league and true for the owner (LAC-5)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    getDbRoleMock.mockResolvedValue("user");
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Owner Open",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: "Owner" },
      status: "open",
      seasonLength: null,
      startedAt: null,
      createdAt: new Date().toISOString(),
      teams: [],
    });

    const ownerRes = await GET(new Request("http://localhost:3000/api/leagues/l1"), {
      params: Promise.resolve({ id: "l1" }),
    } as never);
    expect((await ownerRes.json()).canManage).toBe(true);

    // A plain user reading a foreign open league is not a manager.
    authMock.mockResolvedValue({ user: { id: "user-9" } });
    const foreignRes = await GET(new Request("http://localhost:3000/api/leagues/l1"), {
      params: Promise.resolve({ id: "l1" }),
    } as never);
    expect(foreignRes.status).toBe(200);
    expect((await foreignRes.json()).canManage).toBe(false);
  });

  it("returns 404 for a league that does not exist (no role read, no leak)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.league.findFirst.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost:3000/api/leagues/nope"), {
      params: Promise.resolve({ id: "nope" }),
    } as never);
    expect(res.status).toBe(404);
    // A missing league short-circuits before the DB role read.
    expect(getDbRoleMock).not.toHaveBeenCalled();
  });
});

describe("matchday fixture enrichment (pure functions)", () => {
  it("derives pending/scheduled/played status from scores (league-season delta)", () => {
    // No scores, no schedule → pending.
    expect(deriveFixtureStatus({ scheduledAt: null, winnerId: null, homeScore: null, awayScore: null })).toBe("pending");
    // Scheduled (date agreed) but no result recorded yet → scheduled.
    expect(deriveFixtureStatus({ scheduledAt: new Date(), winnerId: null, homeScore: null, awayScore: null })).toBe("scheduled");
    // winnerId alone no longer derives played (winnerId is display-only).
    expect(deriveFixtureStatus({ scheduledAt: null, winnerId: "t1", homeScore: null, awayScore: null })).toBe("pending");
    expect(deriveFixtureStatus({ scheduledAt: new Date(), winnerId: "t1", homeScore: null, awayScore: null })).toBe("scheduled");
    // A recorded result (scores present) derives played, overriding schedule.
    expect(deriveFixtureStatus({ scheduledAt: null, winnerId: null, homeScore: 2, awayScore: 1 })).toBe("played");
    expect(deriveFixtureStatus({ scheduledAt: new Date(), winnerId: "t1", homeScore: 1, awayScore: 1 })).toBe("played");
  });

  it("treats a score of 0 or a lone away score as a recorded result (not a falsy miss)", () => {
    // 0-0 is a scoreline, not an absent result.
    expect(deriveFixtureStatus({ scheduledAt: null, winnerId: null, homeScore: 0, awayScore: 0 })).toBe("played");
    // A lone away score (asymmetric/unusual) still records a result.
    expect(deriveFixtureStatus({ scheduledAt: null, winnerId: null, homeScore: null, awayScore: 0 })).toBe("played");
    expect(deriveFixtureStatus({ scheduledAt: null, winnerId: null, homeScore: 0, awayScore: null })).toBe("played");
  });

  it("derives played from a persisted result record even absent raw scores (forward-compat)", () => {
    expect(deriveFixtureStatus({ scheduledAt: null, winnerId: "t1", result: { id: "mr1" } })).toBe("played");
  });

  it("enriches a fixture with status, owners and proposals", () => {
    const fixture = {
      id: "f1",
      leagueId: "l1",
      round: 1,
      homeTeamId: "t1",
      awayTeamId: "t2",
      createdAt: new Date("2026-02-01"),
      scheduledAt: new Date("2026-03-01"),
      winnerId: null,
      homeTeam: { user: { id: "user-1", name: "Coach A", email: "a@x" } },
      awayTeam: { user: { id: "user-2", name: null, email: "b@x" } },
      proposals: [{ id: "p1" }],
    };
    const enriched = enrichFixture(fixture);
    expect(enriched.status).toBe("scheduled");
    expect(enriched.scheduledAt).toEqual(new Date("2026-03-01"));
    // Design-note intentional change: the owner ref now carries the optional
    // `avatar` (adapter-issued value, null when absent so MatchCard shows
    // nothing beside the name fallback).
    expect(enriched.homeOwner).toEqual({ id: "user-1", name: "Coach A", avatar: null });
    // No display name stays null: the email is never used as a name.
    expect(enriched.awayOwner).toEqual({ id: "user-2", name: null, avatar: null });
    expect(enriched.proposals).toHaveLength(1);
    expect(enriched.winnerId).toBeNull();
  });

  it("surfaces an owner's avatar value on a fixture where the owner has one", () => {
    const fixture = {
      id: "f1",
      leagueId: "l1",
      round: 1,
      homeTeamId: "t1",
      awayTeamId: "t2",
      createdAt: new Date("2026-02-01"),
      scheduledAt: null,
      winnerId: null,
      homeTeam: { user: { id: "user-1", name: "Coach A", email: "a@x", avatar: "/uploads/avatars/u-1.webp" } },
      awayTeam: { user: { id: "user-2", name: null, email: "b@x" } },
      proposals: [],
    };
    const enriched = enrichFixture(fixture);
    expect(enriched.homeOwner).toEqual({
      id: "user-1",
      name: "Coach A",
      avatar: "/uploads/avatars/u-1.webp",
    });
    expect(enriched.awayOwner).toEqual({ id: "user-2", name: null, avatar: null });
  });

  it("maps a nested liveMatch row to the card-lite `live` snapshot, null when absent", () => {
    const liveFixture = {
      id: "f1",
      leagueId: "l1",
      round: 1,
      homeTeamId: "t1",
      awayTeamId: "t2",
      createdAt: new Date("2026-02-01"),
      scheduledAt: new Date("2026-03-01"),
      winnerId: null,
      homeTeam: { user: null },
      awayTeam: { user: null },
      proposals: [],
      liveMatch: { status: "live" as const, homeScore: 2, awayScore: 1, half: 2, turnNumber: 5 },
    };
    const plainFixture = { ...liveFixture, liveMatch: undefined };
    expect(enrichFixture(liveFixture).live).toEqual({
      status: "live",
      homeScore: 2,
      awayScore: 1,
      half: 2,
      turnNumber: 5,
    });
    expect(enrichFixture(plainFixture).live).toBeNull();
  });

  it("builds per-round complete flags: complete only when every fixture in the round has scores", () => {
    const rounds = buildRoundsWithCompletion([
      { id: "f1", round: 1, homeScore: 2, awayScore: 1 },
      { id: "f2", round: 1, homeScore: 0, awayScore: 0 },
      { id: "f3", round: 2, homeScore: null, awayScore: null },
      // winnerId alone is NOT a recorded result → not complete.
      { id: "f4", round: 2, winnerId: "t1", homeScore: null, awayScore: null },
    ]);
    expect(rounds).toEqual([
      { round: 1, fixtures: ["f1", "f2"], complete: true },
      { round: 2, fixtures: ["f3", "f4"], complete: false },
    ]);
  });
});

describe("GET /api/leagues/[id] matchday enrichment", () => {
  beforeEach(() => vi.clearAllMocks());

  it("exposes status/scheduledAt/winnerId/owners/proposals per fixture and round completion", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } }); // league owner
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Started League",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: null },
      status: "started",
      seasonLength: 2,
      startedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      teams: [],
    });
    const playedFixture = {
      id: "f1",
      leagueId: "l1",
      round: 1,
      homeTeamId: "t1",
      awayTeamId: "t2",
      createdAt: new Date("2026-02-01"),
      scheduledAt: new Date("2026-03-01"),
      winnerId: "t1",
      // Final score recorded → derives `played` (overrides the schedule).
      homeScore: 2,
      awayScore: 1,
      homeTeam: { user: { id: "user-1", name: "Coach A", email: "a@x", avatar: "/uploads/avatars/u-1.webp" } },
      awayTeam: { user: { id: "user-2", name: "Coach B", email: "b@x" } },
      proposals: [{ id: "p1", acceptedAt: new Date() }],
      // A (finished) LiveMatch row → the card-lite snapshot rides the DTO.
      liveMatch: { status: "finished", homeScore: 2, awayScore: 1, half: 2, turnNumber: 8 },
    };
    const forfeitedFixture = {
      id: "f3",
      leagueId: "l1",
      round: 1,
      homeTeamId: "t1",
      awayTeamId: "t2",
      createdAt: new Date("2026-02-01"),
      scheduledAt: null,
      // winnerId alone is NOT a recorded result → does NOT derive played.
      winnerId: "t1",
      homeScore: null,
      awayScore: null,
      homeTeam: { user: { id: "user-1", name: "Coach A", email: "a@x", avatar: "/uploads/avatars/u-1.webp" } },
      awayTeam: { user: { id: "user-2", name: "Coach B", email: "b@x" } },
      proposals: [],
    };
    const pendingFixture = {
      id: "f2",
      leagueId: "l1",
      round: 1,
      homeTeamId: "t2",
      awayTeamId: "t1",
      createdAt: new Date("2026-02-01"),
      scheduledAt: null,
      winnerId: null,
      homeScore: null,
      awayScore: null,
      homeTeam: { user: { id: "user-2", name: "Coach B", email: "b@x" } },
      awayTeam: { user: { id: "user-1", name: "Coach A", email: "a@x" } },
      proposals: [],
    };
    prismaMock.fixture.findMany.mockResolvedValue([playedFixture, forfeitedFixture, pendingFixture]);

    const res = await GET(new Request("http://localhost:3000/api/leagues/l1"), {
      params: Promise.resolve({ id: "l1" }),
    } as never);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.fixtures).toHaveLength(3);
    expect(body.fixtures[0].status).toBe("played");
    expect(body.fixtures[0].winnerId).toBe("t1");
    // Final scores are exposed on the enriched fixture.
    expect(body.fixtures[0].homeScore).toBe(2);
    expect(body.fixtures[0].awayScore).toBe(1);
    // winnerId alone does NOT derive played.
    expect(body.fixtures[1].status).toBe("pending");
    expect(body.fixtures[1].winnerId).toBe("t1");
    expect(body.fixtures[2].status).toBe("pending");
    expect(body.fixtures[2].scheduledAt).toBeNull();
    expect(body.fixtures[0].homeOwner.name).toBe("Coach A");
    expect(body.fixtures[0].homeOwner.avatar).toBe("/uploads/avatars/u-1.webp");
    expect(body.fixtures[0].proposals).toHaveLength(1);
    // The card-lite live snapshot maps the nested LiveMatch row (fixture 0 has
    // one; the others have none → null).
    expect(body.fixtures[0].live).toEqual({
      status: "finished",
      homeScore: 2,
      awayScore: 1,
      half: 2,
      turnNumber: 8,
    });
    expect(body.fixtures[1].live).toBeNull();
    expect(body.fixtures[2].live).toBeNull();
    // Round with a pending (or winnerId-only) fixture is NOT complete.
    expect(body.rounds).toEqual([
      { round: 1, fixtures: ["f1", "f3", "f2"], complete: false },
    ]);
    // The nested user select now carries `avatar` so MatchCard can render it,
    // and the include carries the card-lite liveMatch select (EN VIVO badge).
    expect(prismaMock.fixture.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          homeTeam: {
            select: {
              id: true,
              user: { select: { id: true, name: true, avatar: true } },
            },
          },
          liveMatch: {
            select: {
              status: true,
              homeScore: true,
              awayScore: true,
              half: true,
              turnNumber: true,
            },
          },
        }),
      }),
    );
  });

  it("marks a round complete when every fixture in it has a recorded result (scores)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Started League",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: null },
      status: "started",
      seasonLength: 2,
      startedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      teams: [],
    });
    prismaMock.fixture.findMany.mockResolvedValue([
      { id: "f1", round: 1, homeTeamId: "t1", awayTeamId: "t2", winnerId: "t1", homeScore: 2, awayScore: 0, scheduledAt: null, createdAt: new Date(), homeTeam: { user: null }, awayTeam: { user: null }, proposals: [] },
      { id: "f2", round: 1, homeTeamId: "t2", awayTeamId: "t1", winnerId: "t2", homeScore: 1, awayScore: 3, scheduledAt: null, createdAt: new Date(), homeTeam: { user: null }, awayTeam: { user: null }, proposals: [] },
    ]);

    const res = await GET(new Request("http://localhost:3000/api/leagues/l1"), {
      params: Promise.resolve({ id: "l1" }),
    } as never);
    const body = await res.json();
    expect(body.rounds[0].complete).toBe(true);
  });

  it("does not mark a round complete when fixtures carry only winnerId (no scores)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      name: "Started League",
      description: null,
      ownerId: "user-1",
      owner: { id: "user-1", email: "owner@test.local", name: null },
      status: "started",
      seasonLength: 2,
      startedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      teams: [],
    });
    prismaMock.fixture.findMany.mockResolvedValue([
      { id: "f1", round: 1, homeTeamId: "t1", awayTeamId: "t2", winnerId: "t1", homeScore: null, awayScore: null, scheduledAt: null, createdAt: new Date(), homeTeam: { user: null }, awayTeam: { user: null }, proposals: [] },
      { id: "f2", round: 1, homeTeamId: "t2", awayTeamId: "t1", winnerId: "t2", homeScore: null, awayScore: null, scheduledAt: null, createdAt: new Date(), homeTeam: { user: null }, awayTeam: { user: null }, proposals: [] },
    ]);

    const res = await GET(new Request("http://localhost:3000/api/leagues/l1"), {
      params: Promise.resolve({ id: "l1" }),
    } as never);
    const body = await res.json();
    expect(body.rounds[0].complete).toBe(false);
    expect(body.fixtures[0].status).toBe("pending");
  });
});

describe("DELETE /api/leagues/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: a plain `user` is not privileged (the privileged tests override).
    requirePermissionMock.mockResolvedValue({ ok: false, status: 403, error: "Forbidden" });
  });

  it("returns 401 when there is no session", async () => {
    authMock.mockResolvedValue(null);
    const res = await DELETE(new Request("http://localhost:3000/api/leagues/l1", { method: "DELETE" }), {
      params: Promise.resolve({ id: "l1" }),
    } as never);
    expect(res.status).toBe(401);
    expect(prismaMock.team.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.league.delete).not.toHaveBeenCalled();
  });

  it("clears member leagueIds (SetNull) and deletes the league for its owner", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.league.findFirst.mockResolvedValue({ id: "l1", ownerId: "user-1" });

    const res = await DELETE(new Request("http://localhost:3000/api/leagues/l1", { method: "DELETE" }), {
      params: Promise.resolve({ id: "l1" }),
    } as never);

    expect(res.status).toBe(204);
    // Member teams have their leagueId set to null before the league row is removed.
    expect(prismaMock.team.updateMany).toHaveBeenCalledWith({
      where: { leagueId: "l1" },
      data: { leagueId: null },
    });
    expect(prismaMock.league.delete).toHaveBeenCalledWith({ where: { id: "l1" } });
  });

  it("returns 404 and performs no mutation for a foreign league", async () => {
    authMock.mockResolvedValue({ user: { id: "user-2" } });
    prismaMock.league.findFirst.mockResolvedValue(null); // league owned by someone else

    const res = await DELETE(new Request("http://localhost:3000/api/leagues/foreign", { method: "DELETE" }), {
      params: Promise.resolve({ id: "foreign" }),
    } as never);
    expect(res.status).toBe(404);
    expect(prismaMock.team.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.league.delete).not.toHaveBeenCalled();
  });

  it("returns 409 and leaves everything intact for a STARTED league", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      ownerId: "user-1",
      status: "started",
      seasonLength: 2,
      startedAt: new Date().toISOString(),
    });

    const res = await DELETE(new Request("http://localhost:3000/api/leagues/l1", { method: "DELETE" }), {
      params: Promise.resolve({ id: "l1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(prismaMock.team.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.league.delete).not.toHaveBeenCalled();
  });

  it("returns 409 and leaves everything intact for a FINISHED league (RAU-40)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      ownerId: "user-1",
      status: "finished",
      championTeamId: "t1",
      seasonLength: 1,
      startedAt: new Date().toISOString(),
    });

    const res = await DELETE(new Request("http://localhost:3000/api/leagues/l1", { method: "DELETE" }), {
      params: Promise.resolve({ id: "l1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(prismaMock.team.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.league.delete).not.toHaveBeenCalled();
  });

  it("lets a leagues.manage holder delete a foreign OPEN league (LAC-3)", async () => {
    authMock.mockResolvedValue({ user: { id: "dev-1" } });
    requirePermissionMock.mockResolvedValue({ ok: true, userId: "dev-1" });
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      ownerId: "user-1", // foreign league
      status: "open",
    });

    const res = await DELETE(new Request("http://localhost:3000/api/leagues/l1", { method: "DELETE" }), {
      params: Promise.resolve({ id: "l1" }),
    } as never);

    expect(res.status).toBe(204);
    // The league is looked up by id (owner scope dropped), then authorized.
    expect(prismaMock.league.findFirst).toHaveBeenCalledWith({ where: { id: "l1" } });
    expect(requirePermissionMock).toHaveBeenCalledWith("leagues.manage");
    expect(prismaMock.team.updateMany).toHaveBeenCalledWith({
      where: { leagueId: "l1" },
      data: { leagueId: null },
    });
    expect(prismaMock.league.delete).toHaveBeenCalledWith({ where: { id: "l1" } });
  });

  it("returns 404 for a plain user on a foreign open league (regression)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-2" } });
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      ownerId: "user-1",
      status: "open",
    });

    const res = await DELETE(new Request("http://localhost:3000/api/leagues/foreign", { method: "DELETE" }), {
      params: Promise.resolve({ id: "foreign" }),
    } as never);
    expect(res.status).toBe(404);
    expect(requirePermissionMock).toHaveBeenCalledWith("leagues.manage");
    expect(prismaMock.team.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.league.delete).not.toHaveBeenCalled();
  });

  it("keeps 404 for a plain user on a foreign STARTED league (no status leak)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-2" } });
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      ownerId: "user-1",
      status: "started",
      seasonLength: 2,
      startedAt: new Date().toISOString(),
    });

    const res = await DELETE(new Request("http://localhost:3000/api/leagues/foreign", { method: "DELETE" }), {
      params: Promise.resolve({ id: "foreign" }),
    } as never);
    expect(res.status).toBe(404);
    expect(prismaMock.team.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.league.delete).not.toHaveBeenCalled();
  });

  it("returns 409 for a foreign STARTED league to a leagues.manage holder (lifecycle preserved)", async () => {
    authMock.mockResolvedValue({ user: { id: "dev-1" } });
    requirePermissionMock.mockResolvedValue({ ok: true, userId: "dev-1" });
    prismaMock.league.findFirst.mockResolvedValue({
      id: "l1",
      ownerId: "user-1",
      status: "started",
      seasonLength: 2,
      startedAt: new Date().toISOString(),
    });

    const res = await DELETE(new Request("http://localhost:3000/api/leagues/l1", { method: "DELETE" }), {
      params: Promise.resolve({ id: "l1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(requirePermissionMock).toHaveBeenCalledWith("leagues.manage");
    expect(prismaMock.team.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.league.delete).not.toHaveBeenCalled();
  });

  it("returns 404 for a nonexistent league id without reading a role (no leak)", async () => {
    authMock.mockResolvedValue({ user: { id: "dev-1" } });
    prismaMock.league.findFirst.mockResolvedValue(null);

    const res = await DELETE(new Request("http://localhost:3000/api/leagues/nope", { method: "DELETE" }), {
      params: Promise.resolve({ id: "nope" }),
    } as never);
    expect(res.status).toBe(404);
    expect(requirePermissionMock).not.toHaveBeenCalled();
    expect(prismaMock.team.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.league.delete).not.toHaveBeenCalled();
  });
});
