import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, fireEvent } from "@testing-library/react";
import { AppProvider, useApp } from "@/app/providers/AppProvider";

// `use(params)` in TeamDetailPage suspends until the params promise resolves.
// Next.js wraps every page in a Suspense boundary; in tests we replicate it so the
// HydrationProbe (sibling, non-suspending) can still render and report hydration.
function renderWithSuspense(ui: React.ReactElement) {
  return <Suspense fallback={null}>{ui}</Suspense>;
}
import { InMemoryTeamStore } from "@/features/teams/store/InMemoryTeamStore";
import { ApiTeamStore } from "@/features/teams/store/ApiTeamStore";
import type { TeamStore } from "@/features/teams/store/TeamStore";
import type { Team } from "@/features/teams/types";
import { DEFAULT_COACHING } from "@/features/teams/types";
import TeamDetailPage from "./page";

vi.mock("next/navigation", () => ({
  notFound: vi.fn(),
}));

import { notFound } from "next/navigation";

const fixtureTeam: Team = {
  id: "team-abc",
  name: "Test Team",
  raceId: "human",
  leagueId: null,
  coaching: { ...DEFAULT_COACHING },
  roster: [],
  treasury: 0,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

class ControlledStore implements TeamStore {
  readonly listCall = deferred<Team[]>();

  list(): Promise<Team[]> {
    return this.listCall.promise;
  }

  save(_team: Team): Promise<Team> {
    void _team;
    throw new Error("not needed");
  }

  remove(_id: string): Promise<void> {
    void _id;
    throw new Error("not needed");
  }
}

function HydrationProbe() {
  const { isHydrated } = useApp();
  return <span data-testid="hydration-status">{isHydrated ? "hydrated" : "loading"}</span>;
}

async function waitForHydration() {
  await waitFor(() => {
    expect(screen.getByTestId("hydration-status").textContent).toBe("hydrated");
  });
}

const assignedTeam: Team = { ...fixtureTeam, id: "team-league", leagueId: "league-1" };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Team detail page", () => {
  it("passes the resolved league name to TeamDetailView when the team has a league", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({ id: "league-1", name: "North Reikland League", description: null }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const store = new InMemoryTeamStore([assignedTeam]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "team-league" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();
    await waitFor(() => {
      // The league badge resolves from /api/leagues/league-1 and is shown in the hero.
      expect(screen.getByText(/North Reikland League/)).toBeTruthy();
      expect(screen.queryByText(/Sin liga/)).toBeNull();
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/leagues/league-1");
  });

  it("renders skeleton while store is hydrating", async () => {
    const store = new ControlledStore();
    await act(async () => {
      render(
        <AppProvider store={store}>
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "team-abc" })} />,
          )}
        </AppProvider>,
      );
    });

    expect(screen.getByTestId("team-detail-skeleton")).toBeTruthy();
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("does not call notFound while store is hydrating", async () => {
    const store = new ControlledStore();
    await act(async () => {
      render(
        <AppProvider store={store}>
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "unknown-team" })} />,
          )}
        </AppProvider>,
      );
    });

    expect(notFound).not.toHaveBeenCalled();
    expect(screen.getByTestId("team-detail-skeleton")).toBeTruthy();
  });

  it("renders TeamDetailView after hydration for a known team", async () => {
    const store = new InMemoryTeamStore([fixtureTeam]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "team-abc" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();

    await waitFor(() => {
      expect(screen.getByText("Test Team")).toBeTruthy();
    });
  });

  it("calls notFound after hydration for an unknown teamId", async () => {
    const store = new InMemoryTeamStore([fixtureTeam]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "does-not-exist" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();

    await waitFor(() => {
      expect(notFound).toHaveBeenCalled();
    });
  });
});

