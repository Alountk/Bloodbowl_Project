import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { drawMvp, submitResult, type MatchDetail, type MatchPlayer, type MvpDraws } from "./api";
import { ActaClosure } from "./actaClosure";

/**
 * Per-coach closing phase: each coach nominates six players of their own team,
 * the server draws one of them, and the report waits for both draws.
 */
vi.mock("./api", async (importOriginal) => {
  const original = await importOriginal<typeof import("./api")>();
  return {
    ...original,
    submitResult: vi.fn(() => Promise.resolve({})),
    drawMvp: vi.fn(() => Promise.resolve({ draw: { playerId: "h2", roll: 2 }, mvp: null })),
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

function player(rosterPlayerId: string, name: string, extra: Partial<MatchPlayer> = {}): MatchPlayer {
  return {
    rosterPlayerId,
    name,
    positionalKey: "lineman",
    pe: 0,
    skills: [],
    injuries: [],
    alive: true,
    missNextMatch: false,
    valueBonus: 0,
    ...extra,
  };
}

const HOME = [
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => player(`h${n}`, `Home ${n}`)),
  player("journeyman-t1-1", "Novato Uno", { journeyman: true }),
  player("h-dead", "Home Dead", { alive: false }),
  player("h-out", "Home Suspended", { missNextMatch: true }),
];
const AWAY = [1, 2, 3, 4, 5, 6, 7].map((n) => player(`a${n}`, `Away ${n}`));

const NO_DRAWS: MvpDraws = { home: null, away: null };

function detailWith(mvpDraws: MvpDraws): MatchDetail {
  return {
    fixture: {
      id: "f1",
      leagueId: "l1",
      round: 1,
      homeTeamId: "t1",
      awayTeamId: "t2",
      createdAt: "2026-02-01",
      scheduledAt: null,
      winnerId: null,
      status: "scheduled",
      homeOwner: { id: "u1", name: "Coach A" },
      awayOwner: { id: "u2", name: "Coach B" },
      proposals: [],
    },
    result: null,
    homeTeam: { id: "t1", name: "Reavers", raceId: "human", user: null, players: HOME },
    awayTeam: { id: "t2", name: "Dwarves", raceId: "dwarf", user: null, players: AWAY },
    live: { status: "finished", events: [], homeScore: 0, awayScore: 0, mvpDraws },
    liveWinnings: null,
  } as unknown as MatchDetail;
}

function renderPhase({
  viewerId = "u1",
  ownerId = "owner",
  draws = NO_DRAWS,
}: { viewerId?: string; ownerId?: string; draws?: MvpDraws } = {}) {
  const onClose = vi.fn();
  const onRefresh = vi.fn(() => Promise.resolve());
  const onSubmitted = vi.fn();
  render(
    <ActaClosure
      detail={detailWith(draws)}
      league={{ name: "L", ownerId, status: "started" }}
      viewer={{ id: viewerId, role: "user" }}
      onClose={onClose}
      onSubmitted={onSubmitted}
      onRefresh={onRefresh}
    />,
  );
  return { onClose, onRefresh, onSubmitted };
}

const panel = (side: "home" | "away") => screen.getByTestId(`closing-mvp-${side}`);
const pick = (side: "home" | "away", name: string) =>
  fireEvent.click(within(panel(side)).getByRole("checkbox", { name: new RegExp(name) }));
const drawButton = (side: "home" | "away") =>
  within(panel(side)).getByRole("button", { name: "Sortear MVP" });

describe("Closing phase · each coach nominates six", () => {
  it("offers a coach only their own team: available players and journeymen", () => {
    renderPhase();

    const names = within(panel("home")).getAllByRole("checkbox");
    expect(names).toHaveLength(8);
    expect(within(panel("home")).getByRole("checkbox", { name: /Novato Uno/ })).toBeTruthy();
    expect(within(panel("home")).queryByRole("checkbox", { name: /Home Dead/ })).toBeNull();
    expect(within(panel("home")).queryByRole("checkbox", { name: /Home Suspended/ })).toBeNull();
    expect(within(panel("away")).queryAllByRole("checkbox")).toHaveLength(0);
    expect(panel("away").textContent).toContain("Pendiente");
  });

  it("numbers the picks in order, stops at six and draws only with six", async () => {
    const { onRefresh } = renderPhase();

    for (const n of [3, 1, 2, 4, 5]) pick("home", `Home ${n}`);
    expect(drawButton("home").hasAttribute("disabled")).toBe(true);
    pick("home", "Novato Uno");
    expect(drawButton("home").hasAttribute("disabled")).toBe(false);
    expect(panel("home").textContent).toContain("6/6");
    expect(
      within(panel("home")).getByRole("checkbox", { name: /Home 6/ }).hasAttribute("disabled"),
    ).toBe(true);
    expect(within(panel("home")).getByRole("checkbox", { name: "1 · Home 3" })).toBeTruthy();

    fireEvent.click(drawButton("home"));

    await waitFor(() => expect(onRefresh).toHaveBeenCalled());
    expect(drawMvp).toHaveBeenCalledWith("l1", "f1", "home", [
      "h3", "h1", "h2", "h4", "h5", "journeyman-t1-1",
    ]);
    // The server result shows at once and cannot be drawn again.
    expect(panel("home").textContent).toContain("Home 2");
    expect(within(panel("home")).queryByRole("button", { name: "Sortear MVP" })).toBeNull();
  });

  it("shows a stored draw as final, with its die roll", () => {
    renderPhase({ draws: { home: { playerId: "h4", roll: 5 }, away: null } });

    expect(panel("home").textContent).toContain("Home 4");
    expect(panel("home").textContent).toContain("1D6: 5");
    expect(within(panel("home")).queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("reports a failed draw and refreshes", async () => {
    vi.mocked(drawMvp).mockRejectedValueOnce(Object.assign(new Error("x"), { status: 409 }));
    const { onRefresh } = renderPhase();
    for (const n of [1, 2, 3, 4, 5, 6]) pick("home", `Home ${n}`);

    fireEvent.click(drawButton("home"));

    expect((await within(panel("home")).findByRole("alert")).textContent).toContain(
      "No se pudo sortear",
    );
    expect(onRefresh).toHaveBeenCalled();
  });
});

describe("Closing phase · absent coach", () => {
  const OVERRIDE = "Elegir por el entrenador ausente";

  it("lets the league owner who also coaches pick for the rival on demand", () => {
    renderPhase({ viewerId: "u1", ownerId: "u1" });

    fireEvent.click(within(panel("away")).getByRole("button", { name: OVERRIDE }));

    expect(within(panel("away")).getAllByRole("checkbox")).toHaveLength(7);
  });

  it("lets a league owner who does not coach pick for either team", () => {
    renderPhase({ viewerId: "owner" });

    for (const side of ["home", "away"] as const) {
      fireEvent.click(within(panel(side)).getByRole("button", { name: OVERRIDE }));
      expect(within(panel(side)).getAllByRole("checkbox").length).toBeGreaterThan(0);
    }
  });

  it("never offers the rival's picker to a plain coach", () => {
    renderPhase();

    expect(screen.queryByRole("button", { name: OVERRIDE })).toBeNull();
  });
});

describe("Closing phase · the report saves itself", () => {
  const BOTH: MvpDraws = {
    home: { playerId: "journeyman-t1-1", roll: 6 },
    away: { playerId: "a2", roll: 2 },
  };

  it("does not save with only one draw", async () => {
    renderPhase({ draws: { home: BOTH.home, away: null } });

    await act(async () => {});

    expect(submitResult).not.toHaveBeenCalled();
  });

  it("saves once, with the drawn players as MVPs, when both exist", async () => {
    const { onSubmitted } = renderPhase({ draws: BOTH });

    await waitFor(() => expect(onSubmitted).toHaveBeenCalled());

    expect(submitResult).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(submitResult).mock.calls[0][2];
    expect(payload.home.mvp.grantee).toBe("journeyman-t1-1");
    expect(payload.away.mvp.grantee).toBe("a2");
  });

  it("asks for no dice or fan factor", () => {
    renderPhase();

    expect(screen.queryAllByRole("spinbutton")).toHaveLength(0);
    expect(screen.queryByTestId("roll-stepper-16")).toBeNull();
  });

  it("offers a retry when saving fails, and refreshes", async () => {
    vi.mocked(submitResult).mockRejectedValueOnce(Object.assign(new Error("x"), { status: 500 }));
    const { onRefresh, onSubmitted } = renderPhase({ draws: BOTH });

    const retry = await screen.findByRole("button", { name: "Reintentar" });
    expect(onRefresh).toHaveBeenCalled();
    fireEvent.click(retry);

    await waitFor(() => expect(onSubmitted).toHaveBeenCalled());
    expect(submitResult).toHaveBeenCalledTimes(2);
  });

  it("refreshes periodically while a draw is missing", async () => {
    vi.useFakeTimers();
    const { onRefresh } = renderPhase();

    await act(() => vi.advanceTimersByTimeAsync(5000));

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

describe("Closing phase · container", () => {
  it("opens as a dialog that Escape closes", () => {
    const { onClose } = renderPhase();

    const dialog = screen.getByRole("dialog", { name: "Cierre del partido" });
    fireEvent.keyDown(dialog, { key: "Escape" });

    expect(onClose).toHaveBeenCalled();
  });
});
