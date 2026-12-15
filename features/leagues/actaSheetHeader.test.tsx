import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";

import { ActaSheetHeader, type ActaTeamLine, touchdownTurnsOf } from "./actaSheetHeader";

const home: ActaTeamLine = {
  name: "Águilas de Khemri",
  score: 2,
  rerolls: 3,
  bribes: 1,
  fanFactor: { base: 4, dice: 3, total: 7 },
  inducements: [
    { name: "Sobornos", count: 1 },
    { name: "Barriles de Bloodweiser", count: 2 },
  ],
};
const away: ActaTeamLine = {
  name: "Colmillos del Caos",
  score: 1,
  rerolls: 2,
  bribes: 0,
};

function renderHeader(overrides: Partial<Parameters<typeof ActaSheetHeader>[0]> = {}) {
  return render(
    <ActaSheetHeader
      leagueName="Campo de pruebas"
      round={3}
      status="live"
      half={1}
      turnNumber={4}
      home={home}
      away={away}
      weather="sun"
      weatherRoll={4}
      casualtyTurns={[]}
      {...overrides}
    />,
  );
}

describe("ActaSheetHeader — pre-match data lines (S1)", () => {
  it("renders the inducement list per team and omits the line when a team has none", () => {
    const { container } = renderHeader();
    expect(container.textContent).toContain(
      "Inducements: Sobornos ×1 — 100.000 M.O. (máx. 3), Barriles de Bloodweiser ×2 — 50.000 M.O. (máx. 2)",
    );
    // The away team has no inducements — its block must not render the line.
    expect(container.textContent?.match(/Inducements:/g)).toHaveLength(1);
  });

  it("formats each inducement line as «{name} ×{count} — {price} M.O. (máx. {max})» (T3)", () => {
    const { container } = renderHeader();
    expect(container.textContent).toContain("Sobornos ×1 — 100.000 M.O. (máx. 3)");
    expect(container.textContent).toContain(
      "Barriles de Bloodweiser ×2 — 50.000 M.O. (máx. 2)",
    );
  });

  it("shows the petty-cash reference line in the pre-match block (T3)", () => {
    const { container } = renderHeader();
    expect(container.textContent).toContain(
      "Caja menor: diferencia de VAE + gasto rival en incentivos (máx. +50.000 M.O. de tesorería)",
    );
  });

  it("renders the fan factor roll as base + dice = total when known", () => {
    const { container } = renderHeader();
    expect(container.textContent).toContain("Afición: 4 + 🎲3 = 7");
    // The away team has no fan_factor data — the line is omitted, never invented.
    expect(container.textContent).not.toContain("Afición: 3");
  });

  it("renders the weather roll in the weather line (S4 data surfaced)", () => {
    const { container } = renderHeader();
    expect(container.textContent).toMatch(/Clima: tirada 4 →/);
  });

  it("keeps the plain weather line when no roll is known", () => {
    const { container } = renderHeader({ weatherRoll: null });
    expect(container.textContent).toMatch(/Clima: /);
    expect(container.textContent).not.toContain("tirada");
  });
});

/** One stepper pill of the current half (the TurnChip carries data-turn). */
function pill(container: HTMLElement, turn: number): HTMLElement | null {
  return container.querySelector(`[data-testid="ui-v2-match-stepper"] [data-turn="${turn}"]`);
}

