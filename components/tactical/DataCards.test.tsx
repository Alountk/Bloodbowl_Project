import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MatchCard, type MatchCardProps } from "./MatchCard";
import { StandingsGrid } from "./StandingsGrid";
import { StatTile } from "./StatTile";

const BASE: Omit<MatchCardProps, "state" | "actionLabel"> = {
  league: "Harbour League",
  round: "Round 3",
  home: { team: "Reavers", coach: "vex" },
  away: { team: "Red Eyes", coach: "kaelen" },
};

describe("MatchCard", () => {
  it("shows both teams with their coach and runs the action", () => {
    const onAction = vi.fn();
    render(<MatchCard {...BASE} state="pickDate" actionLabel="Pick date" onAction={onAction} />);
    for (const text of ["Harbour League", "Round 3", "Reavers", "vex", "Red Eyes", "kaelen"]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button", { name: "Pick date" }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("offers a second action to propose another date", () => {
    const onSecondary = vi.fn();
    render(
      <MatchCard
        {...BASE}
        state="confirm"
        detail="Saturday 18:00"
        actionLabel="Confirm"
        secondaryLabel="Propose another"
        onSecondary={onSecondary}
      />,
    );
    expect(screen.getByText("Saturday 18:00")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Propose another" }));
    expect(onSecondary).toHaveBeenCalledTimes(1);
  });

  it("disables the action while waiting for the rival", () => {
    const onAction = vi.fn();
    render(<MatchCard {...BASE} state="waiting" actionLabel="Waiting" onAction={onAction} />);
    const button = screen.getByRole("button", { name: "Waiting" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("links to the destination when given an href, and flags a live match", () => {
    render(<MatchCard {...BASE} state="live" liveLabel="Live" actionLabel="Watch" href="/m/1" />);
    expect(screen.getByRole("link", { name: "Watch" }).getAttribute("href")).toBe("/m/1");
    expect(screen.getByText("Live")).toBeTruthy();
  });

  it.each(["teams", "report"] as const)("renders the %s state as a secondary action", (state) => {
    render(<MatchCard {...BASE} state={state} actionLabel="Open" />);
    expect(screen.getByRole("button", { name: "Open" }).className).toContain("text-tac-cyan");
  });
});

describe("StandingsGrid", () => {
  const labels = {
    caption: "Standings",
    pos: "Pos",
    team: "Team",
    played: "P",
    won: "W",
    drawn: "D",
    lost: "L",
    points: "Pts",
    tdFor: "TD+",
    tdAgainst: "TD-",
    tdDiff: "Diff",
  };
  const row = { played: 3, wins: 2, draws: 1, losses: 0, points: 7, tdFor: 5, tdAgainst: 2, tdDiff: 3 };

  it("shows every column in order and marks the viewer's row", () => {
    render(
      <StandingsGrid
        labels={labels}
        highlightTeamId="b"
        rows={[
          { ...row, teamId: "a", name: "Fangs" },
          { ...row, teamId: "b", name: "Reavers", tdDiff: -1 },
        ]}
      />,
    );
    const table = screen.getByRole("table", { name: "Standings" });
    const headers = within(table).getAllByRole("columnheader").map((cell) => cell.textContent);
    expect(headers).toEqual(["Pos", "Team", "P", "W", "D", "L", "Pts", "TD+", "TD-", "Diff"]);
    const rows = within(table).getAllByRole("row");
    expect(within(rows[1]).getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
      "1", "Fangs", "3", "2", "1", "0", "7", "5", "2", "+3",
    ]);
    expect(rows[1].getAttribute("aria-current")).toBeNull();
    expect(rows[2].getAttribute("aria-current")).toBe("true");
    expect(rows[2].textContent).toContain("-1");
  });
});

describe("StatTile", () => {
  it("pairs the label with its value", () => {
    const { container } = render(<StatTile label="Treasury" value="120k" tone="gold" />);
    expect(container.querySelector("dt")?.textContent).toBe("Treasury");
    expect(container.querySelector("dd")?.textContent).toBe("120k");
  });
});
