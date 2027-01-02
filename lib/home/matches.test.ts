import { describe, expect, it } from "vitest";
import { matchState, selectHomeMatches, type HomeFixtureInput } from "./matches";

const fixture = (over: Partial<HomeFixtureInput> & { id: string }): HomeFixtureInput => ({
  leagueId: "l1",
  round: 1,
  scheduledAt: null,
  played: false,
  liveStatus: null,
  proposal: null,
  ...over,
});
const mine = { id: "p", date: "2027-01-10T18:00:00.000Z", userId: "me" };
const theirs = { ...mine, userId: "rival" };

describe("matchState", () => {
  it.each([
    ["pickDate", {}],
    ["confirm", { proposal: theirs }],
    ["waiting", { proposal: mine }],
    ["teams", { scheduledAt: mine.date }],
    ["confirm", { scheduledAt: mine.date, proposal: theirs }],
    ["live", { liveStatus: "live", proposal: theirs }],
    ["report", { played: true, liveStatus: "finished", proposal: theirs }],
    ["pickDate", { liveStatus: "pending" }],
    ["report", { liveStatus: "finished" }],
    ["report", { liveStatus: "finished", scheduledAt: mine.date }],
  ] as const)("is %s for %o", (expected, over) => {
    expect(matchState(fixture({ id: "f", ...over }), "me")).toBe(expected);
  });
});

describe("selectHomeMatches", () => {
  const ids = (rows: HomeFixtureInput[]) => selectHomeMatches(rows, "me").map((m) => m.fixture.id);

  it("keeps the next unplayed and the last played match of each league", () => {
    const rows = [
      fixture({ id: "old", round: 1, played: true }),
      fixture({ id: "last", round: 2, played: true }),
      fixture({ id: "next", round: 3 }),
      fixture({ id: "later", round: 4 }),
      fixture({ id: "other", leagueId: "l2", round: 5 }),
    ];
    expect(ids(rows)).toEqual(["next", "other", "last"]);
  });

  it("also keeps later rounds that are live or have a proposal", () => {
    const rows = [
      fixture({ id: "next", round: 1 }),
      fixture({ id: "asked", round: 2, proposal: theirs }),
      fixture({ id: "live", round: 3, liveStatus: "live" }),
      fixture({ id: "quiet", round: 4 }),
    ];
    expect(ids(rows)).toEqual(["live", "asked", "next"]);
  });

  it("lists a finished match awaiting its report without hiding the next one", () => {
    const rows = [
      fixture({ id: "unreported", round: 1, liveStatus: "finished" }),
      fixture({ id: "next", round: 2 }),
      fixture({ id: "reported", round: 3, played: true }),
    ];
    expect(ids(rows)).toEqual(["next", "unreported", "reported"]);
  });

  it("orders the same state by date", () => {
    const rows = [
      fixture({ id: "b", leagueId: "l1", scheduledAt: "2027-01-12T10:00:00.000Z" }),
      fixture({ id: "a", leagueId: "l2", scheduledAt: "2027-01-11T10:00:00.000Z" }),
    ];
    expect(ids(rows)).toEqual(["a", "b"]);
  });
});
