import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { render } from "@/lib/i18n/renderEnglish";
import { SessionAppProvider } from "./SessionAppProvider";
import { __resetMigrationGuardForTests } from "@/features/migration/useTeamMigration";

const useSessionMock = vi.hoisted(() => vi.fn());
const logoutMock = vi.hoisted(() => vi.fn());
const getSessionMock = vi.hoisted(() => vi.fn(() => Promise.resolve(null)));

const navigateMock = vi.hoisted(() => vi.fn());
// Non-root by default: the shell behaviors below only apply off the home route
// (on "/" the provider passes children through, since the page owns its shell).
const nav = { pathname: "/teams" };

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
}));

// `lib/auth/logout` owns the whole logout (server-side clear + full document
// load) and is covered by its own test; here we only pin that the user menu is
// wired to it.
vi.mock("@/lib/auth/logout", () => ({
  logout: logoutMock,
}));

vi.mock("@/lib/navigation", () => ({
  hardNavigate: navigateMock,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => useSessionMock(),
  getSession: getSessionMock,
}));

// The ApiTeamStore talks to fetch; we assert on the fetch calls to prove an
// authenticated session selects the API-backed store.
const fetchMock = vi.hoisted(() => vi.fn());
vi.stubGlobal("fetch", fetchMock);

function renderGate(status: "loading" | "authenticated" | "unauthenticated") {
  useSessionMock.mockReturnValue({ status });
  return render(<SessionAppProvider>content</SessionAppProvider>);
}

