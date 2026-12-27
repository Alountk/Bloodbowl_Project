import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { AppProvider } from "@/app/providers/AppProvider";
import { InMemoryTeamStore } from "@/features/teams/store/InMemoryTeamStore";
import type { TeamStore } from "@/features/teams/store/TeamStore";
import { DEFAULT_COACHING, type Team } from "@/features/teams/types";
import { Dashboard } from "@/features/dashboard/Dashboard";
import { DashboardV2 } from "@/features/dashboard/DashboardV2";
import { LeagueList } from "@/features/leagues/LeagueList";
import { LeaguesListViewV2 } from "@/features/leagues/LeaguesListViewV2";
import { TeamsListViewV2 } from "@/features/teams/list/TeamsListViewV2";
import { TeamsPage } from "@/features/teams/TeamsPage";

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { id: "u1" } }, status: "authenticated" }),
}));

const team: Team = {
  id: "team-1",
  name: "Reikland Reavers",
  raceId: "human",
  coaching: { ...DEFAULT_COACHING },
  leagueId: null,
  treasury: 0,
  roster: [],
};

/** Answers the league list with `status`; the dashboard's other reads 404. */
function stubFetch(status: number) {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const code = String(input) === "/api/leagues" ? status : 404;
    return Promise.resolve({
      ok: code === 200,
      status: code,
      json: () => Promise.resolve(code === 200 ? [] : {}),
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** A store whose first list fails and whose next one succeeds. */
function flakyStore(): TeamStore {
  const store = new InMemoryTeamStore([team]);
  const list = store.list.bind(store);
  let calls = 0;
  store.list = () => (calls++ === 0 ? Promise.reject(new Error("boom")) : list());
  return store;
}

function pendingStore(): TeamStore {
  const store = new InMemoryTeamStore();
  store.list = () => new Promise<Team[]>(() => {});
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const teamScreens: [string, () => ReactElement][] = [
  ["TeamsPage", () => <TeamsPage />],
  ["TeamsListViewV2", () => <TeamsListViewV2 />],
  ["Dashboard", () => <Dashboard authenticated userName="Coach" />],
  ["DashboardV2", () => <DashboardV2 authenticated userName="Coach" />],
];

describe.each(teamScreens)("%s — loading teams", (_name, screenOf) => {
  it("shows a skeleton while the teams load", () => {
    stubFetch(200);
    render(<AppProvider store={pendingStore()}>{screenOf()}</AppProvider>);

    expect(screen.getByRole("status", { name: "Cargando equipos" })).toBeTruthy();
  });

  it("says the load failed and recovers on retry", async () => {
    stubFetch(200);
    render(<AppProvider store={flakyStore()}>{screenOf()}</AppProvider>);

    expect((await screen.findByRole("alert")).textContent).toContain(
      "No se pudieron cargar los equipos.",
    );
    expect(screen.queryByRole("status", { name: "Cargando equipos" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));

    expect((await screen.findAllByText(/Reikland Reavers|1 equipo/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

const leagueScreens: [string, () => ReactElement][] = [
  ["LeagueList", () => <LeagueList />],
  ["LeaguesListViewV2", () => <LeaguesListViewV2 />],
];

describe.each(leagueScreens)("%s — loading leagues", (_name, screenOf) => {
  it("shows a skeleton while the leagues load", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    render(screenOf());

    expect(screen.getByRole("status", { name: "Cargando ligas" })).toBeTruthy();
  });

  it("says the load failed in the user's language and recovers on retry", async () => {
    stubFetch(500);
    render(screenOf());

    expect((await screen.findByRole("alert")).textContent).toContain(
      "No se pudieron cargar las ligas.",
    );
    expect(screen.queryByText(/Request failed/)).toBeNull();

    stubFetch(200);
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(await screen.findByText("No hay ligas todavía.", { exact: false })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
