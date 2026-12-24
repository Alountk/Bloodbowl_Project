import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AppProvider } from "@/app/providers/AppProvider";
import { InMemoryTeamStore } from "@/features/teams/store/InMemoryTeamStore";
import { LeagueDetail } from "./LeagueDetail";

// The create-team-on-join modal hosts CreateTeamForm, which uses the router.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
}));

/**
 * The detail is role- and status-aware:
 * - OWNER of an open league → member list + expel + "Iniciar liga" (start modal).
 * - Non-owner MEMBER of an open league → "Desapuntarse" (self-leave).
 * - Non-owner non-member of an open league → "Unirse" (select own team + Apuntarse).
 * - STARTED league (owner or member) → jornadas (home vs away) + "Iniciada" badge, no controls.
 * - Foreign non-member of a STARTED league → 404 not-found (the API returns 404).
 *
 * useSession supplies the current user id (owner vs member vs foreign).
 */

const me = "u1";

/** Session mock shape: `role` is optional so tests can simulate a developer. */
interface SessionShape {
  data: { user: { id: string; role?: string } };
  status: string;
}

const sessionMock = vi.hoisted(() =>
  vi.fn(
    (): SessionShape => ({ data: { user: { id: me } }, status: "authenticated" }),
  ),
);
vi.mock("next-auth/react", () => ({
  useSession: () => sessionMock(),
}));

/** LAC-5: overrides the session with an optional JWT role snapshot. */
function setSession(role?: string) {
  sessionMock.mockReturnValue({
    data: { user: role ? { id: me, role } : { id: me } },
    status: "authenticated",
  });
}

const ownOpenLeague = {
  id: "l1",
  name: "My Public League",
  description: "Mi liga",
  ownerId: me,
  createdAt: "2026-01-01",
  status: "open",
  seasonLength: null,
  startedAt: null,
  ownerName: "Coach A",
  memberCount: 3,
  teams: [
    { id: "t1", name: "Reavers", raceId: "human", leagueId: "l1", userId: "u9", roster: [{}, {}] },
    { id: "t2", name: "Orcs", raceId: "orc", leagueId: "l1", userId: "u8", roster: [{}, {}] },
    { id: "t3", name: "Elves", raceId: "elf", leagueId: "l1", userId: "u7", roster: [{}, {}] },
  ],
  fixtures: [],
};

const foreignOpenLeague = {
  id: "l2",
  name: "Open Public Cup",
  description: "Para todos",
  ownerId: "u2",
  createdAt: "2026-01-01",
  status: "open",
  seasonLength: null,
  startedAt: null,
  ownerName: "Coach B",
  memberCount: 2,
  teams: [
    { id: "tA", name: "Goblins", raceId: "goblin", leagueId: "l2", userId: "u5", roster: [{}, {}] },
  ],
  fixtures: [],
};

const foreignOpenAsMember = {
  ...foreignOpenLeague,
  teams: [
    { id: "tA", name: "Goblins", raceId: "goblin", leagueId: "l2", userId: "u5", roster: [{}, {}] },
    { id: "tM", name: "My Troop", raceId: "human", leagueId: "l2", userId: me, roster: [{}, {}] },
  ],
};

const startedLeague = {
  id: "l3",
  name: "Started Cup",
  description: null,
  ownerId: "u2",
  createdAt: "2026-01-01",
  status: "started",
  seasonLength: 2,
  startedAt: "2026-02-01",
  ownerName: "Coach B",
  memberCount: 4,
  teams: [
    { id: "t1", name: "Reavers", raceId: "human", leagueId: "l3", userId: me, roster: [{}, {}] },
    { id: "t2", name: "Orcs", raceId: "orc", leagueId: "l3", userId: "u8", roster: [{}, {}] },
  ],
  rounds: [
    {
      round: 1,
      fixtures: ["f1"],
      complete: false,
    },
    {
      round: 2,
      fixtures: ["f2"],
      complete: true,
    },
  ],
  fixtures: [
    {
      id: "f1",
      leagueId: "l3",
      round: 1,
      homeTeamId: "t1",
      awayTeamId: "t2",
      createdAt: "2026-02-01",
      scheduledAt: null,
      winnerId: null,
      status: "pending",
      homeOwner: { id: me, name: "Coach Me" },
      awayOwner: { id: "u8", name: "Coach B" },
      proposals: [],
    },
    {
      id: "f2",
      leagueId: "l3",
      round: 2,
      homeTeamId: "t2",
      awayTeamId: "t1",
      createdAt: "2026-02-01",
      scheduledAt: "2026-03-01",
      winnerId: "t1",
      status: "played",
      homeOwner: { id: "u8", name: "Coach B" },
      awayOwner: { id: me, name: "Coach Me" },
      proposals: [],
    },
  ],
};