describe("SessionAppProvider", () => {
  it("renders a loading state while the session is loading", () => {
    renderGate("loading");
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByText("content")).toBeNull();
  });

  it("uses the API-backed store when authenticated (fetches teams from the API)", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify([])));

    renderGate("authenticated");

    // The ApiTeamStore hydrates by LISTing /api/teams once mounted.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/teams"));
  });

  it("falls back to the in-memory local store when unauthenticated (no API call)", () => {
    fetchMock.mockClear();
    renderGate("unauthenticated");
    expect(screen.getByText("content")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("wires the user menu's logout to the logout helper", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify([])));
    useSessionMock.mockReturnValue({ status: "authenticated" });

    render(<SessionAppProvider>content</SessionAppProvider>);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    // Logout lives in the user menu: open the avatar menu, then log out.
    fireEvent.click(screen.getByRole("button", { name: "User menu" }));
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    await waitFor(() => expect(logoutMock).toHaveBeenCalled());
  });

  it("passes children through without the app shell on the home route", () => {
    nav.pathname = "/";
    useSessionMock.mockReturnValue({ status: "unauthenticated" });
    fetchMock.mockClear();

    render(<SessionAppProvider>landing content</SessionAppProvider>);

    // No shell chrome, no session gate: the page renders raw for the landing.
    expect(screen.getByText("landing content")).toBeTruthy();
    expect(screen.queryByRole("banner")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Main navigation" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    nav.pathname = "/teams";
  });

  it("passes children through without the app shell on the /watch share route (AS-9)", () => {
    nav.pathname = "/watch/tok-1";
    useSessionMock.mockReturnValue({ status: "unauthenticated" });
    fetchMock.mockClear();

    render(<SessionAppProvider>watch content</SessionAppProvider>);

    // The public share page renders raw: no Sidebar/Topbar and no session gate,
    // so a guest never mounts the member chrome.
    expect(screen.getByText("watch content")).toBeTruthy();
    expect(screen.queryByRole("banner")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Main navigation" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    nav.pathname = "/teams";
  });

  it("exempts the bare /watch path too", () => {
    nav.pathname = "/watch";
    useSessionMock.mockReturnValue({ status: "unauthenticated" });
    fetchMock.mockClear();

    render(<SessionAppProvider>bare watch</SessionAppProvider>);

    expect(screen.getByText("bare watch")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Main navigation" })).toBeNull();
    nav.pathname = "/teams";
  });

  it("keeps the app shell for a non-watch path that merely starts with /watch", () => {
    nav.pathname = "/watchlist";
    useSessionMock.mockReturnValue({ status: "unauthenticated" });
    fetchMock.mockClear();

    render(<SessionAppProvider>list content</SessionAppProvider>);

    // Anti-overreach: only /watch and /watch/* are exempt — /watchlist keeps the shell.
    expect(screen.getByRole("navigation", { name: "Main navigation" })).toBeTruthy();
    nav.pathname = "/teams";
  });
});

describe("SessionAppProvider — legacy localStorage migration", () => {
  beforeEach(() => {
    __resetMigrationGuardForTests();
    window.localStorage.clear();
    // Each fetch call gets a FRESH Response so `res.json()` is never called on
    // an already-consumed body (which would look like a spurious failure).
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify([]))),
    );
  });

  it("runs the localStorage bb_teams_v1 migration when the session is authenticated", async () => {
    const legacyTeam = {
      id: "t1",
      name: "Reavers",
      raceId: "human",
      roster: [],
      coaching: { rerolls: 0, dedicatedFans: 1, assistantCoaches: 0, cheerleaders: 0, apothecary: false },
      leagueId: null,
    };
    window.localStorage.setItem("bb_teams_v1", JSON.stringify([legacyTeam]));
    useSessionMock.mockReturnValue({ status: "authenticated" });
    fetchMock.mockClear();

    render(<SessionAppProvider>content</SessionAppProvider>);

    // The authenticated ApiTeamStore hydrates via GET /api/teams, and the
    // migration POSTs the single legacy team via the same endpoint.
    await waitFor(() => {
      const posts = fetchMock.mock.calls.filter(
        (c) => (c[1] as RequestInit | undefined)?.method === "POST",
      );
      expect(posts).toHaveLength(1);
    });
    const posts = fetchMock.mock.calls.filter(
      (c) => (c[1] as RequestInit | undefined)?.method === "POST",
    );
    expect(posts[0][0]).toBe("/api/teams");
    expect(JSON.parse((posts[0][1] as RequestInit).body as string).name).toBe("Reavers");
    // The migration flag is set after success.
    expect(window.localStorage.getItem("bb_teams_migrated_v1")).toBe("1");
  });

  it("does not run the migration when unauthenticated", () => {
    window.localStorage.setItem(
      "bb_teams_v1",
      JSON.stringify([{ id: "t1", name: "Reavers", raceId: "human", roster: [], coaching: {}, leagueId: null }]),
    );
    useSessionMock.mockReturnValue({ status: "unauthenticated" });
    fetchMock.mockClear();

    render(<SessionAppProvider>content</SessionAppProvider>);

    expect(window.localStorage.getItem("bb_teams_migrated_v1")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("re-hydrates the team list after the migration posts legacy teams", async () => {
    window.localStorage.setItem(
      "bb_teams_v1",
      JSON.stringify([
        { id: "t1", name: "Reavers", raceId: "human", roster: [], coaching: { rerolls: 0 }, leagueId: null },
      ]),
    );
    useSessionMock.mockReturnValue({ status: "authenticated" });
    fetchMock.mockClear();

    const gets = () =>
      fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method !== "POST");
    const posts = () =>
      fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === "POST");

    render(<SessionAppProvider>content</SessionAppProvider>);

    // The migration POSTs the legacy team, then the list must be re-fetched so
    // the migrated team appears without a manual reload.
    await waitFor(() => expect(posts()).toHaveLength(1));
    await waitFor(() => expect(window.localStorage.getItem("bb_teams_migrated_v1")).toBe("1"));
    // After migration, at least 2 GETs happen: the initial hydration + the re-hydration.
    await waitFor(() => expect(gets().length).toBeGreaterThanOrEqual(2));
  });
});

// #318: proxied responses no longer re-sign the cookie, and SessionProvider is
// seeded by the server so it does not read on mount. This read slides expiry.
describe("SessionAppProvider session refresh", () => {
  beforeEach(() => getSessionMock.mockClear());

  it.each(["/teams", "/"])("reads the session once per load on %s", (pathname) => {
    nav.pathname = pathname;
    fetchMock.mockResolvedValue(new Response(JSON.stringify([])));
    renderGate("authenticated");
    expect(getSessionMock).toHaveBeenCalledTimes(1);
    expect(getSessionMock).toHaveBeenCalledWith({ broadcast: false });
    nav.pathname = "/teams";
  });

  it("does not read it without a session", () => {
    renderGate("unauthenticated");
    expect(getSessionMock).not.toHaveBeenCalled();
  });
});
