import { describe, expect, it } from "vitest";

import { pickableSkills, skillDisplayName, skillKey } from "@/lib/progression";

describe("Sure Hands and Safe Pair of Hands", () => {
  it.each([
    ["Manos seguras", "sure-hands", "Sure Hands"],
    ["Proteger el cuero", "safe-pair-of-hands", "Safe Pair of Hands"],
  ])("reads the random-table name «%s» as %s", (name, id, english) => {
    expect(skillKey(name)).toBe(id);
    expect(skillDisplayName(id)).toBe(name);
    expect(skillDisplayName(name, "en")).toBe(english);
    expect(skillDisplayName(id, "en")).toBe(english);
  });

  it("does not offer again a skill the player rolled under its Spanish name", () => {
    const general = pickableSkills(["G"], new Set([skillKey("Manos seguras")])).map((skill) => skill.id);
    expect(general).not.toContain("sure-hands");
    const agility = pickableSkills(["A"], new Set([skillKey("Manos seguras")])).map((skill) => skill.id);
    expect(agility).toContain("safe-pair-of-hands");
  });
});