function makeFetch(detail: unknown, ownTeams: unknown[] = []) {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/teams") {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(ownTeams) });
    }
    if (url === `/api/leagues/${(detail as { id: string }).id}`) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(detail) });
    }
    // Fixture mutation routes (propose/accept/forfeit) succeed so the refresh
    // chain that follows the action resolves cleanly.
    if (/\/api\/leagues\/.+\/fixtures\/.+\/(propose|accept|forfeit)$/.test(url)) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(detail) });
    }
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setSession();
});

describe("LeagueDetail — owner of an open league (admin)", () => {
  it("shows the member list with an Expulsar action and an enabled Iniciar liga button", async () => {
    makeFetch(ownOpenLeague);
    render(<LeagueDetail leagueId="l1" />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "My Public League" })).toBeTruthy());

    // Member rows with expel.
    expect(screen.getByText("Reavers")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Expulsar" })).toHaveLength(3);
    // Open + ≥2 members → start is enabled.
    const start = screen.getByRole("button", { name: "Iniciar liga" }) as HTMLButtonElement;
    expect(start.disabled).toBe(false);
  });

  it("disables Iniciar liga when the open league has fewer than 2 members", async () => {
    makeFetch({ ...ownOpenLeague, teams: [ownOpenLeague.teams[0]], memberCount: 1 });
    render(<LeagueDetail leagueId="l1" />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Iniciar liga" })).toBeTruthy());
    const start = screen.getByRole("button", { name: "Iniciar liga" }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
  });

  it("RAU-14: shows each member team's total SPP chip from the served roster PE", async () => {
    makeFetch({
      ...ownOpenLeague,
      teams: [
        {
          ...ownOpenLeague.teams[0],
          roster: [
            { id: "p1", name: "A", positionalKey: "lineman", pe: 6 },
            { id: "p2", name: "B", positionalKey: "lineman", pe: 3 },
          ],
        },
        ownOpenLeague.teams[1],
      ],
    });
    render(<LeagueDetail leagueId="l1" />);

    await waitFor(() => expect(screen.getByText("Reavers")).toBeTruthy());
    // 6 + 3 → the "SPP 9" chip; the zero-PE team shows none.
    expect(screen.getByText("SPP 9")).toBeTruthy();
    expect(screen.getAllByText(/SPP/)).toHaveLength(1);
  });

  it("opens the start modal and refreshes into jornadas after a successful start", async () => {
    const fetchMock = makeFetch(ownOpenLeague);
    render(<LeagueDetail leagueId="l1" />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Iniciar liga" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Iniciar liga" }));

    // The rulebook start dialog opens with the jornadas input.
    await waitFor(() => expect(screen.getByLabelText(/jornadas/i)).toBeTruthy());
    const dialog = screen.getByRole("dialog", { name: "Iniciar liga" });
    fireEvent.change(within(dialog).getByLabelText(/jornadas/i), { target: { value: "2" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Iniciar liga" }));

    // POST to the start route with the chosen season length.
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/leagues/l1/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ seasonLength: 2 }),
      }),
    );
  });
});

describe("LeagueDetail — non-owner member of an open league", () => {
  it("shows Desapuntarse (self-leave) against the user's own member team", async () => {
    const fetchMock = makeFetch(foreignOpenAsMember);
    render(<LeagueDetail leagueId="l2" />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "Open Public Cup" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Desapuntarse" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/leagues/l2/members/tM", {
        method: "DELETE",
      }),
    );
  });
});

describe("LeagueDetail — foreign non-member of an open league (public join)", () => {
  it("shows Unirse with the user's own eligible teams and an Apuntarse button", async () => {
    const fetchMock = makeFetch(foreignOpenLeague, [
      { id: "tFree", name: "Free Reavers", raceId: "human", leagueId: null },
    ]);
    render(<LeagueDetail leagueId="l2" />);

    await waitFor(() => expect(screen.getByText("Unirse")).toBeTruthy());

    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect(within(select).getByRole("option", { name: "Free Reavers" })).toBeTruthy();

    fireEvent.change(select, { target: { value: "tFree" } });
    fireEvent.click(screen.getByRole("button", { name: "Apuntarse" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/leagues/l2/teams", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ teamId: "tFree" }),
      }),
    );
  });

  it("shows a hint when the user has no eligible team to join with", async () => {
    makeFetch(foreignOpenLeague, []);
    render(<LeagueDetail leagueId="l2" />);

    await waitFor(() => expect(screen.getByText(/Crea un equipo para unirte/)).toBeTruthy());
  });

  it("opens the create-team-on-join modal with the league ruleset (RAU-56)", async () => {
    makeFetch({
      ...foreignOpenLeague,
      ruleset: {
        id: "r1",
        name: "Estándar BB2025",
        description: null,
        races: ["orc", "skaven"],
        startingTreasury: 1_200_000,
        tvCap: null,
        minPlayers: 11,
        maxPlayers: 16,
        hireFire: "between-jornadas",
        seasonReform: true,
        mercenaries: false,
        active: true,
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
      },
    });
    // The modal hosts CreateTeamForm, which requires the app store provider.
    render(
      <AppProvider store={new InMemoryTeamStore()}>
        <LeagueDetail leagueId="l2" />
      </AppProvider>,
    );

    await waitFor(() => expect(screen.getByText("Unirse")).toBeTruthy());

    // The create button is the RAU-56 path; clicking opens the modal with the
    // ruleset hint and the wizard filtered to the ruleset's races.
    fireEvent.click(screen.getByRole("button", { name: "Crear equipo para esta liga" }));
    const dialog = screen.getByRole("dialog", { name: "Nuevo equipo de liga" });
    expect(within(dialog).getByText(/El equipo se crea con las reglas de la liga/)).toBeTruthy();

    const select = within(dialog).getByRole("combobox") as HTMLSelectElement;
    const options = Array.from(select.options).map((option) => option.value);
    expect(options).toContain("orc");
    expect(options).toContain("skaven");
    expect(options).not.toContain("human");
  });
});

