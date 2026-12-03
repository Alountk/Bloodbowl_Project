import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { drawMvp, submitResult, type MatchDetail, type MatchPlayer, type MvpDraws } from "./api";
import { ActaClosingSection } from "./actaClosure";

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

const SIX = ["h1", "h2", "h3", "h4", "h5", "h6"];

function detailWith(mvpDraws: MvpDraws, extra: Partial<MatchDetail> = {}): MatchDetail {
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
    live: {
      status: "finished",
      events: [],
      homeScore: 0,
      awayScore: 0,
      mvpDraws,
      mvpNominations: { home: mvpDraws.home ? SIX : null, away: null },
    },
    liveWinnings: null,
    ...extra,
  } as unknown as MatchDetail;
}

function renderSection({
  viewerId = "u1",
  ownerId = "owner",
  draws = NO_DRAWS,
  extra = {},
}: {
  viewerId?: string;
  ownerId?: string;
  draws?: MvpDraws;
  extra?: Partial<MatchDetail>;
} = {}) {
  const onRefresh = vi.fn(() => Promise.resolve());
  const onSigned = vi.fn();
  render(
    <ActaClosingSection
      detail={detailWith(draws, extra)}
      league={{ name: "L", ownerId, status: "started" }}
      viewer={{ id: viewerId, role: "user" }}
      onRefresh={onRefresh}
      onSigned={onSigned}
    />,
  );
  return { onRefresh, onSigned };
}

const section = () => screen.getByRole("region", { name: "Después del partido" });
const button = (name: string) => within(section()).queryByRole("button", { name });
const open = (name = "Completar cierre") => fireEvent.click(button(name)!);
const dialog = () => screen.getByRole("dialog", { name: "Cierre del partido" });
const panel = (side: "home" | "away") => within(dialog()).getByTestId(`closing-mvp-${side}`);
const pick = (name: string) =>
  fireEvent.click(within(dialog()).getByRole("checkbox", { name: new RegExp(name) }));
const drawButton = () => within(dialog()).getByRole("button", { name: "Sortear MVP" });
const BOTH: MvpDraws = {
  home: { playerId: "journeyman-t1-1", roll: 6 },
  away: { playerId: "a2", roll: 2 },
};

describe("Closing phase · in the match, like the pre-match", () => {
  it("starts closed and lists both MVPs as pending", () => {
    renderSection();

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(section().textContent).toContain("Reavers: MVP pendiente");
    expect(section().textContent).toContain("Dwarves: MVP pendiente");
  });

  it("opens a coach's own part only: available players and journeymen", () => {
    renderSection();
    open();

    expect(within(panel("home")).getAllByRole("checkbox")).toHaveLength(8);
    expect(within(dialog()).queryByRole("checkbox", { name: /Home Dead/ })).toBeNull();
    expect(within(dialog()).queryByRole("checkbox", { name: /Home Suspended/ })).toBeNull();
    expect(within(dialog()).queryByTestId("closing-mvp-away")).toBeNull();
  });

  it("shows each player's position while choosing and after the draw", () => {
    renderSection();
    open();

    const row = within(dialog()).getByRole("checkbox", { name: /Home 1/ }).closest("label")!;
    expect(row.textContent).toContain("Human Lineman");
    const journeyman = within(dialog())
      .getByRole("checkbox", { name: /Novato Uno/ })
      .closest("label")!;
    expect(journeyman.textContent).toContain("Sustituto");
  });

  it("keeps the picks when the coach leaves and comes back", () => {
    renderSection();
    open();
    pick("Home 3");
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    open();

    expect(within(dialog()).getByRole("checkbox", { name: "1 · Home 3" })).toBeTruthy();
  });

  it("numbers the picks in order, stops at six and draws with six", async () => {
    const { onRefresh } = renderSection();
    open();
    for (const n of [3, 1, 2, 4, 5]) pick(`Home ${n}`);
    expect(drawButton().hasAttribute("disabled")).toBe(true);
    pick("Novato Uno");
    expect(
      within(dialog()).getByRole("checkbox", { name: /Home 6/ }).hasAttribute("disabled"),
    ).toBe(true);

    fireEvent.click(drawButton());

    await waitFor(() => expect(onRefresh).toHaveBeenCalled());
    expect(drawMvp).toHaveBeenCalledWith("l1", "f1", "home", [
      "h3", "h1", "h2", "h4", "h5", "journeyman-t1-1",
    ]);
    // The own MVP reaches the match timeline as soon as it is drawn.
    expect(section().textContent).toContain("Reavers: MVP Home 2");
  });

  it("lets a coach who already drew go back in without changing anything", () => {
    renderSection({ draws: { home: { playerId: "h4", roll: 4 }, away: null } });

    expect(section().textContent).toContain("Reavers: MVP Home 4 · 1D6: 4");
    expect(button("Completar cierre")).toBeNull();
    open("Ver mi cierre");

    expect(within(dialog()).queryAllByRole("checkbox")).toHaveLength(0);
    expect(within(dialog()).queryByRole("button", { name: "Sortear MVP" })).toBeNull();
    const nominees = within(panel("home")).getAllByRole("listitem");
    expect(nominees.map((item) => item.textContent)).toEqual(
      [1, 2, 3, 4, 5, 6].map(
        (n) => `${n} · Home ${n}${n === 4 ? " — MVP" : ""}Human Lineman`,
      ),
    );
  });

  it("reports a failed draw inside the dialog", async () => {
    vi.mocked(drawMvp).mockRejectedValueOnce(Object.assign(new Error("x"), { status: 409 }));
    renderSection();
    open();
    for (const n of [1, 2, 3, 4, 5, 6]) pick(`Home ${n}`);

    fireEvent.click(drawButton());

    expect((await within(dialog()).findByRole("alert")).textContent).toContain(
      "No se pudo sortear",
    );
  });
});

