import { describe, expect, it } from "vitest";
import {
  fierceInnocentsExtra,
  isJourneymanId,
  isJourneymanOption,
  JOURNEYMAN_LONER_SKILL,
  journeymanId,
  journeymanOptions,
  journeymenValue,
  journeymanName,
  linemanPositionalOf,
  mergeRosterWithJourneymen,
  parsePersistedJourneymen,
  type PlayerRowLike,
  type TeamRosterInput,
} from "./journeymen";
import { getRaceById, RACES } from "@/features/teams/data/races";

/**
 * RAU-13 pure helpers: the synthetic id scheme, the race Lineman positional
 * resolution and the availability-driven journeyman append. Zero-mock.
 */

const elevenRoster = Array.from({ length: 11 }, (_, i) => ({
  id: `p${i + 1}`,
  name: `Jugador ${i + 1}`,
  positionalKey: "lineman",
}));

function teamRow(overrides: Partial<TeamRosterInput> = {}): TeamRosterInput {
  return {
    id: "t1",
    raceId: "human",
    roster: elevenRoster,
    players: [],
    ...overrides,
  };
}

describe("isJourneymanId / journeymanId (synthetic id scheme)", () => {
  it("builds `journeyman-{teamId}-{n}` and recognizes the prefix", () => {
    expect(journeymanId("t1", 1)).toBe("journeyman-t1-1");
    expect(journeymanId("team-abc", 11)).toBe("journeyman-team-abc-11");
    expect(isJourneymanId("journeyman-t1-1")).toBe(true);
  });

  it("rejects real roster ids and null/undefined", () => {
    expect(isJourneymanId("p1")).toBe(false);
    expect(isJourneymanId("")).toBe(false);
    expect(isJourneymanId(null)).toBe(false);
    expect(isJourneymanId(undefined)).toBe(false);
  });
});

describe("journeymanName — race-bank names, deterministic for the match", () => {
  it("returns a human-bank 'First Surname' name (RAU-27/45 composed style)", () => {
    const name = journeymanName("t1", "human", 1, new Set());
    expect(name).not.toBe("");
    expect(name.split(" ").length).toBeGreaterThan(1);
    // Composed from the banks: a first name + one of the human surnames.
    expect(name).toMatch(/\b(Martillo|Cuervo|Valiente|Ferrer|Escudo Viejo)$/);
  });

  it("is deterministic for the same team + index (reloads never rename)", () => {
    const a = journeymanName("t1", "human", 1, new Set());
    const b = journeymanName("t1", "human", 1, new Set());
    expect(a).toBe(b);
  });

  it("avoids the roster's used names", () => {
    const used = new Set(["Aldric", "Brunhild"]);
    const name = journeymanName("t1", "human", 1, used);
    expect(used.has(name)).toBe(false);
    // A used FIRST name is excluded from the composition entirely.
    expect(name.startsWith("Aldric ")).toBe(false);
    expect(name.startsWith("Brunhild ")).toBe(false);
  });

  it("keeps two journeymen of the same serve distinct", () => {
    const used = new Set<string>();
    const one = journeymanName("t1", "human", 1, used);
    used.add(one);
    const two = journeymanName("t1", "human", 2, used);
    expect(two).not.toBe(one);
  });
});

