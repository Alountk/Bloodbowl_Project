import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PreMatchKickCard, PreMatchWeatherCard } from "./PreMatchDice";
import { emptyPreMatch, type PersistedPreMatch } from "@/lib/rules/preMatch";

const names = { home: "Reavers", away: "Orcs" };
const dice = (patch: Partial<PersistedPreMatch>): PersistedPreMatch => ({ ...emptyPreMatch(), ...patch });

function weather(preMatch: PersistedPreMatch | null, viewerSide: "home" | "away" | null = "home") {
  const onRoll = vi.fn();
  const view = render(
    <PreMatchWeatherCard
      preMatch={preMatch}
      names={names}
      viewerSide={viewerSide}
      onRoll={onRoll}
      submitting={false}
    />,
  );
  return { onRoll, view };
}

function kick(preMatch: PersistedPreMatch | null, viewerSide: "home" | "away" | null = "home") {
  const onRoll = vi.fn();
  const onChoose = vi.fn();
  render(
    <PreMatchKickCard
      preMatch={preMatch}
      names={names}
      viewerSide={viewerSide}
      onRoll={onRoll}
      onChoose={onChoose}
      submitting={false}
    />,
  );
  return { onRoll, onChoose };
}

const rollButton = () => screen.queryByRole("button", { name: "Tirar 1D6" });

describe("PreMatchWeatherCard", () => {
  it("lets the coach roll their own weather die once", () => {
    const { onRoll } = weather(null);
    fireEvent.click(rollButton()!);
    expect(onRoll).toHaveBeenCalledWith(expect.any(Number));
    const die = onRoll.mock.calls[0][0];
    expect(die >= 1 && die <= 6).toBe(true);
  });

  it("removes the roll once recorded and waits for the rival", () => {
    const { view } = weather(dice({ weatherDice: { home: 3, away: null } }));
    expect(rollButton()).toBeNull();
    expect(view.container.textContent).toContain("Falta la tirada de Orcs");
  });

  it("names the weather once both dice are in", () => {
    const { view } = weather(dice({ weatherDice: { home: 5, away: 6 } }));
    expect(view.container.textContent).toContain("Clima: Lluvioso (11)");
  });

  it("does not invite the viewer to roll the rival's die", () => {
    const { view } = weather(null);
    expect(view.container.textContent!.match(/Pulsa para tirar/g)).toHaveLength(1);
    expect(view.container.textContent).toContain("Pendiente");
  });

  it("offers no roll to someone without a side", () => {
    weather(null, null);
    expect(rollButton()).toBeNull();
  });
});

describe("PreMatchKickCard", () => {
  it("announces a tie so both roll again", () => {
    kick(dice({ kickTies: 1 }));
    expect(screen.getByRole("status", { name: "Empate en el sorteo" }).textContent).toContain("repetid");
    expect(rollButton()).not.toBeNull();
  });

  it("lets the toss winner choose to kick or receive", () => {
    const { onChoose } = kick(dice({ kickDice: { home: 6, away: 2 } }));
    fireEvent.click(screen.getByRole("button", { name: "Patear" }));
    fireEvent.click(screen.getByRole("button", { name: "Recibir" }));
    expect(onChoose.mock.calls).toEqual([["home"], ["away"]]);
  });

  it("tells the toss loser who is choosing", () => {
    kick(dice({ kickDice: { home: 2, away: 6 } }));
    expect(screen.queryByRole("button", { name: "Patear" })).toBeNull();
    expect(screen.getByText("Orcs elige si patea o recibe.")).toBeTruthy();
  });

  it("shows who receives once chosen", () => {
    kick(dice({ kickDice: { home: 6, away: 2 }, kicking: "home" }));
    expect(screen.getByText("Recibe: Orcs")).toBeTruthy();
    expect(rollButton()).toBeNull();
  });
});
