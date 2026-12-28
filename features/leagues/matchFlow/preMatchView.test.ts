import { describe, expect, it } from "vitest";

import { getRaceById } from "@/features/teams/data/races";
import { linemanPositionalOf } from "@/lib/journeymen";
import type { PreMatchState } from "@/lib/preMatchState";
import { inducementPlanOf } from "@/lib/teamValue";

import type { LiveMatchView } from "../api";
import { preMatchViewOf, WIZARD_STEP_OF, type PreMatchDetail, type PreMatchStage } from "./preMatchView";

const lineman = linemanPositionalOf(getRaceById("human"))!.key;

function team(id: string, size: number, dedicatedFans = 1) {
  const roster = Array.from({ length: size }, (_, n) => ({
    id: `${id}-${n}`,
    name: `P${n}`,
    positionalKey: lineman,
  }));
  return {
    id,
    name: id,
    raceId: "human",
    user: null,
    roster,
    coaching: { rerolls: 0, assistantCoaches: 0, cheerleaders: 0, apothecary: false, dedicatedFans },
    players: roster.map((entry) => ({
      rosterPlayerId: entry.id,
      name: entry.name,
      positionalKey: lineman,
      pe: 0,
      skills: [],
      injuries: [],
      alive: true,
      missNextMatch: false,
      valueBonus: 0,
    })),
  };
}

/** Both coaches already past the line-up check and the fan die. */
const preMatch = (over: Partial<PreMatchState> = {}): PreMatchState => ({
  playersChecked: { home: true, away: true },
  fanDice: { home: 2, away: 1 },
  weatherDice: { home: null, away: null },
  kickDice: { home: null, away: null },
  kicking: null,
  ...over,
});

const bothWeather = { home: 3, away: 4 };
const bothDone = { home: [], away: [], done: { home: true, away: true } };

/** Home has 12 players and away 11, so home is the higher-value side. */
function detail(live: Partial<LiveMatchView> | null = {}, awaySize = 11, awayFans = 2): PreMatchDetail {
  return {
    homeTeam: team("home", 12, 3),
    awayTeam: team("away", awaySize, awayFans),
    live:
      live === null
        ? null
        : ({
            status: "ready",
            viewerSide: "home",
            events: [],
            inducements: null,
            prayerRolls: null,
            preMatch: preMatch(),
            ...live,
          } as LiveMatchView),
  };
}

type Case = { live: Partial<LiveMatchView> | null; waiting: boolean; side?: "home" | "away" };

const STAGES: Record<PreMatchStage, Case[]> = {
  consent: [
    { live: null, waiting: false },
    { live: { status: "pending" }, waiting: false },
  ],
  players: [
    { live: { preMatch: null }, waiting: false },
    { live: { preMatch: preMatch({ playersChecked: { home: false, away: true } }) }, waiting: false },
  ],
  fans: [{ live: { preMatch: preMatch({ fanDice: { home: null, away: 3 } }) }, waiting: false }],
  weather: [
    { live: {}, waiting: false },
    // Everything else is decided but the rival never rolled their weather die.
    {
      live: {
        preMatch: preMatch({ weatherDice: { home: 3, away: null }, kicking: "home" }),
        inducements: bothDone,
      },
      waiting: true,
    },
  ],
  inducements: [
    { live: { preMatch: preMatch({ weatherDice: { home: 3, away: null } }) }, waiting: false },
    // The lower-value side waits for the higher one.
    { live: { preMatch: preMatch({ weatherDice: bothWeather }) }, side: "away", waiting: true },
  ],
  prayers: [
    {
      live: {
        preMatch: preMatch({ weatherDice: bothWeather }),
        inducements: { ...bothDone, home: [{ id: "prayers-to-nuffle", count: 1 }] },
      },
      waiting: false,
    },
  ],
  kickToss: [
    { live: { preMatch: preMatch({ weatherDice: bothWeather }), inducements: bothDone }, waiting: false },
    // The server rejects kick dice while the rival's inducements are open.
    {
      live: {
        preMatch: preMatch({ weatherDice: bothWeather }),
        inducements: { home: [], away: [], done: { home: true, away: false } },
      },
      waiting: true,
    },
    {
      live: {
        preMatch: preMatch({ weatherDice: bothWeather, kickDice: { home: 5, away: null } }),
        inducements: bothDone,
      },
      waiting: true,
    },
  ],
  chooseKicker: [
    {
      live: {
        preMatch: preMatch({ weatherDice: bothWeather, kickDice: { home: 5, away: 2 } }),
        inducements: bothDone,
      },
      waiting: false,
    },
    {
      live: {
        preMatch: preMatch({ weatherDice: bothWeather, kickDice: { home: 1, away: 2 } }),
        inducements: bothDone,
      },
      waiting: true,
    },
  ],
  ready: [
    // A missing fan die or line-up check never holds back a finished sequence.
    {
      live: {
        preMatch: preMatch({
          playersChecked: undefined,
          fanDice: undefined,
          weatherDice: bothWeather,
          kickDice: { home: 5, away: 2 },
          kicking: "away",
        }),
        inducements: bothDone,
      },
      waiting: false,
    },
    {
      live: {
        preMatch: preMatch({ weatherDice: bothWeather, kickDice: { home: 5, away: 2 }, kicking: "away" }),
        inducements: bothDone,
      },
      waiting: false,
    },
  ],
  started: [
    { live: { status: "live" }, waiting: false },
    { live: { status: "finished" }, waiting: false },
  ],
};

