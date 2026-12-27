import { describe, expect, it } from "vitest";
import { formatRulebookCost } from "./format";

describe("formatRulebookCost", () => {
  it("formats a 5-digit cost with a non-breaking thousands separator", () => {
    expect(formatRulebookCost(50_000)).toBe("50\u00a0000");
  });

  it("formats a 6-digit cost as one space group and a 4-digit cost within the thousands boundary", () => {
    expect(formatRulebookCost(170_000)).toBe("170\u00a0000");
    expect(formatRulebookCost(5_000)).toBe("5\u00a0000");
  });

  it("leaves values under 1000 unchanged", () => {
    expect(formatRulebookCost(900)).toBe("900");
  });

  it("never leaves a place where an amount can wrap", () => {
    expect(formatRulebookCost(1_530_000)).not.toContain(" ");
  });
});
