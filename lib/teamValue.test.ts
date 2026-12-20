import { describe, expect, it } from "vitest";
import { getRaceById } from "@/features/teams/data/races";
import { currentTeamValue, matchBudgetOf, type TeamValueRow } from "./teamValue";

function roster(raceId: string, positionalKey: string, count: number) {
  return Array.from({ length: count }, (_, i) => ({ id: `${raceId}-${i}`, name: `P${i}`, positionalKey }));
}

function team(raceId: string, entries: ReturnType<typeof roster>, extra: Partial<TeamValueRow> = {}): TeamValueRow {
  return { id: `${raceId}-t`, raceId, roster: entries, coaching: null, players: [], ...extra };
}

const lineman = (raceId: string, key: string) => getRaceById(raceId)!.positionals.find((p) => p.key === key)!.cost;

describe("currentTeamValue", () => {
  it("is the roster cost for a full team (no journeymen)", () => {
    expect(currentTeamValue(team("human", roster("human", "lineman", 11)))).toBe(11 * lineman("human", "lineman"));
  });

  it("adds the journeymen needed to reach 11 players (p. 94)", () => {
    const value = currentTeamValue(team("human", roster("human", "lineman", 9)));
    expect(value).toBe(9 * lineman("human", "lineman") + 2 * lineman("human", "lineman"));
  });

  it("skips the journeymen when the match has none (manual result)", () => {
    const value = currentTeamValue(team("human", roster("human", "lineman", 9)), { includeJourneymen: false });
    expect(value).toBe(9 * lineman("human", "lineman"));
  });

  it("uses the persisted journeymen when given, ignoring later availability changes", () => {
    const fielded = { count: 1, positionalKey: "lineman" };
    const value = currentTeamValue(team("human", roster("human", "lineman", 11)), { fielded });
    expect(value).toBe(12 * lineman("human", "lineman"));
  });

  it("counts every Lineman as 0 for Disposable Linemen teams (p. 155)", () => {
    const entries = [...roster("ogre", "gnoblar-lineman", 4), ...roster("ogre", "ogre-blocker", 0)];
    expect(currentTeamValue(team("ogre", entries), { includeJourneymen: false })).toBe(0);
  });

  it("counts journeymen as 0 for Disposable Linemen teams", () => {
    const withJourneymen = currentTeamValue(team("snotling", roster("snotling", "snotling", 5)));
    expect(withJourneymen).toBe(0);
  });

  it("adds the tracked skill value bonuses", () => {
    const row = team("human", roster("human", "lineman", 11), { players: [{ valueBonus: 10000 }, { valueBonus: 20000 }] });
    expect(currentTeamValue(row)).toBe(11 * lineman("human", "lineman") + 30000);
  });
});

describe("matchBudgetOf", () => {
  it("gives the budget to the lower-value side, counting its journeymen", () => {
    const full = team("human", roster("human", "lineman", 11));
    const short = team("human", roster("human", "lineman", 9));
    // Equal once the journeymen count: nobody buys.
    expect(matchBudgetOf(full, short)).toEqual({ side: null, budget: 0 });
  });
});