const rows = Object.entries(STAGES).flatMap(([stage, cases]) =>
  cases.map((c, index) => ({ stage: stage as PreMatchStage, index, ...c })),
);

describe("preMatchViewOf — stage", () => {
  it.each(rows)("$stage #$index", ({ stage, live, waiting, side }) => {
    const view = preMatchViewOf(detail(live), side ?? "home");
    expect({ stage: view.stage, waiting: view.waiting }).toEqual({ stage, waiting });
  });

  it("equal values: asks to confirm until confirmed or the kick die is in", () => {
    const equal = preMatch({ weatherDice: bothWeather });
    expect(preMatchViewOf(detail({ preMatch: equal }, 12, 3), "home")).toMatchObject({
      stage: "inducements",
      waiting: false,
    });
    const tossed = preMatch({ weatherDice: bothWeather, kickDice: { home: 4, away: null } });
    expect(preMatchViewOf(detail({ preMatch: tossed }, 12, 3), "home").stage).toBe("kickToss");
  });

  it("maps every stage to a wizard step", () => {
    expect(WIZARD_STEP_OF).toEqual({
      consent: null,
      players: "players",
      fans: "fans",
      weather: "weather",
      inducements: "inducements",
      prayers: "prayers",
      kickToss: "kicking",
      chooseKicker: null,
      ready: null,
      started: null,
    });
  });
});