describe("Team detail page — owner progression wiring", () => {
  const ownedTeam: Team = { ...fixtureTeam, id: "team-prog", roster: [{ id: "pl1", name: "Marty", positionalKey: "blitzer" }] };

  it("fetches the owner team's progression rows and renders the roster with progression in the table", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams/team-prog/progression") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              { rosterPlayerId: "pl1", pe: 6, skills: ["block"], injuries: [], valueBonus: 10000, alive: true, improvements: 1 },
            ]),
        });
      }
      if (url.startsWith("/api/leagues/")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "L" }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    const store = new InMemoryTeamStore([ownedTeam]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "team-prog" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();
    await waitFor(() => expect(screen.getByText("Test Team")).toBeTruthy());
    // The owner's Player rows come back → the roster table renders the PE balance
    // (SPP cell) — the separate Progresión section is gone (RAU-46).
    await waitFor(() => expect(screen.getByTestId("spp-pe-pl1").textContent).toContain("★6"));
    expect(screen.queryByRole("heading", { name: "Progresión" })).toBeNull();
    expect(screen.getByText("Marty")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/teams/team-prog/progression");
  });

  it("opens the improve modal on a row click and persists a rename through the PATCH route", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams/team-prog/progression") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              { rosterPlayerId: "pl1", pe: 6, skills: [], injuries: [], valueBonus: 10000, alive: true, improvements: 1 },
            ]),
        });
      }
      if (url === "/api/teams/team-prog/players/pl1") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "Aldric" }) });
      }
      if (url.startsWith("/api/leagues/")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "L" }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    const store = new InMemoryTeamStore([ownedTeam]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "team-prog" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();
    await waitFor(() => expect(screen.getByTestId("spp-pe-pl1")).toBeTruthy());

    // Row click → modal; rename → ACEPTAR → PATCH route → roster shows the new name.
    fireEvent.click(screen.getByTestId("roster-row-pl1"));
    const nameInput = screen.getByRole("textbox", { name: "Nombre" });
    fireEvent.change(nameInput, { target: { value: "Aldric" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("modal-accept"));
    });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/teams/team-prog/players/pl1",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ name: "Aldric" }),
        }),
      );
      expect(screen.getByText("Aldric")).toBeTruthy();
    });
  });

  it("renders the roster read-only (no Progresión section) when the progression fetch fails", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams/team-prog/progression") {
        return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
      }
      if (url.startsWith("/api/leagues/")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "L" }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    const store = new InMemoryTeamStore([ownedTeam]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "team-prog" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();
    await waitFor(() => expect(screen.getByText("Test Team")).toBeTruthy());
    // A failed progression fetch must not crash the page nor render the controls.
    await waitFor(() => expect(screen.getByTestId("team-roster-table")).toBeTruthy());
    expect(screen.queryByRole("heading", { name: "Progresión" })).toBeNull();
    expect(screen.queryByTestId("spp-pe-pl1")).toBeNull();
  });

  it("RAU-9: the reorder arrows fire the reorder route and apply the new order optimistically", async () => {
    const owned2: Team = {
      ...fixtureTeam,
      id: "team-2p",
      roster: [
        { id: "pa", name: "Alpha", positionalKey: "blitzer" },
        { id: "pb", name: "Beta", positionalKey: "lineman" },
      ],
    };
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams/team-2p/progression") {
        // No Player rows yet → the owner view is still interactive (arrows).
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
      }
      if (url === "/api/teams/team-2p/roster-order") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              roster: [
                { id: "pb", name: "Beta", positionalKey: "lineman" },
                { id: "pa", name: "Alpha", positionalKey: "blitzer" },
              ],
            }),
        });
      }
      if (url.startsWith("/api/leagues/")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "L" }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    const store = new InMemoryTeamStore([owned2]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "team-2p" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();
    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());
    expect(screen.getByTestId("roster-number-pa").textContent).toBe("1");

    fireEvent.click(screen.getByTestId("reorder-down-pa"));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/teams/team-2p/roster-order",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ order: ["pb", "pa"] }),
        }),
      );
      // The dorsal flips as the page applies the optimistic order.
      expect(screen.getByTestId("roster-number-pb").textContent).toBe("1");
      expect(screen.getByTestId("roster-number-pa").textContent).toBe("2");
    });
  });
});

describe("Team detail page — rival scouting fallback", () => {

  const rivalTeam = {
    id: "rival-1",
    name: "Rival Orcboyz",
    raceId: "orc",
    leagueId: "foreign-league",
    coaching: { ...DEFAULT_COACHING },
    roster: [],
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches a rival team from the API when missing from the store and renders it read-only", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams/rival-1") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(rivalTeam) });
      }
      if (url.startsWith("/api/leagues/")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "Foreign League" }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    // Empty store → the team is not local, so the page must scouting-fetch it.
    const store = new InMemoryTeamStore([]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "rival-1" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();
    await waitFor(() => {
      expect(screen.getByText("Rival Orcboyz")).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/teams/rival-1");
    // The foreign team renders via the read-only TeamDetailView (Plantilla section).
    expect(screen.getByText("Plantilla")).toBeTruthy();
  });

  it("calls notFound when scouting a missing/foreign team returns 404", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/teams/secret-team") {
          return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
        }
        if (url.startsWith("/api/leagues/")) {
          return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "L" }) });
        }
        return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
      }),
    );

    const store = new InMemoryTeamStore([fixtureTeam]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "secret-team" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();
    await waitFor(() => {
      expect(notFound).toHaveBeenCalled();
    });
  });

  it("keeps rendering from the local store for an owned team (no scouting fetch)", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/leagues/")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "L" }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    const store = new InMemoryTeamStore([fixtureTeam]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "team-abc" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();
    await waitFor(() => {
      expect(screen.getByText("Test Team")).toBeTruthy();
    });
    // No scouting fetch for an owned team present in the store.
    expect(fetchMock).not.toHaveBeenCalledWith("/api/teams/team-abc");
  });
});

