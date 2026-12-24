import { describe, expect, it } from "vitest";
import {
  PE_CASUALTY,
  PE_COMPLETION,
  PE_MVP,
  PE_TD,
} from "./rules/pe";
import {
  addMvpPe,
  casualtyVictimsFromEvents,
  deriveLivePeAwards,
  isLastingBand,
  journeymanSnapshotEarned,
  validateMvpNominations,
  type ResolveEventLike,
} from "./liveResolve";

/**
 * RAU-49 pure resolve derivations: the PE awards from the persisted live events
 * (TD ★3 / completion ★1 / lasting casualty ★2 to its causer / MVP ★4), the
 * casualty-victim collection (bands already server-derived at confirm) and the
 * 6-nomination MJP validation. Zero-mock — mirrors the `lib/liveMatch.ts` pure
 * test style.
 */

function event(partial: Partial<ResolveEventLike>): ResolveEventLike {
  return {
    kind: "start",
    side: null,
    playerRosterId: null,
    payload: {},
    ...partial,
  };
}

describe("isLastingBand", () => {
  it("treats every non-bruise band as lasting (apaleado/grave/permanent/dead)", () => {
    for (const band of ["apaleado", "grave", "permanent", "dead"]) {
      expect(isLastingBand(band)).toBe(true);
    }
    expect(isLastingBand("bruise")).toBe(false);
  });
});

describe("deriveLivePeAwards", () => {
  it("awards TD ★3 and completion ★1 to the event's side", () => {
    const { home, away } = deriveLivePeAwards([
      event({ kind: "td", side: "home", playerRosterId: "h1" }),
      event({ kind: "td", side: "home", playerRosterId: "h1" }),
      event({ kind: "completion", side: "away", playerRosterId: "a1" }),
    ]);
    expect(home).toEqual([{ rosterPlayerId: "h1", pe: PE_TD * 2 }]);
    expect(away).toEqual([{ rosterPlayerId: "a1", pe: PE_COMPLETION }]);
  });

  it("awards a LASTING casualty ★2 to its causer (the OPPOSITE side of the victim)", () => {
    // The casualty event's side is the VICTIM's side (home); the causer (a1)
    // plays on the away side and earns the 2 PE.
    const { home, away } = deriveLivePeAwards([
      event({
        kind: "casualty",
        side: "home",
        playerRosterId: "h1",
        payload: { victimRosterId: "h1", causerRosterId: "a1", band: "apaleado" },
      }),
    ]);
    expect(home).toEqual([]);
    expect(away).toEqual([{ rosterPlayerId: "a1", pe: PE_CASUALTY }]);
  });

  it("awards NO casualty PE for a bruise band or a self-inflicted casualty (no causer)", () => {
    const { home, away } = deriveLivePeAwards([
      event({
        kind: "casualty",
        side: "home",
        playerRosterId: "h1",
        payload: { victimRosterId: "h1", causerRosterId: "a1", band: "bruise" },
      }),
      event({
        kind: "casualty",
        side: "home",
        playerRosterId: "h2",
        payload: { victimRosterId: "h2", band: "grave" },
      }),
    ]);
    expect(home).toEqual([]);
    expect(away).toEqual([]);
  });

  // Same rule as the live cards: ANY injury from a block or blitz pays 2,
  // a foul or a crowd push pays nothing unless a prayer unlocks it.
  const wound = (cause: string, band = "grave") =>
    event({
      kind: "casualty",
      side: "home",
      playerRosterId: "h1",
      payload: { victimRosterId: "h1", causerRosterId: "a1", cause, band },
    });

  it("awards ★2 to the causer of a Badly Hurt from a block or a blitz", () => {
    expect(deriveLivePeAwards([wound("block", "bruise")]).away).toEqual([{ rosterPlayerId: "a1", pe: PE_CASUALTY }]);
    expect(deriveLivePeAwards([wound("blitz", "bruise")]).away).toEqual([{ rosterPlayerId: "a1", pe: PE_CASUALTY }]);
  });

  it.each(["foul", "crowd"])("awards nothing for a casualty caused by a %s", (cause) => {
    expect(deriveLivePeAwards([wound(cause)]).away).toEqual([]);
  });

  it("pays a foul casualty when the causer's prayer unlocks it", () => {
    const awards = deriveLivePeAwards([wound("foul")], { home: [], away: ["foul-and-frenzy"] });
    expect(awards.away).toEqual([{ rosterPlayerId: "a1", pe: PE_CASUALTY }]);
  });

  it("ignores null-side boundary events and unknown kinds", () => {
    const { home, away } = deriveLivePeAwards([
      event({ kind: "endMatch", side: null }),
      event({ kind: "start", side: null }),
      event({ kind: "foul", side: "away", playerRosterId: "a1" }),
    ]);
    expect(home).toEqual([]);
    expect(away).toEqual([]);
  });

  it("RAU-13: counts a Journeyman's TD/completion and a journeyman causer's casualty PE", () => {
    const { home, away } = deriveLivePeAwards([
      event({ kind: "td", side: "home", playerRosterId: "journeyman-home-t-1" }),
      event({ kind: "completion", side: "home", playerRosterId: "journeyman-home-t-2" }),
      // A journeyman INFLICTS a lasting injury on the away victim → the ★2 goes
      // to THEM (on the home side).
      event({
        kind: "casualty",
        side: "away",
        playerRosterId: "a1",
        payload: { victimRosterId: "a1", causerRosterId: "journeyman-home-t-3", band: "apaleado" },
      }),
      // Real players around them still earn their PE.
      event({ kind: "td", side: "home", playerRosterId: "h1" }),
      event({ kind: "completion", side: "away", playerRosterId: "a2" }),
    ]);
    expect(home).toEqual([
      { rosterPlayerId: "journeyman-home-t-1", pe: PE_TD },
      { rosterPlayerId: "journeyman-home-t-2", pe: PE_COMPLETION },
      { rosterPlayerId: "journeyman-home-t-3", pe: PE_CASUALTY },
      { rosterPlayerId: "h1", pe: PE_TD },
    ]);
    expect(away).toEqual([{ rosterPlayerId: "a2", pe: PE_COMPLETION }]);
  });
});