describe("LeagueDetail — STARTED league", () => {
  it("renders round tabs with the first round selected and its match card", async () => {
    makeFetch(startedLeague);
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "Started Cup" })).toBeTruthy());

    expect(screen.getByText("Iniciada")).toBeTruthy();
    // Round tabs for every jornada; the first (round 1) is selected by default.
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(screen.getByRole("tab", { name: "Jornada 1" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Jornada 2" }).getAttribute("aria-selected")).toBe("false");

    // The active round renders as a region labelled "Jornada 1".
    const round1 = screen.getByRole("region", { name: "Jornada 1" });
    // Its single match card centers the score between the two teams.
    expect(within(round1).getByTestId("match-card-score")).toBeTruthy();
    expect(within(round1).getByText("Reavers")).toBeTruthy();
    expect(within(round1).getByText("Orcs")).toBeTruthy();

    // No join/leave/expel controls on a started league.
    expect(screen.queryByRole("button", { name: "Expulsar" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Desapuntarse" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Unirse" })).toBeNull();

    // RAU-40 standings render above the jornadas (empty state: no scores yet).
    expect(screen.getByRole("heading", { name: "Clasificación" })).toBeTruthy();
    expect(screen.getByText("Aún no hay resultados.")).toBeTruthy();
  });

  it("switches rounds via the tabs and shows the completion badge on a complete round", async () => {
    makeFetch(startedLeague);
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() => expect(screen.getByRole("tab", { name: "Jornada 2" })).toBeTruthy());

    // Round 1 has a pending fixture → no completion badge.
    expect(screen.queryByText("Jornada completa")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Jornada 2" }));
    expect(screen.getByRole("tab", { name: "Jornada 2" }).getAttribute("aria-selected")).toBe("true");
    // Round 2 is complete (its only fixture is played) → badge shows.
    expect(screen.getByText("Jornada completa")).toBeTruthy();
    // The played fixture shows a Jugado header (and footer).
    const jugado = within(screen.getByRole("region", { name: "Jornada 2" })).getAllByText(/Jugado/);
    expect(jugado.length).toBeGreaterThanOrEqual(1);
  });

  it("defaults to the first INCOMPLETE round when round 1 is complete (current jornada)", async () => {
    // Bug fix: Jornadas always opened on round 1 even when it was already complete.
    makeFetch({
      ...startedLeague,
      rounds: [
        { round: 1, fixtures: ["f1"], complete: true },
        { round: 2, fixtures: ["f2"], complete: false },
      ],
      fixtures: [
        { ...startedLeague.fixtures[0], status: "played", winnerId: "t1", scheduledAt: "2026-02-05" },
        { ...startedLeague.fixtures[1], status: "pending", winnerId: null, scheduledAt: null },
      ],
    });
    render(<LeagueDetail leagueId="l3" />);

    // The initial tab is the first round still in play (round 2), not round 1.
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Jornada 2" }).getAttribute("aria-selected")).toBe("true"),
    );
    expect(screen.getByRole("tab", { name: "Jornada 1" }).getAttribute("aria-selected")).toBe("false");
    expect(screen.getByRole("region", { name: "Jornada 2" })).toBeTruthy();
  });

  it("falls back to the first round when every round is complete", async () => {
    makeFetch({
      ...startedLeague,
      rounds: [
        { round: 1, fixtures: ["f1"], complete: true },
        { round: 2, fixtures: ["f2"], complete: true },
      ],
    });
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Jornada 1" }).getAttribute("aria-selected")).toBe("true"),
    );
    expect(screen.getByRole("tab", { name: "Jornada 2" }).getAttribute("aria-selected")).toBe("false");
  });

  it("keeps the viewed round when a refresh completes it (one-shot initializer)", async () => {    // Mount defaults to round 2 (the first incomplete round); a refresh that also
    // completes round 2 must NOT auto-advance the selection back to round 1.
    let round2Complete = false;
    let proposed = false;
    const detail = () => ({
      ...startedLeague,
      rounds: [
        { round: 1, fixtures: ["f1"], complete: true },
        { round: 2, fixtures: ["f2"], complete: round2Complete },
      ],
      fixtures: [
        { ...startedLeague.fixtures[0], status: "played", winnerId: "t2", scheduledAt: "2026-02-05" },
        {
          ...startedLeague.fixtures[1],
          status: "pending",
          winnerId: null,
          scheduledAt: null,
          proposals: proposed
            ? [
                {
                  id: "p-new",
                  fixtureId: "f2",
                  userId: me,
                  date: "2026-03-05T19:00:00.000Z",
                  createdAt: "2026-02-10",
                  acceptedAt: null,
                  closedAt: null,
                },
              ]
            : [],
        },
      ],
    });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
      }
      if (url === "/api/leagues/l3") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(detail()) });
      }
      if (/\/api\/leagues\/l3\/fixtures\/f2\/propose$/.test(url)) {
        round2Complete = true;
        proposed = true;
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(detail()) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Jornada 2" }).getAttribute("aria-selected")).toBe("true"),
    );

    // me owns the away team of f2 (round 2) → propose a date; the panel STAYS
    // open and the pending proposal appears with the waiting-for-rival state
    // (edge-case fix: the proposer must see their own pending card).
    fireEvent.click(
      within(screen.getByRole("region", { name: "Jornada 2" })).getByRole("button", {
        name: /Acordar fecha|Re-programar/,
      }),
    );
    fireEvent.change(screen.getByLabelText(/Fecha propuesta/), { target: { value: "2026-03-05" } });
    fireEvent.change(screen.getByLabelText(/Hora propuesta/), { target: { value: "19:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Proponer" }));

    await waitFor(() => expect(screen.getByText(/Esperando confirmación del rival/)).toBeTruthy());
    expect(screen.getByRole("dialog", { name: /Acordar fecha/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Jornada 2" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Jornada 1" }).getAttribute("aria-selected")).toBe("false");
  });

  it("keeps the negotiation panel open and surfaces the error when proposing fails", async () => {
    // Bug fix: propose failures were swallowed (void) and the panel closed silently.
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
      }
      if (url === "/api/leagues/l3") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(startedLeague) });
      }
      if (/\/api\/leagues\/l3\/fixtures\/f1\/propose$/.test(url)) {
        return Promise.resolve({
          ok: false,
          status: 409,
          json: () => Promise.resolve({ error: "La jornada ya está cerrada." }),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() => expect(screen.getByRole("region", { name: "Jornada 1" })).toBeTruthy());
    fireEvent.click(
      within(screen.getByRole("region", { name: "Jornada 1" })).getByRole("button", {
        name: /Acordar fecha|Re-programar/,
      }),
    );
    fireEvent.change(screen.getByLabelText(/Fecha propuesta/), { target: { value: "2026-03-05" } });
    fireEvent.change(screen.getByLabelText(/Hora propuesta/), { target: { value: "19:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Proponer" }));

    // The panel stays open and the failure surfaces as an alert near the history.
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByRole("dialog", { name: /Acordar fecha/ })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("No se pudo proponer la fecha.");
    expect(screen.getByRole("alert").textContent).toContain("La jornada ya está cerrada.");
  });

  it("links a match card team to its scouting page /teams/[id]", async () => {
    makeFetch(startedLeague);
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() => expect(screen.getByRole("region", { name: "Jornada 1" })).toBeTruthy());
    const round1 = screen.getByRole("region", { name: "Jornada 1" });
    expect(within(round1).getByRole("link", { name: /Reavers/ }).getAttribute("href")).toBe("/teams/t1");
    expect(within(round1).getByRole("link", { name: /Orcs/ }).getAttribute("href")).toBe("/teams/t2");
  });

  it("renders member-team shields on the match cards of a started league (RAU-78)", async () => {
    makeFetch({
      ...startedLeague,
      teams: [
        { ...startedLeague.teams[0], emblem: "/uploads/shields/t1.webp" },
        startedLeague.teams[1],
      ],
    });
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() => expect(screen.getByRole("region", { name: "Jornada 1" })).toBeTruthy());
    const round1 = screen.getByRole("region", { name: "Jornada 1" });
    const shield = within(round1).getByRole("img", {
      name: "Emblema de Reavers",
    }) as HTMLImageElement;
    expect(shield.getAttribute("src")).toBe("/uploads/shields/t1.webp");
    // The shield-less team keeps its deterministic placeholder on the card.
    expect(within(round1).getByTestId("emblem-t2").textContent).toBe("O");
  });

  it("opens the participant negotiation panel when a participant clicks a card", async () => {
    makeFetch(startedLeague);
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() => expect(screen.getByRole("region", { name: "Jornada 1" })).toBeTruthy());
    fireEvent.click(
      within(screen.getByRole("region", { name: "Jornada 1" })).getByRole("button", {
        name: /Acordar fecha|Re-programar/,
      }),
    );

    // The participant (me owns t1, home of f1) gets propose controls.
    expect(screen.getByRole("dialog", { name: /Acordar fecha/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Proponer" })).toBeTruthy();
    expect(screen.getByLabelText(/Fecha propuesta/)).toBeTruthy();
  });

  it("lets the admin open the forfeit modal and award a winner", async () => {
    const adminStarted = {
      ...startedLeague,
      ownerId: me,
      ownerName: "Coach Me",
      teams: [
        { id: "t1", name: "Reavers", raceId: "human", leagueId: "l3", userId: "u8", roster: [{}, {}] },
        { id: "t2", name: "Orcs", raceId: "orc", leagueId: "l3", userId: "u9", roster: [{}, {}] },
      ],
      rounds: [{ round: 1, fixtures: ["f1"], complete: false }],
      fixtures: [
        {
          ...startedLeague.fixtures[0],
          homeOwner: { id: "u8", name: "Coach B" },
          awayOwner: { id: "u9", name: "Coach C" },
        },
      ],
    };
    const fetchMock = makeFetch(adminStarted);
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Más acciones" })).toBeTruthy(),
    );
    // MAW-1: the forfeit entry point now lives in the `···` overflow.
    fireEvent.click(screen.getByRole("button", { name: "Más acciones" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Otorgar victoria" }));

    expect(screen.getByRole("dialog", { name: /Otorgar victoria/ })).toBeTruthy();
    // Admin picks the home team and confirms → the forfeit POST fires.
    fireEvent.click(screen.getByRole("button", { name: /^Reavers$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Otorgar victoria a Reavers" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/leagues/l3/fixtures/f1/forfeit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ winnerTeamId: "t1" }),
      });
    });
  });

  it("lets a participant open the acta wizard on a scheduled fixture and submit the result (s4c)", async () => {
    // me owns t1 (home) of a scheduled fixture → the "Acta del partido" affordance.
    const scheduledStarted = {
      ...startedLeague,
      ownerId: "u2",
      ownerName: "Coach B",
      teams: [
        { id: "t1", name: "Reavers", raceId: "human", leagueId: "l3", userId: me, roster: Array.from({ length: 6 }, (_, i) => ({ id: `h${i + 1}`, name: `H${i + 1}` })) },
        { id: "t2", name: "Orcs", raceId: "orc", leagueId: "l3", userId: "u8", roster: Array.from({ length: 6 }, (_, i) => ({ id: `a${i + 1}`, name: `A${i + 1}` })) },
      ],
      rounds: [{ round: 1, fixtures: ["fs"], complete: false }],
      fixtures: [
        {
          id: "fs",
          leagueId: "l3",
          round: 1,
          homeTeamId: "t1",
          awayTeamId: "t2",
          createdAt: "2026-02-01",
          scheduledAt: "2026-03-01T10:00:00.000Z",
          winnerId: null,
          status: "scheduled",
          homeOwner: { id: me, name: "Coach Me" },
          awayOwner: { id: "u8", name: "Coach B" },
          proposals: [],
        },
      ],
    };
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
      }
      if (url === "/api/leagues/l3") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(scheduledStarted) });
      }
      if (/\/api\/leagues\/l3\/fixtures\/fs\/result$/.test(url)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ fixtureId: "fs", status: "played", homeScore: 0, awayScore: 0, winnerId: null }),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Acta del partido" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Acta del partido" }));

    // s4c: the LOAD path opens the MatchActaWizard; the legacy ResultModal is
    // kept for corrections only.
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Acta del partido" })).toBeTruthy());
    const dialog = screen.getByRole("dialog", { name: "Acta del partido" });

    // Contexto: record each side's inducement spend (budget-only snapshot).
    fireEvent.change(within(dialog).getByLabelText("Incentivos · Reavers"), { target: { value: "50000" } });
    fireEvent.change(within(dialog).getByLabelText("Incentivos · Orcs"), { target: { value: "25000" } });

    // Marcador → Acciones → MVP: pick exactly one MVP per team (score stays 0:0).
    for (let i = 0; i < 3; i += 1) {
      fireEvent.click(within(dialog).getByRole("button", { name: "Siguiente" }));
    }
    fireEvent.click(within(dialog).getByRole("radio", { name: "MVP · Reavers · H1" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: "MVP · Orcs · A1" }));

    // Bajas → Final → Revisar → save.
    for (let i = 0; i < 3; i += 1) {
      fireEvent.click(within(dialog).getByRole("button", { name: "Siguiente" }));
    }
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar acta" }));

    // POSTs the assembled payload to the result route (then refreshes).
    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => String(c[0]).includes("/fixtures/fs/result"));
      expect(call).toBeTruthy();
      expect((call as unknown[])[1]).toMatchObject({
        method: "POST",
        headers: { "content-type": "application/json" },
      });
      const body = JSON.parse(
        ((call as unknown as { 1: { body: string } })[1] as { body: string }).body,
      ) as ResultPayloadTestShape;
      expect(body.home.mvp.grantee).toBe("h1");
      expect(body.away.mvp.grantee).toBe("a1");
      // The non-live acta sends the budget-only snapshot (empty cards).
      expect(body.inducements).toEqual({
        home: { budget: 50_000, cards: [] },
        away: { budget: 25_000, cards: [] },
      });
    });
  });

  it("opens the acta wizard PREFILLED for a scheduled fixture whose live match finished (s4c corrective)", async () => {
    // Regression guard: the load path MUST prefill a scheduled fixture whose
    // live match already finished (scores + per-scorer TDs), never open empty.
    const scheduledLiveFinished = {
      ...startedLeague,
      ownerId: "u2",
      ownerName: "Coach B",
      teams: [
        { id: "t1", name: "Reavers", raceId: "human", leagueId: "l3", userId: me, roster: Array.from({ length: 6 }, (_, i) => ({ id: `h${i + 1}`, name: `H${i + 1}` })) },
        { id: "t2", name: "Orcs", raceId: "orc", leagueId: "l3", userId: "u8", roster: Array.from({ length: 6 }, (_, i) => ({ id: `a${i + 1}`, name: `A${i + 1}` })) },
      ],
      rounds: [{ round: 1, fixtures: ["fs"], complete: false }],
      fixtures: [
        {
          id: "fs",
          leagueId: "l3",
          round: 1,
          homeTeamId: "t1",
          awayTeamId: "t2",
          createdAt: "2026-02-01",
          scheduledAt: "2026-03-01T10:00:00.000Z",
          winnerId: null,
          status: "scheduled",
          homeOwner: { id: me, name: "Coach Me" },
          awayOwner: { id: "u8", name: "Coach B" },
          proposals: [],
        },
      ],
    };
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams") return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
      if (url === "/api/leagues/l3") return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(scheduledLiveFinished) });
      if (url === "/api/leagues/l3/fixtures/fs") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              fixture: scheduledLiveFinished.fixtures[0],
              result: null,
              homeTeam: { id: "t1", roster: [] },
              awayTeam: { id: "t2", roster: [] },
              live: {
                seq: 12,
                status: "finished",
                half: 2,
                turnNumber: 8,
                activeSide: "away",
                turnClockEnabled: true,
                homeClock: 0,
                awayClock: 0,
                homeScore: 2,
                awayScore: 1,
                paused: false,
                finishedAt: 5000,
                events: [
                  { seq: 2, kind: "td", side: "home", playerRosterId: "h1", half: 1, turnNumber: 2, payload: {}, at: 2000 },
                  { seq: 3, kind: "td", side: "home", playerRosterId: "h1", half: 2, turnNumber: 1, payload: {}, at: 3000 },
                  { seq: 4, kind: "td", side: "away", playerRosterId: "a2", half: 2, turnNumber: 6, payload: {}, at: 4000 },
                ],
              },
            }),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Acta del partido" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Acta del partido" }));

    await waitFor(() => expect(screen.getByRole("dialog", { name: "Acta del partido" })).toBeTruthy());
    const dialog = screen.getByRole("dialog", { name: "Acta del partido" });

    // Marcador opens with the finished live score (not the empty 0:0 default).
    fireEvent.click(within(dialog).getByRole("button", { name: "Siguiente" }));
    expect((within(dialog).getByLabelText("Reavers") as HTMLInputElement).value).toBe("2");
    expect((within(dialog).getByLabelText("Orcs") as HTMLInputElement).value).toBe("1");

    // Acciones carries the per-scorer TD lines derived from the live feed.
    fireEvent.click(within(dialog).getByRole("button", { name: "Siguiente" }));
    const homeActions = within(dialog).getByRole("region", { name: "Reavers" });
    expect((within(homeActions).getByLabelText("Jugador 1 · Reavers") as HTMLSelectElement).value).toBe("h1");
    expect((within(homeActions).getByLabelText("Cantidad 1 · Reavers") as HTMLInputElement).value).toBe("2");
  });

  it("opens the acta wizard PREFILLED from the persisted snapshot on correct (s6a)", async () => {
    // s6a: the CORRECT path now opens the MatchActaWizard, prefilled from the
    // persisted `MatchResult.scores` snapshot (MAW-9). A played fixture exposes
    // "Corregir resultado" in the ··· overflow.
    const playedStarted = {
      ...startedLeague,
      ownerId: "u2",
      ownerName: "Coach B",
      teams: [
        { id: "t1", name: "Reavers", raceId: "human", leagueId: "l3", userId: me, roster: Array.from({ length: 6 }, (_, i) => ({ id: `h${i + 1}`, name: `H${i + 1}` })) },
        { id: "t2", name: "Orcs", raceId: "orc", leagueId: "l3", userId: "u8", roster: Array.from({ length: 6 }, (_, i) => ({ id: `a${i + 1}`, name: `A${i + 1}` })) },
      ],
      rounds: [{ round: 1, fixtures: ["fs"], complete: true }],
      fixtures: [
        {
          id: "fs",
          leagueId: "l3",
          round: 1,
          homeTeamId: "t1",
          awayTeamId: "t2",
          createdAt: "2026-02-01",
          scheduledAt: "2026-03-01",
          winnerId: "t1",
          homeScore: 2,
          awayScore: 1,
          status: "played",
          homeOwner: { id: me, name: "Coach Me" },
          awayOwner: { id: "u8", name: "Coach B" },
          proposals: [],
        },
      ],
    };
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams") return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
      if (url === `/api/leagues/l3`) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(playedStarted) });
      if (url === "/api/leagues/l3/fixtures/fs") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              fixture: playedStarted.fixtures[0],
              result: {
                id: "r1",
                fixtureId: "fs",
                weather: "Lluvioso",
                pettyCash: 0,
                loadedBy: "u8",
                createdAt: "2026-03-01T00:00:00.000Z",
                scores: {
                  home: { score: 2, casualties: [], pe: [], ff: 5, neverHeld: false, fanRoll: 4, inducements: { budget: 0, cards: [] } },
                  away: { score: 1, casualties: [], pe: [], ff: 3, neverHeld: false, fanRoll: 2, inducements: { budget: 0, cards: [] } },
                  winnerId: "t1",
                  mvp: { home: "h1", away: "a2" },
                  duration: 130,
                },
              },
              homeTeam: { id: "t1", roster: [] },
              awayTeam: { id: "t2", roster: [] },
              live: null,
            }),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Más acciones" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Más acciones" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Corregir resultado" }));

    // The wizard opens in correct mode (NOT the legacy ResultModal).
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Corregir acta del partido" })).toBeTruthy());
    const dialog = screen.getByRole("dialog", { name: "Corregir acta del partido" });

    // Step 0 Contexto: FF prefilled from the snapshot.
    expect((within(dialog).getByLabelText("Factor fan · Reavers") as HTMLInputElement).value).toBe("5");
    expect((within(dialog).getByLabelText("Factor fan · Orcs") as HTMLInputElement).value).toBe("3");

    // FIX-A (s6a corrective): the persisted MatchResult weather rides into the
    // wizard, so a correction without touching Clima keeps "Lluvioso".
    expect((within(dialog).getByLabelText("Clima") as HTMLSelectElement).value).toBe("Lluvioso");

    // Step 1 Marcador: scores prefilled from the snapshot.
    fireEvent.click(within(dialog).getByRole("button", { name: "Siguiente" }));
    expect((within(dialog).getByLabelText("Reavers") as HTMLInputElement).value).toBe("2");
    expect((within(dialog).getByLabelText("Orcs") as HTMLInputElement).value).toBe("1");
  });

  it("renders the not-found page for a foreign non-member started league (404)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) })),
    );
    render(<LeagueDetail leagueId="foreign" />);

    await waitFor(() =>
      expect(screen.getByText("Liga no encontrada o sin acceso.")).toBeTruthy(),
    );
  });
});