describe("Team detail page — owner shield control (RAU-78)", () => {
  it("shows the Subir escudo control for the owner (no Quitar escudo without an emblem)", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams/team-abc/progression") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
      }
      if (url.startsWith("/api/leagues/")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "L" }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    const store = new InMemoryTeamStore([fixtureTeam]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "team-abc" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();
    // Owner: the shield placeholder renders with the upload action mounted.
    await waitFor(() => {
      expect(screen.getByTestId("emblem-team-abc")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Subir escudo" })).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Quitar escudo" })).toBeNull();
  });

  it("shows Subir escudo AND Quitar escudo when the owner team already has a shield", async () => {
    const shieldedTeam: Team = { ...fixtureTeam, id: "team-abc", emblem: "/uploads/shields/team-abc.webp" };
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams/team-abc/progression") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
      }
      if (url.startsWith("/api/leagues/")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "L" }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    const store = new InMemoryTeamStore([shieldedTeam]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "team-abc" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();
    await waitFor(() => {
      // The hero renders the stored shield and the owner can upload OR remove it.
      expect(screen.getByTestId("shield-team-abc")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Subir escudo" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Quitar escudo" })).toBeTruthy();
    });
  });

  it("owner upload fires the shield POST and re-lists the team so the hero shows the new shield", async () => {
    const rawTeam = {
      id: "team-up",
      name: "Upload Team",
      raceId: "human",
      leagueId: null,
      roster: [],
      coaching: { ...DEFAULT_COACHING },
      treasury: 0,
      startingTreasury: 1_000_000,
    };
    // The GET /api/teams payload is swapped to the shield-carrying row after the
    // shield POST, simulating what the server persisted.
    let listPayload: unknown[] = [rawTeam];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/teams/team-up/shield" && init?.method === "POST") {
        listPayload = [{ ...rawTeam, emblem: "/uploads/shields/team-up-a.webp" }];
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ emblem: "/uploads/shields/team-up-a.webp" }),
        });
      }
      if (url === "/api/teams") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(listPayload) });
      }
      if (url === "/api/teams/team-up/progression") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
      }
      if (url.startsWith("/api/leagues/")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "L" }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      render(
        <AppProvider store={new ApiTeamStore()}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "team-up" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();
    // Before the upload the team has no shield: placeholder + upload action only.
    await waitFor(() => {
      expect(screen.getByTestId("emblem-team-up")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Subir escudo" })).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Quitar escudo" })).toBeNull();

    // The owner picks a shield file → uploadTeamShield POSTs it as multipart.
    const file = new File(["fake-png"], "shield.png", { type: "image/png" });
    fireEvent.change(screen.getByTestId("shield-file-input"), { target: { files: [file] } });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/teams/team-up/shield",
        expect.objectContaining({ method: "POST" }),
      );
    });
    // refreshTeams re-lists the owner team → the hero now renders the shield and
    // the owner gains the Quitar escudo action (TS-1/TS-4 wiring).
    await waitFor(() => {
      expect(screen.getByTestId("shield-team-up")).toBeTruthy();
      expect(screen.queryByTestId("emblem-team-up")).toBeNull();
      expect(screen.getByRole("button", { name: "Quitar escudo" })).toBeTruthy();
    });
  });
});

describe("Team detail page — rival shield read-only (RAU-78)", () => {
  it("shows a rival's shield but never the owner upload/remove controls (TS-4)", async () => {
    const rivalWithShield = {
      id: "rival-1",
      name: "Rival Orcboyz",
      raceId: "orc",
      leagueId: "foreign-league",
      coaching: { ...DEFAULT_COACHING },
      roster: [],
      emblem: "/uploads/shields/rival-1.webp",
    };
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/teams/rival-1") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(rivalWithShield) });
      }
      if (url.startsWith("/api/leagues/")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "Foreign League" }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    const store = new InMemoryTeamStore([]);
    await act(async () => {
      render(
        <AppProvider store={store}>
          <HydrationProbe />
          {renderWithSuspense(
            <TeamDetailPage params={Promise.resolve({ teamId: "rival-1" })} />,
          )}
        </AppProvider>,
      );
    });

    await waitForHydration();
    await waitFor(() => {
      // The scouted shield renders for the authorized viewer…
      expect(screen.getByTestId("shield-rival-1")).toBeTruthy();
    });
    // …but the view stays read-only: no ShieldControl anywhere.
    expect(screen.queryByTestId("shield-control")).toBeNull();
    expect(screen.queryByRole("button", { name: "Subir escudo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Quitar escudo" })).toBeNull();
  });
});

describe("Team detail page — failed load", () => {
  it("says the teams could not be loaded and offers a retry", async () => {
    const store = new InMemoryTeamStore([fixtureTeam]);
    store.list = () => Promise.reject(new Error("boom"));
    await act(async () => {
      render(
        <AppProvider store={store}>
          {renderWithSuspense(<TeamDetailPage params={Promise.resolve({ teamId: "team-abc" })} />)}
        </AppProvider>,
      );
    });

    expect((await screen.findByRole("alert")).textContent).toContain(
      "No se pudieron cargar los equipos.",
    );
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeTruthy();
  });
});
