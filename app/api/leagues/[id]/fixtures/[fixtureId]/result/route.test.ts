import { describe, expect, it, vi, beforeEach } from "vitest";
import { PE_MVP } from "@/lib/rules";
import type { ResultPayload } from "@/features/leagues/api";

const authMock = vi.hoisted(() => vi.fn());
const prismaMock = vi.hoisted(() => ({
  fixture: { findFirst: vi.fn(), update: vi.fn(), findMany: vi.fn() },
  matchResult: { create: vi.fn(), update: vi.fn() },
  matchResultCorrection: { create: vi.fn() },
  team: { update: vi.fn(), updateMany: vi.fn() },
  liveEvent: { aggregate: vi.fn(), createMany: vi.fn() },
  liveMatch: { updateMany: vi.fn(), findUnique: vi.fn() },
  player: { createMany: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  league: { findUnique: vi.fn(), update: vi.fn() },
  $transaction: vi.fn(),
}));
const randomMock = vi.hoisted(() => ({
  rollD3: vi.fn(),
  rollD6: vi.fn(),
  rollD16: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/random", () => randomMock);
vi.mock("@/lib/players", () => ({ ensurePlayersForTeam: vi.fn(async () => {}) }));

// LAC-3: the privileged branch authorizes via `requirePermission("leagues.manage")`.
const requirePermissionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/devGuard", () => ({
  requirePermission: requirePermissionMock,
}));

import { POST, PUT } from "./route";

const EMPTY_COACHING = {
  rerolls: 0,
  dedicatedFans: 1,
  assistantCoaches: 0,
  cheerleaders: 0,
  apothecary: false,
};

function buildFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "f1",
    leagueId: "l1",
    round: 1,
    homeTeamId: "t1",
    awayTeamId: "t2",
    scheduledAt: null,
    winnerId: null,
    homeScore: null,
    awayScore: null,
    result: null,
    league: { id: "l1", status: "started", ownerId: "user-admin" },
    homeTeam: {
      id: "t1",
      userId: "user-1",
      raceId: "human",
      roster: [],
      coaching: EMPTY_COACHING,
      treasury: 0,
      players: [{ rosterPlayerId: "hmvp", valueBonus: 150_000 }],
    },
    awayTeam: {
      id: "t2",
      userId: "user-2",
      raceId: "human",
      roster: [],
      coaching: EMPTY_COACHING,
      treasury: 0,
      players: [],
    },
    ...overrides,
  };
}

function stubTransaction() {
  // Slice F fix C: every test starts with a wizard cursor that has NOT begun
  // (null/empty `resolutionState` — the V2-closure baseline); the interleave
  // tests override it per test.
  prismaMock.liveMatch.findUnique.mockResolvedValue({ resolutionState: null });
  prismaMock.$transaction.mockImplementation(
    async (cb: (tx: Record<string, unknown>) => Promise<unknown>) => {
      const data = {
        fixture: {
          update: prismaMock.fixture.update,
          findMany: prismaMock.fixture.findMany,
          // s5a FIX-4: the PUT re-reads the previous snapshot inside the tx.
          findFirst: prismaMock.fixture.findFirst,
        },
        matchResult: { create: prismaMock.matchResult.create, update: prismaMock.matchResult.update },
        matchResultCorrection: { create: prismaMock.matchResultCorrection.create },
        team: { update: prismaMock.team.update, updateMany: prismaMock.team.updateMany },
        liveEvent: {
          aggregate: prismaMock.liveEvent.aggregate,
          createMany: prismaMock.liveEvent.createMany,
        },
        liveMatch: { updateMany: prismaMock.liveMatch.updateMany, findUnique: prismaMock.liveMatch.findUnique },
        player: { findMany: prismaMock.player.findMany, updateMany: prismaMock.player.updateMany },
        league: { findUnique: prismaMock.league.findUnique, update: prismaMock.league.update },
      };
      return cb(data as never);
    },
  );
}

const validBody = {
  weather: "perfect",
  home: {
    score: 2,
    heldBall: true,
    players: [
      { rosterPlayerId: "p1", tds: 1, casualties: 0, completions: 0, interceptions: 0, fouls: 0, throwTeamMates: 0, landedSafe: 0 },
      { rosterPlayerId: "p2", tds: 1, casualties: 0, completions: 0, interceptions: 0, fouls: 0, throwTeamMates: 0, landedSafe: 0 },
    ],
    mvp: { nominations: ["p1", "p2", "p3", "p4", "p5", "p6"] },
    casualties: [] as { team: "home" | "away"; rosterPlayerId: string }[],
  },
  away: {
    score: 1,
    heldBall: true,
    players: [
      { rosterPlayerId: "p3", tds: 1, casualties: 0, completions: 0, interceptions: 0, fouls: 0, throwTeamMates: 0, landedSafe: 0 },
    ],
    mvp: { nominations: ["p3", "p4", "p5", "p6", "p7", "p8"] },
    casualties: [] as { team: "home" | "away"; rosterPlayerId: string }[],
  },
};

function request(body: unknown, method: "POST" | "PUT" = "POST") {
  return new Request(`http://localhost/api/leagues/l1/fixtures/f1/result`, {
    method,
    body: JSON.stringify(body),
  });
}

function callRoute(method: "POST" | "PUT", body: unknown, fixtureId = "f1", leagueId = "l1") {
  const handler = method === "POST" ? POST : PUT;
  return handler(
    request(body, method),
    { params: Promise.resolve({ id: leagueId, fixtureId }) } as never,
  );
}

/** Fixed server-owned rolls: pre-FF 1D3s, post-FF 1D6s, MJP 1D6s (per side). */
function stubFixedRolls() {
  // order of rollD3 calls for home preFF then away preFF
  randomMock.rollD3.mockReturnValueOnce(2).mockReturnValueOnce(1); // home preFF 3, away preFF 2
  // post-FF rollD6: home win roll, away loss roll
  randomMock.rollD6.mockReturnValueOnce(4).mockReturnValueOnce(2); // home FF 3->4 (win, 4>=3), away FF 2->2
  // MJP 1D6: home->1 (p1), away->3 (p5? away nomin: [p3,p4,p5,...] index 3 -> p5)
  randomMock.rollD6.mockReturnValueOnce(1).mockReturnValueOnce(3);
}

/**
 * Fixed MJP-only rolls for the PUT correction path, which recomputes no FF or
 * winnings and consumes exactly the two 1D6 MJP rolls (home then away). Resets
 * first so once-queued values left over from earlier `stubFixedRolls()` calls
 * do not leak across tests, then: home roll 1 -> p1, away roll 3 -> p5.
 */
function stubMvpRolls() {
  randomMock.rollD6.mockReset();
  randomMock.rollD6.mockReturnValueOnce(1).mockReturnValueOnce(3);
}

