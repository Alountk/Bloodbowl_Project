import type { ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ActaPreMatchWizard, type ActaPreMatchSnapshot } from "./actaPreMatchWizard";

/** The wizard inside a real match (match-flow-v2, S4): race prices, a withheld
 * rival treasury and the steps and offers the server does not accept. */

const snapshot = (over: Partial<ActaPreMatchSnapshot> = {}): ActaPreMatchSnapshot => ({
  fans: { home: { base: 1, dice: 2, total: 3 }, away: { base: 1, dice: 1, total: 2 } },
  weather: { roll: 7, value: "perfect" },
  weatherDice: { home: 3, away: 4 },
  inducements: { home: [], away: [] },
  inducementsDone: { home: false, away: false },
  kickDice: { home: null, away: null },
  kicking: null,
  ...over,
});

function renderWizard(over: Partial<ComponentProps<typeof ActaPreMatchWizard>> = {}) {
  render(
    <ActaPreMatchWizard
      open
      homeName="Home"
      awayName="Away"
      homeBase={1}
      awayBase={1}
      viewerSide="home"
      finance={{
        home: { value: 1_200_000, treasury: 500_000, raceId: "human" },
        away: { value: 1_000_000, treasury: null, raceId: "human" },
      }}
      snapshot={snapshot()}
      onCommit={vi.fn()}
      onDismiss={vi.fn()}
      onFinish={vi.fn()}
      {...over}
    />,
  );
}

const bribes = () => screen.getByRole("button", { name: "Añadir Sobornos" }).parentElement!;
const finance = (raceId: string) => ({
  home: { value: 1_200_000, treasury: 500_000, raceId },
  away: { value: 1_000_000, treasury: null, raceId: "human" },
});

describe("inducement prices and limits follow the race", () => {
  it.each([
    ["human", "100.000", 3],
    ["goblin", "50.000", 6],
  ])("%s bribes", (raceId, price, max) => {
    renderWizard({ finance: finance(raceId) });
    expect(bribes().textContent).toContain(price);
    expect(bribes().textContent).toContain(`máx. ${max}`);
  });

  it("charges the race price up to the race limit", () => {
    renderWizard({ finance: finance("goblin") });
    const add = screen.getByRole("button", { name: "Añadir Sobornos" }) as HTMLButtonElement;
    for (let n = 0; n < 6; n++) fireEvent.click(add);
    expect(add.disabled).toBe(true);
    expect(screen.getByRole("dialog").textContent).toMatch(/Gastado 300\.000/);
  });
});

describe("a rival treasury the server withholds", () => {
  it("shows no rival treasury when the rival has the higher value", () => {
    renderWizard({ viewerSide: "away", snapshot: snapshot() , finance: {
      home: { value: 1_200_000, treasury: null, raceId: "human" },
      away: { value: 1_000_000, treasury: 40_000, raceId: "human" },
    } });
    expect(screen.queryByText(/Tesorería .* M\.O\./)).toBeNull();
  });
});

describe("serverRules (a real match)", () => {
  const stars = () => screen.queryByRole("group", { name: "05 · Star Players" });

  it("offers no star players, which the server rejects", () => {
    renderWizard({ serverRules: true });
    expect(stars()).toBeNull();
  });

  it("the demo still offers them", () => {
    renderWizard();
    expect(stars()).not.toBeNull();
  });

  it("offers no expensive mistakes step when no mistakes are given", () => {
    renderWizard({ serverRules: true, lineup: { home: { available: 11 }, away: { available: 11 } } });
    expect(screen.getByRole("list").textContent).not.toMatch(/Errores costosos/);
  });

  const kickStep = snapshot({ inducementsDone: { home: true, away: false } });
  const die = () => screen.queryByRole("button", { name: "Tirar 1D6" });

  it("holds the kick die until both carts are confirmed", () => {
    renderWizard({ serverRules: true, snapshot: kickStep });
    expect(die()).toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain("Away");
  });

  it("the demo still rolls it", () => {
    renderWizard({ snapshot: kickStep });
    expect(die()).not.toBeNull();
  });
});