describe("linemanPositionalOf", () => {
  it("resolves the core Lineman for races whose key is NOT literally 'lineman'", () => {
    expect(linemanPositionalOf(getRaceById("amazon"))?.key).toBe("linewoman");
    expect(linemanPositionalOf(getRaceById("shambling-undead"))?.key).toBe("skeleton-lineman");
    expect(linemanPositionalOf(getRaceById("halfling"))?.key).toBe("hopeful");
    expect(linemanPositionalOf(getRaceById("dwarf"))?.key).toBe("lineman");
    expect(linemanPositionalOf(getRaceById("lizardmen"))?.key).toBe("skink-runner");
  });

  it("prefers the 0-16 core Lineman over max-limited Lineman-role alternates", () => {
    // human: lineman (0-16) beats halfling-hopeful (0-3).
    expect(linemanPositionalOf(getRaceById("human"))?.key).toBe("lineman");
    // chaos-renegade: renegade-lineman (0-16) beats the max-1 alternates.
    expect(linemanPositionalOf(getRaceById("chaos-renegade"))?.key).toBe("renegade-lineman");
    // underworld-denizens: underworld-goblin (0-16) beats skaven/snotling.
    expect(linemanPositionalOf(getRaceById("underworld-denizens"))?.key).toBe("underworld-goblin");
    // old-world-alliance: human-lineman (0-16) beats dwarf-lineman (0-3) and halfling-hopeful (0-3).
    expect(linemanPositionalOf(getRaceById("old-world-alliance"))?.key).toBe("human-lineman");
  });

  it("returns undefined for an unknown race", () => {
    expect(linemanPositionalOf(undefined)).toBeUndefined();
    expect(linemanPositionalOf(getRaceById("not-a-race"))).toBeUndefined();
  });
});