describe("POST /api/.../[fixtureId]/result", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubTransaction();
    // Default: a plain `user` is not privileged (the privileged tests override).
    requirePermissionMock.mockResolvedValue({ ok: false, status: 403, error: "Forbidden" });
    prismaMock.fixture.update.mockResolvedValue({ id: "f1" });
    prismaMock.matchResult.create.mockResolvedValue({ id: "r1" });
    // RAU-40 close-check defaults: a started league whose season is NOT yet all
    // played (no fixtures found in this tx) → `maybeCloseLeague` is a no-op.
    prismaMock.league.findUnique.mockResolvedValue({ status: "started" });
    prismaMock.fixture.findMany.mockResolvedValue([]);
  });

  it("returns 401 when unauthenticated with no write", async () => {
    authMock.mockResolvedValue(null);
    const res = await callRoute("POST", validBody);
    expect(res.status).toBe(401);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("returns 404 for an authenticated foreign user (no leak)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-x" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    const res = await callRoute("POST", validBody);
    expect(res.status).toBe(404);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("lets a leagues.manage holder load a result on a foreign fixture (LAC-3)", async () => {
    authMock.mockResolvedValue({ user: { id: "dev-1" } });
    requirePermissionMock.mockResolvedValue({ ok: true, userId: "dev-1" });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture()); // ownerId user-admin (foreign)
    stubFixedRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("POST", validBody);

    expect(res.status).toBe(200);
    expect(requirePermissionMock).toHaveBeenCalledWith("leagues.manage");
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    // The privileged actor is the recorded loader.
    expect(prismaMock.matchResult.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ loadedBy: "dev-1" }),
      }),
    );
  });

  it("returns 404 for a plain user who is neither captain nor admin (regression)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-x" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());

    const res = await callRoute("POST", validBody);

    expect(res.status).toBe(404);
    expect(requirePermissionMock).toHaveBeenCalledWith("leagues.manage");
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("lets a captain (home owner) load a result in one transaction", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("POST", validBody);

    expect(res.status).toBe(200);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);    // Fixture persisted with the reported scores and derived winner.
    expect(prismaMock.fixture.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "f1" },
        data: expect.objectContaining({ homeScore: 2, awayScore: 1, winnerId: "t1" }),
      }),
    );
    // Treasury receives each team's winnings.
    const treasuryUpdates = prismaMock.team.update.mock.calls.map((c) => c[0]);
    expect(treasuryUpdates.some((c) => c.where.id === "t1" && c.data.treasury.increment > 0)).toBe(true);
    expect(treasuryUpdates.some((c) => c.where.id === "t2" && c.data.treasury.increment > 0)).toBe(true);
    // The persisted report carries the TV-difference petty cash (150k).
    expect(prismaMock.matchResult.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ pettyCash: 150_000, loadedBy: "user-1" }),
      }),
    );
  });

  it("accepts the client-contract `ballHeld` field (ResultPayload), not just `heldBall`", async () => {
    // The ResultModal/ResultPayload sends `ballHeld`; the route MUST read it or a
    // real UI result load is rejected with "Invalid result payload" (400).
    const clientBody = {
      weather: "perfect",
      home: {
        score: 2,
        ballHeld: true,
        players: [
          { rosterPlayerId: "p1", tds: 1, casualties: 0, completions: 0, interceptions: 0, fouls: 0, throwTeamMates: 0, landedSafe: 0 },
          { rosterPlayerId: "p2", tds: 1, casualties: 0, completions: 0, interceptions: 0, fouls: 0, throwTeamMates: 0, landedSafe: 0 },
        ],
        mvp: { nominations: ["p1", "p2", "p3", "p4", "p5", "p6"] },
        casualties: [] as { team: "home" | "away"; rosterPlayerId: string }[],
      },
      away: {
        score: 0,
        ballHeld: true,
        players: [
          { rosterPlayerId: "p3", tds: 0, casualties: 0, completions: 0, interceptions: 0, fouls: 0, throwTeamMates: 0, landedSafe: 0 },
        ],
        mvp: { nominations: ["p3", "p4", "p5", "p6", "p7", "p8"] },
        casualties: [] as { team: "home" | "away"; rosterPlayerId: string }[],
      },
    };
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("POST", clientBody);
    expect(res.status).toBe(200);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
  });

  it("awards per-player PE in the same transaction", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();

    await callRoute("POST", validBody);

    const peUpdate = prismaMock.player.updateMany.mock.calls.map((c) => c[0]);
    // home p2 (1 TD, not MVP) gains 3 PE; the MVP grantee p1 gains TD 3 + MJP 4 = 7.
    expect(peUpdate.some((c) => c.where.rosterPlayerId === "p2" && c.data.pe.increment === 3)).toBe(true);
    // away team's reported 1-TD player gains 3 PE.
    expect(peUpdate.some((c) => c.where.teamId === "t2" && c.where.rosterPlayerId === "p3" && c.data.pe.increment === 3)).toBe(true);
    // the home MJP grantee (p1, roll 1) gains the 4-PE MJP bonus on top.
    expect(peUpdate.some((c) => c.where.rosterPlayerId === "p1" && c.data.pe.increment === 3 + PE_MVP)).toBe(true);
  });

  it("RAU-13 defensive: drops a crafted Journeyman id from actions/casualties/nominations", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });
    // The journeyman casualty is dropped BEFORE any 1D16 roll, so no roll is
    // consumed — reset the shared rollD16 queue so a stray `Once` never leaks.
    randomMock.rollD16.mockReset();
    // A malicious/crafted body referencing a synthetic journeyman id: the route
    // must drop it (the FORM references roster players only; a Novato never
    // earns PE nor persists an injury) and keep the real players' awards.
    const body = structuredClone(validBody);
    body.home.score = 1; // the journeyman's TD is dropped → p1's single TD matches the score
    body.home.players = [
      { rosterPlayerId: "p1", tds: 1, casualties: 0, completions: 0, interceptions: 0, fouls: 0, throwTeamMates: 0, landedSafe: 0 },
      { rosterPlayerId: "journeyman-t1-1", tds: 1, casualties: 0, completions: 0, interceptions: 0, fouls: 0, throwTeamMates: 0, landedSafe: 0 },
    ];
    body.home.casualties = [{ team: "home", rosterPlayerId: "journeyman-t1-1" }];
    body.home.mvp.nominations = ["p1", "p2", "p3", "p4", "p5", "p6"];
    prismaMock.player.findMany.mockResolvedValue([]);

    const res = await callRoute("POST", body);
    expect(res.status).toBe(200);

    const writes = prismaMock.player.updateMany.mock.calls.map((c) => c[0]);
    // The journeyman is never the PE target, never a casualty victim, never MVP.
    expect(writes.some((c) => String(c.where?.rosterPlayerId ?? "").startsWith("journeyman-"))).toBe(false);
    // The real scorer still earns his PE.
    expect(writes.some((c) => c.where.rosterPlayerId === "p1")).toBe(true);
    // The snapshot never carries the journeyman (casualties/PE/nominations).
    const scores = prismaMock.matchResult.create.mock.calls[0][0].data.scores;
    const allIds = JSON.stringify(scores);
    expect(allIds).not.toContain("journeyman-");
  });

  it("persists per-victim injury outcomes on the Player rows in the same transaction", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    // home inflicts a casualty on away victim av1; away clears roll 1D16s [16=dead, 2=bruise].
    const body = structuredClone(validBody);
    body.home.casualties = [{ team: "away", rosterPlayerId: "av1" }];
    body.away.casualties = [{ team: "home", rosterPlayerId: "hv1" }];
    randomMock.rollD16.mockReturnValueOnce(16).mockReturnValueOnce(2); // av1 dead, hv1 bruise
    prismaMock.player.findMany.mockResolvedValue([
      { teamId: "t2", rosterPlayerId: "av1", injuries: [], alive: true },
      { teamId: "t1", rosterPlayerId: "hv1", injuries: [], alive: true },
    ]);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("POST", body);

    expect(res.status).toBe(200);
    expect(prismaMock.player.findMany).toHaveBeenCalledTimes(1);
    // Death: away victim av1 appended {kind:dead} and marked dead.
    expect(
      prismaMock.player.updateMany.mock.calls.some(
        (c) =>
          c[0].where.teamId === "t2" &&
          c[0].where.rosterPlayerId === "av1" &&
          c[0].data.alive === false &&
          c[0].data.injuries[0].kind === "dead",
      ),
    ).toBe(true);
    // Non-fatal: home victim hv1 appended {kind:bruise}, stays alive.
    expect(
      prismaMock.player.updateMany.mock.calls.some(
        (c) =>
          c[0].where.teamId === "t1" &&
          c[0].where.rosterPlayerId === "hv1" &&
          c[0].data.alive === true &&
          c[0].data.injuries[0].kind === "bruise",
      ),
    ).toBe(true);
    // The report snapshot records each team's victims with their resolved band.
    expect(prismaMock.matchResult.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scores: expect.objectContaining({
            home: expect.objectContaining({
              casualties: expect.arrayContaining([
                expect.objectContaining({ team: "home", rosterPlayerId: "hv1", outcome: { kind: "bruise" } }),
              ]),
            }),
          }),
        }),
      }),
    );
  });

  it("RAU-12: clears both teams' served suspensions then flags a lasting-band victim for the next match", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    const body = structuredClone(validBody);
    body.home.casualties = [{ team: "away", rosterPlayerId: "av1" }];
    randomMock.rollD16.mockReturnValueOnce(9); // 9-10 → apaleado (lasting)
    prismaMock.player.findMany.mockResolvedValue([
      { teamId: "t2", rosterPlayerId: "av1", injuries: [], alive: true },
    ]);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("POST", body);
    expect(res.status).toBe(200);

    const calls = prismaMock.player.updateMany.mock.calls.map((c) => c[0]);
    // Clear: EVERY player of both teams has their served suspension released.
    const clear = calls.find(
      (c) => c.data.missNextMatch === false && c.data.injuries === undefined,
    );
    expect(clear).toEqual({
      where: { teamId: { in: ["t1", "t2"] } },
      data: { missNextMatch: false },
    });
    // Set: the lasting victim is flagged unavailable for the NEXT match.
    const set = calls.find(
      (c) => c.where.rosterPlayerId === "av1" && c.data.injuries !== undefined,
    );
    expect(set!.data).toEqual(
      expect.objectContaining({ missNextMatch: true, alive: true }),
    );
    // Order matters: the clear runs BEFORE the newly-injured are flagged, so a
    // player injured in THIS match starts their suspension after it.
    const clearIndex = calls.indexOf(clear!);
    const setIndex = calls.indexOf(set!);
    expect(clearIndex).toBeGreaterThanOrEqual(0);
    expect(clearIndex).toBeLessThan(setIndex);
  });

  it("RAU-12: a bruise victim stays available and a dead victim stays dead with missNextMatch false", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    const body = structuredClone(validBody);
    body.home.casualties = [{ team: "away", rosterPlayerId: "av1" }];
    body.away.casualties = [{ team: "home", rosterPlayerId: "hv1" }];
    randomMock.rollD16.mockReturnValueOnce(16).mockReturnValueOnce(2); // av1 dead, hv1 bruise
    prismaMock.player.findMany.mockResolvedValue([
      { teamId: "t2", rosterPlayerId: "av1", injuries: [], alive: true },
      { teamId: "t1", rosterPlayerId: "hv1", injuries: [], alive: true },
    ]);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("POST", body);
    expect(res.status).toBe(200);

    const calls = prismaMock.player.updateMany.mock.calls.map((c) => c[0]);
    // Dead: alive=false and the suspension flag is irrelevant → false.
    expect(
      calls.find((c) => c.where.rosterPlayerId === "av1")?.data,
    ).toEqual(expect.objectContaining({ alive: false, missNextMatch: false }));
    // Bruise: never blocks the next match → flag stays false, player alive.
    expect(
      calls.find((c) => c.where.rosterPlayerId === "hv1")?.data,
    ).toEqual(expect.objectContaining({ alive: true, missNextMatch: false }));
  });

  it("RAU-12: a second match's load clears the previous flag even with no new casualties", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    // No casualties in this payload — the suspension from the prior match is
    // still served (cleared) for every player of both teams.
    const res = await callRoute("POST", validBody);
    expect(res.status).toBe(200);

    expect(
      prismaMock.player.updateMany.mock.calls.some(
        (c) =>
          c[0].data.missNextMatch === false &&
          c[0].data.injuries === undefined &&
          c[0].where.teamId !== undefined,
      ),
    ).toBe(true);
  });

  it("skips unknown victim ids that are not in the roster (no write)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    const body = structuredClone(validBody);
    body.home.casualties = [{ team: "away", rosterPlayerId: "ghost" }];
    randomMock.rollD16.mockReturnValueOnce(7);
    // Roster backfill created only known ids; the mocked read returns no Player row.
    prismaMock.player.findMany.mockResolvedValue([]);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    await callRoute("POST", body);

    // No updateMany persisted for the unknown victim (findMany returned nothing for it).
    const injuryWrites = prismaMock.player.updateMany.mock.calls.filter(
      (c) => c[0].data.injuries !== undefined,
    );
    expect(injuryWrites.some((c) => c[0].where.rosterPlayerId === "ghost")).toBe(false);
  });

  it("skips an already-dead victim (no revive, no re-append)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    const body = structuredClone(validBody);
    body.home.casualties = [{ team: "away", rosterPlayerId: "av1" }];
    randomMock.rollD16.mockReturnValueOnce(5);
    prismaMock.player.findMany.mockResolvedValue([
      { teamId: "t2", rosterPlayerId: "av1", injuries: [{ kind: "dead" }], alive: false },
    ]);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    await callRoute("POST", body);

    // alive:false row prevents any injury write for that victim.
    const injuryWrites = prismaMock.player.updateMany.mock.calls.filter(
      (c) => c[0].data.injuries !== undefined,
    );
    expect(injuryWrites.some((c) => c[0].where.rosterPlayerId === "av1")).toBe(false);
  });

  it("persists a duplicate victim id only once", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    const body = structuredClone(validBody);
    // home lists the same away victim twice.
    body.home.casualties = [
      { team: "away", rosterPlayerId: "av1" },
      { team: "away", rosterPlayerId: "av1" },
    ];
    randomMock.rollD16.mockReturnValueOnce(10).mockReturnValueOnce(10);
    prismaMock.player.findMany.mockResolvedValue([
      { teamId: "t2", rosterPlayerId: "av1", injuries: [], alive: true },
    ]);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    await callRoute("POST", body);

    const av1Writes = prismaMock.player.updateMany.mock.calls.filter(
      (c) => c[0].where.rosterPlayerId === "av1" && c[0].data.injuries !== undefined,
    );
    expect(av1Writes).toHaveLength(1);
  });

  it("returns 400 when TDs do not sum to the reported score", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    const bad = structuredClone(validBody);
    bad.home.score = 3; // players sum to 2
    const res = await callRoute("POST", bad);
    expect(res.status).toBe(400);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("persists a draw with a null winner", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    const draw = structuredClone(validBody);
    draw.away.score = 2;
    draw.away.players.push({ rosterPlayerId: "p4", tds: 1, casualties: 0, completions: 0, interceptions: 0, fouls: 0, throwTeamMates: 0, landedSafe: 0 });
    stubFixedRolls();

    const res = await callRoute("POST", draw);

    expect(res.status).toBe(200);
    expect(prismaMock.fixture.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ homeScore: 2, awayScore: 2, winnerId: null }) }),
    );
  });

  it("returns 409 for a repeat load on an already-played fixture (no re-award)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(
      buildFixture({ homeScore: 2, awayScore: 1, winnerId: "t1" }),
    );
    const res = await callRoute("POST", validBody);
    expect(res.status).toBe(409);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("returns 409 on a forfeited fixture", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture({ winnerId: "t1" }));
    const res = await callRoute("POST", validBody);
    expect(res.status).toBe(409);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("achieves atomicity through a single $transaction", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    await callRoute("POST", validBody);
    // fixture, report, both treasuries, and PE all happen inside one tx boundary.
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.matchResult.create).toHaveBeenCalledTimes(1);
  });

  it("persists winnings and the MVP grantees inside the scores snapshot (D4)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();

    await callRoute("POST", validBody);

    // The snapshot JSON is the MV-2 source of truth: it must carry both teams'
    // winnings (per-side, per the MatchScoreboard contract) and the server-rolled
    // MVP grantee roster ids (forward-only, no schema change). Fixed rolls →
    // home preFF 3, away preFF 2, home TD 2, away TD 1, both held ball → home
    // 45k, away 35k; MJP rolls home 1 → p1, away 3 → p5.
    expect(prismaMock.matchResult.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scores: expect.objectContaining({
            home: expect.objectContaining({ winnings: 45_000 }),
            away: expect.objectContaining({ winnings: 35_000 }),
            mvp: { home: "p1", away: "p5" },
          }),
        }),
      }),
    );
  });

  it("auto-closes the league when this result finishes the season (RAU-40)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });
    // The tx's `findMany` sees the JUST-updated fixture (2-1 home win): the
    // season has exactly one fixture and it is now played → the league closes.
    prismaMock.fixture.findMany.mockResolvedValue([
      { homeTeamId: "t1", awayTeamId: "t2", homeScore: 2, awayScore: 1, winnerId: "t1" },
    ]);

    const res = await callRoute("POST", validBody);

    expect(res.status).toBe(200);
    // The close runs INSIDE the result transaction (same $transaction call).
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.league.findUnique).toHaveBeenCalledWith({
      where: { id: "l1" },
      select: { status: true },
    });
    expect(prismaMock.league.update).toHaveBeenCalledWith({
      where: { id: "l1" },
      data: { status: "finished", championTeamId: "t1" },
    });
  });

  it("does NOT close the league while any fixture remains unplayed (RAU-40)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    stubFixedRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.fixture.findMany.mockResolvedValue([
      { homeTeamId: "t1", awayTeamId: "t2", homeScore: 2, awayScore: 1, winnerId: "t1" },
      { homeTeamId: "t3", awayTeamId: "t4", homeScore: null, awayScore: null, winnerId: null },
    ]);

    const res = await callRoute("POST", validBody);

    expect(res.status).toBe(200);
    expect(prismaMock.league.update).not.toHaveBeenCalled();
  });

  it("returns 409 on a finished league (definitive — no more results, RAU-40)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(
      buildFixture({ league: { id: "l1", status: "finished", ownerId: "user-admin" } }),
    );
    const res = await callRoute("POST", validBody);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "League is finished" });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});

