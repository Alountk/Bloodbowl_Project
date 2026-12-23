import { describe, expect, it } from "vitest";
import { applyEndTurn, beginMatch, type LiveMatchState, type TeamSide } from "./liveMatch";
import { liveMatchRowToState } from "./liveStore";

const ready: LiveMatchState = {
  seq: 2,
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
  paused: false,
  clockStartedAt: null,
  finishedAt: null,
  concedeProposedBy: null,
  mvpNominations: { home: null, away: null },
  resolutionState: null as never,
  lastTurnReason: null,
  events: [],
};

/** Passes `count` turns, always as the active side. */
function pass(state: LiveMatchState, count: number): LiveMatchState {
  let next = state;
  for (let i = 0; i < count; i += 1) next = applyEndTurn(next, { side: next.activeSide }, 1000 + i);
  return next;
}

describe("receiving side plays first (kick-off toss)", () => {
  const away: LiveMatchState = { ...ready, firstSide: "away" as TeamSide };

  it("starts turn 1 with the receiving side", () => {
    const state = beginMatch(away, 10);
    expect(state.activeSide).toBe("away");
    expect(state.events.at(-1)).toMatchObject({ kind: "turnStart", side: "away" });
  });

  it("keeps the round number until the receiving side plays again", () => {
    const state = pass(beginMatch(away, 10), 1);
    expect(state).toMatchObject({ activeSide: "home", turnNumber: 1 });
    expect(pass(state, 1)).toMatchObject({ activeSide: "away", turnNumber: 2 });
  });

  it("gives the second half to the side that kicked, after 16 turns", () => {
    const state = pass(beginMatch(away, 10), 16);
    expect(state).toMatchObject({ half: 2, turnNumber: 1, activeSide: "home" });
    expect(pass(state, 16).status).toBe("finished");
    expect(pass(state, 15).status).toBe("live");
  });

  it("derives the first side from the persisted kick toss", () => {
    const row = { ...ready, events: undefined, preMatch: { kicking: "home" } };
    expect(liveMatchRowToState(row as never).firstSide).toBe("away");
  });

  it("keeps home first when no toss was recorded", () => {
    expect(beginMatch(ready, 10).activeSide).toBe("home");
    expect(liveMatchRowToState({ ...ready, preMatch: null } as never).firstSide).toBeUndefined();
  });
});
