import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";

import { render } from "@/lib/i18n/renderEnglish";
import { t } from "@/lib/i18n/dictionaries";
import { KICKOFF_EVENTS } from "@/lib/rules/kickoffEvents";
import { weatherFromRoll } from "@/lib/rules/weather";

import { kickoffDuelLine, kickoffRegisterLine } from "./actaDemoReducer";
import { ActaKickoffGate } from "./actaKickoffGate";
import { weatherLabel } from "./matchSummary";

const names = { home: "Reds", away: "Blues" };
const brilliant = KICKOFF_EVENTS.find((event) => event.sum === 7)!;
const en = (key: Parameters<typeof t>[1], params?: Parameters<typeof t>[2]) => t("en", key, params);

describe("demo match language", () => {
  it("previews the kick-off record in English and stores it in Spanish by default", () => {
    const rolls = { home: 5, away: 2 };
    expect(kickoffRegisterLine(brilliant, rolls, names, en)).toBe(
      "Kick-off · ENTRENADOR BRILLANTE → benefit for Reds (5 vs 2)",
    );
    expect(kickoffRegisterLine(brilliant, rolls, names)).toBe(
      "Kickoff · ENTRENADOR BRILLANTE → beneficio para Reds (5 vs 2)",
    );
    expect(kickoffDuelLine(brilliant, rolls, names, en)).toBe("Kick-off · 1D6 roll-off: 5 vs 2 → Reds wins");
    expect(kickoffDuelLine(brilliant, rolls, names)).toBe("Kickoff · Duelo 1D6: 5 vs 2 → gana Reds");
  });

  it("shows the kick-off gate in English", () => {
    render(
      <ActaKickoffGate
        homeName="Reds"
        awayName="Blues"
        kicking="home"
        viewerSide="home"
        kickoff={{ d1: null, d2: null, source: null, followUp: null, duelManual: false, registered: false }}
        onRoll={vi.fn()}
        onRollDuel={vi.fn()}
        onRegister={vi.fn()}
        onSetDie={vi.fn()}
        onSetDuelDie={vi.fn()}
        onSkipDuel={vi.fn()}
      />,
    );
    const gate = screen.getByRole("region", { name: "Kick-off" });
    expect(within(gate).getByRole("button", { name: "Roll 2D6" })).toBeTruthy();
    expect(gate.textContent).toContain("Receiving · Blues");
    fireEvent.click(within(gate).getByRole("button", { name: "Roll 2D6" }));
  });

  it("keeps the rulebook weather names in Spanish", () => {
    for (let roll = 2; roll <= 12; roll++) {
      const weather = weatherFromRoll(roll);
      expect(weatherLabel(weather.kind)).toBe(weather.label);
    }
  });
});
