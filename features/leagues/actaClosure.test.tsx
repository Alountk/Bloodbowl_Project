import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import {
  submitResult,
  type LiveMatchView,
  type MatchDetail,
  type MatchPlayer,
} from "./api";
import { buildResultPrefill } from "./resultPrefill";
import { actaPrefill, buildActaPayload } from "./acta/actaState";
import { ActaClosure, canCloseActa } from "./actaClosure";

/**
 * T5 Slice F (MAW-10 · Single Closure Surface) — the unified closure that runs
 * from the Acta en Vivo sheet on V2. The derived acta comes from the Slice E
 * pipeline (`buildResultPrefill` → `actaPrefill` / `planBajas`) and the surface
 * asks ONLY the missing data (pending casualty rolls, the MVP draws, fan factor/winnings);
 * events captured live are NEVER re-keyed. Submission goes through the EXISTING
 * acta/result path (`buildActaPayload` → `submitResult` → POST /result) with
 * the same request shape and server guards; this suite spies `submitResult` to
 * pin the payload against the derived acta. The MAW-1 visibility guards are
 * mirrored client-side in `canCloseActa` (the server stays authoritative).
 *
 * Assertions run in the ES dictionary (bare `useI18n()` fallback); the closure
 * copy is Spanish per the creation/closure convention.
 */

vi.mock("./api", async (importOriginal) => {
  const original = await importOriginal<typeof import("./api")>();
  return {
    ...original,
    submitResult: vi.fn(() =>
      Promise.resolve({
        fixtureId: "f1",
        status: "played" as const,
        homeScore: 2,
        awayScore: 1,
        winnerId: "t1",
      }),
    ),
  };
});

afterEach(() => {
  vi.clearAllMocks();
});

function player(rosterPlayerId: string, name: string): MatchPlayer {
  return {
    rosterPlayerId,
    name,
    positionalKey: "lineman",
    pe: 0,
    skills: [],
    injuries: [],
    alive: true,
    missNextMatch: false,
    valueBonus: 0,
  };
}

/** The fully captured feed: 2 home TDs, 1 away TD, a completion, a foul and
 *  ONE casualty whose 1D16 is still PENDING (no `roll16` in the payload). */
const CAPTURED_EVENTS: LiveMatchView["events"] = [
  { seq: 1, kind: "td", side: "home", playerRosterId: "p1", half: 1, turnNumber: 1, payload: {}, at: 1000 },
  { seq: 2, kind: "td", side: "home", playerRosterId: "p2", half: 1, turnNumber: 3, payload: {}, at: 2000 },
  { seq: 3, kind: "td", side: "away", playerRosterId: "p3", half: 1, turnNumber: 4, payload: {}, at: 3000 },
  { seq: 4, kind: "completion", side: "home", playerRosterId: "p1", half: 1, turnNumber: 5, payload: {}, at: 4000 },
  {
    seq: 5,
    kind: "foul",
    side: "home",
    playerRosterId: "p2",
    half: 1,
    turnNumber: 6,
    payload: { victimRosterId: "p4" },
    at: 5000,
  },
  {
    seq: 6,
    kind: "casualty",
    side: "away",
    playerRosterId: "p4",
    half: 1,
    turnNumber: 7,
    payload: { victimRosterId: "p4", causerRosterId: "p2" },
    at: 6000,
  },
];

function finishedLive(overrides: Partial<LiveMatchView> = {}): LiveMatchView {
  return {
    seq: 6,
    status: "finished",
    half: 1,
    turnNumber: 8,
    activeSide: "home",
    homeConsented: true,
    awayConsented: true,
    viewerSide: "home",
    startedAt: 1000,
    elapsed: 600000,
    homeTurnMs: 300000,
    awayTurnMs: 300000,
    paused: false,
    homeScore: 2,
    awayScore: 1,
    finishedAt: 999000,
    concedeProposedBy: null,
    mvpNominations: { home: null, away: null },
    mvpDraws: { home: { playerId: "p1", roll: 1 }, away: { playerId: "p3", roll: 1 } },
    resolutionState: {
      home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
      away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
    },
    events: CAPTURED_EVENTS,
    ...overrides,
  };
}

function capturedDetail(overrides: Partial<MatchDetail> = {}): MatchDetail {
  return {
    fixture: {
      id: "f1",
      leagueId: "l1",
      round: 4,
      homeTeamId: "t1",
      awayTeamId: "t2",
      createdAt: "2026-02-01",
      scheduledAt: "2026-03-01T20:00:00",
      winnerId: null,
      status: "scheduled",
      homeOwner: { id: "u1", name: "Coach A" },
      awayOwner: { id: "u2", name: "Coach B" },
      proposals: [],
    },
    result: null,
    homeTeam: {
      id: "t1",
      name: "Reavers",
      raceId: "human",
      user: { id: "u1", name: "Coach A", email: "a@x", avatar: null },
      players: [player("p1", "Blitzer A"), player("p2", "Lineman B")],
    },
    awayTeam: {
      id: "t2",
      name: "Dwarves",
      raceId: "dwarf",
      user: { id: "u2", name: "Coach B", email: "b@x", avatar: null },
      players: [player("p3", "Blitzer C"), player("p4", "Lineman D")],
    },
    live: finishedLive(),
    liveWinnings: null,
    ...overrides,
  };
}