describe("preMatchViewOf — wizard props", () => {
  it.each([null, { status: "pending" as const }])("has no wizard before both consents (%o)", (live) => {
    expect(preMatchViewOf(detail(live), "home").props).toBeNull();
  });

  it("maps teams, fans base, line-up and team values like the server", () => {
    const source = detail();
    const props = preMatchViewOf(source, "home").props!;
    expect(props).toMatchObject({
      homeName: "home",
      awayName: "away",
      homeBase: 3,
      awayBase: 2,
      viewerSide: "home",
      lineup: { home: { available: 12 }, away: { available: 11 } },
    });
    expect(props.mistakes).toBeUndefined();
    const row = (side: "homeTeam" | "awayTeam") => ({
      ...source[side],
      roster: source[side].roster,
      coaching: source[side].coaching,
      treasury: 0,
    });
    const plan = inducementPlanOf(row("homeTeam"), row("awayTeam"), {
      carts: { home: [], away: [] },
      done: { home: false, away: false },
    });
    expect(plan.higher).toBe("home");
    expect(props.finance.home.value).toBeGreaterThan(props.finance.away.value);
    expect(props.finance.home.raceId).toBe("human");
  });

  it("does not count journeymen as available players", () => {
    const source = detail({}, 10);
    source.awayTeam.players.push({ ...source.awayTeam.players[0], rosterPlayerId: "j", journeyman: true });
    expect(preMatchViewOf(source, "home").props!.lineup!.away.available).toBe(10);
  });

  const treasuries = [
    {
      name: "higher side reads its own treasury from the plan",
      side: "home" as const,
      funds: { kind: "mayor" as const, potencial: 120_000, spent: 0, restante: 120_000 },
      budget: undefined,
      expected: { home: 120_000, away: null },
    },
    {
      name: "lower side reads its capped top-up and the rival's confirmed pot",
      side: "away" as const,
      funds: {
        kind: "menor" as const,
        delta: 50_000,
        rivalSpend: 0,
        treasuryUsed: 30_000,
        potencial: 80_000,
        spent: 0,
        restante: 80_000,
      },
      budget: { home: 90_000, away: 0 },
      expected: { home: 90_000, away: 30_000 },
    },
    {
      name: "no plan means no known treasury",
      side: "home" as const,
      funds: null,
      budget: undefined,
      expected: { home: 0, away: null },
    },
  ];

  it.each(treasuries)("$name", ({ side, funds, budget, expected }) => {
    const props = preMatchViewOf(
      detail({
        viewerSide: side,
        inducementPlan: { higher: "home", lowerMustWait: false, funds },
        inducements: { home: [], away: [], done: { home: true, away: false }, budget },
      }),
      side,
    ).props!;
    expect({ home: props.finance.home.treasury, away: props.finance.away.treasury }).toEqual(expected);
  });

  it("never gives one viewer the other's funds", () => {
    const funds = { kind: "mayor" as const, potencial: 70_000, spent: 0, restante: 70_000 };
    const props = preMatchViewOf(
      detail({ viewerSide: "home", inducementPlan: { higher: "home", lowerMustWait: true, funds } }),
      "away",
    ).props!;
    expect(props.finance.away.treasury).toBe(0);
  });

  it("maps the dice, carts, prayers and kicker into the snapshot", () => {
    const fan = { base: 3, dice: 2, total: 5 };
    const props = preMatchViewOf(
      detail({
        preMatch: preMatch({ weatherDice: { home: 1, away: 1 }, kickDice: { home: 6, away: 2 }, kicking: "home" }),
        inducements: { home: [{ id: "bribe", count: 1 }], away: [], done: { home: true, away: false } },
        prayerRolls: { home: [4], away: [] },
        events: [
          { seq: 1, kind: "fan_factor", side: null, playerRosterId: null, half: 1, turnNumber: 1, at: 0, payload: { home: fan, away: fan } },
        ],
      }),
      "home",
    ).props!;
    expect(props.snapshot).toEqual({
      fans: { home: fan, away: fan },
      playersChecked: { home: true, away: true },
      weather: { roll: 2, value: "heat" },
      weatherDice: { home: 1, away: 1 },
      inducements: { home: [{ id: "bribe", count: 1 }], away: [] },
      inducementsDone: { home: true, away: false },
      kickDice: { home: 6, away: 2 },
      prayerRolls: { home: [4], away: [] },
      kicking: "home",
    });
  });

  it("builds the fan lines from the coaches' dice before kickoff", () => {
    const view = preMatchViewOf(detail({ preMatch: preMatch({ fanDice: { home: 2, away: null } }) }), "home");
    expect(view.props!.snapshot.fans).toEqual({ home: { base: 3, dice: 2, total: 5 }, away: null });
  });

  it("counts the cleared kick ties", () => {
    expect(preMatchViewOf(detail(), "home").kickTies).toBe(0);
    expect(preMatchViewOf(detail({ preMatch: preMatch({ kickTies: 2 }) }), "home").kickTies).toBe(2);
  });

  it("maps a match with nothing recorded to an empty snapshot", () => {
    expect(preMatchViewOf(detail({ preMatch: null }), "home").props!.snapshot).toEqual({
      fans: { home: null, away: null },
      playersChecked: { home: false, away: false },
      weather: null,
      weatherDice: { home: null, away: null },
      inducements: { home: [], away: [] },
      inducementsDone: { home: false, away: false },
      kickDice: { home: null, away: null },
      prayerRolls: { home: [], away: [] },
      kicking: null,
    });
  });
});