describe("ActaSheetHeader — turn pills tinted by owning side (S3)", () => {
  it("tints done checks and the active background by the owning side when turnSides is provided", () => {
    // T1 home · T2 away · T3 both/unknown · T4 (active) away.
    const { container } = renderHeader({
      turnSides: ["home", "away", null, "away", null, null, null, null],
    });

    // The check icon is an SVG — jsdom exposes its class via the attribute.
    const checkOf = (turn: number) =>
      pill(container, turn)?.querySelector("svg")?.getAttribute("class") ?? "";
    expect(checkOf(1)).toContain("text-navy");
    expect(checkOf(2)).toContain("text-red");
    expect(checkOf(3)).toContain("text-slate");
    // The active pill backgrounds by the ACTIVE side's color (away = red).
    expect(pill(container, 4)?.className).toContain("bg-red");
    expect(pill(container, 4)?.className).not.toContain("bg-navy");
  });

  it("keeps the legacy state styling when turnSides is absent (backwards compatible)", () => {
    const { container } = renderHeader();

    const checkOf = (turn: number) =>
      pill(container, turn)?.querySelector("svg")?.getAttribute("class") ?? "";
    expect(checkOf(1)).toContain("text-navy");
    expect(pill(container, 4)?.className).toContain("bg-navy");
  });

  it("casualty pills keep the red marker semantics regardless of the owning side", () => {
    const { container } = renderHeader({
      casualtyTurns: [2],
      turnSides: ["home", "away", null, "away", null, null, null, null],
    });

    const casualty = pill(container, 2);
    expect(casualty?.className).toContain("border-red/40");
    expect(casualty?.className).toContain("bg-red/10");
    expect(casualty?.className).toContain("text-red");
    // The corner marker dot keeps its red semantics (it marks a casualty).
    expect(casualty?.querySelector("span[aria-hidden]")?.className).toContain("bg-red");
  });
});

describe("ActaSheetHeader — turn markers", () => {
  const chip = (container: HTMLElement, turn: number) =>
    container.querySelector(`li[data-turn="${turn}"]`);
  const mark = (container: HTMLElement, turn: number, kind: "casualty" | "td") =>
    chip(container, turn)?.querySelector(`[data-testid="turn-mark-${kind}"]`) ?? null;

  it("marks a played casualty turn with a check and a helmet at the top right", () => {
    const { container } = renderHeader({ casualtyTurns: [2] });

    expect(chip(container, 2)?.textContent).toBe("");
    expect(chip(container, 2)?.getAttribute("aria-label")).toBe("Turno 2 · baja");
    expect(chip(container, 2)?.querySelector('[data-icon="check"]')).not.toBeNull();
    expect(mark(container, 2, "casualty")?.getAttribute("class")).toContain("-top-1.5");
    expect(mark(container, 2, "td")).toBeNull();
  });

  it("marks a played touchdown turn with a ball at the bottom right", () => {
    const { container } = renderHeader({ touchdownTurns: [3] });

    expect(chip(container, 3)?.getAttribute("aria-label")).toBe("Turno 3 · touchdown");
    expect(mark(container, 3, "td")?.getAttribute("class")).toContain("-bottom-1.5");
    expect(mark(container, 3, "casualty")).toBeNull();
  });

  it("shows both marks when a turn has a casualty and a touchdown", () => {
    const { container } = renderHeader({ casualtyTurns: [1], touchdownTurns: [1] });

    expect(chip(container, 1)?.getAttribute("aria-label")).toBe("Turno 1 · baja · touchdown");
    expect(mark(container, 1, "casualty")).not.toBeNull();
    expect(mark(container, 1, "td")).not.toBeNull();
  });

  it("leaves unmarked, active and upcoming turns as before", () => {
    const { container } = renderHeader({ touchdownTurns: [4, 6] });

    expect(chip(container, 1)?.getAttribute("aria-label")).toBe("Turno 1");
    expect(mark(container, 4, "td")).toBeNull();
    expect(mark(container, 6, "td")).toBeNull();
  });

  it("derives the touchdown turns of the current half from the feed", () => {
    const events = [
      { kind: "td", half: 1, turnNumber: 3 },
      { kind: "td", half: 1, turnNumber: 2 },
      { kind: "td", half: 1, turnNumber: 3 },
      { kind: "td", half: 2, turnNumber: 5 },
      { kind: "casualty", half: 1, turnNumber: 6 },
    ] as unknown as Parameters<typeof touchdownTurnsOf>[0];

    expect(touchdownTurnsOf(events, 1)).toEqual([2, 3]);
  });
});
