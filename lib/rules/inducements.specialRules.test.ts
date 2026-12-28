import { describe, expect, it } from "vitest";

import { getRaceById } from "@/features/teams/data/races";
import { getInducement, isEligible, effectiveCost, maxAllowed, validateCart } from "./inducements";

const bribes = getInducement("bribes")!;
const mortuary = getInducement("mortuary-assistant")!;
const BRIBERY = ["goblin", "snotling", "underworld-denizens", "black-orc", "dwarf"];
const UNDEAD = ["shambling-undead", "necromantic-horror", "tomb-kings", "vampire"];

describe("team special rules (rulebook pp. 142, 161, 167, 185, 187)", () => {
  it.each([...BRIBERY, ...UNDEAD])("%s is a team in the catalog", (raceId) => {
    expect(getRaceById(raceId)).toBeDefined();
  });

  it.each(BRIBERY)("%s buys up to 6 bribes at 50,000", (raceId) => {
    expect(effectiveCost(bribes, raceId)).toBe(50_000);
    expect(maxAllowed(bribes, raceId)).toBe(6);
    expect(validateCart({ items: [{ id: "bribes", count: 6 }], raceId, budget: 300_000 }).ok).toBe(true);
    expect(validateCart({ items: [{ id: "bribes", count: 7 }], raceId, budget: 350_000 }).ok).toBe(false);
  });

  it("any other team stops at 3 bribes at 100,000", () => {
    expect(effectiveCost(bribes, "human")).toBe(100_000);
    expect(maxAllowed(bribes, "human")).toBe(3);
    expect(validateCart({ items: [{ id: "bribes", count: 4 }], raceId: "human", budget: 900_000 }).ok).toBe(false);
  });

  it.each(UNDEAD)("%s can hire the mortuary assistant", (raceId) => {
    expect(isEligible(mortuary, raceId)).toBe(true);
  });

  it("a team without the rule cannot", () => {
    expect(isEligible(mortuary, "human")).toBe(false);
  });
});
