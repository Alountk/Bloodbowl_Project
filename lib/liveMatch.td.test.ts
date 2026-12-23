import { describe, expect, it } from "vitest";
import { applyTD, type LiveMatchState, type TeamSide } from "./liveMatch";

/**
 * A touchdown is a turnover that ends the drive (rulebook p. 80): the turn it
 * was scored in is spent, and the match only ends once no turns are left (p. 83).
 */
const live = (patch: Partial<LiveMatchState>): LiveMatchState => ({
  seq: 10,
  status: "live",
  half: 1,
  turnNumber: 3,
  activeSide: "home",
  homeConsented: true,
  awayConsented: true,
  startedAt: 0,
  homeTurnMs: 0,
  awayTurnMs: 0,
  homeScore: 0,
  awayScore: 0,
  paused: false,
  clockStartedAt: 0,
  finishedAt: null,
  concedeProposedBy: null,
  mvpNominations: { home: null, away: null },
  resolutionState: null as never,
  lastTurnReason: null,
  events: [],
  ...patch,
});

const td = (patch: Partial<LiveMatchState>, side: TeamSide) =>
  applyTD(live({ ...patch, activeSide: side }), { side, playerRosterId: "p" }, 1000);

const kinds = (state: LiveMatchState) => state.events.map((event) => event.kind);

describe("applyTD spends the scorer's turn", () => {
  it("keeps the round when the first side of the round scores", () => {
    const next = td({}, "home");
    expect(next).toMatchObject({ activeSide: "away", half: 1, turnNumber: 3 });
    expect(kinds(next)).toEqual(["td", "turn", "turnStart"]);
    expect(next.events.map((event) => event.seq)).toEqual([11, 12, 13]);
  });

  it("advances the round when the second side of the round scores", () => {
    expect(td({}, "away")).toMatchObject({ activeSide: "home", turnNumber: 4 });
  });

  it("follows the receiving side's order", () => {
    expect(td({ firstSide: "away" }, "home")).toMatchObject({ activeSide: "away", turnNumber: 4 });
  });

  it("ends the half on the last turn of the first half", () => {
    const next = td({ turnNumber: 8 }, "away");
    expect(next).toMatchObject({ half: 2, turnNumber: 1, activeSide: "away", status: "live" });
    expect(kinds(next)).toEqual(["td", "endHalf", "turnStart"]);
  });

  it("lets the rival play its turn 8 of the second half", () => {
    // Home received first, so away opens every round of the second half.
    const next = td({ half: 2, turnNumber: 8 }, "away");
    expect(next).toMatchObject({ status: "live", activeSide: "home", turnNumber: 8 });
  });

  it("ends the match when no turns are left", () => {
    const next = td({ half: 2, turnNumber: 8 }, "home");
    expect(next).toMatchObject({ status: "finished", homeScore: 1, finishedAt: 1000, clockStartedAt: null });
    expect(kinds(next)).toEqual(["td", "endMatch"]);
  });
});

/** Scoring during the rival's turn (p. 80): that turn ends at once and the
 * scorer skips its next one. */
describe("applyTD in the rival's turn", () => {
  const rivalTd = (patch: Partial<LiveMatchState>, side: TeamSide) =>
    applyTD(live({ ...patch, activeSide: side === "home" ? "away" : "home" }), { side, playerRosterId: "p", rivalTurn: true }, 1000);

  it("skips the scorer's turn and gives the next one back to the other side", () => {
    const next = rivalTd({ turnNumber: 3 }, "away");
    expect(next).toMatchObject({ activeSide: "home", half: 1, turnNumber: 4, awayScore: 1 });
    expect(next.events[0]).toMatchObject({ kind: "td", side: "away", payload: { rivalTurn: true } });
    expect(next.events.map((event) => event.seq)).toEqual(next.events.map((_, i) => 11 + i));
  });

  it("skips the scorer's next round turn when it opens the round", () => {
    expect(rivalTd({ turnNumber: 3 }, "home")).toMatchObject({ activeSide: "away", turnNumber: 4 });
  });

  it("ends the half without carrying the skip when the scorer had no turns left", () => {
    const next = rivalTd({ turnNumber: 8 }, "home");
    expect(next).toMatchObject({ half: 2, turnNumber: 1, activeSide: "away", status: "live" });
  });

  it("ends the half when the skipped turn was the last one", () => {
    expect(rivalTd({ turnNumber: 8 }, "away")).toMatchObject({ half: 2, turnNumber: 1, activeSide: "away" });
  });

  it("ends the match when no turns are left", () => {
    expect(rivalTd({ half: 2, turnNumber: 8 }, "away").status).toBe("finished");
    expect(rivalTd({ half: 2, turnNumber: 8 }, "home").status).toBe("finished");
  });

  it("rejects the marker from the active side and a rival TD without it", () => {
    expect(() => applyTD(live({}), { side: "home", playerRosterId: "p", rivalTurn: true }, 1)).toThrow("out");
    expect(() => applyTD(live({}), { side: "away", playerRosterId: "p" }, 1)).toThrow("out");
  });
});