describe("LeagueDetail — FINISHED league (RAU-40)", () => {
  const finishedLeague = {
    ...startedLeague,
    id: "l4",
    name: "Finished Cup",
    status: "finished",
    championTeamId: "t1",
    rounds: [{ round: 1, fixtures: ["f1"], complete: true }],
    fixtures: [
      {
        ...startedLeague.fixtures[0],
        status: "played",
        homeScore: 2,
        awayScore: 1,
        winnerId: "t1",
      },
    ],
  };

  it("renders the champion panel with the champion team name and the finished badge", async () => {
    makeFetch(finishedLeague);
    render(<LeagueDetail leagueId="l4" />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "Finished Cup" })).toBeTruthy());
    expect(screen.getByText("Finalizada")).toBeTruthy();

    const panel = screen.getByTestId("champion-panel");
    expect(within(panel).getByText("Campeón")).toBeTruthy();
    expect(within(panel).getByText("Reavers")).toBeTruthy();
    expect(within(panel).getByText("Temporada finalizada")).toBeTruthy();
  });

  it("keeps the jornadas visible but hides every result/forfeit/negotiation affordance", async () => {
    makeFetch(finishedLeague);
    render(<LeagueDetail leagueId="l4" />);

    await waitFor(() => expect(screen.getByRole("region", { name: "Jornada 1" })).toBeTruthy());
    // No result-load primary / overflow trigger / gated overflow items.
    expect(screen.queryByRole("button", { name: "Acta del partido" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Más acciones" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Otorgar victoria" })).toBeNull();
    // Clicking a card does NOT open the negotiation panel (no affordance).
    fireEvent.click(within(screen.getByRole("region", { name: "Jornada 1" })).getByTestId("match-card-score"));
    expect(screen.queryByRole("dialog", { name: /Acordar fecha/ })).toBeNull();
  });
});

