/**
 * The team's CURRENT value for a match (rulebook p. 94 / p. 155), the single
 * derivation behind the inducement budget and the petty cash:
 *   roster cost + coaching staff + tracked skill bonuses
 *   + the journeymen fielded to reach 11 players («Los Sustitutos cuentan para
 *     la Valoración actual de equipo»)
 *   − the Lineman cost of teams with Disposable Linemen («Líneas prescindibles»:
 *     every Lineman's hiring cost counts 0; Ogres and Snotlings).
 */
import { getRaceById } from "@/features/teams/data/races";
import { computeCoachingCost, computeRosterCostFromPlayers } from "@/features/teams/roster";
import { DEFAULT_COACHING, isCoachingStaff, type PlayerEntry } from "@/features/teams/types";
import {
  journeymenValue,
  mergeRosterWithJourneymen,
  parsePersistedJourneymen,
  type PlayerRowLike,
} from "@/lib/journeymen";
import { budgetForSide, raceRules, type InducementBudget } from "@/lib/rules/inducements";
import { computeTeamTv } from "@/lib/result";

/** The persisted team-row surface the derivation reads. */
export interface TeamValueRow {
  id?: string;
  raceId: string;
  roster: unknown;
  coaching: unknown;
  players: readonly (Partial<PlayerRowLike> & { valueBonus: number })[];
}

/** Journeymen already fixed for the match (persisted at begin): overrides the
 * live derivation so the value cannot drift once casualties change availability. */
export interface FieldedJourneymen {
  count: number;
  positionalKey?: string;
}

export function currentTeamValue(
  team: TeamValueRow,
  opts: { includeJourneymen?: boolean; fielded?: FieldedJourneymen } = {},
): number {
  const race = getRaceById(team.raceId);
  const valueBonus = team.players.reduce((total, p) => total + (p.valueBonus ?? 0), 0);
  if (!race) return valueBonus;
  const roster = Array.isArray(team.roster) ? (team.roster as unknown as PlayerEntry[]) : [];
  const coaching = isCoachingStaff(team.coaching) ? team.coaching : DEFAULT_COACHING;

  let rosterCost = computeRosterCostFromPlayers(race, roster);
  if (raceRules(team.raceId).includes("low-cost-linemen")) {
    const linemen = roster.filter((entry) => {
      const positional = race.positionals.find((p) => p.key === entry.positionalKey);
      return (positional?.role ?? "").toLowerCase() === "lineman";
    });
    rosterCost -= computeRosterCostFromPlayers(race, linemen);
  }

  let journeymenCost = 0;
  if (opts.fielded) {
    journeymenCost = journeymenValue(team.raceId, opts.fielded.count, opts.fielded.positionalKey);
  } else if (opts.includeJourneymen ?? true) {
    const count = mergeRosterWithJourneymen({
      id: team.id ?? "",
      raceId: team.raceId,
      roster,
      players: team.players as readonly PlayerRowLike[],
    }).filter((p) => p.journeyman).length;
    journeymenCost = journeymenValue(team.raceId, count);
  }

  return computeTeamTv(rosterCost + journeymenCost, computeCoachingCost(race, coaching), valueBonus);
}

/** The |ΔTV| purchase-budget split of two teams over their CURRENT values. */
export function matchBudgetOf(
  home: TeamValueRow,
  away: TeamValueRow,
  opts?: { home?: Parameters<typeof currentTeamValue>[1]; away?: Parameters<typeof currentTeamValue>[1] },
): InducementBudget {
  return budgetForSide(currentTeamValue(home, opts?.home), currentTeamValue(away, opts?.away));
}

/**
 * The journeymen already fixed at begin for one side (`LiveMatch.journeymen`),
 * or `undefined` while the match has not begun (the live derivation applies).
 */
export function fieldedJourneymenOf(persisted: unknown, side: "home" | "away"): FieldedJourneymen | undefined {
  const parsed = parsePersistedJourneymen(persisted);
  if (!parsed) return undefined;
  return { count: parsed[side].length, positionalKey: parsed[side][0]?.positionalKey };
}
