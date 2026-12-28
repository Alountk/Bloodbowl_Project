import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const isAuthEnabledMock = vi.hoisted(() => vi.fn());
const rollD6Mock = vi.hoisted(() => vi.fn());
const rollD3Mock = vi.hoisted(() => vi.fn());
const prismaMock = vi.hoisted(() => ({
  fixture: { findFirst: vi.fn(), count: vi.fn() },
  league: { findFirst: vi.fn() },
  team: { findMany: vi.fn() },
  player: { findMany: vi.fn(), createMany: vi.fn() },
  liveMatch: { findFirst: vi.fn() },
  liveEvent: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
}));

const consentLiveMatchMock = vi.hoisted(() => vi.fn());
const retractLiveConsentMock = vi.hoisted(() => vi.fn());
const beginLiveMatchMock = vi.hoisted(() => vi.fn());
const applyTransitionMock = vi.hoisted(() => vi.fn());
const liveMatchRowToStateMock = vi.hoisted(() => vi.fn());
const pauseLiveMatchMock = vi.hoisted(() => vi.fn());
const resumeLiveMatchMock = vi.hoisted(() => vi.fn());
const proposeConcedeLiveMatchMock = vi.hoisted(() => vi.fn());
const declineConcedeLiveMatchMock = vi.hoisted(() => vi.fn());
const acceptConcedeLiveMatchMock = vi.hoisted(() => vi.fn());
const rollLiveMvpMock = vi.hoisted(() => vi.fn());
const resolveLiveMatchMock = vi.hoisted(() => vi.fn());
const nominateMvpLiveMatchMock = vi.hoisted(() => vi.fn());
const drawLiveMvpMock = vi.hoisted(() => vi.fn());
const hireJourneymanLiveMatchMock = vi.hoisted(() => vi.fn());
const purchaseInducementsLiveMatchMock = vi.hoisted(() => vi.fn());
const confirmInducementsLiveMatchMock = vi.hoisted(() => vi.fn());
const recordPreMatchDieLiveMatchMock = vi.hoisted(() => vi.fn());
const chooseKickerLiveMatchMock = vi.hoisted(() => vi.fn());
const recordPrayerRollsLiveMatchMock = vi.hoisted(() => vi.fn());
const checkPreMatchLineupMock = vi.hoisted(() => vi.fn());
const acknowledgeEventLiveMatchMock = vi.hoisted(() => vi.fn());
const liveEventRowToDtoMock = vi.hoisted(() => vi.fn((row: Record<string, unknown>) => ({
  seq: row.seq,
  kind: row.kind,
  side: row.side ?? null,
  playerRosterId: row.playerRosterId ?? null,
  half: row.half,
  turnNumber: row.turnNumber,
  payload: row.payload ?? {},
  at: new Date((row.createdAt as Date) ?? 0).getTime(),
  ackStatus: row.ackStatus ?? "pending",
  ackAt: null,
  ackedBy: null,
})));

const hubMock = vi.hoisted(() => ({
  subscribe: vi.fn(),
  publish: vi.fn(),
  unsubscribe: vi.fn(),
  startTicking: vi.fn(),
  stopTicking: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: authMock }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/auth-mode", () => ({ isAuthEnabled: isAuthEnabledMock }));
// Server-owned dice are deterministic under the mocked random so the route's
// fabricate-body-rolls test can assert the kickoff dice derive from the server.
vi.mock("@/lib/random", () => ({ rollD6: rollD6Mock, rollD3: rollD3Mock }));
vi.mock("@/lib/liveHub", () => ({
  liveHub: hubMock,
}));
// The route's store calls are mocked so POST cases control guard/transition
// outcomes; the route's own pure-transition mapping (lib/liveMatch) stays real.
vi.mock("@/lib/liveStore", () => ({
  consentLiveMatch: consentLiveMatchMock,
  retractLiveConsent: retractLiveConsentMock,
  beginLiveMatch: beginLiveMatchMock,
  applyTransition: applyTransitionMock,
  liveMatchRowToState: liveMatchRowToStateMock,
  pauseLiveMatch: pauseLiveMatchMock,
  resumeLiveMatch: resumeLiveMatchMock,
  proposeConcedeLiveMatch: proposeConcedeLiveMatchMock,
  declineConcedeLiveMatch: declineConcedeLiveMatchMock,
  acceptConcedeLiveMatch: acceptConcedeLiveMatchMock,
  acknowledgeEventLiveMatch: acknowledgeEventLiveMatchMock,
  liveEventRowToDto: liveEventRowToDtoMock,
  rollLiveMvp: rollLiveMvpMock,
  drawLiveMvp: drawLiveMvpMock,
  resolveLiveMatch: resolveLiveMatchMock,
  nominateMvpLiveMatch: nominateMvpLiveMatchMock,
  hireJourneymanLiveMatch: hireJourneymanLiveMatchMock,
  purchaseInducements: purchaseInducementsLiveMatchMock,
  confirmInducements: confirmInducementsLiveMatchMock,
  checkPreMatchLineup: checkPreMatchLineupMock,
  recordPreMatchDie: recordPreMatchDieLiveMatchMock,
  chooseKicker: chooseKickerLiveMatchMock,
  recordPrayerRolls: recordPrayerRollsLiveMatchMock,
}));

import { GET, POST } from "./route";
import { journeymanName } from "@/lib/journeymen";

/** A started-league fixture with both team owners set (coach-home / coach-away). */
function startedFixture(id: string, leagueId: string): Record<string, unknown> {
  return {
    id,
    leagueId,
    round: 1,
    homeTeamId: "home-t",
    awayTeamId: "away-t",
    createdAt: new Date().toISOString(),
    scheduledAt: new Date().toISOString(),
    winnerId: null,
    homeScore: null,
    awayScore: null,
    result: null,
    homeTeam: { userId: "coach-home" },
    awayTeam: { userId: "coach-away" },
    league: {
      ownerId: "owner-1",
      status: "started",
      turnClockEnabled: true,
      turnClockSeconds: 240 as const,
      teams: [{ userId: "coach-home" }, { userId: "coach-away" }],
    },
  };
}

/** A pending first-consent LiveMatch row as prisma would return it. */
function pendingRow(seq: number): Record<string, unknown> {
  return {
    id: "lm-1",
    fixtureId: "f-1",
    status: "pending",
    half: 1,
    turnNumber: 1,
    activeSide: "home",
    homeConsented: true,
    awayConsented: false,
    startedAt: null,
    homeTurnMs: 0,
    awayTurnMs: 0,
    homeScore: 0,
    awayScore: 0,
    seq,
    paused: false,
    clockStartedAt: null,
    finishedAt: null,
  };
}

/** A ready LiveMatch row (both consented). */
function readyRow(seq: number): Record<string, unknown> {
  return {
    id: "lm-1",
    fixtureId: "f-1",
    status: "ready",
    half: 1,
    turnNumber: 1,
    activeSide: "home",
    homeConsented: true,
    awayConsented: true,
    startedAt: null,
    homeTurnMs: 0,
    awayTurnMs: 0,
    homeScore: 0,
    awayScore: 0,
    seq,
    paused: false,
    clockStartedAt: null,
    finishedAt: null,
    // Weather and kick toss recorded, so `begin` is not blocked by them.
    preMatch: { weatherDice: { home: 3, away: 4 }, kickDice: { home: 5, away: 2 }, kicking: "away" },
  };
}

/** Matches what `liveMatchRowToState` returns (epoch ms, ISO→number). */
const readyState = {
  seq: 2,
  status: "ready" as const,
  half: 1,
  turnNumber: 1,
  activeSide: "home" as const,
  homeConsented: true,
  awayConsented: true,
  startedAt: null,
  homeTurnMs: 0,
  awayTurnMs: 0,
  homeScore: 0,
  awayScore: 0,
  paused: false,
  clockStartedAt: null,
  finishedAt: null,
  events: [],
};

const liveState = {
  ...readyState,
  status: "live" as const,
  startedAt: 1000,
  clockStartedAt: 1000,
};

function liveView(overrides: Record<string, unknown> = {}) {
  return {
    seq: 3,
    status: "live",
    half: 1,
    turnNumber: 1,
    activeSide: "home",
    homeConsented: true,
    awayConsented: true,
    viewerSide: null,
    startedAt: 1000,
    elapsed: 0,
    homeTurnMs: 0,
    awayTurnMs: 0,
    paused: false,
    homeScore: 0,
    awayScore: 0,
    finishedAt: null,
    ...overrides,
  };
}

function authSession(id: string) {
  return { user: { id } };
}

function setUpAllowed(overrides: Partial<Record<string, unknown>> = {}) {
  isAuthEnabledMock.mockReturnValue(true);
  authMock.mockResolvedValue(authSession("coach-home"));
  prismaMock.fixture.findFirst.mockResolvedValue({ ...startedFixture("f-1", "lg-1"), ...overrides });
  prismaMock.liveMatch.findFirst.mockResolvedValue(null);
}

describe("GET .../live — read gate (unchanged shape)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    authMock.mockResolvedValue(authSession("owner-1"));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(null);
    // Both teams have a played match by default (the Expensive Mistake rolls).
    prismaMock.fixture.count.mockResolvedValue(1);
    hubMock.subscribe.mockReturnValue(hubMock.unsubscribe);
  });

  it("returns 401 in both auth modes without a session", async () => {
    authMock.mockResolvedValue(null);
    prismaMock.fixture.findFirst.mockResolvedValue(null);
    const res = await GET(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live"),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(401);
  });

  it("returns 404 for a foreign/unknown league or fixture", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(null);
    prismaMock.liveMatch.findFirst.mockResolvedValue(null);
    const res = await GET(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live"),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(404);
    expect(hubMock.subscribe).not.toHaveBeenCalled();
  });

  it("returns 200 and subscribes for an authenticated owner/member", async () => {
    const res = await GET(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live"),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(hubMock.subscribe).toHaveBeenCalled();
  });
});

describe("GET .../live — snapshot carries the persistent state + per-viewer viewerSide (D19)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    authMock.mockResolvedValue(authSession("coach-home"));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    liveMatchRowToStateMock.mockReturnValue({ ...liveState, events: [] });
    prismaMock.liveEvent.findMany.mockResolvedValue([]);
    hubMock.subscribe.mockReturnValue(hubMock.unsubscribe);
  });

  it("emits the persisted live state and the viewer's side in the snapshot frame", async () => {
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...pendingRow(5),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue({ ...liveState, seq: 5, events: [] });
    const res = await GET(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live"),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("event: snapshot");
    expect(first).toContain('"seq":5');
    // D19: the snapshot carries the home coach's side.
    expect(first).toContain('"viewerSide":"home"');
    await reader.cancel().catch(() => {});
  });

  it("loads the persisted events and streams only DISPLAY kinds in the snapshot (reload+filter, LM-16)", async () => {
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...pendingRow(5),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue({ ...liveState, seq: 5, events: [] });
    prismaMock.liveEvent.findMany.mockResolvedValue([
      {
        seq: 1,
        kind: "start",
        side: null,
        playerRosterId: null,
        half: 1,
        turnNumber: 1,
        payload: {},
        createdAt: new Date(1000),
      },
      {
        seq: 4,
        kind: "requestTurn",
        side: "away",
        playerRosterId: null,
        half: 1,
        turnNumber: 3,
        payload: {},
        createdAt: new Date(4000),
      },
      {
        seq: 5,
        kind: "turn",
        side: null,
        playerRosterId: null,
        half: 1,
        turnNumber: 3,
        payload: {},
        createdAt: new Date(5000),
      },
      {
        seq: 6,
        kind: "turnStart",
        side: "away",
        playerRosterId: null,
        half: 1,
        turnNumber: 4,
        payload: {},
        createdAt: new Date(6000),
      },
    ]);

    const res = await GET(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live"),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    // The snapshot timeline is loaded from the persisted LiveEvent rows and
    // filtered through `isDisplayEvent` (LM-16): `start` appears, but the
    // `turn`/`turnStart`/`requestTurn` rows are excluded from the feed DTO.
    expect(prismaMock.liveEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { liveMatchId: "lm-1" }, orderBy: { seq: "asc" } }),
    );
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain('"kind":"start"');
    expect(first).toContain('"at":1000');
    // The display filter drops turn-family kinds from the snapshot feed.
    expect(first).not.toContain('"kind":"requestTurn"');
    expect(first).not.toContain('"kind":"turn"');
    expect(first).not.toContain('"kind":"turnStart"');
    await reader.cancel().catch(() => {});
  });

  it("streams legacy `{}`/`{band}` payloads verbatim so they render as fallback rows (LM-6)", async () => {
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...pendingRow(5),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue({ ...liveState, seq: 5, events: [] });
    // Pre-S1 persisted rows: a foul with `{}` and a casualty with only `{ band }`.
    prismaMock.liveEvent.findMany.mockResolvedValue([
      {
        seq: 2,
        kind: "foul",
        side: "home",
        playerRosterId: "p1",
        half: 1,
        turnNumber: 2,
        payload: {},
        createdAt: new Date(2000),
      },
      {
        seq: 3,
        kind: "casualty",
        side: "home",
        playerRosterId: "p3",
        half: 1,
        turnNumber: 2,
        payload: { band: "mng" },
        createdAt: new Date(3000),
      },
    ]);

    const res = await GET(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live"),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    // Legacy payloads pass through unchanged (fallback client rows, no error).
    expect(first).toContain('"kind":"foul"');
    expect(first).toContain('"payload":{}');
    expect(first).toContain('"kind":"casualty"');
    expect(first).toContain('"payload":{"band":"mng"}');
    await reader.cancel().catch(() => {});
  });

  it("starts the unified-clock ticker for a live match (no onClockExpired seam)", async () => {
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...pendingRow(5),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue({ ...liveState, seq: 5, events: [] });
    const res = await GET(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live"),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    // The ticker is started with the unified-clock snapshot (no expiry callback).
    expect(hubMock.startTicking).toHaveBeenCalledWith("f-1", expect.objectContaining({ activeSide: "home", status: "live" }));
    // The second argument (previously onClockExpired) is no longer passed.
    expect(hubMock.startTicking.mock.calls[0].length).toBe(2);
    await res.body!.getReader().cancel().catch(() => {});
  });
});