describe("POST /api/.../[fixtureId]/result — MVP live-event write (LM-mvp, D20)", () => {
  const finishedAtIso = "2026-01-15T12:00:00.000Z";
  const finishedAtMs = new Date(finishedAtIso).getTime();

  function fixtureWithLiveMatch(overrides: Record<string, unknown> = {}) {
    return buildFixture({
      liveMatch: { id: "lm-1", half: 2, turnNumber: 8, finishedAt: new Date(finishedAtIso), ...overrides },
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    stubTransaction();
    // Default: a plain `user` is not privileged (the privileged tests override).
    requirePermissionMock.mockResolvedValue({ ok: false, status: 403, error: "Forbidden" });
    prismaMock.fixture.update.mockResolvedValue({ id: "f1" });
    prismaMock.matchResult.create.mockResolvedValue({ id: "r1" });
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });
  });

  it("appends home+away mvp events with monotonic seq inside the result transaction (D20)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(fixtureWithLiveMatch());
    stubFixedRolls();
    // Existing events cap at seq 7 → home mvp seq 8, away 9.
    prismaMock.liveEvent.aggregate.mockResolvedValue({ _max: { seq: 7 } });

    const res = await callRoute("POST", validBody);
    expect(res.status).toBe(200);

    // The two mvp events are written via createMany inside the tx.
    const createCalls = prismaMock.liveEvent.createMany.mock.calls;
    expect(createCalls).toHaveLength(1);
    const created = createCalls[0][0].data;
    expect(created).toHaveLength(2);
    expect(created[0]).toMatchObject({
      liveMatchId: "lm-1",
      seq: 8,
      kind: "mvp",
      side: "home",
      playerRosterId: "p1", // fixed MJP roll 1 → home grantee
    });
    expect(created[1]).toMatchObject({
      liveMatchId: "lm-1",
      seq: 9,
      kind: "mvp",
      side: "away",
      playerRosterId: "p5", // fixed MJP roll 3 → away grantee
    });
    // The row seq is bumped past BOTH mvp seqs so the next event never collides.
    expect(prismaMock.liveMatch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "lm-1" },
        data: expect.objectContaining({ seq: 9 }),
      }),
    );
  });

  it("writes mvp events with at = lm.finishedAt when present (validator refinement)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(fixtureWithLiveMatch());
    stubFixedRolls();
    prismaMock.liveEvent.aggregate.mockResolvedValue({ _max: { seq: 0 } });

    await callRoute("POST", validBody);

    const created = prismaMock.liveEvent.createMany.mock.calls[0][0].data;
    expect(created[0].createdAt).toEqual(new Date(finishedAtMs));
  });

  it("appends no mvp events for a fixture WITHOUT a LiveMatch (legacy/walkover)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture()); // no liveMatch
    stubFixedRolls();
    prismaMock.liveEvent.aggregate.mockResolvedValue({ _max: { seq: 0 } });

    const res = await callRoute("POST", validBody);
    expect(res.status).toBe(200);
    expect(prismaMock.liveEvent.createMany).not.toHaveBeenCalled();
    expect(prismaMock.liveMatch.updateMany).not.toHaveBeenCalled();
  });

  it("returns 409 when the concurrent double-write hits @@unique([liveMatchId, seq]) (P2002, D20)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(fixtureWithLiveMatch());
    stubFixedRolls();
    prismaMock.liveEvent.aggregate.mockResolvedValue({ _max: { seq: 7 } });
    // A raced submit already consumed seq 8/9 → createMany raises Prisma P2002.
    prismaMock.liveEvent.createMany.mockRejectedValue(
      Object.assign(new Error("Unique constraint on liveMatchId, seq"), { code: "P2002" }),
    );

    const res = await callRoute("POST", validBody);
    expect(res.status).toBe(409);
    expect(prismaMock.fixture.update).not.toHaveBeenCalled();
  });

  it("LM-30/S3: carries the lower-TV cart into scores.*.inducements when the fixture's liveMatch has one", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    // Home team carries a +150k value-bonus player (hmvp) → home is the
    // HIGHER-TV side; away is the lower side (150k budget) and has purchased
    // 1× wizard (at the boundary).
    prismaMock.fixture.findFirst.mockResolvedValue(
      fixtureWithLiveMatch({
        inducements: { home: [], away: [{ id: "wizard", count: 1 }] },
        journeymen: { home: [], away: [] },
      }),
    );
    stubFixedRolls();
    prismaMock.liveEvent.aggregate.mockResolvedValue({ _max: { seq: 0 } });
    // Reset the P2002 rejection the earlier double-submit test leaked.
    prismaMock.liveEvent.createMany.mockResolvedValue({ count: 2 });

    const res = await callRoute("POST", validBody);
    expect(res.status).toBe(200);

    const scores = prismaMock.matchResult.create.mock.calls[0][0].data.scores;
    expect(scores.home).not.toHaveProperty("inducements");
    expect(scores.away.inducements).toEqual({
      budget: 150_000,
      spent: 150_000,
      cards: [{ name: "Mago", count: 1 }],
    });
  });

  it("LM-30/S3: a fixture whose liveMatch has NO cart persists no inducements key (legacy untouched)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(
      fixtureWithLiveMatch({ inducements: null }),
    );
    stubFixedRolls();
    prismaMock.liveEvent.aggregate.mockResolvedValue({ _max: { seq: 0 } });
    // Reset the P2002 rejection the earlier double-submit test leaked.
    prismaMock.liveEvent.createMany.mockResolvedValue({ count: 2 });

    const res = await callRoute("POST", validBody);
    expect(res.status).toBe(200);

    const scores = prismaMock.matchResult.create.mock.calls[0][0].data.scores;
    expect(scores.home).not.toHaveProperty("inducements");
    expect(scores.away).not.toHaveProperty("inducements");
  });

  it("RAU-122/s4c: persists a non-live BUDGET-ONLY inducement snapshot (empty cards round-trip)", async () => {
    // The non-live acta has no cart lines: `budget` is the money spent and
    // `cards` is empty. The payload's snapshot must persist (and re-read) as-is.
    authMock.mockResolvedValue({ user: { id: "user-1" } }); // home captain
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture()); // no liveMatch
    stubFixedRolls();

    const res = await callRoute("POST", {
      ...validBody,
      inducements: {
        home: { budget: 50_000, cards: [] },
        away: { budget: 25_000, cards: [] },
      },
    });
    expect(res.status).toBe(200);

    const scores = prismaMock.matchResult.create.mock.calls[0][0].data.scores;
    expect(scores.home.inducements).toEqual({ budget: 50_000, cards: [] });
    expect(scores.away.inducements).toEqual({ budget: 25_000, cards: [] });
  });

  it("RAU-122/s4c: a non-live payload with NO inducements persists no key (legacy untouched)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-1" } }); // home captain
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture()); // no liveMatch
    stubFixedRolls();

    const res = await callRoute("POST", validBody); // no inducements key
    expect(res.status).toBe(200);

    const scores = prismaMock.matchResult.create.mock.calls[0][0].data.scores;
    expect(scores.home).not.toHaveProperty("inducements");
    expect(scores.away).not.toHaveProperty("inducements");
  });
});

