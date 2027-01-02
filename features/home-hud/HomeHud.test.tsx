import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { HomeMatch, HomePayload } from "@/app/api/me/home/route";
vi.mock("./OpenMatches", () => ({ OpenMatches: () => null }));

import { HomeHud } from "./HomeHud";

vi.mock("next-auth/react", () => ({ useSession: () => ({ data: null }), getSession: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const api = vi.hoisted(() => ({ acceptFixtureProposal: vi.fn(), proposeFixtureDate: vi.fn() }));
vi.mock("@/features/leagues/api", () => api);

const match = (over: Partial<HomeMatch>): HomeMatch => ({
  fixtureId: "f1",
  leagueId: "l2",
  leagueName: "Harbour",
  round: 2,
  state: "pickDate",
  date: null,
  proposalId: null,
  home: { teamId: "t1", team: "Reavers", coach: "vex" },
  away: { teamId: "t2", team: "Fangs", coach: null },
  ...over,
});

const league = (id: string, name: string) => ({ id, name, standings: [], team: null });

function serve(payload: HomePayload) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.acceptFixtureProposal.mockResolvedValue({});
  api.proposeFixtureDate.mockResolvedValue({});
});

describe("HomeHud", () => {
  it("lists the matches with coach names, hiding accounts without one", async () => {
    serve({ matches: [match({ state: "teams", date: "2027-01-10T18:00:00.000Z" })], leagues: [] });
    render(<HomeHud />);
    const link = await screen.findByRole("link", { name: "Ver equipos" });
    expect(link.getAttribute("href")).toBe("/leagues/l2/fixtures/f1");
    expect(screen.getByText("vex")).toBeTruthy();
    expect(screen.getByText("Sin cuenta visible")).toBeTruthy();
  });

  it("confirms the rival's proposal and reloads", async () => {
    serve({ matches: [match({ state: "confirm", proposalId: "p1" })], leagues: [] });
    render(<HomeHud />);
    fireEvent.click(await screen.findByRole("button", { name: "Confirmar día y hora" }));
    expect(api.acceptFixtureProposal).toHaveBeenCalledWith("l2", "f1", "p1");
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });

  it("sends one request for a double click on confirm", async () => {
    let finish = () => {};
    api.acceptFixtureProposal.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    serve({ matches: [match({ state: "confirm", proposalId: "p1" })], leagues: [] });
    render(<HomeHud />);
    const button = await screen.findByRole("button", { name: "Confirmar día y hora" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(api.acceptFixtureProposal).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });

  it("still sends an action on another match while one is in flight", async () => {
    api.acceptFixtureProposal.mockReturnValue(new Promise<void>(() => {}));
    serve({
      matches: [
        match({ state: "confirm", proposalId: "p1" }),
        match({ fixtureId: "f2", state: "confirm", proposalId: "p2" }),
      ],
      leagues: [],
    });
    render(<HomeHud />);
    const [first, second] = await screen.findAllByRole("button", { name: "Confirmar día y hora" });
    fireEvent.click(first);
    fireEvent.click(second);
    expect(api.acceptFixtureProposal).toHaveBeenCalledTimes(2);
  });

  it("proposes the chosen date as an ISO timestamp", async () => {
    serve({ matches: [match({})], leagues: [] });
    render(<HomeHud />);
    fireEvent.click(await screen.findByRole("button", { name: "Escoger día y hora" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Día y hora del partido"), {
      target: { value: "2027-01-10T18:00" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Enviar propuesta" }));
    expect(api.proposeFixtureDate).toHaveBeenCalledWith("l2", "f1", new Date("2027-01-10T18:00").toISOString());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says so when saving the date fails", async () => {
    api.acceptFixtureProposal.mockRejectedValue(new Error("409"));
    serve({ matches: [match({ state: "confirm", proposalId: "p1" })], leagues: [] });
    render(<HomeHud />);
    fireEvent.click(await screen.findByRole("button", { name: "Confirmar día y hora" }));
    expect((await screen.findByRole("alert")).textContent).toContain("No se pudo guardar la fecha.");
  });

  it("starts at the next match's league and walks through the others", async () => {
    serve({ matches: [match({})], leagues: [league("l1", "Alpha"), league("l2", "Harbour Cup")] });
    render(<HomeHud />);
    expect(await screen.findByText("Liga 2/2")).toBeTruthy();
    expect(screen.getByText("Harbour Cup")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Liga siguiente" }));
    expect(screen.getByText("Liga 1/2")).toBeTruthy();
    expect(screen.getByText("Alpha")).toBeTruthy();
  });

  it("offers a retry when the summary cannot be loaded", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 })),
    );
    render(<HomeHud />);
    fireEvent.click(await screen.findByRole("button", { name: "Reintentar" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });
});
