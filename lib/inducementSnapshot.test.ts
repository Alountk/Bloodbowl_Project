import { describe, expect, it } from "vitest";
import { buildInducementSnapshot } from "./liveStore";

const team = { raceId: "human", roster: [], coaching: {}, players: [] };

describe("buildInducementSnapshot", () => {
  it("records what the cart cost next to the budget", () => {
    const row = {
      inducements: {
        home: [{ id: "bloodweiser-kegs", count: 1 }],
        away: [],
        budget: { home: 120_000, away: 0 },
      },
    };
    expect(buildInducementSnapshot(row, team, team).home).toMatchObject({
      budget: 120_000,
      spent: 50_000,
    });
  });
});
