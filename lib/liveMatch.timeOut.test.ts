import { describe, expect, it } from "vitest";
import { applyTimeOut, type LiveMatchState, type TeamSide } from "./liveMatch";

/**
 * «Tiempo muerto» (kick-off event 3, rulebook p. 48): if the kicking team's
 * turn marker is on 6, 7 or 8 both markers move back one, otherwise forward.
 * At the start of a drive the receiver is the active side.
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

describe("applyTimeOut", () => {
  // [half, round, active (receiver), side that kicked off the match, expected round]
  it.each([
    [1, 1, "home", "home", 2], // kicker has taken 0 turns
    [1, 6, "home", "home", 7], // round starter receives: kicker on 5
    [1, 7, "home", "home", 6], // kicker on 6: back
    [1, 6, "away", "home", 5], // kicker opened the round: on 6
    [1, 5, "away", "home", 6], // kicker on 5: forward
    [2, 7, "away", "home", 6], // half 2 is opened by the other side
    [2, 6, "home", "home", 5],
  ] as const)("half %i round %i, %s active -> round %i", (half, turnNumber, activeSide, firstSide, expected) => {
    const next = applyTimeOut(live({ half, turnNumber, activeSide, firstSide: firstSide as TeamSide }), 1000);
    expect(next).toMatchObject({ half, turnNumber: expected, activeSide });
    expect(next.events).toEqual([
      expect.objectContaining({ kind: "timeOut", side: null, turnNumber: expected, payload: { delta: expected - turnNumber } }),
    ]);
    expect(next.seq).toBe(11);
  });

  it("is rejected when the match is not live", () => {
    expect(() => applyTimeOut(live({ status: "finished" }), 1000)).toThrow();
  });
});