describe("addMvpPe", () => {
  it("adds the +4 MJP grant to an existing award (upsert)", () => {
    const awards = addMvpPe([{ rosterPlayerId: "h1", pe: 3 }], "h1");
    expect(awards).toEqual([{ rosterPlayerId: "h1", pe: 3 + PE_MVP }]);
  });

  it("always grants the +4 to a grantee with no recorded action", () => {
    const awards = addMvpPe([{ rosterPlayerId: "h1", pe: 3 }], "h9");
    expect(awards).toEqual([
      { rosterPlayerId: "h1", pe: 3 },
      { rosterPlayerId: "h9", pe: PE_MVP },
    ]);
  });

  it("RAU-13: a journeyman grantee receives the +4 (MVP-eligible like any match player)", () => {
    expect(addMvpPe([{ rosterPlayerId: "h1", pe: 3 }], "journeyman-home-t-1")).toEqual([
      { rosterPlayerId: "h1", pe: 3 },
      { rosterPlayerId: "journeyman-home-t-1", pe: PE_MVP },
    ]);
  });
});

describe("casualtyVictimsFromEvents", () => {
  it("carries the reduced characteristic of a permanent injury", () => {
    const victims = casualtyVictimsFromEvents([
      event({ kind: "casualty", side: "home", playerRosterId: "h1", payload: { band: "permanent", permanentAttribute: "mv" } }),
    ]);
    expect(victims).toEqual([{ team: "home", rosterPlayerId: "h1", band: "permanent", attribute: "mv" }]);
  });

  it("collects each casualty's victim side + rosterPlayerId + persisted band", () => {
    const victims = casualtyVictimsFromEvents([
      event({
        kind: "casualty",
        side: "away",
        playerRosterId: "a1",
        payload: { band: "dead" },
      }),
      event({
        kind: "casualty",
        side: "home",
        playerRosterId: "h2",
        payload: { band: "bruise" },
      }),
      event({ kind: "td", side: "home", playerRosterId: "h1" }),
    ]);
    expect(victims).toEqual([
      { team: "away", rosterPlayerId: "a1", band: "dead" },
      { team: "home", rosterPlayerId: "h2", band: "bruise" },
    ]);
  });

  it("skips casualties without a side, player or band", () => {
    expect(
      casualtyVictimsFromEvents([
        event({ kind: "casualty", side: null, playerRosterId: "h1", payload: { band: "dead" } }),
        event({ kind: "casualty", side: "home", playerRosterId: null, payload: { band: "dead" } }),
        event({ kind: "casualty", side: "home", playerRosterId: "h1", payload: {} }),
      ]),
    ).toEqual([]);
  });

  it("RAU-13: includes a Journeyman victim (the snapshot documents the match; the hire carries their injuries)", () => {
    const victims = casualtyVictimsFromEvents([
      event({
        kind: "casualty",
        side: "home",
        playerRosterId: "journeyman-home-t-1",
        payload: { band: "grave" },
      }),
      event({
        kind: "casualty",
        side: "home",
        playerRosterId: "h2",
        payload: { band: "bruise" },
      }),
    ]);
    expect(victims).toEqual([
      { team: "home", rosterPlayerId: "journeyman-home-t-1", band: "grave" },
      { team: "home", rosterPlayerId: "h2", band: "bruise" },
    ]);
  });

  it("dedupes a player recorded twice with the SAME band (one victim, one injury)", () => {
    const victims = casualtyVictimsFromEvents([
      event({
        kind: "casualty",
        side: "away",
        playerRosterId: "a1",
        payload: { band: "apaleado" },
      }),
      event({
        kind: "casualty",
        side: "away",
        playerRosterId: "a1",
        payload: { band: "apaleado" },
      }),
    ]);
    expect(victims).toEqual([
      { team: "away", rosterPlayerId: "a1", band: "apaleado" },
    ]);
  });

  it("dedupes a player recorded with DIFFERENT bands keeping the most severe", () => {
    const victims = casualtyVictimsFromEvents([
      event({
        kind: "casualty",
        side: "home",
        playerRosterId: "h1",
        payload: { band: "bruise" },
      }),
      event({
        kind: "casualty",
        side: "home",
        playerRosterId: "h1",
        payload: { band: "dead" },
      }),
      event({
        kind: "casualty",
        side: "home",
        playerRosterId: "h2",
        payload: { band: "apaleado" },
      }),
    ]);
    expect(victims).toEqual([
      { team: "home", rosterPlayerId: "h1", band: "dead" },
      { team: "home", rosterPlayerId: "h2", band: "apaleado" },
    ]);
  });

  it("keeps first-seen order across distinct players and sides", () => {
    const victims = casualtyVictimsFromEvents([
      event({ kind: "casualty", side: "home", playerRosterId: "h1", payload: { band: "grave" } }),
      event({ kind: "casualty", side: "away", playerRosterId: "a1", payload: { band: "bruise" } }),
      event({ kind: "casualty", side: "home", playerRosterId: "h1", payload: { band: "dead" } }),
    ]);
    expect(victims.map((v) => v.rosterPlayerId)).toEqual(["h1", "a1"]);
    expect(victims[0].band).toBe("dead");
  });
});