describe("PUT /api/.../[fixtureId]/result (correction)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubTransaction();
    // Default: a plain `user` is not privileged (the privileged tests override).
    requirePermissionMock.mockResolvedValue({ ok: false, status: 403, error: "Forbidden" });
  });

  function playedFixture() {
    const base = buildFixture();
    return {
      ...base,
      homeScore: 2,
      awayScore: 1,
      winnerId: "t1",
      result: {
        id: "r1",
        fixtureId: "f1",
        weather: "perfect",
        scores: {
          home: { score: 2, postFf: 4, casualties: 0, pe: [{ rosterPlayerId: "p1", pe: 3 + PE_MVP }] },
          away: { score: 1, postFf: 2, casualties: 0, pe: [{ rosterPlayerId: "p3", pe: 3 }] },
        } as {
          home: { score: number; postFf: number; casualties: number; winnings?: number; ff?: number; fanRoll?: number; pe: { rosterPlayerId: string; pe: number }[]; inducements?: { budget: number; cards: { name: string; count: number }[] } };
          away: { score: number; postFf: number; casualties: number; winnings?: number; ff?: number; fanRoll?: number; pe: { rosterPlayerId: string; pe: number }[]; inducements?: { budget: number; cards: { name: string; count: number }[] } };
          mvp?: { home: string; away: string };
          duration?: number;
        },
        pettyCash: 150_000,
        loadedBy: "user-1",
      },
    };
  }

  it("accepts a correction from a participant captain (admin OR captain, 200)", async () => {
    // user-1 owns the home team → a participant captain correcting a played result.
    authMock.mockResolvedValue({ user: { id: "user-1" } });
    prismaMock.fixture.findFirst.mockResolvedValue(playedFixture());
    stubFixedRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", validBody);
    expect(res.status).toBe(200);
    // The correction commits with the captain as the audited actor.
    expect(prismaMock.matchResultCorrection.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ correctedBy: "user-1" }),
      }),
    );
  });

  it("returns 404 for a foreign admin request without leak", async () => {
    authMock.mockResolvedValue({ user: { id: "user-x" } });
    prismaMock.fixture.findFirst.mockResolvedValue(playedFixture());
    const res = await callRoute("PUT", validBody);
    expect(res.status).toBe(404);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("lets a leagues.manage holder correct a foreign played result and records the actor (LAC-3)", async () => {
    authMock.mockResolvedValue({ user: { id: "dev-1" } });
    requirePermissionMock.mockResolvedValue({ ok: true, userId: "dev-1" });
    prismaMock.fixture.findFirst.mockResolvedValue(playedFixture()); // foreign league
    stubMvpRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", validBody);

    expect(res.status).toBe(200);
    expect(requirePermissionMock).toHaveBeenCalledWith("leagues.manage");
    // A privileged correction on a foreign league is allowed and audited to the actor.
    expect(prismaMock.matchResultCorrection.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ correctedBy: "dev-1" }),
      }),
    );
  });

  it("returns 404 for a plain user who is neither captain nor admin (regression)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-x" } });
    prismaMock.fixture.findFirst.mockResolvedValue(playedFixture());

    const res = await callRoute("PUT", validBody);

    expect(res.status).toBe(404);
    expect(requirePermissionMock).toHaveBeenCalledWith("leagues.manage");
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("records an audit correction with before/after snapshot for an admin", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(playedFixture());
    stubFixedRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", validBody);

    expect(res.status).toBe(200);
    expect(prismaMock.matchResultCorrection.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          resultId: "r1",
          correctedBy: "user-admin",
          before: expect.objectContaining({ home: expect.objectContaining({ score: 2 }) }),
          after: expect.objectContaining({ home: expect.objectContaining({ score: 2 }) }),
        }),
      }),
    );
  });

  it("never revokes spent PE on a correction that awards fewer PE", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    // p1 previously earned MORE (9) than the correcting report gives (3): spent PE must not be revoked.
    const played = playedFixture();
    played.result.scores.home.pe = [{ rosterPlayerId: "p1", pe: 9 }];
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    stubFixedRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    await callRoute("PUT", validBody);

    // delta = max(0, 3 - 9) = 0 → never a decrement, never a negative increment.
    // (The RAU-12 clear writes `missNextMatch`, not `pe` — skip it.)
    for (const call of prismaMock.player.updateMany.mock.calls) {
      if (call[0].data.pe === undefined) continue;
      expect(call[0].data.pe.increment).toBeGreaterThanOrEqual(0);
    }
    // No player is given a negative PE delta to "recover" spent PE.
    const increments = prismaMock.player.updateMany.mock.calls
      .map((c) => c[0].data.pe?.increment)
      .filter((n): n is number => typeof n === "number");
    expect(increments.some((n) => n < 0)).toBe(false);
  });

  it("applies the positive PE delta when a correction awards more PE", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    // previously p3 earned 1 PE; correcting report gives 3 → +2 applied.
    const played = playedFixture();
    played.result.scores.away.pe = [{ rosterPlayerId: "p3", pe: 1 }];
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    stubFixedRolls();

    await callRoute("PUT", validBody);

    expect(
      prismaMock.player.updateMany.mock.calls.some(
        (c) => c[0].where.teamId === "t2" && c[0].where.rosterPlayerId === "p3" && c[0].data.pe.increment === 2,
      ),
    ).toBe(true);
  });

  it("persists corrected per-victim injuries on re-run, skipping already-dead", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    // Previous report had no casualties; the corrected report now kills an away victim.
    const played = playedFixture();
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    stubFixedRolls();
    const body = structuredClone(validBody);
    body.home.casualties = [{ team: "away", rosterPlayerId: "av1" }];
    randomMock.rollD16.mockReturnValueOnce(15); // dead (15-16)
    // av1 already dead from a prior load → the re-run must not revive or re-append.
    prismaMock.player.findMany.mockResolvedValue([
      { teamId: "t2", rosterPlayerId: "av1", injuries: [{ kind: "dead" }], alive: false },
    ]);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", body);

    expect(res.status).toBe(200);
    // The already-dead victim is skipped: no injury write for av1.
    const injuryWrites = prismaMock.player.updateMany.mock.calls.filter(
      (c) => c[0].data.injuries !== undefined,
    );
    expect(injuryWrites.some((c) => c[0].where.rosterPlayerId === "av1")).toBe(false);
    // The audit snapshot records the corrected casualty (before empty, after dead).
    expect(prismaMock.matchResultCorrection.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          after: expect.objectContaining({
            away: expect.objectContaining({
              casualties: expect.arrayContaining([
                expect.objectContaining({ team: "away", rosterPlayerId: "av1", outcome: { kind: "dead" } }),
              ]),
            }),
          }),
        }),
      }),
    );
  });

  it("RAU-12: the correction re-applies clear-then-set for the corrected casualties", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(playedFixture());
    stubFixedRolls();
    const body = structuredClone(validBody);
    body.home.casualties = [{ team: "away", rosterPlayerId: "av1" }];
    randomMock.rollD16.mockReturnValueOnce(11); // 11-12 → grave (lasting)
    prismaMock.player.findMany.mockResolvedValue([
      { teamId: "t2", rosterPlayerId: "av1", injuries: [], alive: true },
    ]);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", body);
    expect(res.status).toBe(200);

    const calls = prismaMock.player.updateMany.mock.calls.map((c) => c[0]);
    // The correction is an applied match: served suspensions clear first…
    expect(calls.some((c) => c.data.missNextMatch === false && c.data.injuries === undefined)).toBe(true);
    // …then the corrected lasting victim is re-flagged.
    expect(
      calls.find((c) => c.where.rosterPlayerId === "av1")?.data,
    ).toEqual(expect.objectContaining({ missNextMatch: true, alive: true }));
  });

  it("returns 409 when there is no result to correct", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture()); // no result
    const res = await callRoute("PUT", validBody);
    expect(res.status).toBe(409);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("PUT recomputes winnings from the corrected payload and moves treasury by the delta (s5a)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    // The prior snapshot carries the ORIGINAL winnings; the correction must
    // REPLACE them with a recompute from the corrected FF — never copy the
    // 45k/35k forward.
    const played = playedFixture();
    played.result.scores.home.winnings = 45_000;
    played.result.scores.away.winnings = 35_000;
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", wizardBody());
    expect(res.status).toBe(200);

    // home: ((5+3)/2 + 2)*10k = 60k; away: ((3+5)/2 + 1)*10k = 50k.
    expect(prismaMock.matchResult.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scores: expect.objectContaining({
            home: expect.objectContaining({ winnings: 60_000 }),
            away: expect.objectContaining({ winnings: 50_000 }),
            mvp: { home: "hstar", away: "astar" },
          }),
        }),
      }),
    );
    // Treasury moves by new − old: +15k each.
    const treasury = prismaMock.team.update.mock.calls.map((c) => c[0]);
    expect(treasury.some((c) => c.where.id === "t1" && c.data.treasury.increment === 15_000)).toBe(true);
    expect(treasury.some((c) => c.where.id === "t2" && c.data.treasury.increment === 15_000)).toBe(true);
    // The audit after-snapshot records the RECOMPUTED winnings, not the prior.
    expect(prismaMock.matchResultCorrection.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          correctedBy: "user-admin",
          after: expect.objectContaining({
            home: expect.objectContaining({ winnings: 60_000 }),
            away: expect.objectContaining({ winnings: 50_000 }),
          }),
        }),
      }),
    );
  });

  it("PUT allows a negative treasury delta with no floor (s5a)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    // The prior report earned MORE than the corrected one; the delta is negative
    // and MUST be applied verbatim (Team.treasury is a signed accumulator).
    const played = playedFixture();
    played.result.scores.home.winnings = 90_000;
    played.result.scores.away.winnings = 80_000;
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const body = wizardBody();
    // The lowest LEGAL attendance FF is 2 (1D3 + dedicated fans ≥ 2); the delta
    // is negative and MUST be applied verbatim (Team.treasury is a signed
    // accumulator).
    body.home.ff = 2;
    body.away.ff = 2;
    const res = await callRoute("PUT", body);
    expect(res.status).toBe(200);

    // home: ((2+2)/2 + 2)*10k = 40k → 40k−90k = −50k; away: ((2+2)/2 + 1)*10k
    // = 30k → 30k−80k = −50k.
    const treasury = prismaMock.team.update.mock.calls.map((c) => c[0]);
    expect(treasury.some((c) => c.where.id === "t1" && c.data.treasury.increment === -50_000)).toBe(true);
    expect(treasury.some((c) => c.where.id === "t2" && c.data.treasury.increment === -50_000)).toBe(true);
    // No clamp to zero anywhere in the treasury writes.
    const increments = treasury.map((c) => c.data.treasury.increment);
    expect(increments).toContain(-50_000);
  });

  it("PUT recomputes the never-held-ball winnings bonus from neverHeld (s5a)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(playedFixture());
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const body = wizardBody();
    body.home.neverHeld = true; // heldBall = false → +10k over the base.
    const res = await callRoute("PUT", body);
    expect(res.status).toBe(200);

    const scores = prismaMock.matchResult.update.mock.calls[0][0].data.scores;
    expect(scores.home.winnings).toBe(70_000);
    expect(scores.home.neverHeld).toBe(true);
  });

  it("PUT persists the extended wizard snapshot keys and drops none (s5a)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(playedFixture());
    prismaMock.player.findMany.mockResolvedValue([
      { teamId: "t2", rosterPlayerId: "av1", injuries: [], alive: true },
    ]);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const body = wizardBody();
    body.duration = 240;
    body.home.casualties = [{ team: "away", rosterPlayerId: "av1" }];
    body.home.injuryRoll = [13];
    body.home.permanentRoll = [5];
    const res = await callRoute("PUT", body);
    expect(res.status).toBe(200);

    const scores = prismaMock.matchResult.update.mock.calls[0][0].data.scores;
    // Rolls are grouped by the VICTIM's team (av1 is an away victim caused by home).
    expect(scores.home).toEqual(
      expect.objectContaining({
        ff: 5,
        neverHeld: false,
        fanRoll: 4,
        injuryRoll: [],
        permanentRoll: [],
        actions: body.home.players,
      }),
    );
    expect(scores.away).toEqual(
      expect.objectContaining({
        ff: 3,
        neverHeld: false,
        fanRoll: 2,
        injuryRoll: [13],
        permanentRoll: [5],
      }),
    );
    expect(scores.duration).toBe(240);
    for (const key of ["ff", "neverHeld", "fanRoll", "injuryRoll", "permanentRoll", "actions"]) {
      expect(scores.home).toHaveProperty(key);
      expect(scores.away).toHaveProperty(key);
    }
  });

  it("PUT keeps the recorded fans from before the match", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    const played = playedFixture();
    Object.assign(played.result.scores.home, { fansBefore: 3 });
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", wizardBody());

    expect(res.status).toBe(200);
    const scores = prismaMock.matchResult.update.mock.calls[0][0].data.scores;
    expect(scores.home.fansBefore).toBe(3);
    expect(scores.away).not.toHaveProperty("fansBefore");
  });

  it("PUT accepts the journeyman who is already the saved MVP, and no other", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    const played = playedFixture();
    Object.assign(played.result.scores, { mvp: { home: "journeyman-t1-1", away: "p5" } });
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });
    const withMvp = (grantee: string) => {
      const body = wizardBody();
      body.home.mvp = { nominations: [], grantee };
      return body;
    };

    expect((await callRoute("PUT", withMvp("journeyman-t1-2"))).status).toBe(400);
    expect(prismaMock.matchResult.update).not.toHaveBeenCalled();

    expect((await callRoute("PUT", withMvp("journeyman-t1-1"))).status).toBe(200);
    expect(prismaMock.matchResult.update.mock.calls[0][0].data.scores.mvp.home).toBe(
      "journeyman-t1-1",
    );
  });

  it("s5a FIX-1: a legacy correction (winnings present, ff absent) keeps the winnings and never moves treasury", async () => {
    // The production case reachable TODAY: the legacy ResultModal sends no `ff`
    // and every production snapshot persists `winnings` with no `ff`. A correction
    // for an unrelated change must NOT recompute from FF 0 (which would drain or
    // credit the treasury). Keep the persisted winnings and apply a ZERO delta.
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    const played = playedFixture();
    played.result.scores.home.winnings = 60_000;
    played.result.scores.away.winnings = 50_000;
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    stubMvpRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", validBody); // no ff anywhere
    expect(res.status).toBe(200);

    const updateArg = prismaMock.matchResult.update.mock.calls[0][0];
    // Winnings are the PREVIOUSLY persisted values, not a FF-0 recompute.
    expect(updateArg.data.scores.home.winnings).toBe(60_000);
    expect(updateArg.data.scores.away.winnings).toBe(50_000);
    // Treasury does not move at all.
    const treasury = prismaMock.team.update.mock.calls.map((c) => c[0]);
    expect(treasury.some((c) => c.where.id === "t1" && c.data.treasury.increment !== 0)).toBe(false);
    expect(treasury.some((c) => c.where.id === "t2" && c.data.treasury.increment !== 0)).toBe(false);
  });

  it("s5a FIX-2: no persisted prior winnings → ZERO delta even when the corrected FF is known (no windfall)", async () => {
    // POST has incremented treasury by winnings since the original route, while
    // per-side `winnings` was persisted later — so a row without persisted
    // winnings must NOT be paid the full recomputed amount again.
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(playedFixture()); // no winnings
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", wizardBody()); // ff 5/3 → new 60k/50k
    expect(res.status).toBe(200);

    const scores = prismaMock.matchResult.update.mock.calls[0][0].data.scores;
    expect(scores.home.winnings).toBe(60_000);
    expect(scores.away.winnings).toBe(50_000);
    // Prior winnings unknown → no delta, no windfall.
    const treasury = prismaMock.team.update.mock.calls.map((c) => c[0]);
    expect(treasury.some((c) => c.where.id === "t1" && c.data.treasury.increment !== 0)).toBe(false);
    expect(treasury.some((c) => c.where.id === "t2" && c.data.treasury.increment !== 0)).toBe(false);
  });

  it("s5a FIX-3: a correction that omits fanRoll/duration preserves the prior snapshot values", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    const played = playedFixture();
    played.result.scores.home.fanRoll = 4;
    played.result.scores.away.fanRoll = 2;
    played.result.scores.duration = 240;
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    stubMvpRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", validBody); // no fanRoll, no duration
    expect(res.status).toBe(200);

    const scores = prismaMock.matchResult.update.mock.calls[0][0].data.scores;
    expect(scores.home.fanRoll).toBe(4);
    expect(scores.away.fanRoll).toBe(2);
    expect(scores.duration).toBe(240);
  });

  it("s5a FIX-4: reads the previous snapshot inside the transaction and computes the delta from it", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    const outer = playedFixture();
    outer.result.scores.home.winnings = 60_000;
    outer.result.scores.away.winnings = 50_000;
    const fresh = playedFixture();
    fresh.result.scores.home.winnings = 10_000;
    fresh.result.scores.away.winnings = 0;
    // First findFirst = the pre-validation read; second = the IN-TX baseline.
    let findFirstCall = 0;
    prismaMock.fixture.findFirst.mockImplementation(async () =>
      findFirstCall++ === 0 ? outer : fresh,
    );
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", wizardBody()); // ff 5/3 → new 60k/50k
    expect(res.status).toBe(200);
    expect(prismaMock.fixture.findFirst).toHaveBeenCalledTimes(2);

    // home new 60k − fresh 10k = 50k; away new 50k − fresh 0 = 50k.
    const treasury = prismaMock.team.update.mock.calls.map((c) => c[0]);
    expect(treasury.some((c) => c.where.id === "t1" && c.data.treasury.increment === 50_000)).toBe(true);
    expect(treasury.some((c) => c.where.id === "t2" && c.data.treasury.increment === 50_000)).toBe(true);
    // The audit before-snapshot is the IN-TX baseline, not the stale outer read.
    expect(prismaMock.matchResultCorrection.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          before: expect.objectContaining({ home: expect.objectContaining({ winnings: 10_000 }) }),
        }),
      }),
    );
  });

  it("s5c: runs the correction transaction at Serializable isolation", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(playedFixture());
    stubMvpRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", validBody);

    expect(res.status).toBe(200);
    expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
  });

  it("s5c: retries the WHOLE transaction when Postgres aborts it (P2034) and then succeeds", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    let reads = 0;
    prismaMock.fixture.findFirst.mockImplementation(async () => {
      reads += 1;
      // read 1 = pre-validation; read 2 = first in-tx attempt → abort; read 3 = retry.
      if (reads === 2) {
        throw Object.assign(new Error("could not serialize access"), { code: "P2034" });
      }
      return playedFixture();
    });
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", wizardBody());

    expect(res.status).toBe(200);
    // The aborted attempt did not count: the transaction ran again and committed once.
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(2);
    expect(prismaMock.matchResultCorrection.create).toHaveBeenCalledTimes(1);
  });

  it("s5c: surfaces a 409 when every serializable attempt conflicts — no partial write", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    let reads = 0;
    prismaMock.fixture.findFirst.mockImplementation(async () => {
      reads += 1;
      // read 1 = pre-validation succeeds; every in-tx attempt aborts.
      if (reads >= 2) {
        throw Object.assign(new Error("could not serialize access"), { code: "P2034" });
      }
      return playedFixture();
    });
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", wizardBody());

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Concurrent correction conflict" });
    // Bounded retry: three attempts total, then a clear failure.
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(3);
    // Nothing persisted: no audit row and no money moved.
    expect(prismaMock.matchResultCorrection.create).not.toHaveBeenCalled();
    expect(prismaMock.team.update).not.toHaveBeenCalled();
  });

  it("s5c: resolves the FF baseline from the IN-TX snapshot, not the stale outer read", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    const outer = playedFixture();
    outer.result.scores.home.ff = 5;
    outer.result.scores.away.ff = 3;
    const fresh = playedFixture();
    fresh.result.scores.home.ff = 2;
    fresh.result.scores.away.ff = 2;
    fresh.result.scores.home.winnings = 10_000;
    fresh.result.scores.away.winnings = 5_000;
    let findFirstCall = 0;
    prismaMock.fixture.findFirst.mockImplementation(async () =>
      findFirstCall++ === 0 ? outer : fresh,
    );
    stubMvpRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    // validBody omits `ff` → the FF MUST fall back to the IN-TX snapshot (2/2),
    // never the stale outer read (5/3).
    const res = await callRoute("PUT", validBody);
    expect(res.status).toBe(200);

    const scores = prismaMock.matchResult.update.mock.calls[0][0].data.scores;
    expect(scores.home.winnings).toBe(40_000); // ((2+2)/2 + 2) * 10k
    expect(scores.away.winnings).toBe(30_000); // ((2+2)/2 + 1) * 10k
    // The delta is measured against the in-tx baseline (10k/5k), not the outer one.
    const treasury = prismaMock.team.update.mock.calls.map((c) => c[0]);
    expect(treasury.some((c) => c.where.id === "t1" && c.data.treasury.increment === 30_000)).toBe(true);
    expect(treasury.some((c) => c.where.id === "t2" && c.data.treasury.increment === 25_000)).toBe(true);
  });

  it("RAU-122/s5b: PUT persists the wizard-INPUT inducements — input wins over the prior snapshot", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    // The played report carries the away side's prior inducement snapshot, but
    // the corrected payload supplies DIFFERENT wizard-input inducements. The
    // payload WINS: the prior snapshot is replaced, not copied forward.
    const played = playedFixture();
    played.result.scores.away.inducements = {
      budget: 150_000,
      cards: [{ name: "Mago", count: 1 }],
    };
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    stubMvpRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", {
      ...validBody,
      inducements: {
        home: { budget: 10_000, cards: [] },
        away: { budget: 25_000, cards: [] },
      },
    });
    expect(res.status).toBe(200);

    const updateArg = prismaMock.matchResult.update.mock.calls[0][0];
    // The payload's budget-only snapshot REPLACES the prior 150k Mago cart.
    expect(updateArg.data.scores.away.inducements).toEqual({ budget: 25_000, cards: [] });
    expect(updateArg.data.scores.home.inducements).toEqual({ budget: 10_000, cards: [] });
  });

  it("RAU-122/s5b: PUT resolves inducements PER SIDE — input wins on one side, the snapshot survives on the other", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    const played = playedFixture();
    played.result.scores.away.inducements = {
      budget: 150_000,
      cards: [{ name: "Mago", count: 1 }],
    };
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    stubMvpRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    // The payload supplies ONLY the home side (with real cards); away is omitted.
    const res = await callRoute("PUT", {
      ...validBody,
      inducements: { home: { budget: 40_000, cards: [{ name: "Chef", count: 1 }] } },
    });
    expect(res.status).toBe(200);

    const updateArg = prismaMock.matchResult.update.mock.calls[0][0];
    // home: the payload's real-card snapshot wins.
    expect(updateArg.data.scores.home.inducements).toEqual({
      budget: 40_000,
      cards: [{ name: "Chef", count: 1 }],
    });
    // away: the payload omits it → the prior cart survives untouched.
    expect(updateArg.data.scores.away.inducements).toEqual({
      budget: 150_000,
      cards: [{ name: "Mago", count: 1 }],
    });
  });

  it("RAU-122/s5b: PUT falls back to the prior per-side inducements when the payload omits them — a correction never drops the chips", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    // The played report already carries the away side's inducement snapshot
    // (persisted by the S3 close). A payload that OMITS inducements must KEEP
    // that snapshot (fallback), never drop it and never invent the other side.
    const played = playedFixture();
    played.result.scores.away.inducements = {
      budget: 150_000,
      cards: [{ name: "Mago", count: 1 }],
    };
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    stubMvpRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", validBody);
    expect(res.status).toBe(200);

    expect(prismaMock.matchResult.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scores: expect.objectContaining({
            away: expect.objectContaining({
              inducements: { budget: 150_000, cards: [{ name: "Mago", count: 1 }] },
            }),
          }),
        }),
      }),
    );
    // The correction never invents inducements for a side that had none.
    const updateArg = prismaMock.matchResult.update.mock.calls[0][0];
    expect(updateArg.data.scores.home).not.toHaveProperty("inducements");
  });

  it("RAU-122/s5b: PUT omits inducements for legacy rows with neither input nor snapshot (omit-if-absent)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    // A pre-S3 snapshot has no inducements keys at all AND the payload omits
    // them; the correction must not invent them (single-row pettyCash stays).
    prismaMock.fixture.findFirst.mockResolvedValue(playedFixture());
    stubMvpRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const res = await callRoute("PUT", validBody);
    expect(res.status).toBe(200);

    const updateArg = prismaMock.matchResult.update.mock.calls[0][0];
    expect(updateArg.data.scores.home).not.toHaveProperty("inducements");
    expect(updateArg.data.scores.away).not.toHaveProperty("inducements");
  });

  it("returns 409 when the league is finished — the champion is definitive (RAU-40)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    const played = playedFixture();
    played.league = { id: "l1", status: "finished", ownerId: "user-admin" };
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    const res = await callRoute("PUT", validBody);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "League is finished" });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("treats an out-of-range ff (0) as absent — no winnings recompute, no treasury movement", async () => {
    // An impossible attendance FF is not trustworthy: the correction must fall
    // back to the persisted baseline (none here) and move ZERO money instead of
    // recomputing from FF 0 against a KNOWN baseline.
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    const played = playedFixture();
    played.result.scores.home.winnings = 60_000;
    played.result.scores.away.winnings = 50_000;
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    stubMvpRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const body = structuredClone(validBody) as unknown as ResultPayload;
    body.home.ff = 0;
    body.away.ff = 0;
    const res = await callRoute("PUT", body);
    expect(res.status).toBe(200);

    const updateArg = prismaMock.matchResult.update.mock.calls[0][0];
    expect(updateArg.data.scores.home.winnings).toBe(60_000);
    expect(updateArg.data.scores.away.winnings).toBe(50_000);
    const treasury = prismaMock.team.update.mock.calls.map((c) => c[0]);
    expect(treasury.some((c) => c.where.id === "t1" && c.data.treasury.increment !== 0)).toBe(false);
    expect(treasury.some((c) => c.where.id === "t2" && c.data.treasury.increment !== 0)).toBe(false);
  });

  it("an out-of-range ff on ONE side blocks the recompute for BOTH (computeWinnings couples them)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    const played = playedFixture();
    played.result.scores.home.winnings = 60_000;
    played.result.scores.away.winnings = 50_000;
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    stubMvpRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const body = structuredClone(validBody) as unknown as ResultPayload;
    body.home.ff = 0; // impossible — treated as absent
    body.away.ff = 5; // valid on its own
    const res = await callRoute("PUT", body);
    expect(res.status).toBe(200);

    const updateArg = prismaMock.matchResult.update.mock.calls[0][0];
    expect(updateArg.data.scores.home.winnings).toBe(60_000);
    expect(updateArg.data.scores.away.winnings).toBe(50_000);
    const treasury = prismaMock.team.update.mock.calls.map((c) => c[0]);
    expect(treasury.some((c) => c.data.treasury.increment !== 0)).toBe(false);
  });

  it("treats the out-of-range attendance FFs 1 and 11 as absent (no recompute, no movement)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    const played = playedFixture();
    played.result.scores.home.winnings = 60_000;
    played.result.scores.away.winnings = 50_000;
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    stubMvpRolls();
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const body = structuredClone(validBody) as unknown as ResultPayload;
    body.home.ff = 1; // below the 2 minimum
    body.away.ff = 11; // above the 10 maximum
    const res = await callRoute("PUT", body);
    expect(res.status).toBe(200);

    const updateArg = prismaMock.matchResult.update.mock.calls[0][0];
    expect(updateArg.data.scores.home.winnings).toBe(60_000);
    expect(updateArg.data.scores.away.winnings).toBe(50_000);
    const treasury = prismaMock.team.update.mock.calls.map((c) => c[0]);
    expect(treasury.some((c) => c.data.treasury.increment !== 0)).toBe(false);
  });

  it("accepts the boundary attendance FFs 2 and 10 and recomputes exactly", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    const played = playedFixture();
    played.result.scores.home.winnings = 10_000;
    played.result.scores.away.winnings = 10_000;
    prismaMock.fixture.findFirst.mockResolvedValue(played);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });

    const body = wizardBody();
    body.home.ff = 2;
    body.away.ff = 10;
    const res = await callRoute("PUT", body);
    expect(res.status).toBe(200);

    const scores = prismaMock.matchResult.update.mock.calls[0][0].data.scores;
    // home: ((2+10)/2 + 2)*10k = 80k; away: ((10+2)/2 + 1)*10k = 70k.
    expect(scores.home.ff).toBe(2);
    expect(scores.away.ff).toBe(10);
    expect(scores.home.winnings).toBe(80_000);
    expect(scores.away.winnings).toBe(70_000);
  });
});

