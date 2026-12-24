import { describe, expect, it } from "vitest";
import { getRaceById } from "./data/races";
import {
  APOTHECARY_COST,
  ASSISTANT_COACH_COST,
  ASSISTANT_COACH_MAX,
  CHEERLEADER_COST,
  CHEERLEADER_MAX,
  DEDICATED_FAN_IMPROVEMENT_COST,
  DEDICATED_FANS_MAX,
  DEDICATED_FANS_START,
  MAX_PLAYERS,
  MAX_REROLLS,
  MIN_PLAYERS,
  STARTING_TREASURY,
  computeCoachingCost,
  computeCoachingCostItems,
  computeDraftedRosterCost,
  computeRosterCost,
  computeRosterCostFromPlayers,
  computeSpendableBalance,
  countPlayers,
  countPlayersFromEntries,
  summarizeRosterFromEntries,
  countReadyToImprove, dedicatedFansUpdate } from "./roster";
import type { PlayerEntry, Team } from "./types";
import { DEFAULT_COACHING } from "./types";

describe("roster helpers", () => {
  it("exposes the BB2025 budget and roster limits", () => {
    expect(STARTING_TREASURY).toBe(1_000_000);
    expect(MIN_PLAYERS).toBe(11);
    expect(MAX_PLAYERS).toBe(16);
  });

  describe("computeRosterCost (legacy)", () => {
    it("sums each positional quantity multiplied by its cost", () => {
      const human = getRaceById("human")!;
      const cost = computeRosterCost(human, {
        lineman: 5, // 50k each
        blitzer: 2, // 85k each (BB2025)
        thrower: 1, // 75k each (BB2025)
      });
      expect(cost).toBe(5 * 50_000 + 2 * 85_000 + 1 * 75_000);
    });

    it("returns 0 when no players are selected", () => {
      const human = getRaceById("human")!;
      expect(computeRosterCost(human, {})).toBe(0);
    });

    it("ignores unknown quantity keys", () => {
      const human = getRaceById("human")!;
      expect(computeRosterCost(human, { cat: 3 })).toBe(0);
    });
  });

  describe("countPlayers (legacy)", () => {
    it("counts every selected player", () => {
      expect(countPlayers({ lineman: 7, blitzer: 4 })).toBe(11);
    });

    it("returns 0 when nothing is selected", () => {
      expect(countPlayers({})).toBe(0);
    });
  });

  describe("summarizeRoster (legacy)", () => {
    it("formats player count and each positional count in roster order", () => {
      const team: Team = {
        id: "1",
        name: "Reikland Reavers",
        raceId: "human",
        coaching: { ...DEFAULT_COACHING },
        leagueId: null,
        treasury: 0,
        roster: [
          { id: "a", name: "Player 1", positionalKey: "lineman" },
          { id: "b", name: "Player 2", positionalKey: "lineman" },
          { id: "c", name: "Player 3", positionalKey: "lineman" },
          { id: "d", name: "Player 4", positionalKey: "lineman" },
          { id: "e", name: "Player 5", positionalKey: "lineman" },
          { id: "f", name: "Player 6", positionalKey: "lineman" },
          { id: "g", name: "Player 7", positionalKey: "lineman" },
          { id: "h", name: "Player 8", positionalKey: "blitzer" },
          { id: "i", name: "Player 9", positionalKey: "blitzer" },
          { id: "j", name: "Player 10", positionalKey: "blitzer" },
          { id: "k", name: "Player 11", positionalKey: "blitzer" },
        ],
      };
      expect(summarizeRosterFromEntries(team, [getRaceById("human")!])).toBe(
        "11 jugadores · 7x Human Lineman · 4x Human Blitzer",
      );
    });

    it("renders the race name when a single positional type is used", () => {
      const players: PlayerEntry[] = Array.from({ length: 11 }, (_, i) => ({
        id: `p${i}`,
        name: `Player ${i + 1}`,
        positionalKey: "blitzer",
      }));
      const team: Team = {
        id: "2",
        name: "Orc Crushers",
        raceId: "orc",
        coaching: { ...DEFAULT_COACHING },
        leagueId: null,
        treasury: 0,
        roster: players,
      };
      expect(summarizeRosterFromEntries(team, [getRaceById("orc")!])).toBe(
        "11 jugadores · 11x Orc Blitzer",
      );
    });
  });

  describe("computeRosterCostFromPlayers", () => {
    it("sums positional costs for each player entry", () => {
      const human = getRaceById("human")!;
      const players: PlayerEntry[] = [
        { id: "a", name: "Player 1", positionalKey: "lineman" },
        { id: "b", name: "Player 2", positionalKey: "lineman" },
        { id: "c", name: "Player 3", positionalKey: "blitzer" },
      ];
      const cost = computeRosterCostFromPlayers(human, players);
      expect(cost).toBe(2 * 50_000 + 85_000);
    });

    it("returns 0 for an empty player list", () => {
      const human = getRaceById("human")!;
      expect(computeRosterCostFromPlayers(human, [])).toBe(0);
    });

    it("ignores players with unknown positional keys", () => {
      const human = getRaceById("human")!;
      const players: PlayerEntry[] = [
        { id: "x", name: "Ghost", positionalKey: "unknown-key" },
      ];
      expect(computeRosterCostFromPlayers(human, players)).toBe(0);
    });
  });

  describe("computeDraftedRosterCost", () => {
    it("sums positional costs for drafted (non-hired) entries only", () => {
      const human = getRaceById("human")!;
      const players: PlayerEntry[] = [
        { id: "a", name: "Player 1", positionalKey: "lineman" },
        { id: "b", name: "Player 2", positionalKey: "blitzer" },
        { id: "c", name: "Player 3", positionalKey: "blitzer", hired: true },
      ];
      expect(computeDraftedRosterCost(human, players)).toBe(50_000 + 85_000);
    });

    it("returns 0 when every entry is hired", () => {
      const human = getRaceById("human")!;
      const players: PlayerEntry[] = [
        { id: "a", name: "A", positionalKey: "lineman", hired: true },
        { id: "b", name: "B", positionalKey: "blitzer", hired: true },
      ];
      expect(computeDraftedRosterCost(human, players)).toBe(0);
    });

    it("returns 0 for an empty player list", () => {
      const human = getRaceById("human")!;
      expect(computeDraftedRosterCost(human, [])).toBe(0);
    });

    it("leaves computeRosterCostFromPlayers (CTV/wizard) counting hired entries", () => {
      const human = getRaceById("human")!;
      const players: PlayerEntry[] = [
        { id: "a", name: "A", positionalKey: "lineman", hired: true },
      ];
      expect(computeRosterCostFromPlayers(human, players)).toBe(50_000);
    });
  });

  describe("countPlayersFromEntries", () => {
    it("returns the length of the player array", () => {
      const players: PlayerEntry[] = [
        { id: "a", name: "P1", positionalKey: "lineman" },
        { id: "b", name: "P2", positionalKey: "blitzer" },
      ];
      expect(countPlayersFromEntries(players)).toBe(2);
    });

    it("returns 0 for an empty array", () => {
      expect(countPlayersFromEntries([])).toBe(0);
    });
  });

  describe("summarizeRosterFromEntries", () => {
    it("groups players by positional name", () => {
      const human = getRaceById("human")!;
      const players: PlayerEntry[] = [
        { id: "a", name: "P1", positionalKey: "lineman" },
        { id: "b", name: "P2", positionalKey: "lineman" },
        { id: "c", name: "P3", positionalKey: "thrower" },
      ];
      const team: Team = {
        id: "1",
        name: "T",
        raceId: "human",
        coaching: { ...DEFAULT_COACHING },
        leagueId: null,
        treasury: 0,
        roster: players,
      };
      expect(summarizeRosterFromEntries(team, [human])).toBe(
        "3 jugadores · 2x Human Lineman · 1x Human Thrower",
      );
    });

    it("returns '0 players' for an empty roster", () => {
      const human = getRaceById("human")!;
      const team: Team = {
        id: "1",
        name: "T",
        raceId: "human",
        coaching: { ...DEFAULT_COACHING },
        leagueId: null,
        treasury: 0,
        roster: [],
      };
      expect(summarizeRosterFromEntries(team, [human])).toBe("0 jugadores");
    });
  });

  describe("countReadyToImprove", () => {
    it("counts alive players whose PE reaches their next improvement cost", () => {
      // 0 acq -> cost 3; pe 3 ready. 1 acq -> cost 4; pe 4 ready.
      const entries = [
        { pe: 3, alive: true, improvements: 0 },
        { pe: 4, alive: true, improvements: 1 },
      ];
      expect(countReadyToImprove(entries)).toBe(2);
    });

    it("excludes players below the next cost and dead players", () => {
      const entries = [
        { pe: 3, alive: true, improvements: 0 }, // ready (cost 3)
        { pe: 2, alive: true, improvements: 0 }, // below cost 3
        { pe: 50, alive: false, improvements: 0 }, // dead, never counts
        { pe: 10, alive: false, improvements: 0 }, // dead, never counts
      ];
      expect(countReadyToImprove(entries)).toBe(1);
    });

    it("respects the 6a cap: a six-cap player needs a fresh 6a cost (15)", () => {
      const entries = [
        { pe: 14, alive: true, improvements: 5 }, // 6a cost 15 -> not ready
        { pe: 15, alive: true, improvements: 5 }, // ready
      ];
      expect(countReadyToImprove(entries)).toBe(1);
    });

    it("returns 0 for an empty progression", () => {
      expect(countReadyToImprove([])).toBe(0);
    });
  });

  describe("coaching staff costs", () => {
    const human = getRaceById("human")!; // rerollCost = 50k

    it("exposes the standard BB2025 coaching costs and limits", () => {
      expect(DEDICATED_FAN_IMPROVEMENT_COST).toBe(5_000);
      expect(ASSISTANT_COACH_COST).toBe(10_000);
      expect(CHEERLEADER_COST).toBe(10_000);
      expect(APOTHECARY_COST).toBe(50_000);
      expect(ASSISTANT_COACH_MAX).toBe(6);
      expect(CHEERLEADER_MAX).toBe(6);
      expect(MAX_REROLLS).toBe(8);
      expect(DEDICATED_FANS_START).toBe(1);
      expect(DEDICATED_FANS_MAX).toBe(3);
    });

    it("costs rerolls at the race reroll cost", () => {
      expect(computeCoachingCost(human, { ...DEFAULT_COACHING, rerolls: 3 })).toBe(3 * 50_000);
    });

    it("costs staff positions at their fixed unit price", () => {
      const staff = { ...DEFAULT_COACHING, assistantCoaches: 1, cheerleaders: 3 };
      expect(computeCoachingCost(human, staff)).toBe(10_000 + 3 * 10_000);
    });

    it("charges only for Dedicated Fan improvements above the starting 1", () => {
      // BB2025: start at 1 free; 1 -> 3 = two upgrades at 5k each.
      expect(computeCoachingCost(human, { ...DEFAULT_COACHING, dedicatedFans: 1 })).toBe(0);
      expect(computeCoachingCost(human, { ...DEFAULT_COACHING, dedicatedFans: 2 })).toBe(5_000);
      expect(computeCoachingCost(human, { ...DEFAULT_COACHING, dedicatedFans: 3 })).toBe(10_000);
    });

    it("charges a flat fee when the apothecary is purchased", () => {
      expect(computeCoachingCost(human, { ...DEFAULT_COACHING, apothecary: true })).toBe(50_000);
    });

    it("returns 0 for a default (empty) coaching set", () => {
      expect(computeCoachingCost(human, { ...DEFAULT_COACHING })).toBe(0);
    });

    it("breaks costs down per item with running totals", () => {
      const items = computeCoachingCostItems(human, {
        ...DEFAULT_COACHING,
        rerolls: 2,
        dedicatedFans: 3,
      });
      const byKey = Object.fromEntries(items.map((item) => [item.key, item]));
      expect(byKey.rerolls).toMatchObject({ unitCost: 50_000, quantity: 2, total: 100_000 });
      expect(byKey.dedicatedFans).toMatchObject({ unitCost: 5_000, quantity: 3, total: 10_000 });
      expect(byKey.assistantCoaches).toMatchObject({ unitCost: 10_000, quantity: 0, total: 0 });
    });
  });

  describe("computeSpendableBalance (RAU-11)", () => {
    const human = getRaceById("human")!;
    const threeLinemen: PlayerEntry[] = [
      { id: "p1", name: "A", positionalKey: "lineman" },
      { id: "p2", name: "B", positionalKey: "lineman" },
      { id: "p3", name: "C", positionalKey: "lineman" },
    ];
    const team: Pick<Team, "treasury" | "roster" | "coaching"> = {
      treasury: 0,
      roster: threeLinemen,
      coaching: { ...DEFAULT_COACHING },
    };

    it("is the drafting budget plus winnings minus current roster and coaching costs", () => {
      // 1 000 000 − 150 000 (3 linemen) − 100 000 (2 rerolls) = 750 000.
      const withCoaching = { ...team, coaching: { ...DEFAULT_COACHING, rerolls: 2 } };
      expect(computeSpendableBalance(withCoaching, human)).toBe(750_000);
    });

    it("uses the ruleset-derived startingTreasury as the base (RAU-56)", () => {
      // 1 200 000 (ruleset base) − 150 000 (3 linemen) = 1 050 000.
      expect(computeSpendableBalance({ ...team, startingTreasury: 1_200_000 }, human)).toBe(
        1_050_000,
      );
    });

    it("adds accumulated winnings to the spendable pool", () => {
      // 1 000 000 + 200 000 (winnings) − 150 000 − 0 = 1 050 000.
      expect(computeSpendableBalance({ ...team, treasury: 200_000 }, human)).toBe(1_050_000);
    });

    it("drops automatically as the roster grows (hiring needs no treasury write)", () => {
      const four = [...threeLinemen, { id: "p4", name: "D", positionalKey: "blitzer" }];
      // + 1 blitzer (85 000) → 1 000 000 − 235 000 = 765 000.
      expect(computeSpendableBalance({ ...team, roster: four }, human)).toBe(765_000);
    });

    it("stays flat when the treasury is decremented by a fired player's cost (no refund)", () => {
      // Before: 1 000 000 + 200 000 − 235 000 (4 players) = 965 000.
      const before = computeSpendableBalance(
        { ...team, treasury: 200_000, roster: [...threeLinemen, { id: "p4", name: "D", positionalKey: "blitzer" }] },
        human,
      );
      // After firing the 85k blitzer the treasury is decremented by 85 000:
      // 1 000 000 + 115 000 − 150 000 (3 linemen) = 965 000 — identical.
      const after = computeSpendableBalance({ ...team, treasury: 200_000 - 85_000 }, human);
      expect(after).toBe(before);
    });

    it("ignores the roster cost of a HIRED entry (already paid via the treasury decrement)", () => {
      // RAU-52 single charge: the journeyman hire paid the lineman cost IN CASH
      // from the treasury, so counting it again in the roster cost would
      // double-charge. 1 000 000 + 0 − 150 000 (3 drafted linemen) − 0 = 850 000.
      const withHired = [
        ...threeLinemen,
        { id: "p4", name: "Aldric Martillo", positionalKey: "lineman", hired: true },
      ];
      expect(computeSpendableBalance({ ...team, roster: withHired }, human)).toBe(850_000);
      // CTV/wizard math still counts the hired entry.
      expect(computeRosterCostFromPlayers(human, withHired)).toBe(200_000);
    });

    it("a hire drops the spendable balance by exactly the player's cost ONCE (not twice)", () => {
      // Before: 1 000 000 + 200 000 − 150 000 (3 drafted linemen) = 1 050 000.
      const before = computeSpendableBalance({ ...team, treasury: 200_000 }, human);
      // Hire a 50k lineman: the roster grows (hired flag) AND the treasury drops
      // by 50 000 → balance drops ONCE: 1 000 000 + 150 000 − 150 000 = 1 000 000.
      // Double-counting would read 1 000 000 + 150 000 − 200 000 = 950 000.
      const afterHire = computeSpendableBalance(
        {
          ...team,
          treasury: 200_000 - 50_000,
          roster: [...threeLinemen, { id: "p4", name: "Aldric", positionalKey: "lineman", hired: true }],
        },
        human,
      );
      expect(afterHire).toBe(before - 50_000);
    });

    it("ignores unknown positional keys in the roster cost (0 each)", () => {
      const unknown = [{ id: "p1", name: "A", positionalKey: "ghost" }];
      expect(computeSpendableBalance({ ...team, roster: unknown }, human)).toBe(1_000_000);
    });
  });
});

describe("dedicatedFansUpdate — fans earned or lost after a match are free", () => {
  const coaching = { rerolls: 2, dedicatedFans: 1, assistantCoaches: 0, cheerleaders: 0, apothecary: false };

  it("writes the new value and cancels the staff cost a gained fan would add", () => {
    expect(dedicatedFansUpdate(coaching, 2)).toEqual({
      coaching: { ...coaching, dedicatedFans: 2 },
      treasury: { increment: 5_000 },
    });
  });

  it("takes back the credit when a paid-for level is lost", () => {
    expect(dedicatedFansUpdate({ ...coaching, dedicatedFans: 3 }, 2).treasury).toEqual({ increment: -5_000 });
  });

  it("leaves the treasury alone when the cost does not change", () => {
    expect(dedicatedFansUpdate(coaching, 1)).toEqual({ coaching });
  });
});