describe("validateMvpNominations", () => {
  const home = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
  const away = new Set(["a1", "a2", "a3", "a4", "a5", "a6"]);

  it("accepts exactly six distinct roster ids per team", () => {
    expect(
      validateMvpNominations(
        ["h1", "h2", "h3", "h4", "h5", "h6"],
        ["a1", "a2", "a3", "a4", "a5", "a6"],
        home,
        away,
      ),
    ).toBeNull();
  });

  it("rejects a team with fewer than six nominations", () => {
    expect(validateMvpNominations(["h1", "h2", "h3", "h4", "h5"], ["a1", "a2", "a3", "a4", "a5", "a6"], home, away)).toBe(
      "mvp.six",
    );
  });

  it("rejects duplicate nominations", () => {
    expect(
      validateMvpNominations(["h1", "h2", "h3", "h4", "h5", "h1"], ["a1", "a2", "a3", "a4", "a5", "a6"], home, away),
    ).toBe("mvp.duplicate");
  });

  it("rejects a nomination that is not in that team's roster", () => {
    expect(
      validateMvpNominations(["h1", "h2", "h3", "h4", "h5", "x9"], ["a1", "a2", "a3", "a4", "a5", "a6"], home, away),
    ).toBe("mvp.foreign");
  });

  it("RAU-13: accepts a fielded Journeyman id in the side's eligible set (MVP-eligible)", () => {
    const withJourneyman = new Set([...home, "journeyman-home-t-1"]);
    expect(
      validateMvpNominations(
        ["h1", "h2", "h3", "h4", "h5", "journeyman-home-t-1"],
        ["a1", "a2", "a3", "a4", "a5", "a6"],
        withJourneyman,
        away,
      ),
    ).toBeNull();
  });

  it("still rejects a journeyman NOT in the side's eligible set (foreign id)", () => {
    expect(
      validateMvpNominations(
        ["h1", "h2", "h3", "h4", "h5", "journeyman-away-t-9"],
        ["a1", "a2", "a3", "a4", "a5", "a6"],
        home,
        away,
      ),
    ).toBe("mvp.foreign");
  });

  it("rejects non-string / empty nominations", () => {
    expect(validateMvpNominations(["h1", "h2", "h3", "h4", "h5", ""], ["a1", "a2", "a3", "a4", "a5", "a6"], home, away)).toBe(
      "mvp.ids",
    );
  });
});