/** The extended wizard payload: additive fields over the legacy body (S1). */
function wizardBody(): ResultPayload {
  const body = structuredClone(validBody) as unknown as ResultPayload;
  body.home.ff = 5;
  body.away.ff = 3;
  body.home.fanRoll = 4;
  body.away.fanRoll = 2;
  body.home.mvp = { grantee: "hstar", nominations: [] };
  body.away.mvp = { grantee: "astar", nominations: [] };
  return body;
}

describe("POST /api/.../[fixtureId]/result — additive wizard contract (S1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubTransaction();
    requirePermissionMock.mockResolvedValue({ ok: false, status: 403, error: "Forbidden" });
    prismaMock.fixture.update.mockResolvedValue({ id: "f1" });
    prismaMock.matchResult.create.mockResolvedValue({ id: "r1" });
    prismaMock.league.findUnique.mockResolvedValue({ status: "started" });
    prismaMock.fixture.findMany.mockResolvedValue([]);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    randomMock.rollD3.mockReset();
    randomMock.rollD6.mockReset();
    randomMock.rollD16.mockReset();
  });

  it("accepts a direct mvp.grantee with no server roll and grants the ★4 PE", async () => {
    const res = await callRoute("POST", wizardBody());
    expect(res.status).toBe(200);
    const updates = prismaMock.player.updateMany.mock.calls.map((c) => c[0]);
    expect(updates.some((c) => c.where.rosterPlayerId === "hstar" && c.data.pe.increment === PE_MVP)).toBe(true);
    expect(updates.some((c) => c.where.rosterPlayerId === "astar" && c.data.pe.increment === PE_MVP)).toBe(true);
    expect(randomMock.rollD6).not.toHaveBeenCalled();
    expect(randomMock.rollD3).not.toHaveBeenCalled();
    expect(prismaMock.matchResult.create.mock.calls[0][0].data.scores.mvp).toEqual({ home: "hstar", away: "astar" });
  });

  it("returns 400 for a present-but-invalid grantee even with six nominations", async () => {
    const body = wizardBody();
    body.home.mvp = { grantee: "", nominations: ["p1", "p2", "p3", "p4", "p5", "p6"] };
    const res = await callRoute("POST", body);
    expect(res.status).toBe(400);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("returns 400 when no grantee is supplied and the home nomination count is not six", async () => {
    // RAU-122: an absent `mvp.grantee` falls back to the legacy path, which
    // requires exactly six nominations — any other count is rejected before the
    // transaction (nothing persisted). `validBody` (same payload, six
    // nominations) is proven to return 200, so the count is the only difference.
    const body = structuredClone(validBody);
    body.home.mvp.nominations = ["p1", "p2", "p3", "p4", "p5"]; // five, not six
    const res = await callRoute("POST", body);
    expect(res.status).toBe(400);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.matchResult.create).not.toHaveBeenCalled();
  });

  it("returns 400 when no grantee is supplied and the away nomination count is not six", async () => {
    const body = structuredClone(validBody);
    body.away.mvp.nominations = ["p3", "p4", "p5", "p6", "p7", "p8", "p9"]; // seven, not six
    const res = await callRoute("POST", body);
    expect(res.status).toBe(400);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.matchResult.create).not.toHaveBeenCalled();
  });

  it("computes winnings from the input FF (no 1D3) and applies the never-held-ball bonus", async () => {
    const res = await callRoute("POST", wizardBody());
    expect(res.status).toBe(200);
    expect(randomMock.rollD3).not.toHaveBeenCalled();
    // home: ((5+3)/2 + 2 + 0)*10000 = 60k; away: ((3+5)/2 + 1 + 0)*10000 = 50k.
    const scores = prismaMock.matchResult.create.mock.calls[0][0].data.scores;
    expect(scores.home.winnings).toBe(60_000);
    expect(scores.home.ff).toBe(5);
    expect(scores.home.neverHeld).toBe(false);
    expect(scores.away.winnings).toBe(50_000);
    const treasury = prismaMock.team.update.mock.calls.map((c) => c[0]);
    expect(treasury.some((c) => c.where.id === "t1" && c.data.treasury.increment === 60_000)).toBe(true);
    expect(treasury.some((c) => c.where.id === "t2" && c.data.treasury.increment === 50_000)).toBe(true);
    // Post-match dedicated-fans parity: home 1 + win + roll 4 → 2; away loss roll 2 stays 1.
    const fanWrites = prismaMock.team.updateMany.mock.calls.map((c) => c[0]);
    expect(fanWrites.some((c) => c.where.id === "t1" && c.data.coaching.dedicatedFans === 2)).toBe(true);
    expect(fanWrites.some((c) => c.where.id === "t2" && c.data.coaching.dedicatedFans === 1)).toBe(true);

    // Triangulate: neverHeld inverts heldBall → +10k bonus (home 70k).
    const neverHeld = wizardBody();
    neverHeld.home.neverHeld = true;
    const res2 = await callRoute("POST", neverHeld);
    expect(res2.status).toBe(200);
    const scores2 = prismaMock.matchResult.create.mock.calls[1][0].data.scores;
    expect(scores2.home.winnings).toBe(70_000);
    expect(scores2.home.neverHeld).toBe(true);
  });

  it("persists the permanent attribute resolved from the client 1D6 rolls", async () => {
    const body = wizardBody();
    body.home.casualties = [{ team: "away", rosterPlayerId: "av1" }];
    body.home.injuryRoll = [13]; // 13-14 → Permanente
    body.home.permanentRoll = [5]; // 5 → ag
    prismaMock.player.findMany.mockResolvedValue([
      { teamId: "t2", rosterPlayerId: "av1", injuries: [], alive: true },
    ]);
    const res = await callRoute("POST", body);
    expect(res.status).toBe(200);
    expect(randomMock.rollD16).not.toHaveBeenCalled();
    const write = prismaMock.player.updateMany.mock.calls
      .map((c) => c[0])
      .find((c) => c.where.rosterPlayerId === "av1" && c.data.injuries !== undefined);
    expect(write!.data.injuries[0]).toEqual({ kind: "permanent", attribute: "ag" });
    // Victims are grouped by the VICTIM's team: av1 lives on the away side.
    const scores = prismaMock.matchResult.create.mock.calls[0][0].data.scores;
    expect(scores.away.casualties[0].outcome).toEqual({ kind: "permanent", attribute: "ag" });
    expect(scores.away.injuryRoll).toEqual([13]);
    expect(scores.away.permanentRoll).toEqual([5]);
  });

  it("keeps the legacy 6-nomination payload accepted with server dice", async () => {
    stubFixedRolls();
    const res = await callRoute("POST", validBody);
    expect(res.status).toBe(200);
    expect(prismaMock.matchResult.create.mock.calls[0][0].data.scores.mvp).toEqual({ home: "p1", away: "p5" });
  });

  it("treats an out-of-range ff (0) as absent and falls back to the server-rolled attendance FF", async () => {
    // The legal attendance FF is 1D3 + dedicated fans (2..10). A crafted `ff: 0`
    // must NOT be honoured: the route falls back to its own roll exactly as if
    // the field were omitted.
    stubFixedRolls();
    const body = structuredClone(validBody) as unknown as ResultPayload;
    body.home.ff = 0;
    body.away.ff = 0;
    const res = await callRoute("POST", body);
    expect(res.status).toBe(200);
    const scores = prismaMock.matchResult.create.mock.calls[0][0].data.scores;
    // roll3 home 2 + dedicatedFans 1 = 3; roll3 away 1 + dedicatedFans 1 = 2.
    expect(scores.home.ff).toBe(3);
    expect(scores.away.ff).toBe(2);
    // The server rolled its own pre-match FF rather than trusting 0.
    expect(randomMock.rollD3).toHaveBeenCalledTimes(2);
    expect(scores.home.winnings).toBe(45_000);
  });
});

