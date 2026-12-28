import { describe, expect, it, vi } from "vitest";
import {
  beginLiveMatch,
  checkPreMatchLineup,
  recordPreMatchDie,
  type StoreDeps,
} from "./liveStore";

/**
 * match-flow-v2 (R1, R12): each coach records their own 1D3 fan die and their
 * line-up check on version 2 matches; `begin` uses the recorded fan dice.
 * Version 1 keeps the server rolls.
 */

const row = (preMatch: unknown = null, overrides: Record<string, unknown> = {}) => ({
  id: "lm-1",
  fixtureId: "f-1",
  status: "ready",
  flowVersion: 2,
  half: 1,
  turnNumber: 1,
  activeSide: "home",
  homeConsented: true,
  awayConsented: true,
  startedAt: null,
  homeTurnMs: 0,
  awayTurnMs: 0,
  homeScore: 0,
  awayScore: 0,
  seq: 5,
  paused: false,
  clockStartedAt: null,
  finishedAt: null,
  concedeProposedBy: null,
  mvpNominations: null,
  resolutionState: null,
  lastTurnReason: null,
  preMatch,
  ...overrides,
});

const empty = {
  weatherDice: { home: null, away: null },
  kickDice: { home: null, away: null },
  kicking: null,
};

function makeDeps(found: unknown) {
  const updateMany = vi.fn().mockResolvedValue({ count: 1 });
  const create = vi.fn().mockResolvedValue({});
  const publish = vi.fn();
  const tx = { liveMatch: { updateMany }, liveEvent: { create } };
  const prisma = {
    liveMatch: { findFirst: vi.fn().mockResolvedValue(found) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { deps: { prisma, hub: { publish } } as unknown as StoreDeps, updateMany, create, publish };
}

const fanInput = { fixtureId: "f-1", side: "home" as const, kind: "fan" as const, die: 3, now: 1000 };

describe("recordPreMatchDie — fan die", () => {
  it("persists and publishes the side's 1D3", async () => {
    const { deps, updateMany, publish } = makeDeps(row());
    const result = await recordPreMatchDie(fanInput, deps);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "lm-1", seq: 5 },
      data: { preMatch: { ...empty, fanDice: { home: 3, away: null } }, seq: 6 },
    });
    expect(result.view.preMatch?.fanDice).toEqual({ home: 3, away: null });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it.each([0, 4, 1.5])("409s the die %s", async (die) => {
    const { deps, updateMany } = makeDeps(row());
    await expect(recordPreMatchDie({ ...fanInput, die }, deps)).rejects.toMatchObject({
      status: 409,
      message: "Invalid pre-match die",
    });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("409s a second fan die for the same side", async () => {
    const { deps, updateMany } = makeDeps(row({ ...empty, fanDice: { home: 1, away: null } }));
    await expect(recordPreMatchDie(fanInput, deps)).rejects.toMatchObject({
      status: 409,
      message: "Pre-match die already recorded",
    });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("409s on a version 1 match", async () => {
    const { deps, updateMany } = makeDeps(row(null, { flowVersion: 1 }));
    await expect(recordPreMatchDie(fanInput, deps)).rejects.toMatchObject({
      status: 409,
      message: "Not available for this match",
    });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("survives a later weather die", async () => {
    const stored = { ...empty, fanDice: { home: 2, away: 1 }, playersChecked: { home: true, away: false } };
    const { deps, updateMany } = makeDeps(row(stored));
    await recordPreMatchDie({ ...fanInput, kind: "weather", die: 4 }, deps);
    expect(updateMany.mock.calls[0][0].data.preMatch).toEqual({
      ...stored,
      weatherDice: { home: 4, away: null },
    });
  });
});

describe("checkPreMatchLineup", () => {
  const input = { fixtureId: "f-1", side: "away" as const, now: 1000 };

  it("persists the side's check under the seq guard and publishes it", async () => {
    const { deps, updateMany, publish } = makeDeps(row());
    const result = await checkPreMatchLineup(input, deps);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "lm-1", seq: 5 },
      data: { preMatch: { ...empty, playersChecked: { home: false, away: true } }, seq: 6 },
    });
    expect(result.view.preMatch?.playersChecked).toEqual({ home: false, away: true });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no row", null, 404],
    ["a started match", row(null, { status: "live" }), 409],
    ["a version 1 match", row(null, { flowVersion: 1 }), 409],
    ["a repeated check", row({ ...empty, playersChecked: { home: false, away: true } }), 409],
  ])("rejects %s with no write", async (_name, found, status) => {
    const { deps, updateMany } = makeDeps(found);
    await expect(checkPreMatchLineup(input, deps)).rejects.toMatchObject({ status });
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("beginLiveMatch — fan factor dice", () => {
  // The rolled D6s: home 1 (D3 1), away 1 (D3 1).
  const dice = { em: 1, d3: 1, keep: [1, 1] as [number, number], fan: 1 };
  const kickoff = {
    now: 1000,
    half: 1,
    turnNumber: 1,
    home: { teamId: "h", treasury: 0, dedicatedFans: 2 },
    away: { teamId: "a", treasury: 0, dedicatedFans: 4 },
    dice: { home: dice, away: dice },
  };

  async function fanFactorAt(fanDice: unknown, flowVersion: number) {
    const { deps, create } = makeDeps(row({ ...empty, fanDice }, { flowVersion }));
    await beginLiveMatch({ liveMatchId: "lm-1", fixtureId: "f-1", now: 1000, kickoff }, deps);
    const event = create.mock.calls.map((call) => call[0].data).find((data) => data.kind === "fan_factor");
    return event.payload;
  }

  it.each([
    [1, 3],
    [2, 4],
    [3, 5],
  ])("version 2 uses the coach's die %i", async (die, total) => {
    const payload = await fanFactorAt({ home: die, away: die }, 2);
    expect(payload.home).toEqual({ base: 2, dice: die, total });
    expect(payload.away).toEqual({ base: 4, dice: die, total: die + 4 });
  });

  it("version 2 keeps the server roll for a side with no die", async () => {
    const payload = await fanFactorAt({ home: 3, away: null }, 2);
    expect(payload.home).toEqual({ base: 2, dice: 3, total: 5 });
    expect(payload.away).toEqual({ base: 4, dice: 1, total: 5 });
  });

  it("version 1 ignores recorded dice (a match moved back)", async () => {
    const payload = await fanFactorAt({ home: 3, away: 3 }, 1);
    expect(payload.home).toEqual({ base: 2, dice: 1, total: 3 });
    expect(payload.away).toEqual({ base: 4, dice: 1, total: 5 });
  });
});
