import { describe, expect, it } from "vitest";
import {
  chooseKicking,
  emptyPreMatch,
  kickWinner,
  parsePreMatch,
  preMatchComplete,
  preMatchWeather,
  recordPreMatchDie,
} from "./preMatch";

describe("recordPreMatchDie — each coach rolls their own die (R2, R8)", () => {
  it("stores the side's weather die and kick die independently", () => {
    let result = recordPreMatchDie(emptyPreMatch(), "home", "weather", 4);
    expect(result).toMatchObject({ ok: true, tie: false });
    if (!result.ok) return;
    result = recordPreMatchDie(result.next, "away", "kick", 2);
    expect(result.ok && result.next).toMatchObject({
      weatherDice: { home: 4, away: null },
      kickDice: { home: null, away: 2 },
    });
  });

  it("rejects a die that is not an integer 1-6", () => {
    for (const die of [0, 7, 3.5, Number.NaN]) {
      expect(recordPreMatchDie(emptyPreMatch(), "home", "weather", die)).toEqual({
        ok: false,
        error: "Invalid pre-match die",
      });
    }
  });

  it("a recorded die never changes (once rolled, it stays)", () => {
    const first = recordPreMatchDie(emptyPreMatch(), "home", "weather", 4);
    if (!first.ok) throw new Error("setup");
    expect(recordPreMatchDie(first.next, "home", "weather", 5)).toEqual({
      ok: false,
      error: "Pre-match die already recorded",
    });
  });

  it("a tie on the kick dice clears BOTH and counts the repeat; weather dice stay", () => {
    let state = emptyPreMatch();
    for (const [side, kind, die] of [
      ["home", "weather", 3],
      ["home", "kick", 4],
    ] as const) {
      const step = recordPreMatchDie(state, side, kind, die);
      if (!step.ok) throw new Error("setup");
      state = step.next;
    }
    const tie = recordPreMatchDie(state, "away", "kick", 4);
    expect(tie.ok && tie.tie).toBe(true);
    expect(tie.ok && tie.next).toMatchObject({
      kickDice: { home: null, away: null },
      weatherDice: { home: 3, away: null },
      kickTies: 1,
    });
    expect(tie.ok && tie.next.kicking).toBeNull();
  });

  it("no kick die can be rolled once the winner already chose", () => {
    const decided = { ...emptyPreMatch(), kickDice: { home: 5, away: 2 }, kicking: "home" as const };
    expect(recordPreMatchDie(decided, "away", "kick", 3)).toEqual({
      ok: false,
      error: "The kick toss is already decided",
    });
  });
});

describe("kickWinner and chooseKicking — the winner decides (R8, R10)", () => {
  const rolled = { ...emptyPreMatch(), kickDice: { home: 2, away: 5 } };

  it("the higher kick die wins; nothing until both rolled", () => {
    expect(kickWinner(rolled)).toBe("away");
    expect(kickWinner({ ...emptyPreMatch(), kickDice: { home: 2, away: null } })).toBeNull();
  });

  it("only the winner chooses who kicks", () => {
    expect(chooseKicking(rolled, "home", "home")).toEqual({ ok: false, error: "Only the toss winner chooses" });
    const chosen = chooseKicking(rolled, "away", "home");
    expect(chosen.ok && chosen.next.kicking).toBe("home");
  });

  it("cannot choose before the toss is decided, nor change the choice", () => {
    expect(chooseKicking(emptyPreMatch(), "home", "home")).toEqual({
      ok: false,
      error: "The kick toss is not decided yet",
    });
    const chosen = chooseKicking(rolled, "away", "home");
    if (!chosen.ok) throw new Error("setup");
    expect(chooseKicking(chosen.next, "away", "away")).toEqual({
      ok: false,
      error: "The kick toss is already decided",
    });
  });
});

describe("preMatchWeather and preMatchComplete", () => {
  it("the 2D6 sum of both weather dice sets the weather (2 heat … 12 blizzard)", () => {
    expect(preMatchWeather({ ...emptyPreMatch(), weatherDice: { home: 1, away: 1 } })?.kind).toBe("heat");
    expect(preMatchWeather({ ...emptyPreMatch(), weatherDice: { home: 6, away: 5 } })?.kind).toBe("rain");
    expect(preMatchWeather({ ...emptyPreMatch(), weatherDice: { home: 6, away: 6 } })?.kind).toBe("blizzard");
    expect(preMatchWeather({ ...emptyPreMatch(), weatherDice: { home: 3, away: null } })).toBeNull();
  });

  it("is complete once both weather dice and the kicker choice exist", () => {
    const base = { ...emptyPreMatch(), weatherDice: { home: 3, away: 4 }, kickDice: { home: 2, away: 5 } };
    expect(preMatchComplete(base)).toBe(false);
    expect(preMatchComplete({ ...base, kicking: "home" })).toBe(true);
    expect(preMatchComplete({ ...base, weatherDice: { home: 3, away: null }, kicking: "home" })).toBe(false);
  });
});

describe("parsePreMatch — defensive read of the persisted column", () => {
  it("returns null for absent or foreign shapes", () => {
    expect(parsePreMatch(null)).toBeNull();
    expect(parsePreMatch([])).toBeNull();
    expect(parsePreMatch("x")).toBeNull();
  });

  it("keeps valid dice and drops invalid ones", () => {
    expect(
      parsePreMatch({ weatherDice: { home: 3, away: 9 }, kickDice: { home: "x" }, kicking: "away", kickTies: 2 }),
    ).toEqual({
      weatherDice: { home: 3, away: null },
      kickDice: { home: null, away: null },
      kicking: "away",
      kickTies: 2,
    });
  });
});