describe("POST /api/.../[fixtureId]/result — sparse roll payloads keep positions (s3b corrective)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubTransaction();
    requirePermissionMock.mockResolvedValue({ ok: false, status: 403, error: "Forbidden" });
    prismaMock.fixture.update.mockResolvedValue({ id: "f1" });
    prismaMock.matchResult.create.mockResolvedValue({ id: "r1" });
    prismaMock.league.findUnique.mockResolvedValue({ status: "started" });
    prismaMock.fixture.findMany.mockResolvedValue([]);
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.player.findMany.mockResolvedValue([]);
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(buildFixture());
    randomMock.rollD3.mockReset();
    randomMock.rollD6.mockReset();
    randomMock.rollD16.mockReset();
  });

  it("keeps a non-trailing 1D16 hole so a later client roll lands on its own victim", async () => {
    // Home causes TWO casualties (av1, av2) and away causes one (hv1). The user
    // filled ONLY the SECOND casualty's 1D16 → the wire payload is [null, 13].
    // A hole at a non-trailing index MUST survive parsing, or 13 shifts down onto
    // av1 (the wrong player) and av2 gets a server roll instead.
    const body = wizardBody();
    body.home.casualties = [
      { team: "away", rosterPlayerId: "av1" },
      { team: "away", rosterPlayerId: "av2" },
    ];
    body.away.casualties = [{ team: "home", rosterPlayerId: "hv1" }];
    body.home.injuryRoll = [null, 13] as unknown as number[];
    body.home.permanentRoll = [5];
    // Server 1D16 fills the two unset slots, in victim order: home av1 then away hv1.
    randomMock.rollD16.mockReturnValueOnce(2).mockReturnValueOnce(4);

    const res = await callRoute("POST", body);
    expect(res.status).toBe(200);

    const scores = prismaMock.matchResult.create.mock.calls[0][0].data.scores;
    const awayVictims = scores.away.casualties as {
      rosterPlayerId: string;
      outcome: { kind: string };
    }[];
    // The client 13 stays on the SECOND victim; index 0 keeps its server roll.
    expect(awayVictims.find((c) => c.rosterPlayerId === "av1")!.outcome.kind).toBe("bruise");
    expect(awayVictims.find((c) => c.rosterPlayerId === "av2")!.outcome.kind).toBe("permanent");
    expect(scores.home.casualties[0].outcome.kind).toBe("bruise");
    // Both server fallbacks ran (index 0 and the away slot); the client value did not.
    expect(randomMock.rollD16).toHaveBeenCalledTimes(2);
  });

  it("keeps a non-trailing 1D6 permanent hole so a later client roll lands on its own victim", async () => {
    // Home causes TWO permanent casualties; the user filled ONLY the SECOND 1D6.
    // The compressed permanent list is [null, 5] on the wire — a non-trailing hole.
    const body = wizardBody();
    body.home.casualties = [
      { team: "away", rosterPlayerId: "av1" },
      { team: "away", rosterPlayerId: "av2" },
    ];
    body.home.injuryRoll = [13, 13]; // both Permanente
    body.home.permanentRoll = [null, 5] as unknown as number[];
    // Only the first permanent victim needs a server 1D6 fallback → 3 → mv.
    randomMock.rollD6.mockReturnValueOnce(3);

    const res = await callRoute("POST", body);
    expect(res.status).toBe(200);

    const scores = prismaMock.matchResult.create.mock.calls[0][0].data.scores;
    const awayVictims = scores.away.casualties as {
      rosterPlayerId: string;
      outcome: { kind: string; attribute?: string };
    }[];
    expect(awayVictims.find((c) => c.rosterPlayerId === "av1")!.outcome).toEqual({
      kind: "permanent",
      attribute: "mv",
    });
    expect(awayVictims.find((c) => c.rosterPlayerId === "av2")!.outcome).toEqual({
      kind: "permanent",
      attribute: "ag",
    });
    expect(randomMock.rollD6).toHaveBeenCalledTimes(1);
  });
});