const LEAGUE = { name: "North Reikland", ownerId: "u1", status: "started" as const };
const PARTICIPANT = { id: "u1", role: "user" };

function renderClosure(
  overrides: Partial<MatchDetail> = {},
  league: typeof LEAGUE = LEAGUE,
  viewer: { id?: string | null; role?: string | null } = PARTICIPANT,
) {
  const detail = capturedDetail(overrides);
  const onClose = vi.fn();
  const onSubmitted = vi.fn(() => Promise.resolve());
  render(
    <ActaClosure detail={detail} league={league} viewer={viewer} onClose={onClose} onSubmitted={onSubmitted} />,
  );
  return { detail, onClose, onSubmitted };
}

describe("MAW-10 · Closure asks only missing data", () => {
  it("a fully captured live match asks only for the two MVP draws", () => {
    renderClosure({ live: finishedLive({ mvpDraws: { home: null, away: null } }) });

    expect(screen.getByTestId("closing-mvp-home")).toBeTruthy();
    expect(screen.getByTestId("closing-mvp-away")).toBeTruthy();
    expect(screen.queryAllByRole("spinbutton")).toHaveLength(0);
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    // The pending casualty is rolled by the server, never typed.
    expect(screen.queryByTestId("roll-stepper-16")).toBeNull();
    expect(submitResult).not.toHaveBeenCalled();
  });

  it("MAW-10 · no re-entry: captured TD / completion / foul events never appear as editable fields", () => {
    renderClosure();

    // No editable field is named after a captured acta action.
    for (const label of [/anotación/i, /pase completo/i, /falta/i, /intercepción/i, /baja/i, /touchdown/i]) {
      expect(screen.queryByRole("spinbutton", { name: label })).toBeNull();
      expect(screen.queryByRole("textbox", { name: label })).toBeNull();
    }
    // The captured events ride through as the READ-ONLY derived summary only.
    expect(screen.getAllByText(/Anotación/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Pase completo/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Falta/).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole("spinbutton")).toHaveLength(0);
  });

  it("MAW-10 · the result posts from derived data: the submission payload equals the derived acta plus the asked missing data", async () => {
    renderClosure();

    // The expected acta: the Slice E derived pipeline output + the missing data.
    const derived = actaPrefill(buildResultPrefill(finishedLive()));
    const expected = {
      ...derived,
      home: { ...derived.home, mvpGrantee: "p1" },
      away: { ...derived.away, mvpGrantee: "p3" },
    };

    await waitFor(() =>
      expect(submitResult).toHaveBeenCalledWith("l1", "f1", buildActaPayload(expected)),
    );

    // The captured events ride in the payload untouched (no re-keyed entry).
    const payload = vi.mocked(submitResult).mock.calls[0][2];
    expect(payload.home.players).toEqual(
      expect.arrayContaining([
        {
          rosterPlayerId: "p1",
          tds: 1,
          casualties: 0,
          completions: 1,
          interceptions: 0,
          fouls: 0,
          throwTeamMates: 0,
          landedSafe: 0,
        },
        {
          rosterPlayerId: "p2",
          tds: 1,
          casualties: 1,
          completions: 0,
          interceptions: 0,
          fouls: 1,
          throwTeamMates: 0,
          landedSafe: 0,
        },
      ]),
    );
    expect(payload.away.players).toEqual(
      expect.arrayContaining([
        {
          rosterPlayerId: "p3",
          tds: 1,
          casualties: 0,
          completions: 0,
          interceptions: 0,
          fouls: 0,
          throwTeamMates: 0,
          landedSafe: 0,
        },
      ]),
    );
    // The derived victim + the captured score post without re-entry.
    expect(payload.home.casualties).toEqual([{ team: "away", rosterPlayerId: "p4" }]);
    expect(payload.home.score).toBe(2);
    expect(payload.away.score).toBe(1);
  });

  it("sends the recorded pre-match fan factor so the review can show winnings", async () => {
    const fans = {
      seq: 0, kind: "fan_factor" as const, side: null, playerRosterId: null, half: 1, turnNumber: 1,
      payload: { home: { base: 5, dice: 1, total: 6 }, away: { base: 2, dice: 2, total: 4 } }, at: 1,
    };
    renderClosure({ live: finishedLive({ events: [fans, ...CAPTURED_EVENTS] }) });

    await waitFor(() => expect(submitResult).toHaveBeenCalled());
    const payload = vi.mocked(submitResult).mock.calls[0][2];
    expect(payload.home.ff).toBe(6);
    expect(payload.away.ff).toBe(4);
  });
});