describe("Closing phase · only league admins adjust", () => {
  it("gives a coach who also owns the league just their own side", () => {
    renderSection({ viewerId: "u1", ownerId: "u1" });
    open();

    expect(within(dialog()).queryByTestId("closing-mvp-away")).toBeNull();
    expect(screen.queryByRole("button", { name: /entrenador ausente/ })).toBeNull();
  });

  it("lets a league admin who does not coach here adjust both sides", () => {
    renderSection({ viewerId: "owner" });
    open("Ajustar cierre (administrador)");

    for (const side of ["home", "away"] as const) {
      expect(within(panel(side)).getAllByRole("checkbox").length).toBeGreaterThan(0);
    }
  });

  it("gives anyone else the timeline without a way in", () => {
    renderSection({ viewerId: "stranger" });

    expect(within(section()).queryAllByRole("button")).toHaveLength(0);
  });
});

describe("Closing phase · signing", () => {
  it("does not sign with only one draw", async () => {
    renderSection({ draws: { home: BOTH.home, away: null } });

    await act(async () => {});

    expect(submitResult).not.toHaveBeenCalled();
  });

  it("signs once without any dialog when both teams have drawn", async () => {
    const { onSigned } = renderSection({ draws: BOTH });

    await waitFor(() => expect(onSigned).toHaveBeenCalled());

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(submitResult).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(submitResult).mock.calls[0][2];
    expect(payload.home.mvp.grantee).toBe("journeyman-t1-1");
    expect(payload.away.mvp.grantee).toBe("a2");
  });

  it("offers a retry when signing fails, and refreshes", async () => {
    vi.mocked(submitResult).mockRejectedValueOnce(Object.assign(new Error("x"), { status: 500 }));
    const { onRefresh, onSigned } = renderSection({ draws: BOTH });

    const retry = await within(section()).findByRole("button", { name: "Reintentar firma" });
    expect(onRefresh).toHaveBeenCalled();
    fireEvent.click(retry);

    await waitFor(() => expect(onSigned).toHaveBeenCalled());
  });

  it("shows the automatic end-of-match rolls once signed, with no way back in", () => {
    const side = (winnings: number, fanRoll: number, fansBefore: number, postFf: number) => ({
      score: postFf > fansBefore ? 1 : 0,
      winnings, fanRoll, fansBefore, postFf, casualties: [] as unknown[],
    });
    renderSection({
      draws: BOTH,
      extra: {
        result: {
          scores: {
            home: {
              ...side(65000, 4, 4, 5),
              casualties: [{ team: "home", rosterPlayerId: "h2", outcome: { kind: "grave" } }],
            },
            away: side(40000, 2, 3, 2),
          },
        },
      } as unknown as Partial<MatchDetail>,
    });

    const text = section().textContent ?? "";
    expect(text).toContain("Acta firmada");
    expect(text).toContain("Reavers: MVP Novato Uno");
    expect(text).toContain("Ganancias 65.000 M.O.");
    expect(text).toContain("Factor fan: sube (4 → 5) · 1D6: 4");
    expect(text).toContain("Factor fan: baja (3 → 2) · 1D6: 2");
    expect(text).toContain("Home 2: Herida grave");
    expect(within(section()).queryAllByRole("button")).toHaveLength(0);
    expect(submitResult).not.toHaveBeenCalled();
  });

  it("shows no fan die on a draw: a tied team does not roll", () => {
    const side = { score: 1, fanRoll: 5, fansBefore: 4, postFf: 4, casualties: [] };
    renderSection({
      extra: { result: { scores: { home: side, away: side } } } as unknown as Partial<MatchDetail>,
    });

    expect(section().textContent).toContain("Factor fan: se mantiene (4)");
    expect(section().textContent).not.toContain("1D6: 5");
  });

  it("says when the fan factor stays, and shows only the value on older reports", () => {
    const result = {
      scores: {
        home: { score: 1, fanRoll: 3, fansBefore: 4, postFf: 4, casualties: [] },
        away: { score: 0, fanRoll: 2, postFf: 3, casualties: [] },
      },
    };
    renderSection({ extra: { result } as unknown as Partial<MatchDetail> });

    expect(section().textContent).toContain("Factor fan: se mantiene (4) · 1D6: 3");
    expect(section().textContent).toContain("Factor fan: 3 · 1D6: 2");
  });

  it("explains why it cannot sign when the touchdowns do not match the score", async () => {
    const base = detailWith(BOTH);
    renderSection({
      draws: BOTH,
      extra: { live: { ...base.live!, homeScore: 2 } },
    });

    await act(async () => {});

    expect(within(section()).getByRole("alert").textContent).toContain("Reavers");
    expect(submitResult).not.toHaveBeenCalled();
  });

  it("refreshes periodically until the report is signed", async () => {
    vi.useFakeTimers();
    const { onRefresh } = renderSection();

    await act(() => vi.advanceTimersByTimeAsync(5000));

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
