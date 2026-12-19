"use client";

import { getRaceById } from "@/features/teams/data/races";
import type { MatchTeamDetail } from "./api";
import { useI18n } from "@/lib/i18n";
import { journeymanOptions, linemanPositionalOf } from "@/lib/journeymen";

/** The per-side Lineman position chosen for the journeymen (`positionalKey`). */
export type JourneymanChoice = { home?: string; away?: string };

/**
 * Rulebook p. 94: when a team fields journeymen and its race has several 0-16
 * Lineman positions (only Shambling Undead: Skeleton or Zombie), its coach picks
 * which one. Rendered for the viewer's OWN side only, while the match is being
 * set up; renders nothing when there is no choice to make.
 */
export function JourneymanLinemanChoice({
  team,
  side,
  value,
  onChange,
  disabled,
}: {
  team: MatchTeamDetail;
  side: "home" | "away";
  value: string | undefined;
  onChange: (side: "home" | "away", key: string) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const hasJourneymen = team.players.some((p) => p.journeyman);
  const race = getRaceById(team.raceId);
  const options = journeymanOptions(race);
  if (!hasJourneymen || options.length < 2) return null;
  // Unchosen = what the server fields by default (the race's core Lineman).
  const selected = value ?? linemanPositionalOf(race)?.key ?? options[0].key;
  return (
    <fieldset
      data-testid={`journeyman-choice-${side}`}
      className="border-b border-navy bg-background px-4 py-3"
      disabled={disabled}
    >
      <legend className="px-1 text-sm font-bold text-navy">{t("match.journeymanChoice.legend")}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <label
            key={option.key}
            className={`flex min-h-11 cursor-pointer items-center gap-2 border px-3 text-sm font-bold ${
              selected === option.key ? "border-navy bg-navy text-white" : "border-navy bg-white text-navy"
            }`}
          >
            <input
              type="radio"
              name={`journeyman-choice-${side}`}
              value={option.key}
              checked={selected === option.key}
              onChange={() => onChange(side, option.key)}
              className="sr-only"
            />
            {option.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
