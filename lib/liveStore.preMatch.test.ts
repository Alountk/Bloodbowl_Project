import { describe, expect, it, vi } from "vitest";
import { beginLiveMatch, chooseKicker, recordPreMatchDie, type StoreDeps } from "./liveStore";

/**
 * Pre-match dice (rulebook): each coach records THEIR OWN weather and kick-toss
 * die while the match is `ready`; the toss winner chooses who kicks. Seq-guarded
 * writes to the `preMatch` column only, published to the hub with the new view.
 */

function makeDeps(updateCount = 1) {
  const updateMany = vi.fn().mockResolvedValue({ count: updateCount });
  const findFirst = vi.fn().mockResolvedValue(null);
  const publish = vi.fn();
  const tx = { liveMatch: { updateMany } };
  const prisma = {
    liveMatch: { findFirst },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { deps: { prisma, hub: { publish } } as unknown as StoreDeps, updateMany, findFirst, publish };
}

const row = (preMatch: unknown = null, overrides: Record<string, unknown> = {}) => ({
  id: "lm-1",
  fixtureId: "f-1",
  status: "ready",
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

const dieInput = { fixtureId: "f-1", side: "home" as const, kind: "weather" as const, die: 4, now: 1000 };

describe("recordPreMatchDie", () => {
  it("persists the side's die under the seq guard and publishes the view with the dice", async () => {
    const { deps, findFirst, updateMany, publish } = makeDeps();
    findFirst.mockResolvedValue(row());
    const result = await recordPreMatchDie(dieInput, deps);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "lm-1", seq: 5 },
      data: {
        preMatch: {
          weatherDice: { home: 4, away: null },
          kickDice: { home: null, away: null },
          kicking: null,
        },
        seq: 6,
      },
    });
    expect(result.seq).toBe(6);
    expect(result.tie).toBe(false);
    expect(result.view.preMatch?.weatherDice).toEqual({ home: 4, away: null });
    expect(publish.mock.calls[0][1]).toMatchObject({ seq: 6, events: [] });
  });

  it("keeps the rival's die and reports a kick-toss tie, clearing both", async () => {
    const { deps, findFirst, updateMany } = makeDeps();
    findFirst.mockResolvedValue(
      row({ weatherDice: { home: 2, away: null }, kickDice: { home: 3, away: null }, kicking: null }),
    );
    const result = await recordPreMatchDie({ ...dieInput, side: "away", kind: "kick", die: 3 }, deps);
    expect(result.tie).toBe(true);
    expect(updateMany.mock.calls[0][0].data.preMatch).toEqual({
      weatherDice: { home: 2, away: null },
      kickDice: { home: null, away: null },
      kicking: null,
      kickTies: 1,
    });
  });

  it("404s without a row and 409s unless ready, with no write", async () => {
    const { deps, findFirst, updateMany, publish } = makeDeps();
    await expect(recordPreMatchDie(dieInput, deps)).rejects.toMatchObject({ status: 404 });
    findFirst.mockResolvedValue(row(null, { status: "live" }));
    await expect(recordPreMatchDie(dieInput, deps)).rejects.toMatchObject({ status: 409 });
    expect(updateMany).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("409s an invalid or repeated die with the rule's message and no write", async () => {
    const { deps, findFirst, updateMany } = makeDeps();
    findFirst.mockResolvedValue(row());
    await expect(recordPreMatchDie({ ...dieInput, die: 7 }, deps)).rejects.toMatchObject({
      status: 409,
      message: "Invalid pre-match die",
    });
    findFirst.mockResolvedValue(row({ weatherDice: { home: 4, away: null }, kickDice: { home: null, away: null }, kicking: null }));
    await expect(recordPreMatchDie(dieInput, deps)).rejects.toMatchObject({
      status: 409,
      message: "Pre-match die already recorded",
    });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("409s on a stale seq without publishing", async () => {
    const { deps, findFirst, publish } = makeDeps(0);
    findFirst.mockResolvedValue(row());
    await expect(recordPreMatchDie(dieInput, deps)).rejects.toMatchObject({ status: 409 });
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("chooseKicker", () => {
  const rolled = { weatherDice: { home: null, away: null }, kickDice: { home: 2, away: 5 }, kicking: null };
  const input = { fixtureId: "f-1", side: "away" as const, kicking: "home" as const, now: 1000 };

  it("the toss winner's choice is persisted and published", async () => {
    const { deps, findFirst, updateMany, publish } = makeDeps();
    findFirst.mockResolvedValue(row(rolled));
    const result = await chooseKicker(input, deps);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "lm-1", seq: 5 },
      data: { preMatch: { ...rolled, kicking: "home" }, seq: 6 },
    });
    expect(result.view.preMatch?.kicking).toBe("home");
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("409s for the toss loser, before the toss is decided, and once chosen", async () => {
    const { deps, findFirst, updateMany } = makeDeps();
    findFirst.mockResolvedValue(row(rolled));
    await expect(chooseKicker({ ...input, side: "home" }, deps)).rejects.toMatchObject({
      status: 409,
      message: "Only the toss winner chooses",
    });
    findFirst.mockResolvedValue(row());
    await expect(chooseKicker(input, deps)).rejects.toMatchObject({
      status: 409,
      message: "The kick toss is not decided yet",
    });
    findFirst.mockResolvedValue(row({ ...rolled, kicking: "away" }));
    await expect(chooseKicker(input, deps)).rejects.toMatchObject({ status: 409 });
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("beginLiveMatch with the pre-match dice", () => {
  it("opens with the rolled weather and gives turn 1 to the receiving side", async () => {
    const create = vi.fn().mockResolvedValue({});
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = { liveMatch: { updateMany }, liveEvent: { create } };
    const preMatch = {
      weatherDice: { home: 5, away: 6 },
      kickDice: { home: 6, away: 2 },
      kicking: "home",
    };
    const prisma = {
      liveMatch: { findFirst: vi.fn().mockResolvedValue(row(preMatch)) },
      $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const deps = { prisma, hub: { publish: vi.fn() } } as unknown as StoreDeps;

    const result = await beginLiveMatch({ liveMatchId: "lm-1", fixtureId: "f-1", now: 1000 }, deps);

    expect(result.view.activeSide).toBe("away");
    const written = JSON.stringify(create.mock.calls);
    expect(written).toContain('"kind":"weather"');
    expect(written).toContain('"value":"rain","roll":11');
  });
});
