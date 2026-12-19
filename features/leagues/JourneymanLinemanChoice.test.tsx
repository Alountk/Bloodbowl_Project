import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { JourneymanLinemanChoice } from "./JourneymanLinemanChoice";
import type { MatchTeamDetail } from "./api";

function team(raceId: string, journeymen: boolean): MatchTeamDetail {
  return {
    id: "t",
    name: "T",
    raceId,
    user: null,
    players: [
      {
        rosterPlayerId: "p1",
        name: "P",
        positionalKey: "lineman",
        pe: 0,
        skills: [],
        injuries: [],
        alive: true,
        missNextMatch: false,
        valueBonus: 0,
        journeyman: journeymen,
      },
    ],
  };
}

function setup(raceId: string, journeymen = true, value?: string) {
  const onChange = vi.fn();
  render(
    <JourneymanLinemanChoice
      team={team(raceId, journeymen)}
      side="home"
      value={value}
      onChange={onChange}
      disabled={false}
    />,
  );
  return onChange;
}

describe("JourneymanLinemanChoice", () => {
  it("offers Skeleton and Zombie to an undead team fielding journeymen", () => {
    setup("shambling-undead");
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.value).sort()).toEqual(["skeleton-lineman", "zombie-lineman"]);
  });

  it("reports the chosen Lineman", () => {
    const onChange = setup("shambling-undead");
    fireEvent.click(screen.getByDisplayValue("zombie-lineman"));
    expect(onChange).toHaveBeenCalledWith("home", "zombie-lineman");
  });

  it("marks the current choice, defaulting to the core Lineman", () => {
    setup("shambling-undead");
    expect((screen.getByDisplayValue("skeleton-lineman") as HTMLInputElement).checked).toBe(true);
  });

  it("renders nothing for a race with a single Lineman", () => {
    setup("human");
    expect(screen.queryByTestId("journeyman-choice-home")).toBeNull();
  });

  it("renders nothing when the team fields no journeymen", () => {
    setup("shambling-undead", false);
    expect(screen.queryByTestId("journeyman-choice-home")).toBeNull();
  });
});
