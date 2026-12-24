import { describe, expect, it } from "vitest";
import { getRaceById } from "@/features/teams/data/races";
import { currentTeamValue, inducementPlanOf, matchTreasuryOf, inducementsPending, inducementTreasuryCost, matchBudgetOf, type TeamValueRow } from "./teamValue";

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

describe("inducementPlanOf — the book's purchase order (p. 94)", () => {
  const rich = { ...team("human", roster("human", "lineman", 11)), treasury: 300_000 };
  const poor = { ...team("human", roster("human", "lineman", 10)), treasury: 80_000 };
  const none = { home: [], away: [] };
  const fielded = { home: { count: 0 }, away: { count: 0 } };
  const delta = lineman("human", "lineman");

  it("the higher-value side spends its own treasury; the lower one gets Δ + rival spend + up to 50.000", () => {
    const plan = inducementPlanOf(rich, poor, {
      carts: { home: [{ id: "bribes", count: 2 }], away: [] },
      done: { home: true, away: false },
      fielded,
    });
    expect(plan.higher).toBe("home");
    expect(plan.funds.home).toMatchObject({ kind: "mayor", potencial: 300_000 });
    const spent = 2 * 100_000;
    expect(plan.funds.away).toMatchObject({
      kind: "menor",
      delta,
      rivalSpend: spent,
      treasuryUsed: 50_000,
      potencial: delta + spent + 50_000,
    });
  });

  it("the rival spend only counts once the higher side confirmed", () => {
    const plan = inducementPlanOf(rich, poor, {
      carts: { home: [{ id: "bribes", count: 2 }], away: [] },
      done: { home: false, away: false },
      fielded,
    });
    expect(plan.funds.away).toMatchObject({ kind: "menor", rivalSpend: 0 });
    expect(plan.lowerMustWait).toBe(true);
  });

  it("the lower side stops waiting when the higher one confirmed", () => {
    const plan = inducementPlanOf(rich, poor, { carts: none, done: { home: true, away: false }, fielded });
    expect(plan.lowerMustWait).toBe(false);
  });

  it("equal values: nobody spends treasury and nobody waits", () => {
    const plan = inducementPlanOf(rich, { ...rich }, { carts: none, done: { home: false, away: false }, fielded });
    expect(plan.higher).toBeNull();
    expect(plan.funds.home.kind).toBe("empate");
    expect(plan.funds.away.kind).toBe("empate");
    expect(plan.lowerMustWait).toBe(false);
  });
});

describe("inducementsPending — the match may only begin once the inducement step is over", () => {
  const rich = { ...team("human", roster("human", "lineman", 11)), treasury: 300_000 };
  const poor = { ...team("human", roster("human", "lineman", 10)), treasury: 80_000 };
  const fielded = { home: { count: 0 }, away: { count: 0 } };
  const plan = (done: { home: boolean; away: boolean }) =>
    inducementPlanOf(rich, poor, { carts: { home: [], away: [] }, done, fielded });

  it("is pending until the LOWER side confirmed (which itself needs the higher one first)", () => {
    expect(inducementsPending(plan({ home: false, away: false }), { home: false, away: false })).toBe(true);
    expect(inducementsPending(plan({ home: true, away: false }), { home: true, away: false })).toBe(true);
    expect(inducementsPending(plan({ home: true, away: true }), { home: true, away: true })).toBe(false);
  });

  it("equal values: nothing to wait for", () => {
    const equal = inducementPlanOf(rich, { ...rich }, { carts: { home: [], away: [] }, done: { home: false, away: false }, fielded });
    expect(inducementsPending(equal, { home: false, away: false })).toBe(false);
  });
});

describe("inducementTreasuryCost — what a confirmed cart takes from the treasury (p. 94)", () => {
  it("the higher-value side pays its whole cart from its treasury", () => {
    expect(inducementTreasuryCost({ kind: "mayor", potencial: 300_000, spent: 120_000, restante: 180_000 })).toBe(120_000);
  });

  it("the lower-value side only pays what the free cash (Δ value + rival spend) does not cover", () => {
    const funds = { kind: "menor" as const, delta: 80_000, rivalSpend: 50_000, treasuryUsed: 50_000 };
    // The book's example: 80k + 50k rival spend + 10k own treasury = 140k.
    expect(inducementTreasuryCost({ ...funds, potencial: 180_000, spent: 140_000, restante: 40_000 })).toBe(10_000);
    // Fully covered by the free cash: the treasury is untouched.
    expect(inducementTreasuryCost({ ...funds, potencial: 180_000, spent: 100_000, restante: 80_000 })).toBe(0);
    // Never more than the 50.000 top-up.
    expect(inducementTreasuryCost({ ...funds, potencial: 180_000, spent: 180_000, restante: 0 })).toBe(50_000);
  });

  it("equal values: nothing is paid", () => {
    expect(inducementTreasuryCost({ kind: "empate", potencial: 0, spent: 0, restante: 0 })).toBe(0);
  });
});

describe("matchTreasuryOf — the gold a team can actually spend", () => {
  const entries = roster("human", "lineman", 11);
  const cost = 11 * lineman("human", "lineman");

  // `treasury` is the accumulated delta, 0 on a brand-new team.
  it("is the unspent starting treasury plus the accumulated delta", () => {
    const row = { ...team("human", entries), startingTreasury: 1_000_000, treasury: 0 };
    expect(matchTreasuryOf(row)).toBe(1_000_000 - cost);
    expect(matchTreasuryOf({ ...row, treasury: -20_000 })).toBe(1_000_000 - cost - 20_000);
  });

  it("never goes below zero", () => {
    expect(matchTreasuryOf({ ...team("human", entries), startingTreasury: 0, treasury: 0 })).toBe(0);
  });
});