describe("GET .../live — grace wiring (LM-7)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveEvent.findMany.mockResolvedValue([]);
    hubMock.subscribe.mockReturnValue(hubMock.unsubscribe);
  });

  it("resumes a paused match when the active coach reconnects (identity = user cookie)", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    const pausedRow = { ...readyRow(5), paused: true, clockStartedAt: null, homeTurnMs: 1000 };
    prismaMock.liveMatch.findFirst.mockResolvedValue(pausedRow);
    liveMatchRowToStateMock.mockReturnValue({ ...liveState, paused: true, clockStartedAt: null, homeTurnMs: 1000 });
    resumeLiveMatchMock.mockResolvedValue(undefined);

    const res = await GET(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live"),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );

    expect(res.status).toBe(200);
    expect(resumeLiveMatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ fixtureId: "f-1" }),
      expect.anything(),
    );
    await res.body!.getReader().cancel().catch(() => {});
  });

  it("does NOT resume for a spectator reconnect (not the active coach)", async () => {
    authMock.mockResolvedValue(authSession("coach-away")); // away is NOT active (home is)
    const pausedRow = { ...readyRow(5), paused: true, clockStartedAt: null, homeTurnMs: 1000 };
    prismaMock.liveMatch.findFirst.mockResolvedValue(pausedRow);
    liveMatchRowToStateMock.mockReturnValue({ ...liveState, paused: true, clockStartedAt: null, homeTurnMs: 1000 });

    const res = await GET(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live"),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );

    expect(res.status).toBe(200);
    expect(resumeLiveMatchMock).not.toHaveBeenCalled();
    const subscribeArg = hubMock.subscribe.mock.calls[0][0];
    expect(subscribeArg.activeCoachId).toBe("coach-home");
    await res.body!.getReader().cancel().catch(() => {});
  });
});

describe("GET .../live — live fan-out streams post-snapshot hub publishes (no reload)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    isAuthEnabledMock.mockReturnValue(true);
    authMock.mockResolvedValue(authSession("coach-home"));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...pendingRow(5),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue({ ...liveState, seq: 5, events: [] });
    prismaMock.liveEvent.findMany.mockResolvedValue([]);
    hubMock.subscribe.mockReturnValue(hubMock.unsubscribe);
  });
  afterEach(() => vi.useRealTimers());

  it("drains the pending queue on a flush interval so a live turn flip reaches the client", async () => {
    const res = await GET(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live"),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("event: snapshot");

    // A hub publish arrives AFTER the snapshot (the other coach's "Dar el turno").
    const subscriber = hubMock.subscribe.mock.calls[0][0].subscriber;
    subscriber.notify({
      seq: 6,
      status: "live",
      half: 1,
      turnNumber: 2,
      activeSide: "away",
      homeConsented: true,
      awayConsented: true,
      viewerSide: null,
      startedAt: 1000,
      elapsed: 0,
      homeTurnMs: 0,
      awayTurnMs: 0,
      paused: false,
      homeScore: 0,
      awayScore: 0,
      finishedAt: null,
      events: [
        { seq: 6, kind: "turn", side: null, playerRosterId: null, half: 1, turnNumber: 2, payload: {}, at: 2000 },
        { seq: 7, kind: "turnStart", side: "away", playerRosterId: null, half: 1, turnNumber: 2, payload: {}, at: 2000 },
      ],
    });

    // The periodic flush drains the gap queue → the OTHER coach sees the flip.
    await vi.advanceTimersByTimeAsync(250);
    const second = new TextDecoder().decode((await reader.read()).value);
    expect(second).toContain("event: event");
    expect(second).toContain('"activeSide":"away"');
    expect(second).toContain('"turnNumber":2');
    await reader.cancel();
  });
});