describe("mergeRosterWithJourneymen — availability-driven append", () => {
  it("appends 11 - available journeymen when fewer than 11 are available", () => {
    const players: PlayerRowLike[] = [
      ...elevenRoster.slice(0, 9).map((e) => ({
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
      { rosterPlayerId: "p10", name: "Jugador 10", positionalKey: "lineman", pe: 0, skills: [], injuries: [], alive: false, missNextMatch: false, valueBonus: 0 },
    ];
    const served = mergeRosterWithJourneymen(
      teamRow({ roster: elevenRoster.slice(0, 10), players }),
    );
    // p10 is DEAD → only 9 available → 2 journeymen complete the 11 lineup.
    // The dead p10 is still SERVED (a real roster entry), so 10 real + 2.
    expect(served).toHaveLength(12);
    const real = served.filter((p) => !p.journeyman);
    expect(real).toHaveLength(10);
    const jrny = served.slice(10);
    expect(jrny).toHaveLength(2);
    expect(jrny[0]).toMatchObject({
      rosterPlayerId: "journeyman-t1-1",
      positionalKey: "lineman",
      pe: 0,
      skills: ["loner-4-plus"],
      injuries: [],
      alive: true,
      missNextMatch: false,
      valueBonus: 0,
      journeyman: true,
    });
    expect(jrny[1]).toMatchObject({
      rosterPlayerId: "journeyman-t1-2",
      journeyman: true,
    });
    // Names come from the race bank (never "Novato N") and differ per novato.
    expect(jrny[0].name).not.toBe("Novato 1");
    expect(jrny[1].name).not.toBe("Novato 2");
    expect(jrny[0].name).not.toBe(jrny[1].name);
    // No journeyman shares a name with a real roster player.
    const realNames = new Set(real.map((p) => p.name));
    expect(realNames.has(jrny[0].name)).toBe(false);
    expect(realNames.has(jrny[1].name)).toBe(false);
  });

  it("serves the SAME journeyman names on every call (match-stable determinism)", () => {
    const players: PlayerRowLike[] = elevenRoster.slice(0, 10).map((e) => ({
      rosterPlayerId: e.id,
      name: e.name,
      positionalKey: e.positionalKey,
      pe: 0,
      skills: [],
      injuries: [],
      alive: true,
      missNextMatch: false,
      valueBonus: 0,
    }));
    const input: TeamRosterInput = { id: "t1", raceId: "human", roster: elevenRoster.slice(0, 10), players };
    const first = mergeRosterWithJourneymen(input).filter((p) => p.journeyman).map((p) => p.name);
    const second = mergeRosterWithJourneymen(input).filter((p) => p.journeyman).map((p) => p.name);
    expect(first).toEqual(second);
    expect(first).toHaveLength(1);
  });

  it("uses the race's Lineman positional for the journeymen (amazon → linewoman)", () => {
    const players: PlayerRowLike[] = elevenRoster.slice(0, 10).map((e) => ({
      rosterPlayerId: e.id,
      name: e.name,
      positionalKey: "linewoman",
      pe: 0,
      skills: [],
      injuries: [],
      alive: true,
      missNextMatch: false,
      valueBonus: 0,
    }));
    const served = mergeRosterWithJourneymen(
      teamRow({ raceId: "amazon", roster: elevenRoster.slice(0, 10), players }),
    );
    const jrny = served.find((p) => p.journeyman);
    expect(jrny?.positionalKey).toBe("linewoman");
  });

  it("counts a missNextMatch (RAU-12) player as unavailable", () => {
    const players: PlayerRowLike[] = elevenRoster.slice(0, 10).map((e) => ({
      rosterPlayerId: e.id,
      name: e.name,
      positionalKey: "lineman",
      pe: 0,
      skills: [],
      injuries: [],
      alive: true,
      missNextMatch: false,
      valueBonus: 0,
    }));
    players[0].missNextMatch = true; // 9 available → 2 journeymen
    const served = mergeRosterWithJourneymen(teamRow({ roster: elevenRoster.slice(0, 10), players }));
    const jrny = served.filter((p) => p.journeyman);
    expect(jrny.map((p) => p.rosterPlayerId)).toEqual(["journeyman-t1-1", "journeyman-t1-2"]);
    // Race-bank names (never "Novato N") and distinct per novato.
    expect(jrny.map((p) => p.name)).not.toEqual(["Novato 1", "Novato 2"]);
    expect(new Set(jrny.map((p) => p.name)).size).toBe(2);
  });

  it("does NOT append when 11+ players are available", () => {
    const served = mergeRosterWithJourneymen(teamRow());
    expect(served).toHaveLength(11);
    expect(served.some((p) => p.journeyman)).toBe(false);
  });

  it("does NOT append when includeJourneymen is false (manual-result fixtures)", () => {
    const players: PlayerRowLike[] = elevenRoster.slice(0, 10).map((e) => ({
      rosterPlayerId: e.id,
      name: e.name,
      positionalKey: "lineman",
      pe: 0,
      skills: [],
      injuries: [],
      alive: true,
      missNextMatch: false,
      valueBonus: 0,
    }));
    const served = mergeRosterWithJourneymen(teamRow({ roster: elevenRoster.slice(0, 10), players }), {
      includeJourneymen: false,
    });
    expect(served).toHaveLength(10);
    expect(served.some((p) => p.journeyman)).toBe(false);
  });

  it("appends from the raw Player rows when the roster JSON is missing (fallback)", () => {
    const players: PlayerRowLike[] = elevenRoster.slice(0, 10).map((e) => ({
      rosterPlayerId: e.id,
      name: e.name,
      positionalKey: "lineman",
      pe: 0,
      skills: [],
      injuries: [],
      alive: true,
      missNextMatch: false,
      valueBonus: 0,
    }));
    const served = mergeRosterWithJourneymen(teamRow({ roster: null, players }));
    expect(served).toHaveLength(11);
    expect(served[10].journeyman).toBe(true);
  });

  it("keeps roster-JSON order for real players (journeymen continue after)", () => {
    const roster = [elevenRoster[1], elevenRoster[0]].slice(0, 10); // p2 before p1 + 8 more
    const players: PlayerRowLike[] = roster.map((e) => ({
      rosterPlayerId: e.id,
      name: e.name,
      positionalKey: "lineman",
      pe: 0,
      skills: [],
      injuries: [],
      alive: true,
      missNextMatch: false,
      valueBonus: 0,
    }));
    const served = mergeRosterWithJourneymen(teamRow({ roster, players }));
    const realIds = served.filter((p) => !p.journeyman).map((p) => p.rosterPlayerId);
    expect(realIds).toEqual(roster.map((e) => e.id));
    expect(served[10].journeyman).toBe(true);
  });

  it("parses a well-formed persisted journeymen JSON into both sides (RAU-14)", () => {
    const parsed = parsePersistedJourneymen({
      home: [{ id: "journeyman-home-t-1", name: "Aldric Martillo" }],
      away: [],
    });
    expect(parsed).toEqual({
      home: [{ id: "journeyman-home-t-1", name: "Aldric Martillo" }],
      away: [],
    });
  });

  it("collapses null/malformed persisted journeymen to null (never crashes)", () => {
    expect(parsePersistedJourneymen(null)).toBeNull();
    expect(parsePersistedJourneymen(undefined)).toBeNull();
    expect(parsePersistedJourneymen("nope")).toBeNull();
    expect(parsePersistedJourneymen({ home: "x", away: [] })).toBeNull();
    expect(parsePersistedJourneymen({ home: [{ id: 1, name: "X" }], away: [] })).toBeNull();
    expect(parsePersistedJourneymen({ home: [{ id: "j-1", name: "X" }, null], away: [] })).toBeNull();
    expect(parsePersistedJourneymen({ home: [], away: undefined })).toBeNull();
  });
});

// Rulebook p. 94: a journeyman is a Lineman with a 0-16 quantity; a team with
// several such Lineman positions lets the coach pick which one to field.
describe("journeymanOptions — which Linemen can be hired as journeymen", () => {
  it("only Shambling Undead offers a choice (Skeleton or Zombie)", () => {
    const withChoice = RACES.filter((race) => journeymanOptions(race).length > 1);
    expect(withChoice.map((race) => race.id)).toEqual(["shambling-undead"]);
    expect(
      journeymanOptions(getRaceById("shambling-undead")).map((p) => p.key),
    ).toEqual(["skeleton-lineman", "zombie-lineman"]);
  });

  it("every race offers at least one Lineman, all with a 0-16 quantity", () => {
    for (const race of RACES) {
      const options = journeymanOptions(race);
      expect(options.length).toBeGreaterThan(0);
      for (const option of options) expect(option.max).toBe(16);
    }
  });

  it("excludes limited Lineman-role positions (Underworld Snotling 0-6, Alliance Halfling 0-5)", () => {
    expect(journeymanOptions(getRaceById("underworld-denizens")).map((p) => p.name)).toEqual([
      "Goblin Lineman",
    ]);
    expect(journeymanOptions(getRaceById("old-world-alliance")).map((p) => p.name)).toEqual([
      "Human Lineman",
    ]);
  });

  it("returns nothing for an unknown race", () => {
    expect(journeymanOptions(undefined)).toEqual([]);
  });
});

describe("mergeRosterWithJourneymen — journeyman rules (p. 94)", () => {
  const short = (overrides: Partial<TeamRosterInput> = {}) =>
    teamRow({ roster: elevenRoster.slice(0, 9), ...overrides });

  it("gives every journeyman Loner (4+)", () => {
    const journeymen = mergeRosterWithJourneymen(short()).filter((p) => p.journeyman);
    expect(journeymen).toHaveLength(2);
    for (const j of journeymen) expect(j.skills).toEqual([JOURNEYMAN_LONER_SKILL]);
    expect(JOURNEYMAN_LONER_SKILL).toBe("loner-4-plus");
  });

  it("lets the coach choose among several 0-16 Linemen", () => {
    const served = mergeRosterWithJourneymen(short({ raceId: "shambling-undead" }), {
      positionalKey: "zombie-lineman",
    });
    expect(served.filter((p) => p.journeyman).map((p) => p.positionalKey)).toEqual([
      "zombie-lineman",
      "zombie-lineman",
    ]);
  });

  it("ignores a choice that is not an offered Lineman and uses the default", () => {
    const served = mergeRosterWithJourneymen(short({ raceId: "shambling-undead" }), {
      positionalKey: "mummy",
    });
    expect(served.filter((p) => p.journeyman).map((p) => p.positionalKey)).toEqual([
      "skeleton-lineman",
      "skeleton-lineman",
    ]);
  });
});

describe("journeymenValue — journeymen count in current team value (p. 94)", () => {
  it("adds the Lineman cost of each journeyman", () => {
    expect(journeymenValue("human", 2)).toBe(100_000);
    expect(journeymenValue("shambling-undead", 3, "zombie-lineman")).toBe(120_000);
  });

  it("counts 0 for teams with Disposable Linemen (p. 155): Ogres and Snotlings", () => {
    expect(journeymenValue("ogre", 4)).toBe(0);
    expect(journeymenValue("snotling", 5)).toBe(0);
    expect(journeymenValue("goblin", 1)).toBe(40_000);
    expect(journeymenValue("halfling", 1)).toBe(30_000);
  });

  it("is 0 for no journeymen or an unknown race", () => {
    expect(journeymenValue("human", 0)).toBe(0);
    expect(journeymenValue("not-a-race", 2)).toBe(0);
  });
});

describe("persisted journeyman position", () => {
  it("keeps the chosen positionalKey and leaves legacy rows without one", () => {
    const parsed = parsePersistedJourneymen({
      home: [{ id: "journeyman-t-1", name: "A", positionalKey: "zombie-lineman" }],
      away: [{ id: "journeyman-u-1", name: "B" }],
    });
    expect(parsed?.home[0].positionalKey).toBe("zombie-lineman");
    expect(parsed?.away[0]).toEqual({ id: "journeyman-u-1", name: "B" });
  });

  it("validates a position against the race's 0-16 Lineman options", () => {
    expect(isJourneymanOption("shambling-undead", "zombie-lineman")).toBe(true);
    expect(isJourneymanOption("human", "zombie-lineman")).toBe(false);
  });
});

describe("Novatos embravecidos extra journeymen (p. 150)", () => {
  const roster = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `r${i}`, name: `R${i}`, positionalKey: "lineman" }));
  const team = (n: number) => ({ id: "t", raceId: "human", roster: roster(n), players: [] });

  it("rolls 2D3+1: from 3 to 7", () => {
    expect(fierceInnocentsExtra(1, 1)).toBe(3);
    expect(fierceInnocentsExtra(3, 3)).toBe(7);
  });

  it("adds the extras AFTER the ones completing the 11, flagged apart", () => {
    const served = mergeRosterWithJourneymen(team(9), { extra: 3 });
    const journeymen = served.filter((p) => p.journeyman);
    expect(journeymen).toHaveLength(5); // 2 to reach 11 + 3 extra
    expect(journeymen.filter((p) => p.extraJourneyman).map((p) => p.rosterPlayerId)).toEqual([
      "journeyman-t-3",
      "journeyman-t-4",
      "journeyman-t-5",
    ]);
  });

  it("adds extras to a full team too, going above 16 on the sheet", () => {
    const served = mergeRosterWithJourneymen(team(16), { extra: 4 });
    expect(served).toHaveLength(20);
    expect(served.filter((p) => p.extraJourneyman)).toHaveLength(4);
  });

  it("never serves extras without journeymen being included", () => {
    expect(mergeRosterWithJourneymen(team(11), { includeJourneymen: false, extra: 3 })).toHaveLength(11);
  });

  it("keeps the extra flag when parsing persisted journeymen", () => {
    const parsed = parsePersistedJourneymen({
      home: [{ id: "journeyman-t-1", name: "A", extra: true }, { id: "journeyman-t-2", name: "B" }],
      away: [],
    });
    expect(parsed?.home[0].extra).toBe(true);
    expect(parsed?.home[1]).toEqual({ id: "journeyman-t-2", name: "B" });
  });
});