/**
 * Slice F fix C (verifier blocker): the legacy per-side resolution wizard
 * commits INCREMENTAL mutations per side — treasury +winnings
 * (`resolutionWinningsSeen`), dedicatedFans (`resolutionFanRoll`), injuries[]
 * appends (`resolutionCasualtiesDone`) — guarded only by its own in-tx
 * `matchResult` check. Once ANY side has taken wizard step ≥ 1, a result load
 * would pass the outer already-reported pre-check and DOUBLE-APPLY them, so
 * `POST /result` must reject with 409 and NO mutation. The wizard-progress
 * cursor (`LiveMatch.resolutionState`) is re-read INSIDE the result
 * `$transaction` — never as a read-then-write outside it. The reverse order
 * stays safe through the wizard's own in-tx `matchResult` guard (pin:
 * `lib/liveStore.wizard.test.ts` "rejects a finished match that is already
 * resolved (409)").
 */
describe("POST /api/.../[fixtureId]/result — legacy resolution-wizard interleave guard (slice F fix C)", () => {
  const wizardEmptySide = {
    step: "winnings",
    fansDone: false,
    fans: null,
    mvpConfirmed: false,
    mvpRolled: false,
    casualtiesDone: false,
    journeymenDone: false,
  };
  /** The cursor right after `resolutionWinningsSeen` moved home to "fans". */
  const wizardBegunState = {
    home: { ...wizardEmptySide, step: "fans" },
    away: { ...wizardEmptySide },
  };

  function fixtureWithLiveMatch(overrides: Record<string, unknown> = {}) {
    return buildFixture({
      liveMatch: {
        id: "lm-1",
        half: 2,
        turnNumber: 8,
        finishedAt: new Date("2026-01-15T12:00:00.000Z"),
        ...overrides,
      },
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    stubTransaction();
    requirePermissionMock.mockResolvedValue({ ok: false, status: 403, error: "Forbidden" });
    prismaMock.fixture.update.mockResolvedValue({ id: "f1" });
    prismaMock.matchResult.create.mockResolvedValue({ id: "r1" });
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.league.findUnique.mockResolvedValue({ status: "started" });
    prismaMock.fixture.findMany.mockResolvedValue([]);
  });

  it("rejects the result load once the legacy wizard committed step ≥ 1 (409, treasury/injuries[] unchanged)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(fixtureWithLiveMatch());
    // `resolutionWinningsSeen` ran: home is at step "fans" and its treasury
    // winnings are already collected — the wizard HAS begun.
    prismaMock.liveMatch.findUnique.mockResolvedValue({ resolutionState: wizardBegunState });

    const res = await callRoute("POST", validBody);

    expect(res.status).toBe(409);
    // No mutation of ANY kind (mirrors the existing 409 no-re-award pins):
    // no report, no scores, no treasury, no PE, no injuries[], no live writes.
    expect(prismaMock.matchResult.create).not.toHaveBeenCalled();
    expect(prismaMock.fixture.update).not.toHaveBeenCalled();
    expect(prismaMock.team.update).not.toHaveBeenCalled();
    expect(prismaMock.team.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.player.createMany).not.toHaveBeenCalled();
    expect(prismaMock.player.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.liveEvent.createMany).not.toHaveBeenCalled();
    // Only the no-op row lock ran, inside the transaction that rolls back.
    expect(prismaMock.liveMatch.updateMany.mock.calls).toEqual([
      [{ where: { id: "lm-1" }, data: { seq: { increment: 0 } } }],
    ]);
  });

  it("rejects on ANY begun side / later step (triangulate: away deep in the wizard with applied fans + injuries)", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(fixtureWithLiveMatch());
    prismaMock.liveMatch.findUnique.mockResolvedValue({
      resolutionState: {
        home: { ...wizardEmptySide },
        away: {
          ...wizardEmptySide,
          step: "casualties",
          fansDone: true,
          fans: { roll: 4, before: 1, after: 2, direction: "up" },
          mvpConfirmed: true,
          mvpRolled: true,
          casualtiesDone: true,
        },
      },
    });

    const res = await callRoute("POST", validBody);

    expect(res.status).toBe(409);
    expect(prismaMock.matchResult.create).not.toHaveBeenCalled();
    expect(prismaMock.team.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.player.updateMany).not.toHaveBeenCalled();
  });

  it("the legitimate V2 closure (wizard never began) still loads; the cursor is read through the TX handle", async () => {
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    prismaMock.fixture.findFirst.mockResolvedValue(fixtureWithLiveMatch());
    stubFixedRolls();

    const res = await callRoute("POST", validBody);

    expect(res.status).toBe(200);
    // The wizard-progress cursor is read through the tx handle inside the ONE
    // result transaction (atomic with the writes it guards).
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.liveMatch.findUnique).toHaveBeenCalledTimes(1);
    expect(prismaMock.matchResult.create).toHaveBeenCalledTimes(1);
  });

  it("source pin: the wizard-progress guard reads through `tx.liveMatch`, never as a read-then-write outside the transaction", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const content = readFileSync(path.join(dir, "route.ts"), "utf8");

    expect(content).toContain("tx.liveMatch.findUnique");
    expect(content).not.toMatch(/prisma\.liveMatch\.findUnique/);
    // The rejection is a 409 (never a silent pass or a 500).
    expect(content).toMatch(/ResolutionStartedError[\s\S]{0,400}status: 409/);
  });
});