describe("MAW-10 · Guards preserved (MAW-1 mirrors, server stays authoritative)", () => {
  it("GIVEN a fixture that is not playable by the current viewer WHEN the closure surface is requested THEN it is denied exactly as the MAW-1 guards require", () => {
    const detail = capturedDetail();
    const spectator = { id: "u9", role: "user" };
    expect(canCloseActa(detail, LEAGUE, spectator)).toBe(false);

    renderClosure({}, LEAGUE, spectator);

    // Denied: the denial panel renders and the surface asks NOTHING.
    expect(screen.getByTestId("acta-closure-denied")).toBeTruthy();
    expect(screen.queryAllByRole("spinbutton")).toHaveLength(0);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: "Guardar acta" })).toBeNull();
    expect(screen.queryByTestId("acta-closure-roll-home-0")).toBeNull();
  });

  it("MAW-1 actor clause: only a participant or an admin may request the closure", () => {
    const detail = capturedDetail();
    // Participant captains (MatchCard's isParticipant).
    expect(canCloseActa(detail, LEAGUE, { id: "u1", role: "user" })).toBe(true);
    expect(canCloseActa(detail, LEAGUE, { id: "u2", role: "user" })).toBe(true);
    // The league owner (admin) even when they captain neither team.
    expect(canCloseActa(detail, { ...LEAGUE, ownerId: "u0" }, { id: "u0", role: "user" })).toBe(true);
    // A `leagues.manage` holder (developer/admin) on any league.
    expect(canCloseActa(detail, { ...LEAGUE, ownerId: "u0" }, { id: "dev", role: "developer" })).toBe(true);
    // A plain member/spectator and an anonymous viewer are denied.
    expect(canCloseActa(detail, LEAGUE, { id: "u9", role: "user" })).toBe(false);
    expect(canCloseActa(detail, LEAGUE, { id: null, role: null })).toBe(false);
    expect(canCloseActa(detail, LEAGUE, {})).toBe(false);
  });

  it("MAW-1 lifecycle clauses: leagueFinished hides everything, live-active hides the result load, a reported fixture is never re-opened", () => {
    const detail = capturedDetail();
    // leagueFinished hides everything (RAU-40).
    expect(canCloseActa(detail, { ...LEAGUE, status: "finished" }, PARTICIPANT)).toBe(false);
    // live-active hides result load (MatchCard `!liveActive`).
    expect(
      canCloseActa({ ...detail, live: finishedLive({ status: "live" }) }, LEAGUE, PARTICIPANT),
    ).toBe(false);
    expect(
      canCloseActa({ ...detail, live: finishedLive({ status: "ready" }) }, LEAGUE, PARTICIPANT),
    ).toBe(false);
    // An already-reported fixture (route 409 "already has a result").
    expect(canCloseActa({ ...detail, result: { ...reportedResult() } }, LEAGUE, PARTICIPANT)).toBe(false);
    // A non-scheduled fixture is not a result-load target either.
    expect(
      canCloseActa(
        { ...detail, fixture: { ...detail.fixture, status: "played" } },
        LEAGUE,
        PARTICIPANT,
      ),
    ).toBe(false);
  });
});

/** Minimal reported-result shape for the already-played guard probe. */
function reportedResult() {
  return {
    id: "mr1",
    fixtureId: "f1",
    weather: "Perfecto",
    scores: {
      home: { score: 2, casualties: [], pe: [] },
      away: { score: 1, casualties: [], pe: [] },
      winnerId: "t1",
    },
    pettyCash: null,
    loadedBy: "u1",
    createdAt: "2026-03-01T21:00:00.000Z",
  };
}

describe("Closure weather follows the live capture", () => {
  const weather = (seq: number, value: string, roll?: number) => ({
    seq, kind: "weather" as const, side: null, playerRosterId: null, half: 1, turnNumber: 1,
    payload: roll == null ? { value } : { value, roll }, at: seq * 1000,
  });

  it("GIVEN the weather changed live WHEN the closure derives THEN it records the latest weather, not the default", () => {
    renderClosure({
      live: finishedLive({
        events: [weather(0, "perfect", 7), ...CAPTURED_EVENTS, weather(7, "rain")],
      }),
    });
    const text = screen.getByTestId("acta-closure").textContent ?? "";
    expect(text).toContain("Lluvioso");
    expect(text).not.toContain("Perfecto");
  });

  it("GIVEN a live weather prefill WHEN the payload is built THEN it carries the canonical weather value", () => {
    const seed = actaPrefill(buildResultPrefill(finishedLive()), "Ventisca");
    expect(buildActaPayload(seed).weather).toBe("Ventisca");
  });
});

describe("Closure inducements", () => {
  it("GIVEN a live cart WHEN the closure reviews the acta THEN it names the purchases", () => {
    renderClosure({
      live: finishedLive({ inducements: { home: [{ id: "bribes", count: 1 }], away: [] } }),
    });
    expect(screen.getByTestId("acta-closure").textContent).toContain("incentivos Sobornos ×1 / —");
  });
});
