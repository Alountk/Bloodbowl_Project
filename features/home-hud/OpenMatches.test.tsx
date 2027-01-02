import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { OpenMatches } from "./OpenMatches";

const base = { fixtureId: "f1", leagueName: "Harbour", round: 2, home: "Reavers", away: "Fangs", live: null, watchToken: "tok", scheduledAt: "2027-01-02T21:00:00.000Z" };

function serve(matches: unknown[], ok = true) {
  const fetchMock = vi.fn().mockResolvedValue({ ok, status: ok ? 200 : 500, json: async () => ({ matches }) });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("OpenMatches", () => {
  it("asks from local midnight and links each match to its watch page", async () => {
    const fetchMock = serve([base]);
    render(<OpenMatches />);
    const link = await screen.findByRole("link", { name: "Ver encuentro" });
    expect(link.getAttribute("href")).toBe("/watch/tok");
    expect(screen.getByText("Reavers")).toBeTruthy();
    const from = new URL(`http://x${fetchMock.mock.calls[0][0]}`).searchParams.get("from")!;
    expect(new Date(from).getHours()).toBe(0);
  });

  it("shows the score of a live match", async () => {
    serve([{ ...base, live: { homeScore: 2, awayScore: 1, half: 2, turnNumber: 4 } }]);
    render(<OpenMatches />);
    expect(await screen.findByText("En directo")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Partidos abiertos de hoy" }).textContent).toContain("2 – 1");
  });

  it("says when there are none", async () => {
    serve([]);
    render(<OpenMatches />);
    expect(await screen.findByText("Hoy no hay partidos abiertos.")).toBeTruthy();
  });

  it("offers a retry when the list cannot be loaded", async () => {
    serve([], false);
    render(<OpenMatches />);
    expect(await screen.findByRole("button", { name: "Reintentar" })).toBeTruthy();
  });
});