describe("LeagueDetail — ruleset badge (RAU-52)", () => {
  it("shows the ruleset name badge in the hero when the league has one", async () => {
    makeFetch({ ...ownOpenLeague, rulesetId: "tier1", rulesetName: "Liga Tier 1" });
    render(<LeagueDetail leagueId="l1" />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "My Public League" })).toBeTruthy());
    expect(screen.getByText("Liga Tier 1")).toBeTruthy();
  });

  it("renders no ruleset badge for a legacy league", async () => {
    makeFetch(ownOpenLeague);
    render(<LeagueDetail leagueId="l1" />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "My Public League" })).toBeTruthy());
    expect(screen.queryByText("Estándar BB2025")).toBeNull();
  });
});

describe("LeagueDetail — LAC-5 owner-equivalent controls", () => {
  it("shows the owner-only forfeit control to a developer on a foreign STARTED league", async () => {
    setSession("developer");
    makeFetch(startedLeague);
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() => expect(screen.getByRole("region", { name: "Jornada 1" })).toBeTruthy());
    // MAW-1: the forfeit entry point lives in the `···` overflow of the jornada card.
    fireEvent.click(
      within(screen.getByRole("region", { name: "Jornada 1" })).getByRole("button", {
        name: "Más acciones",
      }),
    );
    expect(screen.getByRole("menuitem", { name: "Otorgar victoria" })).toBeTruthy();
  });

  it("renders owner controls from the server canManage flag (plain session)", async () => {
    makeFetch({ ...startedLeague, canManage: true });
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() => expect(screen.getByRole("region", { name: "Jornada 1" })).toBeTruthy());
    // MAW-1: the forfeit entry point lives in the `···` overflow of the jornada card.
    fireEvent.click(
      within(screen.getByRole("region", { name: "Jornada 1" })).getByRole("button", {
        name: "Más acciones",
      }),
    );
    expect(screen.getByRole("menuitem", { name: "Otorgar victoria" })).toBeTruthy();
  });

  it("keeps owner controls hidden from a plain user on a foreign STARTED league", async () => {
    setSession("user");
    makeFetch(startedLeague);
    render(<LeagueDetail leagueId="l3" />);

    await waitFor(() => expect(screen.getByRole("region", { name: "Jornada 1" })).toBeTruthy());
    // No admin → no overflow trigger on the pending fixture, and no forfeit item.
    expect(
      within(screen.getByRole("region", { name: "Jornada 1" })).queryByRole("button", {
        name: "Más acciones",
      }),
    ).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Otorgar victoria" })).toBeNull();
  });

  it("shows expel + start controls to a developer on a foreign OPEN league", async () => {
    setSession("developer");
    makeFetch(foreignOpenLeague);
    render(<LeagueDetail leagueId="l2" />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "Open Public Cup" })).toBeTruthy());
    expect(screen.getAllByRole("button", { name: "Expulsar" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Iniciar liga" })).toBeTruthy();
  });

  it("keeps expel/start hidden from a plain user on a foreign OPEN league", async () => {
    setSession("user");
    makeFetch(foreignOpenLeague);
    render(<LeagueDetail leagueId="l2" />);

    await waitFor(() => expect(screen.getByText("Unirse")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Expulsar" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Iniciar liga" })).toBeNull();
  });
});

interface ResultPayloadTestShape {
  home: { score: number; players: { tds: number }[]; mvp: { grantee: string | null } };
  away: { mvp: { grantee: string | null } };
  inducements: {
    home: { budget: number; cards: unknown[] };
    away: { budget: number; cards: unknown[] };
  };
}

describe("LeagueDetail — owner without a display name", () => {
  it("labels the owner as a coach", async () => {
    makeFetch({ ...ownOpenLeague, ownerName: null });
    render(<LeagueDetail leagueId="l1" />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "My Public League" })).toBeTruthy());
    expect(screen.getByText(/^Entrenador ·/)).toBeTruthy();
  });
});
