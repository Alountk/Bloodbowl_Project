import { describe, expect, it } from "vitest";

import { emptyPreMatch } from "@/lib/rules/preMatch";

import type { PreMatchCommit } from "../actaPreMatchWizard";
import { preMatchCommandsOf, type PreMatchCommandContext, type PreMatchCommandResult } from "./preMatchCommands";

const context = (live: PreMatchCommandContext["live"] = {}): PreMatchCommandContext => ({
  viewerSide: "home",
  live,
});

type Case = { name: string; commit: PreMatchCommit; live?: PreMatchCommandContext["live"]; expected: PreMatchCommandResult };

const commands = (...list: Extract<PreMatchCommandResult, { kind: "commands" }>["commands"]) =>
  ({ kind: "commands", commands: list }) as const;

const bribe = [{ id: "bribe", count: 1 }];

const CASES: { [K in PreMatchCommit["step"]]: Case[] } = {
  players: [
    {
      name: "line-up check",
      commit: { step: "players", side: "home" },
      expected: commands({ type: "preMatchLineup", side: "home" }),
    },
    {
      name: "a recorded check is not sent again",
      commit: { step: "players", side: "home" },
      live: { preMatch: { ...emptyPreMatch(), playersChecked: { home: true, away: false } } },
      expected: commands(),
    },
  ],
  expensiveMistake: [2, null].map((die) => ({
    name: `die ${die}`,
    commit: { step: "expensiveMistake", side: "home", die },
    expected: { kind: "unsupported", step: "expensiveMistake", reason: "server-rolls-at-begin" },
  })),
  fanRoll: [
    {
      name: "fan die",
      commit: { step: "fanRoll", side: "home", line: { base: 1, dice: 2, total: 3 } },
      expected: commands({ type: "preMatchDie", side: "home", kind: "fan", die: 2 }),
    },
    {
      name: "fan die already recorded",
      commit: { step: "fanRoll", side: "home", line: { base: 1, dice: 2, total: 3 } },
      live: { preMatch: { ...emptyPreMatch(), fanDice: { home: 2, away: null } } },
      expected: commands(),
    },
    {
      // The server stores null for this side once the rival has rolled.
      name: "fan die after the rival's",
      commit: { step: "fanRoll", side: "home", line: { base: 1, dice: 2, total: 3 } },
      live: { preMatch: { ...emptyPreMatch(), fanDice: { home: null, away: 1 } } },
      expected: commands({ type: "preMatchDie", side: "home", kind: "fan", die: 2 }),
    },
  ],
  weatherRoll: [
    {
      name: "weather die already recorded",
      commit: { step: "weatherRoll", side: "home", die: 4 },
      live: { preMatch: { ...emptyPreMatch(), weatherDice: { home: 4, away: null } } },
      expected: commands(),
    },
    {
      name: "weather die",
      commit: { step: "weatherRoll", side: "home", die: 4 },
      expected: commands({ type: "preMatchDie", side: "home", kind: "weather", die: 4 }),
    },
  ],
  inducements: [
    {
      name: "buys then confirms",
      commit: { step: "inducements", side: "home", items: bribe },
      expected: commands(
        { type: "purchaseInducements", side: "home", items: bribe },
        { type: "confirmInducements", side: "home" },
      ),
    },
    {
      name: "equal values only confirm",
      commit: { step: "inducements", side: "home", items: [] },
      live: { inducementPlan: { higher: null, lowerMustWait: false, funds: null } },
      expected: commands({ type: "confirmInducements", side: "home" }),
    },
    {
      name: "a confirmed cart is not sent again",
      commit: { step: "inducements", side: "home", items: bribe },
      live: { inducements: { home: bribe, away: [], done: { home: true, away: false } } },
      expected: commands(),
    },
    {
      name: "star players are rejected by the server",
      commit: { step: "inducements", side: "home", items: [{ id: "star-player-griff-oberwald", count: 1 }] },
      expected: { kind: "unsupported", step: "inducements", reason: "star-players" },
    },
  ],
  prayersRoll: [
    {
      name: "extends the recorded list",
      commit: { step: "prayersRoll", side: "home", roll: 9 },
      live: { prayerRolls: { home: [3], away: [] } },
      expected: commands({ type: "recordPrayerRolls", side: "home", rolls: [3, 9] }),
    },
    {
      name: "a recorded roll is not sent again",
      commit: { step: "prayersRoll", side: "home", roll: 3 },
      live: { prayerRolls: { home: [3], away: [] } },
      expected: commands(),
    },
  ],
  kickRoll: [
    {
      name: "kick die",
      commit: { step: "kickRoll", side: "home", die: 6 },
      expected: commands({ type: "preMatchDie", side: "home", kind: "kick", die: 6 }),
    },
  ],
  kickTie: [{ name: "the server already cleared the dice", commit: { step: "kickTie" }, expected: commands() }],
  kicking: [
    {
      name: "the viewer is the toss winner",
      commit: { step: "kicking", kicking: "away" },
      expected: commands({ type: "chooseKicker", side: "home", kicking: "away" }),
    },
  ],
};

describe("preMatchCommandsOf", () => {
  it.each(Object.values(CASES).flat())("$commit.step: $name", ({ commit, live, expected }) => {
    expect(preMatchCommandsOf(commit, context(live))).toEqual(expected);
  });
});