describe("POST /api/.../[fixtureId]/result — closing-phase MVP gate", () => {
  function finishedLiveFixture(pendingResolution: unknown) {
    prismaMock.liveMatch.findUnique.mockResolvedValue({ resolutionState: null, pendingResolution });
    return buildFixture({
      liveMatch: {
        id: "lm-1",
        status: "finished",
        half: 2,
        turnNumber: 8,
        finishedAt: new Date("2026-01-15T12:00:00.000Z"),
        pendingResolution,
      },
    });
  }
  const draw = (playerId: string) => ({ playerId, roll: 1 });

  beforeEach(() => {
    vi.clearAllMocks();
    stubTransaction();
    authMock.mockResolvedValue({ user: { id: "user-admin" } });
    requirePermissionMock.mockResolvedValue({ ok: false, status: 403, error: "Forbidden" });
    prismaMock.fixture.update.mockResolvedValue({ id: "f1" });
    prismaMock.matchResult.create.mockResolvedValue({ id: "r1" });
    prismaMock.player.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.liveEvent.aggregate.mockResolvedValue({ _max: { seq: 7 } });
    prismaMock.league.findUnique.mockResolvedValue({ status: "started" });
    prismaMock.fixture.findMany.mockResolvedValue([]);
    stubFixedRolls();
  });

  it("does not save when a side draws between the first read and the transaction", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(finishedLiveFixture(null));
    prismaMock.liveMatch.findUnique.mockResolvedValue({
      resolutionState: null,
      pendingResolution: { mvpDraws: { home: draw("late-draw") } },
    });

    const res = await callRoute("POST", validBody);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "The MVP draw changed, reload the match" });
    expect(prismaMock.matchResult.create).not.toHaveBeenCalled();
    // The live row is locked before that re-read, so a later draw has to wait.
    expect(prismaMock.liveMatch.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      prismaMock.liveMatch.findUnique.mock.invocationCallOrder[0],
    );
  });

  it("always moves the live row past the value it locked, so a waiting draw fails", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(finishedLiveFixture(null));
    // The row sits above the last event seq (7), where the two mvp events end at 9.
    prismaMock.liveMatch.findUnique.mockResolvedValue({
      seq: 9,
      resolutionState: null,
      pendingResolution: null,
    });

    const res = await callRoute("POST", {
      ...validBody,
      home: { ...validBody.home, mvp: { grantee: "client-home" } },
      away: { ...validBody.away, mvp: { grantee: "client-away" } },
    });

    expect(res.status).toBe(200);
    expect(prismaMock.liveMatch.updateMany).toHaveBeenLastCalledWith({
      where: { id: "lm-1" },
      data: { seq: 10 },
    });
  });

  it("does not save the report while only one side has drawn", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(
      finishedLiveFixture({ mvpDraws: { home: draw("journeyman-1") } }),
    );

    const res = await callRoute("POST", validBody);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Both teams must draw their MVP first" });
    expect(prismaMock.matchResult.create).not.toHaveBeenCalled();
  });

  // The classic report wizard has no draw step: until someone uses the closing
  // phase, a finished live match is reported exactly as before it existed.
  it.each([
    ["no pending resolution", null],
    ["a legacy MVP preview", { mvp: { home: "preview-home", away: "preview-away" } }],
  ])("keeps the classic report when nobody has drawn (%s)", async (_label, pendingResolution) => {
    const fixture = finishedLiveFixture(pendingResolution) as ReturnType<typeof buildFixture> & {
      liveMatch: object;
    };
    prismaMock.fixture.findFirst.mockResolvedValue({
      ...fixture,
      liveMatch: {
        ...fixture.liveMatch,
        events: [{ payload: { home: { total: 7 }, away: { total: 5 } } }],
      },
    });
    randomMock.rollD6.mockReset();
    randomMock.rollD6.mockReturnValue(4);

    const res = await callRoute("POST", {
      ...validBody,
      home: { ...validBody.home, ff: 3, fanRoll: 1, mvp: { grantee: "client-home" } },
      away: { ...validBody.away, ff: 2, fanRoll: 2, mvp: { grantee: "client-away" } },
    });

    expect(res.status).toBe(200);
    const scores = prismaMock.matchResult.create.mock.calls[0][0].data.scores;
    expect(scores.mvp).toEqual({ home: "client-home", away: "client-away" });
    expect([scores.home.ff, scores.away.ff]).toEqual([3, 2]);
    expect([scores.home.fanRoll, scores.away.fanRoll]).toEqual([1, 2]);
  });

  const drawnBoth = {
    mvpDraws: { home: draw("drawn-home"), away: draw("drawn-away") },
    mvp: { home: "drawn-home", away: "drawn-away" },
  };
  const recorded = {
    payload: { home: { base: 5, dice: 2, total: 7 }, away: { base: 2, dice: 3, total: 5 } },
  };
  const savedScores = () => prismaMock.matchResult.create.mock.calls[0][0].data.scores;

  function drawnFixtureWith(events: unknown[]) {
    const fixture = finishedLiveFixture(drawnBoth) as ReturnType<typeof buildFixture> & {
      liveMatch: object;
    };
    return { ...fixture, liveMatch: { ...fixture.liveMatch, events } };
  }

  it("records each team's fans before the post-match roll, to tell the change", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(drawnFixtureWith([recorded]));

    const res = await callRoute("POST", validBody);

    expect(res.status).toBe(200);
    // Both fixture teams start with one dedicated fan.
    expect(savedScores().home.fansBefore).toBe(1);
    expect(savedScores().away.fansBefore).toBe(1);
  });

  it("takes both attendance fan factors from the recorded pre-match roll", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(drawnFixtureWith([recorded]));

    const res = await callRoute("POST", {
      ...validBody,
      home: { ...validBody.home, ff: 2 },
      away: { ...validBody.away, ff: 2 },
    });

    expect(res.status).toBe(200);
    expect(savedScores().home.ff).toBe(7);
    expect(savedScores().away.ff).toBe(5);
  });

  it("rolls the post-match fan die on the server, ignoring the client's", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(drawnFixtureWith([recorded]));
    randomMock.rollD6.mockReset();
    randomMock.rollD6.mockReturnValue(4);

    const res = await callRoute("POST", {
      ...validBody,
      home: { ...validBody.home, fanRoll: 1 },
      away: { ...validBody.away, fanRoll: 1 },
    });

    expect(res.status).toBe(200);
    expect(savedScores().home.fanRoll).toBe(4);
    expect(savedScores().away.fanRoll).toBe(4);
  });

  it("never hands a captured 1D6 to a casualty the server rolled", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(drawnFixtureWith([recorded]));
    // The home casualty is pending and the server rolls it permanent (13); the
    // away one was captured permanent with its 1D6 (5).
    randomMock.rollD16.mockReturnValue(13);
    randomMock.rollD6.mockReset();
    randomMock.rollD6.mockReturnValue(1);

    const res = await callRoute("POST", {
      ...validBody,
      home: {
        ...validBody.home,
        casualties: [{ team: "away", rosterPlayerId: "a1" }],
        injuryRoll: [null],
        permanentRoll: [],
      },
      away: {
        ...validBody.away,
        casualties: [{ team: "home", rosterPlayerId: "h1" }],
        injuryRoll: [13],
        permanentRoll: [5],
      },
    });

    expect(res.status).toBe(200);
    // Rolls are persisted under the victim's team.
    expect(savedScores().away.permanentRoll).toEqual([1]);
    expect(savedScores().home.permanentRoll).toEqual([5]);
  });

  it("saves the drawn grantees, journeymen included, ignoring whatever the client sent", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(
      finishedLiveFixture({
        mvpDraws: { home: draw("journeyman-1"), away: draw("drawn-away") },
        mvp: { home: "journeyman-1", away: "drawn-away" },
      }),
    );
    const withoutMvp = {
      ...validBody,
      home: { ...validBody.home, mvp: undefined },
      away: { ...validBody.away, mvp: { grantee: "client-pick" } },
    };

    const res = await callRoute("POST", withoutMvp);

    expect(res.status).toBe(200);
    expect(prismaMock.matchResult.create.mock.calls[0][0].data.scores.mvp).toEqual({
      home: "journeyman-1",
      away: "drawn-away",
    });
  });
});