describe("journeymanSnapshotEarned", () => {
  it("returns the PE the journeyman earned + every casualty band they suffered (snapshot single source)", () => {
    const side = {
      pe: [
        { rosterPlayerId: "journeyman-home-t-1", pe: 7 },
        { rosterPlayerId: "h1", pe: 3 },
      ],
      casualties: [
        { team: "home", rosterPlayerId: "journeyman-home-t-1", outcome: { kind: "apaleado" } },
        { team: "home", rosterPlayerId: "h2", outcome: { kind: "bruise" } },
      ],
    };
    expect(journeymanSnapshotEarned(side, "journeyman-home-t-1")).toEqual({
      pe: 7,
      injuries: ["apaleado"],
    });
  });

  it("returns zeroes for a journeyman absent from the snapshot (nothing earned/suffered)", () => {
    expect(journeymanSnapshotEarned(undefined, "journeyman-home-t-1")).toEqual({ pe: 0, injuries: [] });
    expect(
      journeymanSnapshotEarned(
        { pe: [{ rosterPlayerId: "h1", pe: 3 }], casualties: [] },
        "journeyman-home-t-1",
      ),
    ).toEqual({ pe: 0, injuries: [] });
  });

  it("skips casualties without a resolved band", () => {
    expect(
      journeymanSnapshotEarned(
        {
          pe: [],
          casualties: [
            { team: "home", rosterPlayerId: "journeyman-home-t-1", outcome: {} },
            { team: "home", rosterPlayerId: "h2", outcome: { kind: "grave" } },
          ],
        },
        "journeyman-home-t-1",
      ),
    ).toEqual({ pe: 0, injuries: [] });
  });
});
