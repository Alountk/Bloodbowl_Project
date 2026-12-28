import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getRaceById } from "@/features/teams/data/races";
import { I18nProvider } from "@/lib/i18n";
import { linemanPositionalOf } from "@/lib/journeymen";
import type { PreMatchState } from "@/lib/preMatchState";
import { rollD3, rollD6 } from "@/lib/random";

import type { LiveMatchView, MatchDetail } from "../api";
import { MatchViewV2 } from "../MatchViewV2";

/** The guided pre-match of a version 2 match (match-flow-v2, S4), through the
 * screen and the live route. */

const session = vi.hoisted(() => ({ userId: "u1" }));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { id: session.userId } } }),
}));
vi.mock("@/lib/random", async (original) => ({
  ...(await original<typeof import("@/lib/random")>()),
  rollD3: vi.fn(() => 2),
  rollD6: vi.fn(() => 5),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(rollD3).mockClear();
  vi.mocked(rollD6).mockClear();
  session.userId = "u1";
});

const lineman = linemanPositionalOf(getRaceById("human"))!.key;

function team(id: string, userId: string, name: string) {
  const roster = Array.from({ length: 11 }, (_, n) => ({
    id: `${id}-${n}`,
    name: `P${n}`,
    positionalKey: lineman,
  }));
  return {
    id,
    name,
    raceId: "human",
    user: { id: userId, name, avatar: null },
    roster,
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

const preMatch = (over: Partial<PreMatchState> = {}): PreMatchState => ({
  playersChecked: { home: true, away: true },
  fanDice: { home: 2, away: 1 },
  weatherDice: { home: 3, away: 4 },
  kickDice: { home: null, away: null },
  kicking: null,
  ...over,
});

const done = { home: [], away: [], done: { home: true, away: true } };

type Command = Record<string, unknown> & { type: string };

/** A stateful stand-in for the fixture GET and the live route. */
function server({
  live = {},
  flowVersion = 2 as 1 | 2,
  apply = () => ({}),
  conflicts = 0,
  onConflict,
}: {
  live?: Partial<LiveMatchView>;
  flowVersion?: 1 | 2;
  apply?: (command: Command, state: LiveMatchView) => Partial<LiveMatchView>;
  conflicts?: number;
  /** What another tab had already stored when a command conflicted. */
  onConflict?: () => Partial<LiveMatchView>;
}) {
  let state = {
    seq: 1,
    status: "ready",
    half: 1,
    turnNumber: 1,
    activeSide: "home",
    homeConsented: true,
    awayConsented: true,
    viewerSide: session.userId === "u1" ? "home" : session.userId === "u2" ? "away" : null,
    startedAt: null,
    elapsed: 0,
    homeScore: 0,
    awayScore: 0,
    events: [],
    inducements: null,
    prayerRolls: null,
    preMatch: preMatch(),
    ...live,
  } as unknown as LiveMatchView;
  const log: string[] = [];
  const commands: Command[] = [];
  let failures = conflicts;
  let failingReads = 0;
  // Same object until the state changes: the bare `t` of the tests re-runs the
  // load effect on every render, which would loop on a fresh body.
  const bodies = new WeakMap<LiveMatchView, MatchDetail>();
  const body = () => {
    const cached = bodies.get(state);
    if (cached) return cached;
    const next = {
      flowVersion,
      fixture: { id: "f1", round: 1, status: "scheduled", scheduledAt: "2026-03-01T20:00:00" },
      result: null,
      homeTeam: team("t1", "u1", "Reavers"),
      awayTeam: team("t2", "u2", "Dwarves"),
      live: state,
    } as unknown as MatchDetail;
    bodies.set(state, next);
    return next;
  };
  const respond = (status: number, body: unknown) =>
    Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        const command = JSON.parse(String(init.body)) as Command;
        commands.push(command);
        log.push(command.type);
        if (failures > 0) {
          failures -= 1;
          if (onConflict) state = { ...state, seq: state.seq + 1, ...onConflict() };
          return respond(409, { error: "seq conflict" });
        }
        state = { ...state, ...apply(command, state), seq: state.seq + 1 };
        return respond(200, { view: state });
      }
      if (url === "/api/leagues/l1/fixtures/f1") {
        log.push("GET");
        if (failingReads > 0) {
          failingReads -= 1;
          return respond(500, { error: "boom" });
        }
        return respond(200, body());
      }
      if (url === "/api/leagues/l1") {
        return respond(200, { id: "l1", name: "League", ownerId: "u9", status: "open" });
      }
      return respond(404, { error: "Not found" });
    }),
  );
  /** The rival acted: the live channel announces it, and the next fixture
   * reads fail `reads` times before serving the new state. */
  const rivalActs = (over: Partial<LiveMatchView>, reads = 0) => {
    state = { ...state, ...over, seq: state.seq + 1 };
    failingReads = reads;
    return state;
  };
  return { log, commands, rivalActs };
}