describe("POST .../live — control gate", () => {
  beforeEach(() => vi.clearAllMocks());

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("returns 401 without a session (both auth modes)", async () => {
    authMock.mockResolvedValue(null);
    prismaMock.fixture.findFirst.mockResolvedValue(null);
    const res = await POST(req({ type: "consent", side: "home" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(401);
  });

  it("returns 404 for a foreign/unknown league in control", async () => {
    authMock.mockResolvedValue(authSession("guest"));
    prismaMock.fixture.findFirst.mockResolvedValue(null);
    const res = await POST(req({ type: "consent", side: "home" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(404);
  });

  it("returns 403 for a league member who is a spectator (not a fixture coach or admin)", async () => {
    setUpAllowed();
    authMock.mockResolvedValue(authSession("member-spectator"));
    prismaMock.fixture.findFirst.mockResolvedValue({
      ...startedFixture("f-1", "lg-1"),
      homeTeam: { userId: "coach-home" },
      awayTeam: { userId: "coach-away" },
      league: {
        ownerId: "owner-1",
        status: "started",
        turnClockEnabled: true,
        turnClockSeconds: 240,
        teams: [{ userId: "coach-home" }, { userId: "coach-away" }, { userId: "member-spectator" }],
      },
    });
    const res = await POST(req({ type: "consent", side: "home" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(403);
    expect(consentLiveMatchMock).not.toHaveBeenCalled();
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("returns 409 on a finished league — no control command incl. concede (RAU-40)", async () => {
    setUpAllowed();
    authMock.mockResolvedValue(authSession("coach-home"));
    prismaMock.fixture.findFirst.mockResolvedValue({
      ...startedFixture("f-1", "lg-1"),
      league: {
        ownerId: "owner-1",
        status: "finished",
        turnClockEnabled: true,
        turnClockSeconds: 240 as const,
        teams: [{ userId: "coach-home" }, { userId: "coach-away" }],
      },
    });
    const res = await POST(req({ type: "concedeRespond", accept: true }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "League is finished" });
    expect(acceptConcedeLiveMatchMock).not.toHaveBeenCalled();
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });
});

describe("POST .../live — consent/retract/begin command handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    authMock.mockResolvedValue(authSession("coach-home"));
  });

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  /** A full 11-player human roster (no Player rows → all available). */
  const roster11 = Array.from({ length: 11 }, (_, i) => ({
    id: `p${i + 1}`,
    name: `Jugador ${i + 1}`,
    positionalKey: "lineman",
  }));

  it("wires the per-side journeymen into the begin kickoff input (RAU-13)", async () => {
    beginLiveMatchMock.mockResolvedValue({ seq: 3, view: liveView({ status: "live", viewerSide: "home" }) });
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(readyRow(2));
    rollD6Mock.mockReturnValue(1);
    rollD3Mock.mockReturnValue(1);
    // Home fields 10 available → 1 journeyman; away fields 11 → none.
    const roster10 = roster11.slice(0, 10);
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", treasury: 234000, coaching: { dedicatedFans: 2 }, raceId: "human", roster: roster10 },
      { id: "away-t", startingTreasury: 550_000, treasury: 500000, coaching: { dedicatedFans: 1 }, raceId: "human", roster: roster11 },
    ]);
    prismaMock.player.findMany.mockResolvedValue(
      roster10.map((e) => ({
        teamId: "home-t",
        rosterPlayerId: e.id,
        name: e.name,
        positionalKey: e.positionalKey,
        pe: 0,
        skills: [],
        injuries: [],
        alive: true,
        missNextMatch: false,
        valueBonus: 0,
      })),
    );

    const res = await POST(req({ type: "begin" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);

    const kickoff = beginLiveMatchMock.mock.calls[0][0].kickoff;
    // The journeyman name matches the fixture-GET derivation exactly: the same
    // seeded name for the same team + index + used roster names.
    const expectedName = journeymanName(
      "home-t",
      "human",
      1,
      new Set(roster10.map((e) => e.name)),
    );
    expect(kickoff.journeymen.home).toEqual({ count: 1, names: [expectedName] });
    expect(kickoff.journeymen.home.names[0]).not.toBe("Novato 1");
    expect(kickoff.journeymen.away).toBeUndefined();
  });

  // Expensive Mistakes rolls against the gold the team really holds, which for
  // a new team is its unspent starting treasury (the delta column is 0).
  it("hands the spendable treasury to the kickoff, not the raw delta", async () => {
    beginLiveMatchMock.mockResolvedValue({ seq: 3, view: liveView({ status: "live", viewerSide: "home" }) });
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(readyRow(2));
    rollD6Mock.mockReturnValue(1);
    rollD3Mock.mockReturnValue(1);
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", startingTreasury: 1_000_000, treasury: 0, coaching: null, raceId: "human", roster: roster11 },
      { id: "away-t", startingTreasury: 1_000_000, treasury: 25_000, coaching: null, raceId: "human", roster: roster11 },
    ]);
    prismaMock.player.findMany.mockResolvedValue([]);

    await POST(req({ type: "begin" }), { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never);

    const kickoff = beginLiveMatchMock.mock.calls[0][0].kickoff;
    expect(kickoff.home.treasury).toBe(450_000);
    expect(kickoff.away.treasury).toBe(475_000);
  });

  it("persists the fielded journeymen (id + name) on the begin input (RAU-14)", async () => {
    beginLiveMatchMock.mockResolvedValue({ seq: 3, view: liveView({ status: "live", viewerSide: "home" }) });
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(readyRow(2));
    rollD6Mock.mockReturnValue(1);
    rollD3Mock.mockReturnValue(1);
    const roster10 = roster11.slice(0, 10);
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", treasury: 234000, coaching: { dedicatedFans: 2 }, raceId: "human", roster: roster10 },
      { id: "away-t", startingTreasury: 550_000, treasury: 500000, coaching: { dedicatedFans: 1 }, raceId: "human", roster: roster11 },
    ]);
    prismaMock.player.findMany.mockResolvedValue(
      roster10.map((e) => ({
        teamId: "home-t",
        rosterPlayerId: e.id,
        name: e.name,
        positionalKey: e.positionalKey,
        pe: 0,
        skills: [],
        injuries: [],
        alive: true,
        missNextMatch: false,
        valueBonus: 0,
      })),
    );

    const res = await POST(req({ type: "begin" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);

    const beginArg = beginLiveMatchMock.mock.calls[0][0];
    // The persisted journeymen carry the synthetic id + the SAME seeded name
    // the kickoff event uses — the post-resolve hire flow reads them off the row.
    const expectedName = journeymanName(
      "home-t",
      "human",
      1,
      new Set(roster10.map((e) => e.name)),
    );
    expect(beginArg.journeymen).toEqual({
      home: [{ id: `journeyman-home-t-1`, name: expectedName, positionalKey: "lineman" }],
      away: [],
    });
  });

  it("fields the undead coach's chosen Lineman as journeymen and persists the choice", async () => {
    beginLiveMatchMock.mockResolvedValue({ seq: 3, view: liveView({ status: "live", viewerSide: "home" }) });
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(2),
      inducements: { home: [], away: [], done: { home: true, away: true } },
    });
    rollD6Mock.mockReturnValue(1);
    rollD3Mock.mockReturnValue(1);
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", treasury: 0, coaching: {}, raceId: "shambling-undead", roster: [] },
      { id: "away-t", treasury: 0, coaching: {}, raceId: "human", roster: roster11 },
    ]);
    prismaMock.player.findMany.mockResolvedValue([]);

    const res = await POST(req({ type: "begin", journeymen: { home: "zombie-lineman" } }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);

    const persisted = beginLiveMatchMock.mock.calls[0][0].journeymen;
    expect(persisted.home).toHaveLength(11);
    expect(persisted.home.every((j: { positionalKey: string }) => j.positionalKey === "zombie-lineman")).toBe(true);
  });

  it("«Novatos embravecidos» (p. 150): the buyer fields 2D3+1 extra journeymen on top of a full team, persisted flagged", async () => {
    beginLiveMatchMock.mockResolvedValue({ seq: 3, view: liveView({ status: "live", viewerSide: "home" }) });
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(2),
      inducements: { home: [{ id: "fierce-innocents", count: 1 }], away: [], done: { home: true, away: true } },
    });
    rollD6Mock.mockReturnValue(1);
    rollD3Mock.mockReturnValue(2); // 2D3+1 = 5
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", treasury: 0, coaching: {}, raceId: "ogre", roster: roster11 },
      { id: "away-t", treasury: 0, coaching: {}, raceId: "human", roster: roster11 },
    ]);
    prismaMock.player.findMany.mockResolvedValue([]);

    const res = await POST(req({ type: "begin" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);

    const persisted = beginLiveMatchMock.mock.calls[0][0].journeymen;
    expect(persisted.home).toHaveLength(5);
    expect(persisted.home.every((j: { extra?: boolean }) => j.extra === true)).toBe(true);
    expect(persisted.away).toEqual([]);
    expect(beginLiveMatchMock.mock.calls[0][0].kickoff.journeymen.home.count).toBe(5);
  });

  it("a side that did not buy «Novatos embravecidos» fields no extras", async () => {
    beginLiveMatchMock.mockResolvedValue({ seq: 3, view: liveView({ status: "live", viewerSide: "home" }) });
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(2),
      inducements: { home: [], away: [{ id: "wizard", count: 1 }], done: { home: true, away: true } },
    });
    rollD6Mock.mockReturnValue(1);
    rollD3Mock.mockReturnValue(2);
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", treasury: 0, coaching: {}, raceId: "ogre", roster: roster11 },
      { id: "away-t", treasury: 0, coaching: {}, raceId: "human", roster: roster11 },
    ]);
    prismaMock.player.findMany.mockResolvedValue([]);

    await POST(req({ type: "begin" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);

    expect(beginLiveMatchMock.mock.calls[0][0].journeymen).toEqual({ home: [], away: [] });
  });

  it("D1: a team playing its first match does not roll an Expensive Mistake (playedBefore false, away still true)", async () => {
    beginLiveMatchMock.mockResolvedValue({ seq: 3, view: liveView({ status: "live", viewerSide: "home" }) });
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(readyRow(2));
    // home: no earlier played fixture; away: one.
    prismaMock.fixture.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    rollD6Mock.mockReturnValue(1);
    rollD3Mock.mockReturnValue(1);
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", treasury: 234000, coaching: {}, raceId: "human", roster: roster11 },
      { id: "away-t", treasury: 500000, coaching: {}, raceId: "human", roster: roster11 },
    ]);
    prismaMock.player.findMany.mockResolvedValue([]);

    const res = await POST(req({ type: "begin" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);

    const kickoff = beginLiveMatchMock.mock.calls[0][0].kickoff;
    expect(kickoff.home.playedBefore).toBe(false);
    expect(kickoff.away.playedBefore).toBe(true);
    // The lookup only counts OTHER fixtures with a persisted result.
    expect(prismaMock.fixture.count.mock.calls[0][0].where).toMatchObject({
      id: { not: "f-1" },
      result: { isNot: null },
    });
  });

  it("rejects a begin whose journeyman position is not a 0-16 Lineman of the race", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(readyRow(2));
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", treasury: 0, coaching: {}, raceId: "human", roster: roster11 },
      { id: "away-t", treasury: 0, coaching: {}, raceId: "human", roster: roster11 },
    ]);
    prismaMock.player.findMany.mockResolvedValue([]);

    const res = await POST(req({ type: "begin", journeymen: { home: "zombie-lineman" } }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    expect(beginLiveMatchMock).not.toHaveBeenCalled();
  });

  it("returns 400 for an unknown command type", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    const res = await POST(req({ type: "explode" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    expect(consentLiveMatchMock).not.toHaveBeenCalled();
  });

  it("no longer accepts the legacy `start` command (removed, D4)", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    const res = await POST(req({ type: "start" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    expect(consentLiveMatchMock).not.toHaveBeenCalled();
  });

  it("returns 409 when consenting a played/result-loaded fixture (replay rejected)", async () => {
    consentLiveMatchMock.mockRejectedValue(Object.assign(new Error("cannot consent"), { status: 409 }));
    prismaMock.fixture.findFirst.mockResolvedValue({
      ...startedFixture("f-1", "lg-1"),
      homeScore: 2,
      awayScore: 0,
    });
    const res = await POST(req({ type: "consent", side: "home" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
  });

  it("consent wires through consentLiveMatch and returns the view with the viewer's side", async () => {
    consentLiveMatchMock.mockResolvedValue({ liveMatchId: "lm-1", view: liveView({ status: "pending", viewerSide: "home" }) });
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    const res = await POST(req({ type: "consent", side: "home" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    expect(consentLiveMatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ fixtureId: "f-1", side: "home", fixture: expect.objectContaining({ played: false, result: false }) }),
      expect.anything(),
    );
    const body = await res.json();
    expect(body.view.viewerSide).toBe("home");
  });

  it("retract wires through retractLiveConsent and returns a pending view", async () => {
    retractLiveConsentMock.mockResolvedValue({ view: liveView({ status: "pending", viewerSide: "home", homeConsented: false }) });
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(pendingRow(2));
    const res = await POST(req({ type: "retractConsent", side: "home" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    expect(retractLiveConsentMock).toHaveBeenCalledWith(
      expect.objectContaining({ side: "home", liveMatchId: "lm-1" }),
      expect.anything(),
    );
    const body = await res.json();
    expect(body.view.status).toBe("pending");
  });

  describe("begin waits for the inducement step (p. 94 order)", () => {
    const rich = { id: "home-t", treasury: 500000, coaching: { dedicatedFans: 1 }, raceId: "human", roster: roster11, players: [] };
    const poor = { id: "away-t", treasury: 500000, coaching: { dedicatedFans: 1 }, raceId: "human", roster: roster11.slice(0, 8), players: [] };
    // 8 linemen + 3 journeymen would level them: fix the journeymen at 0 so the
    // away team is the clearly LOWER side.
    const readyWith = (inducements: unknown) => ({
      ...readyRow(2),
      journeymen: { home: [], away: [] },
      inducements,
    });
    const begin = () =>
      POST(req({ type: "begin" }), { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never);

    beforeEach(() => {
      beginLiveMatchMock.mockResolvedValue({ seq: 3, view: liveView({ status: "live", viewerSide: "home" }) });
      prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
      prismaMock.team.findMany.mockResolvedValue([rich, poor]);
      prismaMock.player.findMany.mockResolvedValue([]);
      rollD6Mock.mockReturnValue(1);
      rollD3Mock.mockReturnValue(1);
    });

    it("409s while the lower-value side has not confirmed its inducements, with no store call", async () => {
      prismaMock.liveMatch.findFirst.mockResolvedValue(
        readyWith({ home: [], away: [], done: { home: true, away: false } }),
      );
      const res = await begin();
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "Inducements are not finished yet" });
      expect(beginLiveMatchMock).not.toHaveBeenCalled();
    });

    it("409s when nobody confirmed either (a legacy ready row without the flags)", async () => {
      prismaMock.liveMatch.findFirst.mockResolvedValue(readyWith(null));
      expect((await begin()).status).toBe(409);
      expect(beginLiveMatchMock).not.toHaveBeenCalled();
    });

    it("begins once both sides confirmed", async () => {
      prismaMock.liveMatch.findFirst.mockResolvedValue(
        readyWith({ home: [], away: [], done: { home: true, away: true } }),
      );
      expect((await begin()).status).toBe(200);
      expect(beginLiveMatchMock).toHaveBeenCalledTimes(1);
    });

    it("equal values: begins with no confirmation at all (nobody can spend treasury)", async () => {
      prismaMock.team.findMany.mockResolvedValue([rich, { ...rich, id: "away-t" }]);
      prismaMock.liveMatch.findFirst.mockResolvedValue(readyWith(null));
      expect((await begin()).status).toBe(200);
    });
  });

  it("begin wires through beginLiveMatch → live with the viewer's side", async () => {
    beginLiveMatchMock.mockResolvedValue({ seq: 3, view: liveView({ status: "live", viewerSide: "home" }) });
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(readyRow(2));
    rollD6Mock.mockReturnValue(1);
    rollD3Mock.mockReturnValue(1);
    // Begin materializes both teams (idempotent) to build the kickoff input.
    // The roster rows also feed the served-rosters journeyman derivation.
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", startingTreasury: 550_000, treasury: 234000, coaching: { dedicatedFans: 2 }, raceId: "human", roster: roster11 },
      { id: "away-t", startingTreasury: 550_000, treasury: 500000, coaching: { dedicatedFans: 1 }, raceId: "human", roster: roster11 },
    ]);
    prismaMock.player.findMany.mockResolvedValue([]);
    const res = await POST(req({ type: "begin" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    expect(prismaMock.team.findMany).toHaveBeenCalled();
    expect(beginLiveMatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        liveMatchId: "lm-1",
        fixtureId: "f-1",
        kickoff: expect.objectContaining({
          home: expect.objectContaining({ teamId: "home-t", treasury: 234000, dedicatedFans: 2 }),
          away: expect.objectContaining({ teamId: "away-t", treasury: 500000, dedicatedFans: 1 }),
        }),
      }),
      expect.anything(),
    );
    const body = await res.json();
    expect(body.view.status).toBe("live");
    expect(body.view.viewerSide).toBe("home");
  });

  it("begin ignores fabricated body rolls — the kickoff dice derive from server rolls (LM-21/LM-16)", async () => {
    beginLiveMatchMock.mockResolvedValue({ seq: 3, view: liveView({ status: "live", viewerSide: "home" }) });
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(readyRow(2));
    // The server "rolls": home em=3 d3=2 keep[4,1] fan=5; away em=6 d3=3 keep[2,6] fan=1.
    rollD6Mock
      .mockReturnValueOnce(3) // home em
      .mockReturnValueOnce(4) // home keep[0]
      .mockReturnValueOnce(1) // home keep[1]
      .mockReturnValueOnce(5) // home fan
      .mockReturnValueOnce(6) // away em
      .mockReturnValueOnce(2) // away keep[0]
      .mockReturnValueOnce(6) // away keep[1]
      .mockReturnValueOnce(1); // away fan
    rollD3Mock.mockReturnValueOnce(2).mockReturnValueOnce(3); // home d3, away d3
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", startingTreasury: 550_000, treasury: 234000, coaching: { dedicatedFans: 2 }, raceId: "human", roster: roster11 },
      { id: "away-t", startingTreasury: 550_000, treasury: 500000, coaching: { dedicatedFans: 1 }, raceId: "human", roster: roster11 },
    ]);
    prismaMock.player.findMany.mockResolvedValue([]);
    // The client body fabricates completely different dice.
    const res = await POST(
      req({
        type: "begin",
        dice: { home: { em: 6, fan: 1 }, away: { em: 1, fan: 6 } },
      }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    const kickoffArg = beginLiveMatchMock.mock.calls[0][0].kickoff;
    expect(kickoffArg.dice.home.em).toBe(3);
    expect(kickoffArg.dice.home.d3).toBe(2);
    expect(kickoffArg.dice.home.keep).toEqual([4, 1]);
    expect(kickoffArg.dice.home.fan).toBe(5);
    expect(kickoffArg.dice.away.em).toBe(6);
    expect(kickoffArg.dice.away.d3).toBe(3);
    expect(kickoffArg.dice.away.keep).toEqual([2, 6]);
    expect(kickoffArg.dice.away.fan).toBe(1);
  });

  it("returns 409 on a retried begin against an already-live match (LM-21 idempotency)", async () => {
    beginLiveMatchMock.mockRejectedValue(Object.assign(new Error("begin only from ready"), { status: 409 }));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(7),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    rollD6Mock.mockReturnValue(1);
    rollD3Mock.mockReturnValue(1);
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", startingTreasury: 550_000, treasury: 234000, coaching: { dedicatedFans: 2 }, raceId: "human", roster: roster11 },
      { id: "away-t", startingTreasury: 550_000, treasury: 500000, coaching: { dedicatedFans: 1 }, raceId: "human", roster: roster11 },
    ]);
    prismaMock.player.findMany.mockResolvedValue([]);
    const res = await POST(req({ type: "begin" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(prismaMock.liveEvent.create).not.toHaveBeenCalled();
  });

  it("returns 409 on a seq-conflict during a live transition (double-action)", async () => {
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(3),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue(liveState);
    applyTransitionMock.mockRejectedValue(Object.assign(new Error("seq conflict"), { status: 409 }));

    const res = await POST(req({ type: "endTurn", side: "home" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).toHaveBeenCalled();
  });
});

describe("POST .../live — side-aware event permission (LM-12, D14)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
  });

  /** Home is active (liveState.activeSide = home). coach-home = active. */
  function liveSetup(sessionId: string) {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(3),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue(liveState);
    // The LM-12 invariant gate loads the materialized rosters for foul/casualty.
    prismaMock.player.findMany.mockResolvedValue([]);
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("returns 200 and persists when the ACTIVE coach records a TD", async () => {
    liveSetup("coach-home");
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(req({ type: "td", side: "home", playerRosterId: "p-1" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    expect(applyTransitionMock).toHaveBeenCalled();
  });

  it("returns 409 (no mutation) when a NON-active coach records a TD", async () => {
    // home active; the away coach (non-active) submits a TD → 409.
    liveSetup("coach-away");
    const res = await POST(req({ type: "td", side: "away", playerRosterId: "p-9" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("returns 200 when the NON-active coach records their own TD scored in the rival's turn", async () => {
    liveSetup("coach-away");
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(req({ type: "td", side: "away", playerRosterId: "p-9", rivalTurn: true }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    expect(applyTransitionMock).toHaveBeenCalled();
  });

  it("409s a rival-turn TD recorded for the other team", async () => {
    liveSetup("coach-home");
    const res = await POST(req({ type: "td", side: "away", playerRosterId: "p-9", rivalTurn: true }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("returns 200 and persists when a NON-active coach records a SELF-INFLICTED casualty to their OWN player", async () => {
    // home active; the away coach records a crowd casualty to an AWAY (own) player.
    liveSetup("coach-away");
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(req({ type: "casualty", side: "away", victimRosterId: "p-9", cause: "crowd", roll16: 9 }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    expect(applyTransitionMock).toHaveBeenCalled();
  });

  it("returns 409 (no mutation) when a NON-active coach records an OPPONENT casualty", async () => {
    // home active; the away coach records a casualty to a HOME (opponent) player.
    liveSetup("coach-away");
    const res = await POST(req({ type: "casualty", side: "home", victimRosterId: "p-1", cause: "dodge", roll16: 9 }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("returns 409 when a direct casualty uses a CAUSED cause (blitz must go through proposeCasualty)", async () => {
    liveSetup("coach-home");
    const res = await POST(req({ type: "casualty", side: "home", victimRosterId: "p-1", cause: "blitz", roll16: 9 }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("returns 409 when the ACTIVE coach records a self-inflicted casualty on an OPPONENT player", async () => {
    liveSetup("coach-home");
    const res = await POST(req({ type: "casualty", side: "away", victimRosterId: "p-9", cause: "crowd", roll16: 9 }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("returns 409 when the league admin (no side) records an event (D14 lifecycle-only)", async () => {
    // league owner owns no team → side null → no event recording.
    liveSetup("owner-1");
    const res = await POST(req({ type: "foul", side: "home", playerRosterId: "p-1", victimRosterId: "p-9" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });
});

describe("POST .../live — endTurn reason validation (LM-28)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
  });

  /** Home is active (liveState.activeSide = home); home coach = active. */
  function activeLiveSetup() {
    authMock.mockResolvedValue(authSession("coach-home"));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(3),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue(liveState);
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("accepts a manual pass with a legal reason and persists it on the next turn", async () => {
    activeLiveSetup();
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(req({ type: "endTurn", side: "home", reason: "turnover" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    expect(applyTransitionMock).toHaveBeenCalledTimes(1);
    // the pure transition carried `reason` into `applyEndTurn` → next state reason
    const transitionArg = applyTransitionMock.mock.calls[0][0];
    expect(transitionArg.next.lastTurnReason).toBe("turnover");
  });

  it("treats a legacy endTurn (no reason) as voluntary default (LM-28)", async () => {
    activeLiveSetup();
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(req({ type: "endTurn", side: "home" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    const transitionArg = applyTransitionMock.mock.calls[0][0];
    expect(res.status).toBe(200);
    expect(transitionArg.next.lastTurnReason).toBe("voluntary");
  });

  it("returns 409 + NO mutation when the reason is outside {voluntary,turnover,injury}", async () => {
    activeLiveSetup();
    const res = await POST(req({ type: "endTurn", side: "home", reason: "cheat" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
    expect(prismaMock.liveEvent.create).not.toHaveBeenCalled();
  });

  it("returns 409 + NO mutation when a NON-active coach passes with any reason (side gate first)", async () => {
    authMock.mockResolvedValue(authSession("coach-away"));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(3),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue(liveState);
    const res = await POST(req({ type: "endTurn", side: "away", reason: "injury" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("returns 409 + NO mutation when the reason is malformed (not a string)", async () => {
    activeLiveSetup();
    const res = await POST(req({ type: "endTurn", side: "home", reason: 7 }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });
});

describe("POST .../live — completion command (LM-15) + mvp-not-a-command (LM-14)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
  });

  /** Home is active (liveState.activeSide = home). */
  function liveSetup(sessionId: string) {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(3),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue(liveState);
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("returns 200 and persists a completion event when the ACTIVE coach records one (LM-15)", async () => {
    liveSetup("coach-home");
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(req({ type: "completion", side: "home", playerRosterId: "p-2" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    // The transition must carry a `completion` event with ★1 and NO turn flip.
    const transitionArg = applyTransitionMock.mock.calls[0][0];
    expect(transitionArg.next.events[0].kind).toBe("completion");
    expect(transitionArg.next.events[0].payload.spp).toBe(1);
    expect(transitionArg.next.events[0].playerRosterId).toBe("p-2");
    expect(transitionArg.next.activeSide).toBe("home");
  });

  it("returns 409 (no mutation) when a NON-active coach records a completion (LM-15)", async () => {
    // home active; the away coach records a completion → 409, no persist.
    liveSetup("coach-away");
    const res = await POST(req({ type: "completion", side: "away", playerRosterId: "p-9" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("returns 400 with no mutation for an `mvp` control command (mvp is never a live command, LM-14)", async () => {
    liveSetup("coach-home");
    const res = await POST(req({ type: "mvp", side: "home", playerRosterId: "p-1" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    expect(applyTransitionMock).not.toHaveBeenCalled();
    expect(prismaMock.liveEvent.create).not.toHaveBeenCalled();
  });

  it("returns 400 with no mutation for the kickoff kinds as commands (they are begin-only, LM-14/LM-21)", async () => {
    liveSetup("coach-home");
    for (const type of ["expensive_mistake", "fan_factor"]) {
      const res = await POST(req({ type, side: type === "expensive_mistake" ? "home" : null }), {
        params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
      } as never);
      expect(res.status).toBe(400);
      expect(applyTransitionMock).not.toHaveBeenCalled();
      expect(prismaMock.liveEvent.create).not.toHaveBeenCalled();
    }
  });
});

describe("POST .../live — LM-13 acta-vocabulary commands (Slice E: interception / throw-team-mate / landed-safe)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
  });

  /** Home is active (liveState.activeSide = home). */
  function liveSetup(sessionId: string, row: Record<string, unknown> | null = null) {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(
      row ?? {
        ...readyRow(3),
        status: "live",
        startedAt: new Date(1000).toISOString(),
        homeTurnMs: 0,
        awayTurnMs: 0,
        clockStartedAt: new Date(1000).toISOString(),
      },
    );
    liveMatchRowToStateMock.mockReturnValue(liveState);
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  function post(body: unknown) {
    return POST(req(body), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
  }

  const KINDS = ["interception", "throwTeamMate", "landedSafe"] as const;

  it("returns 200 and persists when the ACTIVE coach records each new kind (no turn flip)", async () => {
    for (const type of KINDS) {
      vi.clearAllMocks();
      liveSetup("coach-home");
      applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
      const res = await post({ type, side: "home", playerRosterId: "p-2" });
      expect(res.status, type).toBe(200);
      const transitionArg = applyTransitionMock.mock.calls[0][0];
      expect(transitionArg.next.events[0].kind, type).toBe(type);
      expect(transitionArg.next.events[0].playerRosterId, type).toBe("p-2");
      expect(transitionArg.next.activeSide, type).toBe("home");
    }
  });

  it("returns 409 (no mutation) when a NON-active coach records any new kind", async () => {
    for (const type of KINDS) {
      vi.clearAllMocks();
      liveSetup("coach-away");
      const res = await post({ type, side: "away", playerRosterId: "p-9" });
      expect(res.status, type).toBe(409);
      expect(applyTransitionMock, type).not.toHaveBeenCalled();
    }
  });

  it("returns 409 (no mutation) when the ACTIVE coach claims the OPPONENT side (wrong-side)", async () => {
    for (const type of KINDS) {
      vi.clearAllMocks();
      liveSetup("coach-home");
      const res = await post({ type, side: "away", playerRosterId: "p-9" });
      expect(res.status, type).toBe(409);
      expect(applyTransitionMock, type).not.toHaveBeenCalled();
    }
  });

  it("returns 409 when the league admin (no side) records any new kind (D14 lifecycle-only)", async () => {
    for (const type of KINDS) {
      vi.clearAllMocks();
      liveSetup("owner-1");
      const res = await post({ type, side: "home", playerRosterId: "p-2" });
      expect(res.status, type).toBe(409);
      expect(applyTransitionMock, type).not.toHaveBeenCalled();
    }
  });

  it("returns 409 + no mutation when a new kind is recorded outside a live turn (wrong-turn)", async () => {
    for (const type of KINDS) {
      vi.clearAllMocks();
      // The row is live-shaped but the pure state is `ready` — not a live turn.
      liveSetup("coach-home");
      liveMatchRowToStateMock.mockReturnValue(readyState);
      const res = await post({ type, side: "home", playerRosterId: "p-2" });
      expect(res.status, type).toBe(409);
      expect(applyTransitionMock, type).not.toHaveBeenCalled();
    }
  });

  it("returns 400 (no mutation) for a malformed new-kind command shape", async () => {
    for (const type of KINDS) {
      vi.clearAllMocks();
      liveSetup("coach-home");
      const res = await post({ type, side: "home" }); // no playerRosterId
      expect(res.status, type).toBe(400);
      expect(applyTransitionMock, type).not.toHaveBeenCalled();
    }
  });
});

describe("POST .../live — requestTurn nudge + 60s cooldown (LM-13, D17)", () => {
  const now = Date.now();

  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
  });

  /** Home is active (liveState.activeSide = home). */
  function liveSetup(sessionId: string) {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(3),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue(liveState);
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("persists a requestTurn event from the NON-active coach and does NOT flip the turn", async () => {
    // home active; the away coach requests the turn.
    liveSetup("coach-away");
    prismaMock.liveEvent.findFirst.mockResolvedValue(null); // no recent requestTurn
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView({ status: "live", activeSide: "home", homeTurnMs: 1000 }) });

    const res = await POST(req({ type: "requestTurn" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    // The transition persists a labeled event but activeSide stays home (no flip).
    expect(applyTransitionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        current: expect.objectContaining({ activeSide: "home" }),
      }),
      expect.anything(),
    );
  });

  /** match-flow-v2: the waiting coach takes the turn without asking. */
  function takeTurnSetup(sessionId: string, flowVersion = 2) {
    liveSetup(sessionId);
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(3),
      status: "live",
      flowVersion,
    });
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView({ status: "live" }) });
  }
  const takeTurn = () =>
    POST(req({ type: "takeTurn" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);

  it("lets the NON-active coach take the turn in a version 2 match", async () => {
    takeTurnSetup("coach-away");
    const res = await takeTurn();
    expect(res.status).toBe(200);
    expect((await res.json()).view.activeSide).toBe("away");
    const [{ next }] = applyTransitionMock.mock.calls[0] as unknown as [{ next: { activeSide: string; events: unknown[] } }];
    expect(next.activeSide).toBe("away");
    // The same events a passed turn records.
    expect(next.events).toContainEqual(expect.objectContaining({ kind: "turnStart", side: "away" }));
  });

  it.each([
    ["the ACTIVE coach", "coach-home", 2],
    ["a version 1 match", "coach-away", 1],
  ])("rejects takeTurn from %s with 409 and no mutation", async (_, session, flowVersion) => {
    takeTurnSetup(session, flowVersion);
    expect((await takeTurn()).status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  // Passing the active turn would not hand it to the caller: at the end of
  // half 1 the same side opens half 2, and the last turn ends the match.
  it.each([
    ["the last turn of half 1", { half: 1, turnNumber: 8, activeSide: "away" as const }, "coach-home"],
    ["the last turn of the match", { half: 2, turnNumber: 8, activeSide: "home" as const }, "coach-away"],
    ["a match that is not live", { status: "finished" as const }, "coach-away"],
    ["a side-less owner", {}, "owner-1"],
  ])("rejects takeTurn on %s", async (_, over, session) => {
    takeTurnSetup(session);
    liveMatchRowToStateMock.mockReturnValue({ ...liveState, ...over });
    expect((await takeTurn()).status).toBeGreaterThanOrEqual(403);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("answers 409 when the turn changed under takeTurn", async () => {
    takeTurnSetup("coach-away");
    applyTransitionMock.mockRejectedValue(Object.assign(new Error("seq conflict"), { status: 409 }));
    expect((await takeTurn()).status).toBe(409);
  });

  it("rejects a requestTurn from the ACTIVE coach (already their turn) with 409", async () => {
    liveSetup("coach-home"); // active
    const res = await POST(req({ type: "requestTurn" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("rejects a requestTurn within the 60s cooldown window with 409 (D17)", async () => {
    liveSetup("coach-away");
    // A recent requestTurn was persisted (within the cooldown window).
    prismaMock.liveEvent.findFirst.mockResolvedValue({ createdAt: new Date(now - 10_000) });
    const res = await POST(req({ type: "requestTurn" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("allows a requestTurn once the cooldown window has elapsed (D17)", async () => {
    liveSetup("coach-away");
    // The last requestTurn was 90s ago → outside the 60s window.
    prismaMock.liveEvent.findFirst.mockResolvedValue({ createdAt: new Date(now - 90_000) });
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(req({ type: "requestTurn" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    expect(applyTransitionMock).toHaveBeenCalled();
  });
});

describe("POST .../live — concede propose / accept / decline (RAU-38)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
  });

  /** Home is active and the row exists (the concede store fns re-read it). */
  function liveSetup(sessionId: string) {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(8),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue({ ...liveState, seq: 8, concedeProposedBy: "home" });
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("wires a `concede` command through proposeConcedeLiveMatch with the caller's side (RAU-38)", async () => {
    liveSetup("coach-home");
    proposeConcedeLiveMatchMock.mockResolvedValue({ seq: 9, view: liveView({ concedeProposedBy: "home", seq: 9 }) });
    const res = await POST(req({ type: "concede" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    expect(proposeConcedeLiveMatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ liveMatchId: "lm-1", fixtureId: "f-1", side: "home" }),
      expect.anything(),
    );
    const body = await res.json();
    expect(body.view.concedeProposedBy).toBe("home");
    expect(body.view.viewerSide).toBe("home");
  });

  it("rejects a `concede` from a coach without a side (admin) with 409 and no store call", async () => {
    liveSetup("owner-1"); // league admin owns no team → side null
    const res = await POST(req({ type: "concede" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(proposeConcedeLiveMatchMock).not.toHaveBeenCalled();
  });

  it("maps a state-machine reject (non-live / double-propose) to 409 with no mutation", async () => {
    liveSetup("coach-home");
    proposeConcedeLiveMatchMock.mockRejectedValue(Object.assign(new Error("concede only while live"), { status: 409 }));
    const res = await POST(req({ type: "concede" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
  });

  it("wires a `concedeRespond accept` through acceptConcedeLiveMatch (fixture team ids passed) → finished view", async () => {
    liveSetup("coach-away"); // home proposed → away responds
    acceptConcedeLiveMatchMock.mockResolvedValue({ seq: 9, view: liveView({ status: "finished", finishedAt: 2000, seq: 9, concedeProposedBy: null }) });
    const res = await POST(req({ type: "concedeRespond", accept: true }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    expect(acceptConcedeLiveMatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        liveMatchId: "lm-1",
        fixtureId: "f-1",
        side: "away",
        homeTeamId: "home-t",
        awayTeamId: "away-t",
      }),
      expect.anything(),
    );
    expect(declineConcedeLiveMatchMock).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.view.status).toBe("finished");
    expect(body.view.viewerSide).toBe("away");
  });

  it("wires a `concedeRespond decline` through declineConcedeLiveMatch → live view (match continues)", async () => {
    liveSetup("coach-away");
    declineConcedeLiveMatchMock.mockResolvedValue({ seq: 9, view: liveView({ seq: 9, concedeProposedBy: null }) });
    const res = await POST(req({ type: "concedeRespond", accept: false }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    expect(declineConcedeLiveMatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ liveMatchId: "lm-1", fixtureId: "f-1", side: "away" }),
      expect.anything(),
    );
    expect(acceptConcedeLiveMatchMock).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.view.concedeProposedBy).toBeNull();
  });

  it("rejects a respond without a pending proposal (store 409) and an admin responder (no side)", async () => {
    liveSetup("coach-away");
    declineConcedeLiveMatchMock.mockRejectedValue(Object.assign(new Error("no concede proposal"), { status: 409 }));
    const res = await POST(req({ type: "concedeRespond", accept: false }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);

    liveSetup("owner-1");
    const adminRes = await POST(req({ type: "concedeRespond", accept: true }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(adminRes.status).toBe(409);
    expect(acceptConcedeLiveMatchMock).not.toHaveBeenCalled();
    expect(declineConcedeLiveMatchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a malformed concedeRespond (accept not a boolean) with 400", async () => {
    liveSetup("coach-away");
    const res = await POST(req({ type: "concedeRespond", accept: "yes" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    expect(acceptConcedeLiveMatchMock).not.toHaveBeenCalled();
    expect(declineConcedeLiveMatchMock).not.toHaveBeenCalled();
  });
});

describe("POST .../live — LM-12 foul/casualty actor invariants + LM-6 payloads", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
  });

  /** Home is active (liveState.activeSide = home). Roster: p1/p2 home, p9 away. */
  function liveSetup(sessionId: string) {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(3),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue(liveState);
    prismaMock.player.findMany.mockResolvedValue([
      { teamId: "home-t", rosterPlayerId: "p1" },
      { teamId: "home-t", rosterPlayerId: "p2" },
      { teamId: "away-t", rosterPlayerId: "p9" },
    ]);
    // The served-rosters derivation (actor-side maps) reads the team rows'
    // rosters — mirror the Player rows so the invariant maps agree.
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", raceId: "human", roster: [{ id: "p1", name: "P1", positionalKey: "lineman" }, { id: "p2", name: "P2", positionalKey: "lineman" }] },
      { id: "away-t", raceId: "human", roster: [{ id: "p9", name: "P9", positionalKey: "lineman" }] },
    ]);
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  const post = (body: unknown) =>
    POST(req(body), { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never);
  const knockdown = {
    type: "knockdown",
    side: "home",
    causerRosterId: "p1",
    victimRosterId: "p9",
    blockDice: ["defenderDown", "push"],
    face: "defenderDown",
  };

  it("persists a knockdown by the active coach, deriving whether the armour broke", async () => {
    liveSetup("coach-home");
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await post({ ...knockdown, armourRoll: 10, victimAv: 9, armourBroken: false });
    expect(res.status).toBe(200);
    const event = applyTransitionMock.mock.calls[0][0].next.events[0];
    expect(event.kind).toBe("knockdown");
    expect(event.side).toBe("home");
    expect(event.playerRosterId).toBe("p1");
    expect(event.payload).toEqual({
      causerRosterId: "p1",
      victimRosterId: "p9",
      blockDice: ["defenderDown", "push"],
      face: "defenderDown",
      armourRoll: 10,
      victimAv: 9,
      armourBroken: true,
    });
  });

  it.each([
    ["a face that was not rolled", { face: "bothDown" }],
    ["a push", { face: "push" }],
    ["an unknown die face", { blockDice: ["nope"], face: "nope" }],
    ["an armour roll outside 2D6", { armourRoll: 13 }],
  ])("400 for a knockdown with %s", async (_, patch) => {
    liveSetup("coach-home");
    const res = await post({ ...knockdown, ...patch });
    expect(res.status).toBe(400);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("409 for a knockdown by the coach whose turn it is not", async () => {
    liveSetup("coach-away");
    const res = await post({ ...knockdown, side: "away", causerRosterId: "p9", victimRosterId: "p1" });
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("409 for a knockdown of an own-side player", async () => {
    liveSetup("coach-home");
    const res = await post({ ...knockdown, victimRosterId: "p2" });
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  // «Ambos caen»: the attacker's own injury has no causer in the command; the
  // server takes it from the persisted knockdown (the defender earns the SPP).
  const attackerInjury = { type: "casualty", side: "home", victimRosterId: "p1", cause: "block", roll16: 9, bothDown: true };
  const bothDownRow = { seq: 3, kind: "knockdown", payload: { causerRosterId: "p1", victimRosterId: "p9", face: "bothDown" } };

  it("records the attacker's both-down injury, crediting the defender from the knockdown", async () => {
    liveSetup("coach-home");
    prismaMock.liveEvent.findMany.mockResolvedValue([bothDownRow]);
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await post(attackerInjury);
    expect(res.status).toBe(200);
    expect(applyTransitionMock.mock.calls[0][0].next.events[0].payload).toMatchObject({
      victimRosterId: "p1",
      causerRosterId: "p9",
      cause: "block",
    });
  });

  it.each([
    ["no both-down knockdown exists", []],
    ["that knockdown's injury was already recorded", [{ seq: 4, kind: "casualty", payload: { victimRosterId: "p1" } }, bothDownRow]],
  ])("409 for an own-side block injury when %s", async (_, rows) => {
    liveSetup("coach-home");
    prismaMock.liveEvent.findMany.mockResolvedValue(rows);
    const res = await post(attackerInjury);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("200 + persists a foul whose victim is on the OPPOSITE side, payload {victimRosterId} (LM-6)", async () => {
    liveSetup("coach-home");
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(req({ type: "foul", side: "home", playerRosterId: "p1", victimRosterId: "p9" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    const transitionArg = applyTransitionMock.mock.calls[0][0];
    expect(transitionArg.next.events[0].kind).toBe("foul");
    expect(transitionArg.next.events[0].payload).toEqual({ victimRosterId: "p9" });
  });

  it("409 (no mutation) when an ACTIVE coach fouls an OWN-side victim (invariant bypass)", async () => {
    liveSetup("coach-home");
    const res = await POST(req({ type: "foul", side: "home", playerRosterId: "p1", victimRosterId: "p1" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("409 (no mutation) when a foul's victimRosterId is MISSING (REQUIRED, LM-6)", async () => {
    liveSetup("coach-home");
    const res = await POST(req({ type: "foul", side: "home", playerRosterId: "p1" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("409 (no mutation) when a DIRECT casualty causer is on the VICTIM's side (invariant)", async () => {
    // Home (active) records a blitz casualty directly: victim p9 is away
    // (opposite OK), but the causer p9 is AWAY too — a causer must be on the
    // side OPPOSITE the victim.
    liveSetup("coach-home");
    const res = await POST(
      req({ type: "casualty", side: "away", victimRosterId: "p9", causerRosterId: "p9", cause: "blitz", roll16: 13 }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("409 (no mutation) when a DIRECT casualty records a caused cause on the caller's OWN side", async () => {
    // Home (active) records a blitz casualty whose victim p1 is HOME (own side):
    // self-side casualties are dodge/crowd only — a caused cause is rejected.
    liveSetup("coach-home");
    const res = await POST(
      req({ type: "casualty", side: "home", victimRosterId: "p1", causerRosterId: "p1", cause: "blitz", roll16: 13 }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("200 + records a DIRECT casualty with the causer when the causer is opposite the victim", async () => {
    liveSetup("coach-home");
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(
      req({ type: "casualty", side: "away", victimRosterId: "p9", causerRosterId: "p1", cause: "blitz", roll16: 13, roll6: 4 }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    const transitionArg = applyTransitionMock.mock.calls[0][0];
    expect(transitionArg.next.events[0]).toMatchObject({
      kind: "casualty",
      side: "away",
      playerRosterId: "p9",
    });
    expect(transitionArg.next.events[0].payload).toMatchObject({
      victimRosterId: "p9",
      causerRosterId: "p1",
      cause: "blitz",
      roll16: 13,
      roll6: 4,
      band: "permanent",
    });
  });

  it("409 (no mutation) when a DIRECT casualty dodge/crowd carries a causer (strict LM-12 self-inflicted)", async () => {
    liveSetup("coach-home");
    for (const cause of ["dodge", "crowd"]) {
      const res = await POST(
        req({ type: "casualty", side: "home", victimRosterId: "p1", causerRosterId: "p1", cause, roll16: 9 }),
        { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
      );
      expect(res.status).toBe(409);
      expect(applyTransitionMock).not.toHaveBeenCalled();
    }
  });

  it("200 (no mutation is not involved) when a non-active coach records a crowd casualty to their OWN player — band derived from roll16", async () => {
    // home active; away coach records a crowd casualty to their own (away) player.
    liveSetup("coach-away");
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(
      req({ type: "casualty", side: "away", victimRosterId: "p9", cause: "crowd", roll16: 12 }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    const transitionArg = applyTransitionMock.mock.calls[0][0];
    expect(transitionArg.next.events[0].payload).toEqual({
      victimRosterId: "p9",
      cause: "crowd",
      roll16: 12,
      band: "grave",
    });
  });

  // --- LM-12/D1: the NON-active coach's ONE additive casualty shape (both-down) ---

  it("200 records the NON-active both-down form: rival blocker victim, own defender causer, block, bothDown — no turn flip", async () => {
    // Home active (liveState). The away coach records their rival's fallen
    // blocker (home p1), causer their own defender (away p9), cause `block`,
    // marker `bothDown: true` — exactly the LM-12/D1 shape.
    liveSetup("coach-away");
    applyTransitionMock.mockResolvedValue({ seq: 5, view: liveView() });
    const res = await POST(
      req({ type: "casualty", side: "home", victimRosterId: "p1", causerRosterId: "p9", cause: "block", roll16: 9, bothDown: true }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(applyTransitionMock).toHaveBeenCalledTimes(1);
    const transitionArg = applyTransitionMock.mock.calls[0][0];
    // Exactly ONE casualty event appended; no turn/flip event and the match
    // state's turn number/side are untouched (a casualty NEVER flips the turn).
    expect(transitionArg.next.events).toHaveLength(1);
    expect(transitionArg.next.events[0]).toMatchObject({
      kind: "casualty",
      side: "home",
      playerRosterId: "p1",
    });
    expect(transitionArg.next.events[0].payload).toMatchObject({
      victimRosterId: "p1",
      causerRosterId: "p9",
      cause: "block",
      roll16: 9,
      bothDown: true,
    });
  });

  it("409 (no mutation) when the NON-active both-down shape posts WITHOUT the bothDown marker", async () => {
    // Same rival-victim block casualty, but the marker is absent → permission
    // deny → 409 "Not your turn"; no store call.
    liveSetup("coach-away");
    const res = await POST(
      req({ type: "casualty", side: "home", victimRosterId: "p1", causerRosterId: "p9", cause: "block", roll16: 9 }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("409 (no mutation) when the ACTIVE coach's defender record carries bothDown (plain block keeps ★2, LM-12)", async () => {
    // Home active records their own defender casualty of the rival — WITH the
    // bothDown marker: rejected (the active's record is a plain `block`).
    liveSetup("coach-home");
    const res = await POST(
      req({ type: "casualty", side: "away", victimRosterId: "p9", causerRosterId: "p1", cause: "block", roll16: 9, bothDown: true }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("409 (no mutation) when bothDown is carried on the non-active OWN-victim shape", async () => {
    // Non-active away records a victim on their OWN side with the marker.
    liveSetup("coach-away");
    const res = await POST(
      req({ type: "casualty", side: "away", victimRosterId: "p9", cause: "block", roll16: 9, bothDown: true }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("409 (no mutation) when bothDown is carried on a NON-block cause", async () => {
    // Non-active away, marker with cause `blitz` (not the both-down block form).
    liveSetup("coach-away");
    const res = await POST(
      req({ type: "casualty", side: "home", victimRosterId: "p1", causerRosterId: "p9", cause: "blitz", roll16: 9, bothDown: true }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("409 (no mutation) when bothDown is carried WITHOUT a causer", async () => {
    // Non-active away, rival victim but no causer → both-down shape invalid.
    liveSetup("coach-away");
    const res = await POST(
      req({ type: "casualty", side: "home", victimRosterId: "p1", cause: "block", roll16: 9, bothDown: true }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("400 when bothDown carries a non-`true` marker (isControlCommand only accepts null|true)", async () => {
    liveSetup("coach-away");
    const res = await POST(
      req({ type: "casualty", side: "home", victimRosterId: "p1", causerRosterId: "p9", cause: "block", roll16: 9, bothDown: false }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(400);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("RAU-13: a foul against a served Journeyman (opposite side) passes the actor invariant", async () => {
    // The away team fields only 10 players (roster JSON) → the fixture GET would
    // serve `journeyman-away-t-1`. The active HOME coach fouls that journeyman:
    // the id must resolve to the OPPOSITE side in the side map (it mirrors the
    // served rosters), so the invariant allows the foul instead of 409.
    const tenRoster = Array.from({ length: 10 }, (_, i) => ({
      id: `ap${i + 1}`,
      name: `Away ${i + 1}`,
      positionalKey: "lineman",
    }));
    authMock.mockResolvedValue(authSession("coach-home"));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(3),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue(liveState);
    prismaMock.team.findMany.mockResolvedValue([
      {
        id: "home-t",
        raceId: "human",
        roster: Array.from({ length: 11 }, (_, i) => ({ id: `hp${i + 1}`, name: `Home ${i + 1}`, positionalKey: "lineman" })),
      },
      { id: "away-t", raceId: "human", roster: tenRoster },
    ]);
    prismaMock.player.findMany.mockResolvedValue([
      ...tenRoster.map((p) => ({ teamId: "away-t", rosterPlayerId: p.id, alive: true, missNextMatch: false })),
      { teamId: "home-t", rosterPlayerId: "hp1", alive: true, missNextMatch: false },
    ]);
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });

    const res = await POST(
      req({ type: "foul", side: "home", playerRosterId: "hp1", victimRosterId: "journeyman-away-t-1" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(applyTransitionMock).toHaveBeenCalledTimes(1);
  });
});

describe("POST .../live — design B: direct casualty + non-blocking ack (RAU-82)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
  });

  function liveSetup(sessionId: string) {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(8),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue(liveState);
    // Roster: p1/p2 home, p9 away — the home causer is own-side.
    prismaMock.player.findMany.mockResolvedValue([
      { teamId: "home-t", rosterPlayerId: "p1" },
      { teamId: "home-t", rosterPlayerId: "p2" },
      { teamId: "away-t", rosterPlayerId: "p9" },
    ]);
    // The served-rosters derivation (actor-side maps) reads the team rows'
    // rosters — mirror the Player rows so the invariant maps agree.
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", raceId: "human", roster: [{ id: "p1", name: "P1", positionalKey: "lineman" }, { id: "p2", name: "P2", positionalKey: "lineman" }] },
      { id: "away-t", raceId: "human", roster: [{ id: "p9", name: "P9", positionalKey: "lineman" }] },
    ]);
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("records a DIRECT casualty (one phase) — the event is consumed instantly, no confirm", async () => {
    liveSetup("coach-home");
    applyTransitionMock.mockResolvedValue({ seq: 9, view: liveView() });
    const res = await POST(
      req({ type: "casualty", side: "away", victimRosterId: "p9", causerRosterId: "p1", cause: "blitz", roll16: 13, roll6: 4 }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(applyTransitionMock).toHaveBeenCalledTimes(1);
  });

  it("rejects an invalid roll on a DIRECT casualty with 409 (roll16 out of 1..16)", async () => {
    liveSetup("coach-home");
    const res = await POST(
      req({ type: "casualty", side: "away", victimRosterId: "p9", causerRosterId: "p1", cause: "blitz", roll16: 99 }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("rejects a side-less league admin recording a casualty with 409 and no store call", async () => {
    liveSetup("owner-1");
    const res = await POST(
      req({ type: "casualty", side: "away", victimRosterId: "p9", causerRosterId: "p1", cause: "blitz", roll16: 9 }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("wires acknowledgeEvent through acknowledgeEventLiveMatch for the RIVAL side", async () => {
    // The home coach scored a TD (event side = home); the AWAY coach is the rival.
    liveSetup("coach-away");
    acknowledgeEventLiveMatchMock.mockResolvedValue({ view: liveView(), event: { seq: 2, kind: "td", side: "home", ackStatus: "ok" } });
    prismaMock.liveEvent.findFirst.mockResolvedValue({
      id: "e2",
      liveMatchId: "lm-1",
      seq: 2,
      kind: "td",
      side: "home",
      playerRosterId: "p1",
      half: 1,
      turnNumber: 1,
      payload: {},
      createdAt: new Date(1000),
      ackStatus: "pending",
      ackAt: null,
      ackedBy: null,
    });
    const res = await POST(
      req({ type: "acknowledgeEvent", eventSeq: 2, status: "ok" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(acknowledgeEventLiveMatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ fixtureId: "f-1", eventSeq: 2, side: "away", status: "ok" }),
      expect.anything(),
    );
  });

  it("rejects the AUTHOR acknowledging their own event (only the rival coteja)", async () => {
    // The home coach scored the TD; home trying to ack their OWN card → 409.
    liveSetup("coach-home");
    acknowledgeEventLiveMatchMock.mockRejectedValue(Object.assign(new Error("Only the rival may acknowledge this event"), { status: 409 }));
    prismaMock.liveEvent.findFirst.mockResolvedValue({
      id: "e2",
      liveMatchId: "lm-1",
      seq: 2,
      kind: "td",
      side: "home",
      playerRosterId: "p1",
      half: 1,
      turnNumber: 1,
      payload: {},
      createdAt: new Date(1000),
      ackStatus: "pending",
      ackAt: null,
      ackedBy: null,
    });
    const res = await POST(
      req({ type: "acknowledgeEvent", eventSeq: 2, status: "ok" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
  });

  it("rejects an ack of a NON-ACKABLE kind (turnStart) as 409 with no ack persisted", async () => {
    // The store's shared ACKABLE_KINDS gate throws 409 for a system card; the
    // route maps it to the generic "Cannot acknowledge" 409 (never 200).
    liveSetup("coach-away");
    acknowledgeEventLiveMatchMock.mockRejectedValue(
      Object.assign(new Error("This event kind cannot be acknowledged"), { status: 409 }),
    );
    prismaMock.liveEvent.findFirst.mockResolvedValue({
      id: "e5",
      liveMatchId: "lm-1",
      seq: 5,
      kind: "turnStart",
      side: "home",
      playerRosterId: null,
      half: 1,
      turnNumber: 4,
      payload: {},
      createdAt: new Date(1000),
      ackStatus: "pending",
      ackAt: null,
      ackedBy: null,
    });
    const res = await POST(
      req({ type: "acknowledgeEvent", eventSeq: 5, status: "ok" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(prismaMock.liveEvent.update).not.toHaveBeenCalled();
  });
});

describe("POST .../live — RAU-49 end-of-match resolution (rollMvp + resolveMatch)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    prismaMock.team.findMany.mockResolvedValue([]);
  });

  /** A finished live row + state; the fixture stays a STARTED league. */
  function finishedSetup(sessionId = "owner-1") {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(8),
      status: "finished",
      finishedAt: new Date(2000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue({
      ...liveState,
      seq: 8,
      status: "finished",
      finishedAt: 2000,
      events: [],
    });
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  // Conceding the season's last fixture finishes the league before any acta
  // exists: the closing commands must still run for that fixture.
  it("lets the closing commands through on a FINISHED league while the fixture has no report", async () => {
    finishedSetup("coach-home");
    prismaMock.fixture.findFirst.mockResolvedValue({
      ...startedFixture("f-1", "lg-1"),
      homeScore: 0,
      awayScore: 2,
      league: { ...(startedFixture("f-1", "lg-1").league as Record<string, unknown>), status: "finished" },
    });
    rollLiveMvpMock.mockResolvedValue({ mvp: { home: "p1", away: "p2" } });
    resolveLiveMatchMock.mockResolvedValue({ view: {}, report: {} });
    for (const body of [{ type: "rollMvp" }, { type: "resolveMatch" }]) {
      await POST(req(body), { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never);
    }
    expect(rollLiveMvpMock).toHaveBeenCalled();
    expect(resolveLiveMatchMock).toHaveBeenCalled();
  });

  it("rejects BOTH resolution commands on a FINISHED league once the fixture is reported (RAU-40)", async () => {
    finishedSetup();
    prismaMock.fixture.findFirst.mockResolvedValue({
      ...startedFixture("f-1", "lg-1"),
      result: { id: "mr-1" },
      league: { ...(startedFixture("f-1", "lg-1").league as Record<string, unknown>), status: "finished" },
    });
    for (const body of [{ type: "rollMvp" }, { type: "resolveMatch" }]) {
      const res = await POST(req(body), { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "League is finished" });
    }
    expect(rollLiveMvpMock).not.toHaveBeenCalled();
    expect(resolveLiveMatchMock).not.toHaveBeenCalled();
  });

  it("wires `rollMvp` through rollLiveMvp (server-owned preview roll, NO body nominations — RAU-51) and returns the roll", async () => {
    finishedSetup();
    const roll = {
      mvp: { home: "p1", away: "p2" },
      postFf: { home: 4, away: 3 },
      ffRoll: {
        home: { roll: 4, direction: "up" },
        away: { roll: 3, direction: "stay" },
      },
    };
    rollLiveMvpMock.mockResolvedValue(roll);
    const res = await POST(
      req({ type: "rollMvp" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(rollLiveMvpMock).toHaveBeenCalledWith(
      expect.objectContaining({
        fixtureId: "f-1",
        homeTeamId: "home-t",
        awayTeamId: "away-t",
      }),
      expect.anything(),
    );
    const body = await res.json();
    expect(body.roll).toEqual(roll);
  });

  it("maps a rollMvp 400 (invalid nominations) and 404 to the matching responses", async () => {
    finishedSetup();
    rollLiveMvpMock.mockRejectedValue(Object.assign(new Error("mvp.six"), { status: 400 }));
    let res = await POST(req({ type: "rollMvp" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);

    rollLiveMvpMock.mockRejectedValue(Object.assign(new Error("not found"), { status: 404 }));
    res = await POST(req({ type: "rollMvp" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(404);
  });

  it("maps a rollMvp 409 (already resolved) to 409 before any preview roll", async () => {
    finishedSetup();
    rollLiveMvpMock.mockRejectedValue(Object.assign(new Error("already resolved"), { status: 409 }));
    const res = await POST(
      req({ type: "rollMvp" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Cannot roll MVP for a resolved match" });
  });

  it("maps a rollMvp 409 (both sides must nominate first) to a dedicated message (RAU-51)", async () => {
    finishedSetup();
    rollLiveMvpMock.mockRejectedValue(
      Object.assign(new Error("both sides must nominate first"), { status: 409 }),
    );
    const res = await POST(
      req({ type: "rollMvp" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Both sides must nominate first" });
  });

  it("maps a rollMvp seq conflict to a reload message, not to an already-resolved one", async () => {
    finishedSetup();
    rollLiveMvpMock.mockRejectedValue(Object.assign(new Error("seq conflict"), { status: 409 }));
    const res = await POST(
      req({ type: "rollMvp" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "The match changed, reload the match" });
  });

  it("maps a resolveMatch seq conflict to the reload message", async () => {
    finishedSetup();
    resolveLiveMatchMock.mockRejectedValue(Object.assign(new Error("seq conflict"), { status: 409 }));
    const res = await POST(
      req({ type: "resolveMatch" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "The match changed, reload the match" });
  });

  it("wires `resolveMatch` through resolveLiveMatch (THE closure, no body nominations — RAU-51) with the fixture team ids + league + loadedBy", async () => {
    finishedSetup();
    resolveLiveMatchMock.mockResolvedValue({
      fixtureId: "f-1",
      status: "played",
      homeScore: 1,
      awayScore: 0,
      winnerId: "home-t",
      winnings: { home: 55000, away: 45000 },
      postFf: { home: 4, away: 3 },
      ffRoll: {
        home: { roll: 4, direction: "up" },
        away: { roll: 3, direction: "stay" },
      },
      mvp: { home: "p1", away: "p2" },
      resultId: "mr-1",
    });
    const res = await POST(
      req({ type: "resolveMatch" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(resolveLiveMatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        fixtureId: "f-1",
        leagueId: "lg-1",
        homeTeamId: "home-t",
        awayTeamId: "away-t",
        loadedBy: "owner-1",
      }),
      expect.anything(),
    );
    // The lazy Player backfill runs BEFORE the resolve (result-route parity).
    expect(prismaMock.team.findMany).toHaveBeenCalled();
    const body = await res.json();
    expect(body.resolved.resultId).toBe("mr-1");
    expect(body.resolved.status).toBe("played");
  });

  it("maps a resolveMatch store rejection to 409 (not-finished / already-resolved / both-sides)", async () => {
    finishedSetup();
    resolveLiveMatchMock.mockRejectedValue(Object.assign(new Error("already resolved"), { status: 409 }));
    let res = await POST(
      req({ type: "resolveMatch" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Cannot resolve match in current state" });

    resolveLiveMatchMock.mockRejectedValue(
      Object.assign(new Error("both sides must nominate first"), { status: 409 }),
    );
    res = await POST(
      req({ type: "resolveMatch" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Both sides must nominate first" });
  });

  it("accepts a resolveMatch with NO nominations body (RAU-51 — the server rolls from the persisted per-side state)", async () => {
    finishedSetup();
    resolveLiveMatchMock.mockResolvedValue({
      fixtureId: "f-1",
      status: "played",
      homeScore: 1,
      awayScore: 0,
      winnerId: "home-t",
      winnings: { home: 0, away: 0 },
      postFf: { home: 0, away: 0 },
      ffRoll: {
        home: { roll: 0, direction: "stay" },
        away: { roll: 0, direction: "stay" },
      },
      mvp: { home: "p1", away: "p2" },
      resultId: "mr-1",
    });
    const res = await POST(
      req({ type: "resolveMatch" }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(resolveLiveMatchMock).toHaveBeenCalledTimes(1);
  });
});

describe("POST .../live — RAU-51 per-side MVP nominations (nominateMvp)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    prismaMock.team.findMany.mockResolvedValue([]);
  });

  function finishedSetup(sessionId = "owner-1") {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(8),
      status: "finished",
      finishedAt: new Date(2000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue({
      ...liveState,
      seq: 8,
      status: "finished",
      finishedAt: 2000,
      events: [],
    });
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("rejects with 409 when the caller owns NO side (admin/bye — read-only) (RAU-51)", async () => {
    finishedSetup("owner-1"); // league admin, not a fixture coach
    const res = await POST(
      req({ type: "nominateMvp", side: "home", players: ["p1", "p2", "p3", "p4", "p5", "p6"] }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "No side to nominate" });
    expect(nominateMvpLiveMatchMock).not.toHaveBeenCalled();
  });

  it("rejects with 409 when a coach tries to nominate the RIVAL side (RAU-51)", async () => {
    // coach-home is the fixture's home team owner.
    finishedSetup("coach-home");
    const res = await POST(
      req({ type: "nominateMvp", side: "away", players: ["p1", "p2", "p3", "p4", "p5", "p6"] }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Not your team" });
    expect(nominateMvpLiveMatchMock).not.toHaveBeenCalled();
  });

  it("wires `nominateMvp` through nominateMvpLiveMatch with the OWNER-side team id + side (RAU-51)", async () => {
    finishedSetup("coach-home");
    nominateMvpLiveMatchMock.mockResolvedValue({ seq: 9, view: { seq: 9, status: "finished" } });
    const res = await POST(
      req({ type: "nominateMvp", side: "home", players: ["p1", "p2", "p3", "p4", "p5", "p6"] }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(nominateMvpLiveMatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        fixtureId: "f-1",
        teamId: "home-t",
        side: "home",
        players: ["p1", "p2", "p3", "p4", "p5", "p6"],
      }),
      expect.anything(),
    );
  });

  it("maps a nominateMvp 400 (invalid/dead/suspended nominees) to 400", async () => {
    finishedSetup("coach-home");
    nominateMvpLiveMatchMock.mockRejectedValue(Object.assign(new Error("mvp.unavailable"), { status: 400 }));
    const res = await POST(
      req({ type: "nominateMvp", side: "home", players: ["p1", "p2", "p3", "p4", "p5", "p6"] }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid MVP nominations" });
  });

  it("maps a nominateMvp 409 (not-finished / already-resolved) to 409", async () => {
    finishedSetup("coach-home");
    nominateMvpLiveMatchMock.mockRejectedValue(Object.assign(new Error("already resolved"), { status: 409 }));
    const res = await POST(
      req({ type: "nominateMvp", side: "home", players: ["p1", "p2", "p3", "p4", "p5", "p6"] }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Cannot nominate MVP in current state" });
  });

  it("rejects a malformed nominateMvp body (bad side / non-string players) with 400", async () => {
    finishedSetup("coach-home");
    let res = await POST(req({ type: "nominateMvp", side: "home", players: ["p1", 2, 3] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    res = await POST(req({ type: "nominateMvp", side: "midfield", players: [] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    expect(nominateMvpLiveMatchMock).not.toHaveBeenCalled();
  });
});

describe("POST .../live — RAU-14 post-resolve journeyman hire (hireJourneyman)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    prismaMock.team.findMany.mockResolvedValue([]);
  });

  function finishedSetup(sessionId = "owner-1") {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(8),
      status: "finished",
      finishedAt: new Date(2000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue({
      ...liveState,
      seq: 8,
      status: "finished",
      finishedAt: 2000,
      events: [],
    });
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("rejects with 409 when the caller owns NO side (admin/bye — read-only)", async () => {
    finishedSetup("owner-1"); // league admin, not a fixture coach
    const res = await POST(
      req({ type: "hireJourneyman", side: "home", journeymanId: "journeyman-home-t-1", hire: true }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "No side to hire" });
    expect(hireJourneymanLiveMatchMock).not.toHaveBeenCalled();
  });

  it("rejects with 409 when a coach decides the RIVAL side's journeyman (owner-only)", async () => {
    finishedSetup("coach-home");
    const res = await POST(
      req({ type: "hireJourneyman", side: "away", journeymanId: "journeyman-away-t-1", hire: true }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Not your team" });
    expect(hireJourneymanLiveMatchMock).not.toHaveBeenCalled();
  });

  it("wires `hireJourneyman` through hireJourneymanLiveMatch with the OWNER-side team id + side + decision", async () => {
    finishedSetup("coach-home");
    hireJourneymanLiveMatchMock.mockResolvedValue({
      journeymen: { home: [], away: [] },
      team: { id: "home-t", roster: [{ id: "new-1", name: "Aldric Martillo", positionalKey: "lineman" }], treasury: 450000 },
    });
    const res = await POST(
      req({ type: "hireJourneyman", side: "home", journeymanId: "journeyman-home-t-1", hire: true }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(hireJourneymanLiveMatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        fixtureId: "f-1",
        teamId: "home-t",
        side: "home",
        journeymanId: "journeyman-home-t-1",
        hire: true,
      }),
      expect.anything(),
    );
    expect(await res.json()).toMatchObject({
      journeymen: { home: [], away: [] },
      team: { id: "home-t", treasury: 450000 },
    });
  });

  it("wires the let-go decision (`hire: false`) through unchanged", async () => {
    finishedSetup("coach-home");
    hireJourneymanLiveMatchMock.mockResolvedValue({
      journeymen: { home: [], away: [] },
      team: { id: "home-t", roster: [], treasury: 0 },
    });
    const res = await POST(
      req({ type: "hireJourneyman", side: "home", journeymanId: "journeyman-home-t-1", hire: false }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(hireJourneymanLiveMatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ hire: false }),
      expect.anything(),
    );
  });

  it("maps a hire 400 (unknown journeyman) to 400", async () => {
    finishedSetup("coach-home");
    hireJourneymanLiveMatchMock.mockRejectedValue(Object.assign(new Error("unknown journeyman"), { status: 400 }));
    const res = await POST(
      req({ type: "hireJourneyman", side: "home", journeymanId: "journeyman-home-t-1", hire: true }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Unknown journeyman" });
  });

  it("maps a hire 409 (not-resolved / already-gone / roster-full / insufficient balance) to 409", async () => {
    finishedSetup("coach-home");
    hireJourneymanLiveMatchMock.mockRejectedValue(
      Object.assign(new Error("match not resolved"), { status: 409 }),
    );
    const res = await POST(
      req({ type: "hireJourneyman", side: "home", journeymanId: "journeyman-home-t-1", hire: true }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(409);
    // The route surfaces the STORE's specific guard message (the client retries
    // a "seq conflict" — so the exact message matters).
    expect(await res.json()).toEqual({ error: "match not resolved" });
  });

  it("rejects a malformed hireJourneyman body (bad side / missing hire flag) with 400", async () => {
    finishedSetup("coach-home");
    let res = await POST(req({ type: "hireJourneyman", side: "home", journeymanId: "j-1" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    res = await POST(req({ type: "hireJourneyman", side: "midfield", journeymanId: "j-1", hire: true }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    expect(hireJourneymanLiveMatchMock).not.toHaveBeenCalled();
  });

  it("ALLOWS the post-resolve hire on a FINISHED league (the RAU-40 guard exempts it — RAU-14)", async () => {
    // The last fixture's resolve finishes the league atomically; the hire is
    // the post-"Match reported" decision and must still run.
    authMock.mockResolvedValue(authSession("coach-home"));
    prismaMock.fixture.findFirst.mockResolvedValue({
      ...startedFixture("f-1", "lg-1"),
      league: {
        ownerId: "owner-1",
        status: "finished",
        turnClockEnabled: true,
        turnClockSeconds: 240 as const,
        teams: [{ userId: "coach-home" }, { userId: "coach-away" }],
      },
    });
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(8),
      status: "finished",
      finishedAt: new Date(2000).toISOString(),
    });
    hireJourneymanLiveMatchMock.mockResolvedValue({
      journeymen: { home: [], away: [] },
      team: { id: "home-t", roster: [{ id: "new-1", name: "Aldric Martillo", positionalKey: "lineman" }], treasury: 450000 },
    });
    const res = await POST(
      req({ type: "hireJourneyman", side: "home", journeymanId: "journeyman-home-t-1", hire: true }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(hireJourneymanLiveMatchMock).toHaveBeenCalledTimes(1);
  });
});

describe("POST .../live — LM-30 ready-phase inducement purchase (purchaseInducements)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(readyRow(5));
  });

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("404s when no LiveMatch row exists", async () => {
    authMock.mockResolvedValue(authSession("coach-away"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(null);
    const res = await POST(req({ type: "purchaseInducements", side: "away", items: [] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(404);
    expect(purchaseInducementsLiveMatchMock).not.toHaveBeenCalled();
  });

  it("409s a side-less admin (owns neither team) with no store call", async () => {
    authMock.mockResolvedValue(authSession("owner-1")); // league owner, no team
    const res = await POST(req({ type: "purchaseInducements", side: "home", items: [] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(purchaseInducementsLiveMatchMock).not.toHaveBeenCalled();
  });

  it("409s a coach who targets the RIVAL side (own-side restriction)", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    const res = await POST(req({ type: "purchaseInducements", side: "away", items: [{ id: "bribes", count: 1 }] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Not your team" });
    expect(purchaseInducementsLiveMatchMock).not.toHaveBeenCalled();
  });

  it("wires a lower-TV purchase through the store with team ids + items (200 view)", async () => {
    authMock.mockResolvedValue(authSession("coach-away"));
    purchaseInducementsLiveMatchMock.mockResolvedValue({
      seq: 6,
      view: { ...liveView({ seq: 6, status: "ready", startedAt: null, clockStartedAt: null }) },
    });
    const res = await POST(
      req({ type: "purchaseInducements", side: "away", items: [{ id: "bribes", count: 2 }] }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(purchaseInducementsLiveMatchMock).toHaveBeenCalledWith(
      {
        fixtureId: "f-1",
        homeTeamId: "home-t",
        awayTeamId: "away-t",
        side: "away",
        items: [{ id: "bribes", count: 2 }],
        now: expect.any(Number),
      },
      expect.anything(),
    );
    const body = await res.json();
    expect(body.view.viewerSide).toBe("away");
  });

  it("maps a store 409 (not-ready / not-the-lower-side / seq) to 409 with the store message", async () => {
    authMock.mockResolvedValue(authSession("coach-away"));
    purchaseInducementsLiveMatchMock.mockRejectedValue(
      Object.assign(new Error("only the lower-TV side may purchase"), { status: 409 }),
    );
    const res = await POST(req({ type: "purchaseInducements", side: "away", items: [{ id: "bribes", count: 1 }] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "only the lower-TV side may purchase" });
  });

  it("maps a store 400 (invalid cart) to 400", async () => {
    authMock.mockResolvedValue(authSession("coach-away"));
    purchaseInducementsLiveMatchMock.mockRejectedValue(
      Object.assign(new Error("cart costs 200000 over the 150000 budget"), { status: 400 }),
    );
    const res = await POST(req({ type: "purchaseInducements", side: "away", items: [{ id: "extra-training", count: 2 }] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
  });

  it("rejects a malformed purchaseInducements body with 400 and never calls the store", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    let res = await POST(req({ type: "purchaseInducements", side: "midfield", items: [] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    res = await POST(req({ type: "purchaseInducements", side: "home" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    res = await POST(req({ type: "purchaseInducements", side: "home", items: [{ id: 42, count: 1 }] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    expect(purchaseInducementsLiveMatchMock).not.toHaveBeenCalled();
  });
});

describe("POST .../live — inducement confirmation (confirmInducements, p. 94 order)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(readyRow(5));
  });

  const req = (body: unknown) =>
    new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  const ctx = { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never;

  it("wires the caller's own side through the store (200 view)", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    confirmInducementsLiveMatchMock.mockResolvedValue({
      seq: 6,
      view: { ...liveView({ seq: 6, status: "ready", startedAt: null, clockStartedAt: null }) },
    });
    const res = await POST(req({ type: "confirmInducements", side: "home" }), ctx);
    expect(res.status).toBe(200);
    expect(confirmInducementsLiveMatchMock).toHaveBeenCalledWith(
      { fixtureId: "f-1", homeTeamId: "home-t", awayTeamId: "away-t", side: "home", now: expect.any(Number) },
      expect.anything(),
    );
    expect((await res.json()).view.viewerSide).toBe("home");
  });

  it("409s the rival side and a side-less admin with no store call", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    let res = await POST(req({ type: "confirmInducements", side: "away" }), ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Not your team" });
    authMock.mockResolvedValue(authSession("owner-1"));
    res = await POST(req({ type: "confirmInducements", side: "home" }), ctx);
    expect(res.status).toBe(409);
    expect(confirmInducementsLiveMatchMock).not.toHaveBeenCalled();
  });

  it("passes a store 409 (higher side not confirmed yet) through with its message", async () => {
    authMock.mockResolvedValue(authSession("coach-away"));
    confirmInducementsLiveMatchMock.mockRejectedValue(
      Object.assign(new Error("the higher-value team has not confirmed yet"), { status: 409 }),
    );
    const res = await POST(req({ type: "confirmInducements", side: "away" }), ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "the higher-value team has not confirmed yet" });
  });

  it("404s without a LiveMatch row and 400s a malformed side", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    let res = await POST(req({ type: "confirmInducements", side: "midfield" }), ctx);
    expect(res.status).toBe(400);
    prismaMock.liveMatch.findFirst.mockResolvedValue(null);
    res = await POST(req({ type: "confirmInducements", side: "home" }), ctx);
    expect(res.status).toBe(404);
    expect(confirmInducementsLiveMatchMock).not.toHaveBeenCalled();
  });
});

describe("POST .../live — pre-match dice and kicker choice (preMatchDie, chooseKicker)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(readyRow(5));
    prismaMock.team.findMany.mockResolvedValue([]);
  });

  const req = (body: unknown) =>
    new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  const ctx = { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never;
  const storeResult = (tie = false) => ({
    seq: 6,
    tie,
    view: { ...liveView({ seq: 6, status: "ready", startedAt: null, clockStartedAt: null }) },
  });

  it("409s begin while the weather or the kick toss is missing", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    prismaMock.team.findMany.mockResolvedValue([]);
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(5),
      preMatch: { weatherDice: { home: 3, away: null }, kickDice: { home: 5, away: 2 }, kicking: "away" },
    });
    const res = await POST(req({ type: "begin" }), ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Pre-match dice are not finished yet" });
    expect(beginLiveMatchMock).not.toHaveBeenCalled();
  });

  it("409s the kick die while the inducements are still open, but not the weather die", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    const roster = Array.from({ length: 11 }, (_, i) => ({ id: `p${i + 1}`, name: `J${i + 1}`, positionalKey: "lineman" }));
    prismaMock.team.findMany.mockResolvedValue([
      { id: "home-t", treasury: 0, coaching: {}, raceId: "human", roster: roster, players: [{ valueBonus: 200000 }] },
      { id: "away-t", treasury: 0, coaching: {}, raceId: "human", roster: roster, players: [] },
    ]);
    prismaMock.player.findMany.mockResolvedValue([]);
    recordPreMatchDieLiveMatchMock.mockResolvedValue(storeResult());
    let res = await POST(req({ type: "preMatchDie", side: "home", kind: "kick", die: 4 }), ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Inducements are not finished yet" });
    expect(recordPreMatchDieLiveMatchMock).not.toHaveBeenCalled();
    res = await POST(req({ type: "preMatchDie", side: "home", kind: "weather", die: 4 }), ctx);
    expect(res.status).toBe(200);
  });

  it("records the caller's own die through the store and reports a tie", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    recordPreMatchDieLiveMatchMock.mockResolvedValue(storeResult(true));
    const res = await POST(req({ type: "preMatchDie", side: "home", kind: "kick", die: 4 }), ctx);
    expect(res.status).toBe(200);
    expect(recordPreMatchDieLiveMatchMock).toHaveBeenCalledWith(
      { fixtureId: "f-1", side: "home", kind: "kick", die: 4, now: expect.any(Number) },
      expect.anything(),
    );
    const body = await res.json();
    expect(body.tie).toBe(true);
    expect(body.view.viewerSide).toBe("home");
  });

  it("wires the toss winner's choice through the store", async () => {
    authMock.mockResolvedValue(authSession("coach-away"));
    chooseKickerLiveMatchMock.mockResolvedValue(storeResult());
    const res = await POST(req({ type: "chooseKicker", side: "away", kicking: "home" }), ctx);
    expect(res.status).toBe(200);
    expect(chooseKickerLiveMatchMock).toHaveBeenCalledWith(
      { fixtureId: "f-1", side: "away", kicking: "home", now: expect.any(Number) },
      expect.anything(),
    );
  });

  it("409s the rival side and a side-less admin with no store call", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    let res = await POST(req({ type: "preMatchDie", side: "away", kind: "weather", die: 3 }), ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Not your team" });
    res = await POST(req({ type: "chooseKicker", side: "away", kicking: "home" }), ctx);
    expect(res.status).toBe(409);
    authMock.mockResolvedValue(authSession("owner-1"));
    res = await POST(req({ type: "preMatchDie", side: "home", kind: "weather", die: 3 }), ctx);
    expect(res.status).toBe(409);
    expect(recordPreMatchDieLiveMatchMock).not.toHaveBeenCalled();
    expect(chooseKickerLiveMatchMock).not.toHaveBeenCalled();
  });

  it("passes the rule's 409 message through verbatim; an out-of-range die reaches the store", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    recordPreMatchDieLiveMatchMock.mockRejectedValue(
      Object.assign(new Error("Invalid pre-match die"), { status: 409 }),
    );
    const res = await POST(req({ type: "preMatchDie", side: "home", kind: "weather", die: 9 }), ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Invalid pre-match die" });
  });

  it("wires the caller's fan die through the store", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    recordPreMatchDieLiveMatchMock.mockResolvedValue(storeResult());
    const res = await POST(req({ type: "preMatchDie", side: "home", kind: "fan", die: 2 }), ctx);
    expect(res.status).toBe(200);
    expect(recordPreMatchDieLiveMatchMock).toHaveBeenCalledWith(
      { fixtureId: "f-1", side: "home", kind: "fan", die: 2, now: expect.any(Number) },
      expect.anything(),
    );
  });

  it("wires the caller's line-up check through the store", async () => {
    authMock.mockResolvedValue(authSession("coach-away"));
    checkPreMatchLineupMock.mockResolvedValue(storeResult());
    const res = await POST(req({ type: "preMatchLineup", side: "away" }), ctx);
    expect(res.status).toBe(200);
    expect((await res.json()).view.viewerSide).toBe("away");
    expect(checkPreMatchLineupMock).toHaveBeenCalledWith(
      { fixtureId: "f-1", side: "away", now: expect.any(Number) },
      expect.anything(),
    );
  });

  it("403s a line-up check for the rival side and for a side-less admin", async () => {
    for (const user of ["coach-home", "owner-1"]) {
      authMock.mockResolvedValue(authSession(user));
      const res = await POST(req({ type: "preMatchLineup", side: "away" }), ctx);
      expect([user, res.status]).toEqual([user, 403]);
    }
    expect(checkPreMatchLineupMock).not.toHaveBeenCalled();
  });

  it("401s a line-up check without a session and 400s a malformed side", async () => {
    authMock.mockResolvedValue(null);
    expect((await POST(req({ type: "preMatchLineup", side: "home" }), ctx)).status).toBe(401);
    authMock.mockResolvedValue(authSession("coach-home"));
    expect((await POST(req({ type: "preMatchLineup", side: "midfield" }), ctx)).status).toBe(400);
    expect(checkPreMatchLineupMock).not.toHaveBeenCalled();
  });

  it("passes the line-up store 409 through with its message", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    checkPreMatchLineupMock.mockRejectedValue(Object.assign(new Error("Line-up already checked"), { status: 409 }));
    const res = await POST(req({ type: "preMatchLineup", side: "home" }), ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Line-up already checked" });
  });

  it("409s a line-up check in a finished league", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    const fixture = startedFixture("f-1", "lg-1");
    prismaMock.fixture.findFirst.mockResolvedValue({
      ...fixture,
      league: { ...(fixture.league as Record<string, unknown>), status: "finished" },
    });
    const res = await POST(req({ type: "preMatchLineup", side: "home" }), ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "League is finished" });
    expect(checkPreMatchLineupMock).not.toHaveBeenCalled();
  });

  it("400s a malformed shape (unknown kind, missing die, bad kicking) before any store call", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    for (const body of [
      { type: "preMatchDie", side: "home", kind: "luck", die: 3 },
      { type: "preMatchDie", side: "home", kind: "kick" },
      { type: "chooseKicker", side: "home", kicking: "midfield" },
    ]) {
      expect((await POST(req(body), ctx)).status).toBe(400);
    }
    expect(recordPreMatchDieLiveMatchMock).not.toHaveBeenCalled();
    expect(chooseKickerLiveMatchMock).not.toHaveBeenCalled();
  });
});

describe("POST .../live — LM-33 prayer-roll capture (recordPrayerRolls)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue(readyRow(5));
  });

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("wires the own-side rolls through the store (200 view passthrough)", async () => {
    authMock.mockResolvedValue(authSession("coach-away"));
    recordPrayerRollsLiveMatchMock.mockResolvedValue({
      seq: 6,
      view: { ...liveView({ seq: 6, status: "ready", startedAt: null, clockStartedAt: null }) },
    });
    const res = await POST(
      req({ type: "recordPrayerRolls", side: "away", rolls: [7, 12] }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    expect(recordPrayerRollsLiveMatchMock).toHaveBeenCalledWith(
      {
        fixtureId: "f-1",
        side: "away",
        rolls: [7, 12],
        now: expect.any(Number),
      },
      expect.anything(),
    );
    const body = await res.json();
    expect(body.view.viewerSide).toBe("away");
  });

  it("409s a coach who targets the RIVAL side with \"Not your team\" and no store call", async () => {
    authMock.mockResolvedValue(authSession("coach-home"));
    const res = await POST(req({ type: "recordPrayerRolls", side: "away", rolls: [7] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Not your team" });
    expect(recordPrayerRollsLiveMatchMock).not.toHaveBeenCalled();
  });

  it("409s a side-less admin (owns neither team) with no store call", async () => {
    authMock.mockResolvedValue(authSession("owner-1")); // league owner, no team
    const res = await POST(req({ type: "recordPrayerRolls", side: "home", rolls: [7] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(409);
    expect(recordPrayerRollsLiveMatchMock).not.toHaveBeenCalled();
  });

  it("passes the four LM-33 store 409 strings through verbatim", async () => {
    authMock.mockResolvedValue(authSession("coach-away"));
    for (const message of [
      "Invalid prayer roll",
      "Duplicate prayer roll",
      "Rolls exceed purchased prayers",
      "Prayer rolls already recorded",
    ]) {
      recordPrayerRollsLiveMatchMock.mockRejectedValueOnce(
        Object.assign(new Error(message), { status: 409 }),
      );
      const res = await POST(req({ type: "recordPrayerRolls", side: "away", rolls: [7] }), {
        params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
      } as never);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: message });
    }
  });

  it("passes a store 404 through with the store message", async () => {
    authMock.mockResolvedValue(authSession("coach-away"));
    recordPrayerRollsLiveMatchMock.mockRejectedValue(
      Object.assign(new Error("not found"), { status: 404 }),
    );
    const res = await POST(req({ type: "recordPrayerRolls", side: "away", rolls: [7] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not found" });
  });

  it("rejects a malformed recordPrayerRolls body with 400 and never calls the store", async () => {
    authMock.mockResolvedValue(authSession("coach-away"));
    // rolls missing entirely.
    let res = await POST(req({ type: "recordPrayerRolls", side: "away" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    // rolls is not an array.
    res = await POST(req({ type: "recordPrayerRolls", side: "away", rolls: "7" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    // rolls carries a non-number face (content validation is the store's 409).
    res = await POST(req({ type: "recordPrayerRolls", side: "away", rolls: ["7"] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    // side outside home/away.
    res = await POST(req({ type: "recordPrayerRolls", side: "midfield", rolls: [7] }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(400);
    expect(recordPrayerRollsLiveMatchMock).not.toHaveBeenCalled();
  });
});

describe("GET .../live — LM-30 SSE snapshot exposes the persisted inducement cart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    authMock.mockResolvedValue(authSession("coach-home"));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveEvent.findMany.mockResolvedValue([]);
    hubMock.subscribe.mockReturnValue(hubMock.unsubscribe);
  });

  it("carries the parsed per-side cart on the snapshot frame when the row has one", async () => {
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(5),
      inducements: { home: [{ id: "bribes", count: 2 }], away: [] },
      // LM-34: the snapshot also carries the persisted per-side prayer rolls.
      prayerRolls: { home: [7], away: [] },
    });
    liveMatchRowToStateMock.mockReturnValue({ ...readyState, seq: 5, events: [] });

    const res = await GET(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live"),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("event: snapshot");
    expect(first).toContain('"inducements":{"home":[{"id":"bribes","count":2}],"away":[]}');
    expect(first).toContain('"prayerRolls":{"home":[7],"away":[]}');
    await reader.cancel();
  });

  it("exposes a null cart on the snapshot when the row never persisted one", async () => {
    prismaMock.liveMatch.findFirst.mockResolvedValue(readyRow(5));
    liveMatchRowToStateMock.mockReturnValue({ ...readyState, seq: 5, events: [] });

    const res = await GET(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live"),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("event: snapshot");
    expect(first).toContain('"inducements":null');
    expect(first).toContain('"prayerRolls":null');
    await reader.cancel();
  });
});

describe("POST .../live — weather change capture (S2: Cambiar clima)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
  });

  /** Home is active (liveState.activeSide = home). */
  function liveSetup(sessionId: string, state: Record<string, unknown> = liveState) {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(3),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue(state);
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
  }

  function post(body: unknown) {
    return POST(
      new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
      }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
  }

  it("200 + appends a side-less weather event derived from the 2D6 (no turn flip)", async () => {
    liveSetup("coach-home");
    const res = await post({ type: "weather", roll: 11 });
    expect(res.status).toBe(200);
    const transitionArg = applyTransitionMock.mock.calls[0][0];
    const event = transitionArg.next.events[0];
    expect(event.kind).toBe("weather");
    expect(event.side).toBeNull();
    expect(event.playerRosterId).toBeNull();
    expect(event.payload).toEqual({ value: "rain", roll: 11 });
    // A weather capture never flips the turn or touches the clock/score.
    expect(transitionArg.next.activeSide).toBe("home");
    expect(transitionArg.next.turnNumber).toBe(liveState.turnNumber);
    expect(transitionArg.next.homeScore).toBe(0);
    expect(transitionArg.next.awayScore).toBe(0);
  });

  it("ignores a weather named by the client: the roll decides it", async () => {
    liveSetup("coach-home");
    const res = await post({ type: "weather", value: "blizzard", roll: 7 });
    expect(res.status).toBe(200);
    const event = applyTransitionMock.mock.calls[0][0].next.events[0];
    expect(event.payload).toEqual({ value: "perfect", roll: 7 });
  });

  it("400 (no mutation) for a missing, malformed or out-of-range 2D6 (2..12 integer only)", async () => {
    for (const roll of [undefined, 0, 1, 13, 2.5, "5", true]) {
      vi.clearAllMocks();
      liveSetup("coach-home");
      const res = await post({ type: "weather", roll });
      expect(res.status, String(roll)).toBe(400);
      expect(applyTransitionMock).not.toHaveBeenCalled();
    }
  });

  it("200 for the 2D6 boundaries (2 and 12) — the rulebook weather roll range", async () => {
    for (const [value, roll] of [["heat", 2], ["blizzard", 12]] as const) {
      vi.clearAllMocks();
      liveSetup("coach-home");
      const res = await post({ type: "weather", roll });
      expect(res.status, String(roll)).toBe(200);
      const event = applyTransitionMock.mock.calls[0][0].next.events[0];
      expect(event.payload).toEqual({ value, roll });
    }
  });

  it("409 (no mutation) when the NON-active coach records a weather change", async () => {
    liveSetup("coach-away");
    const res = await post({ type: "weather", roll: 2 });
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("409 (no mutation) when the league admin (no side) records a weather change (D14)", async () => {
    liveSetup("owner-1");
    const res = await post({ type: "weather", roll: 5 });
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("409 (no mutation) when recorded outside a live match (wrong state)", async () => {
    liveSetup("coach-home", readyState);
    const res = await post({ type: "weather", roll: 5 });
    expect(res.status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });
});

/**
 * T26a (L88 SPP map carve-out, payload flags ONLY): production event payloads
 * carry the flags the shipped T27 earn rule consumes — `causerSkills` + the
 * CAUSER-side `brawlinBrutes` on caused casualties, `brawlinBrutes` on a TD
 * scored by a «Brutos Peleones» race (Khorne/Orcos/Enanos/Ogros/Nurgle/Orcos
 * Negros). Self-inflicted casualties carry NO flags (absence is the contract);
 * a foul payload stays `{ victimRosterId }` (foul SPP is prayer-13-only).
 * activePrayers persistence/capture is a SEPARATE task (user, 2026-11-23).
 */
describe("POST .../live — T26a SPP payload flags (causerSkills / brawlinBrutes, L88)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
  });

  /**
   * Home is active (liveState.activeSide = home). Roster: p1/p2 home, p9 away.
   * Options pin the CAUSER-side (home) team race and the causer's skills.
   */
  function liveSetup(
    sessionId: string,
    opts: { homeRaceId?: string; causerSkills?: unknown } = {},
  ) {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(3),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue(liveState);
    prismaMock.player.findMany.mockResolvedValue([
      opts.causerSkills !== undefined
        ? { teamId: "home-t", rosterPlayerId: "p1", skills: opts.causerSkills }
        : { teamId: "home-t", rosterPlayerId: "p1" },
      { teamId: "home-t", rosterPlayerId: "p2" },
      { teamId: "away-t", rosterPlayerId: "p9" },
    ]);
    prismaMock.team.findMany.mockResolvedValue([
      {
        id: "home-t",
        raceId: opts.homeRaceId ?? "human",
        roster: [
          { id: "p1", name: "P1", positionalKey: "lineman" },
          { id: "p2", name: "P2", positionalKey: "lineman" },
        ],
      },
      { id: "away-t", raceId: "human", roster: [{ id: "p9", name: "P9", positionalKey: "lineman" }] },
    ]);
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("td by a «Brutos Peleones» scorer race (orc) → payload exactly { brawlinBrutes: true }", async () => {
    liveSetup("coach-home", { homeRaceId: "orc" });
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(req({ type: "td", side: "home", playerRosterId: "p1" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    const event = applyTransitionMock.mock.calls[0][0].next.events[0];
    expect(event.kind).toBe("td");
    expect(event.payload).toEqual({ brawlinBrutes: true });
  });

  it("td by a non-Brutos scorer race (human) → payload exactly {} (no invented flags)", async () => {
    liveSetup("coach-home", { homeRaceId: "human" });
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(req({ type: "td", side: "home", playerRosterId: "p1" }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
    expect(res.status).toBe(200);
    const event = applyTransitionMock.mock.calls[0][0].next.events[0];
    expect(event.kind).toBe("td");
    expect(event.payload).toEqual({});
  });

  it("caused casualty stamps causerSkills + the CAUSER-side brawlinBrutes (khorne earner, victim opposite)", async () => {
    // Home (active) records a blitz casualty: victim p9 away, causer p1 home —
    // the causer is the EARNEE, so the flags read the causer's skills and the
    // causer's side race (home-t = khorne), never the victim's.
    liveSetup("coach-home", { homeRaceId: "khorne", causerSkills: ["violent-innovator"] });
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(
      req({ type: "casualty", side: "away", victimRosterId: "p9", causerRosterId: "p1", cause: "blitz", roll16: 13, roll6: 4 }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    const event = applyTransitionMock.mock.calls[0][0].next.events[0];
    expect(event.kind).toBe("casualty");
    expect(event.payload).toMatchObject({
      causerSkills: ["violent-innovator"],
      brawlinBrutes: true,
    });
  });

  it("self-inflicted crowd casualty (no causer) carries NEITHER causerSkills NOR brawlinBrutes (absence is the contract)", async () => {
    liveSetup("coach-away", { homeRaceId: "khorne", causerSkills: ["violent-innovator"] });
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(
      req({ type: "casualty", side: "away", victimRosterId: "p9", cause: "crowd", roll16: 12 }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    const event = applyTransitionMock.mock.calls[0][0].next.events[0];
    expect(event.kind).toBe("casualty");
    expect(event.payload).not.toHaveProperty("causerSkills");
    expect(event.payload).not.toHaveProperty("brawlinBrutes");
  });

  it("causer without skills on a non-Brutos race stamps causerSkills: [] (honest presence) and NO brawlinBrutes", async () => {
    liveSetup("coach-home", { homeRaceId: "human" });
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView() });
    const res = await POST(
      req({ type: "casualty", side: "away", victimRosterId: "p9", causerRosterId: "p1", cause: "blitz", roll16: 13, roll6: 4 }),
      { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never,
    );
    expect(res.status).toBe(200);
    const event = applyTransitionMock.mock.calls[0][0].next.events[0];
    expect(event.kind).toBe("casualty");
    expect(event.payload).toMatchObject({ causerSkills: [] });
    expect(event.payload).not.toHaveProperty("brawlinBrutes");
  });
});

describe("POST .../live — closing-phase MVP draw (drawMvp)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
    prismaMock.team.findMany.mockResolvedValue([]);
    drawLiveMvpMock.mockResolvedValue({
      seq: 9,
      view: { seq: 9 },
      draw: { playerId: "p3", roll: 3 },
      mvp: null,
    });
  });

  function finishedSetup(sessionId = "owner-1") {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(8),
      status: "finished",
      finishedAt: new Date(2000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue({
      ...liveState,
      seq: 8,
      status: "finished",
      finishedAt: 2000,
      events: [],
    });
  }

  function req(body: unknown) {
    return new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  const six = ["p1", "p2", "p3", "p4", "p5", "p6"];
  const post = (side: "home" | "away", players: unknown = six) =>
    POST(req({ type: "drawMvp", side, players }), {
      params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }),
    } as never);
  const fixture = () => startedFixture("f-1", "lg-1");

  it("lets a coach draw for their own side and returns the draw", async () => {
    finishedSetup("coach-home");

    const res = await post("home");

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ draw: { playerId: "p3", roll: 3 }, mvp: null });
    expect(drawLiveMvpMock).toHaveBeenCalledWith(
      expect.objectContaining({ fixtureId: "f-1", side: "home", players: six }),
      expect.anything(),
    );
  });

  it("rejects a coach drawing for the rival with 409", async () => {
    finishedSetup("coach-home");

    const res = await post("away");

    expect(res.status).toBe(409);
    expect(drawLiveMvpMock).not.toHaveBeenCalled();
  });

  it("lets the league admin draw for either absent coach", async () => {
    finishedSetup("owner-1");

    const res = await post("away");

    expect(res.status).toBe(200);
    expect(drawLiveMvpMock).toHaveBeenCalledWith(
      expect.objectContaining({ side: "away", teamId: fixture().awayTeamId }),
      expect.anything(),
    );
  });

  it.each([
    [400, "Invalid MVP nominations"],
    [409, "Cannot draw the MVP in current state"],
  ])("maps a store %i to its error", async (status, error) => {
    finishedSetup("owner-1");
    drawLiveMvpMock.mockRejectedValue(Object.assign(new Error("x"), { status }));

    const res = await post("home");

    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
  });

  it("rejects a malformed body with 400", async () => {
    finishedSetup("owner-1");

    const res = await post("home", "p1");

    expect(res.status).toBe(400);
    expect(drawLiveMvpMock).not.toHaveBeenCalled();
  });
});

describe("POST .../live — «Tiempo muerto» (kick-off event, p. 48)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAuthEnabledMock.mockReturnValue(true);
  });

  async function post(sessionId: string, latestKind: string) {
    authMock.mockResolvedValue(authSession(sessionId));
    prismaMock.fixture.findFirst.mockResolvedValue(startedFixture("f-1", "lg-1"));
    prismaMock.liveMatch.findFirst.mockResolvedValue({
      ...readyRow(3),
      status: "live",
      startedAt: new Date(1000).toISOString(),
      homeTurnMs: 0,
      awayTurnMs: 0,
      clockStartedAt: new Date(1000).toISOString(),
    });
    liveMatchRowToStateMock.mockReturnValue(liveState);
    prismaMock.liveEvent.findFirst.mockResolvedValue({ kind: latestKind });
    applyTransitionMock.mockResolvedValue({ seq: 4, view: liveView({ status: "live" }) });
    const request = new Request("http://localhost:3000/api/leagues/lg-1/fixtures/f-1/live", {
      method: "POST",
      body: JSON.stringify({ type: "timeOut" }),
      headers: { "content-type": "application/json" },
    });
    return POST(request, { params: Promise.resolve({ id: "lg-1", fixtureId: "f-1" }) } as never);
  }

  it("lets the active coach record it at the start of a drive", async () => {
    expect((await post("coach-home", "td")).status).toBe(200);
    expect(applyTransitionMock).toHaveBeenCalled();
  });

  it("rejects a second one in the same drive with 409", async () => {
    expect((await post("coach-home", "timeOut")).status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });

  it("rejects the non-active coach with 409", async () => {
    expect((await post("coach-away", "td")).status).toBe(409);
    expect(applyTransitionMock).not.toHaveBeenCalled();
  });
});