/** Captures the SSE subscription so a test can push frames. */
function liveChannel() {
  const listeners: Record<string, (event: { data: string }) => void> = {};
  vi.stubGlobal(
    "EventSource",
    class {
      addEventListener(type: string, listener: (event: { data: string }) => void) {
        listeners[type] = listener;
      }
      close() {}
    },
  );
  return (view: unknown) => listeners.snapshot({ data: JSON.stringify(view) });
}

/** `stableT` mounts the real provider: without it every render gets a new `t`,
 * which re-runs effects and hides a missing retry. */
async function mount({ stableT = false } = {}) {
  const view = <MatchViewV2 leagueId="l1" fixtureId="f1" />;
  render(stableT ? <I18nProvider initialLocale="es">{view}</I18nProvider> : view);
  await screen.findByTestId("ui-v2-match-consent");
}

const button = (name: string | RegExp) => screen.queryByRole("button", { name });
const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};
const OPEN = /secuencia pre-partido/;
const noFan = { preMatch: preMatch({ fanDice: { home: null, away: 1 } }) };
const recordFan = (command: Command) =>
  command.type === "preMatchDie" ? { preMatch: preMatch({ fanDice: { home: 2, away: 1 } }) } : {};

describe("guided pre-match (version 2)", () => {
  it("opens the wizard on the pending step and sends its die, then refetches", async () => {
    const { log, commands } = server({ live: noFan, apply: recordFan });
    await mount();
    await click(OPEN);
    await click("Tirar 1D3");
    await waitFor(() => expect(log.slice(log.indexOf("preMatchDie") + 1)).toContain("GET"));
    expect(commands).toEqual([{ type: "preMatchDie", side: "home", kind: "fan", die: 2 }]);
  });

  it("retries once after a seq conflict", async () => {
    const { commands } = server({ live: noFan, apply: recordFan, conflicts: 1 });
    await mount();
    await click(OPEN);
    await click("Tirar 1D3");
    await waitFor(() => expect(commands).toHaveLength(2));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the error and closes the wizard when the retry fails too", async () => {
    const { commands } = server({ live: noFan, conflicts: 2 });
    await mount();
    await click(OPEN);
    await click("Tirar 1D3");
    expect((await screen.findByRole("alert")).textContent).toContain("seq conflict");
    expect(commands).toHaveLength(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("buys and confirms one command at a time, refreshing between them", async () => {
    const funds = { kind: "mayor" as const, potencial: 0, spent: 0, restante: 0 };
    const { log, commands } = server({
      live: {
        inducementPlan: { higher: "home", lowerMustWait: false, funds },
        preMatch: preMatch({ weatherDice: { home: 3, away: null } }),
      },
    });
    await mount();
    await click(OPEN);
    // The wizard opens on the weather step: my die is in, the rival's is not.
    await click("Avanzar a Incentivos");
    await click("Avanzar al Equipo pateador");
    await waitFor(() => expect(commands).toHaveLength(2));
    const sent = log.slice(log.indexOf("purchaseInducements"));
    expect(sent.slice(0, 3)).toEqual(["purchaseInducements", "GET", "confirmInducements"]);
  });

  it("keeps refetching after a rival's action until the read succeeds", async () => {
    const push = liveChannel();
    const myKick = preMatch({ kickDice: { home: 5, away: null } });
    const { rivalActs } = server({ live: { inducements: done, preMatch: myKick } });
    await mount({ stableT: true });
    expect(await screen.findByText(/Esperando a Dwarves/)).toBeTruthy();
    const next = rivalActs({ preMatch: preMatch({ kickDice: { home: 5, away: 2 } }) }, 1);
    await act(async () => push(next));
    await waitFor(() => expect(screen.queryByText(/Esperando a Dwarves/)).toBeNull(), {
      timeout: 3000,
    });
  });

  it("does not resend a die that another tab already recorded", async () => {
    const { commands } = server({
      live: noFan,
      conflicts: 1,
      onConflict: () => ({ preMatch: preMatch() }),
    });
    await mount();
    await click(OPEN);
    await click("Tirar 1D3");
    await waitFor(() => expect(commands).toHaveLength(1));
    await act(async () => {});
    expect(commands).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ignores a read older than what it already has", async () => {
    const { commands } = server({
      live: noFan,
      apply: recordFan,
      conflicts: 1,
      // The retry reads a stale answer that claims the die is already stored.
      onConflict: () => ({ preMatch: preMatch(), seq: 0 }),
    });
    await mount();
    await click(OPEN);
    await click("Tirar 1D3");
    await waitFor(() => expect(commands).toHaveLength(2));
  });

  it("remounts on a kick tie so the coach can roll again", async () => {
    let ties = 0;
    const { commands } = server({
      live: { inducements: done },
      apply: () => ({ preMatch: preMatch({ kickTies: ++ties }) }),
    });
    await mount();
    await click(OPEN);
    await click("Tirar 1D6");
    await waitFor(() => expect(button("Tirar 1D6")).not.toBeNull());
    await click("Tirar 1D6");
    await waitFor(() => expect(commands).toHaveLength(2));
  });

  it("lets the toss winner choose who receives", async () => {
    const { commands } = server({
      live: { inducements: done, preMatch: preMatch({ kickDice: { home: 6, away: 2 } }) },
    });
    await mount();
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "Recibe Reavers" }));
    });
    await click("Aceptar");
    expect(commands).toEqual([{ type: "chooseKicker", side: "home", kicking: "away" }]);
  });

  it("keeps the start control once every step is done", async () => {
    server({
      live: {
        inducements: done,
        preMatch: preMatch({ kickDice: { home: 6, away: 2 }, kicking: "away" }),
      },
    });
    await mount();
    expect(button(OPEN)).toBeNull();
    expect((screen.getByRole("button", { name: "Empezar partido" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("asks a coach who must wait to wait for the rival", async () => {
    server({ live: { inducements: done, preMatch: preMatch({ kickDice: { home: 5, away: null } }) } });
    await mount();
    expect(button(OPEN)).toBeNull();
    expect(screen.getByText("Esperando a Dwarves.")).toBeTruthy();
  });

  it("offers a spectator no wizard", async () => {
    session.userId = "u9";
    server({ live: noFan });
    await mount();
    expect(button(OPEN)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("leaves a version 1 match as it was", async () => {
    server({ live: noFan, flowVersion: 1 });
    await mount();
    expect(button(OPEN)).toBeNull();
  });
});

describe("taking the turn (version 2)", () => {
  const live = { status: "live" as const, startedAt: 1000, activeSide: "home" as const };

  async function mountLive() {
    render(<MatchViewV2 leagueId="l1" fixtureId="f1" />);
    await screen.findByTestId("ui-v2-match-dock");
  }

  it("lets the waiting coach take it with one tap", async () => {
    session.userId = "u2";
    const { commands } = server({ live });
    await mountLive();
    await click("Coger el turno");
    await waitFor(() => expect(commands).toEqual([{ type: "takeTurn" }]));
    expect(button("Pedir turno")).toBeNull();
  });

  it("explains in the coach's language that there is no turn to take", async () => {
    session.userId = "u2";
    server({ live, conflicts: 1 });
    await mountLive();
    await click("Coger el turno");
    expect((await screen.findByRole("alert")).textContent).toContain("No hay turno que coger");
  });

  it("offers it only to the waiting coach", async () => {
    server({ live });
    await mountLive();
    expect(button("Coger el turno")).toBeNull();
  });

  it("keeps the turn request on version 1", async () => {
    session.userId = "u2";
    server({ live, flowVersion: 1 });
    await mountLive();
    expect(button("Pedir turno")).not.toBeNull();
    expect(button("Coger el turno")).toBeNull();
  });
});
