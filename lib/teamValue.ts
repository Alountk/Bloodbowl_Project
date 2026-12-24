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
import { computeCoachingCost, computeRosterCostFromPlayers, computeSpendableBalance } from "@/features/teams/roster";
import { DEFAULT_COACHING, isCoachingStaff, type PlayerEntry } from "@/features/teams/types";
import {
  journeymenValue,
  mergeRosterWithJourneymen,
  parsePersistedJourneymen,
  type PlayerRowLike,
} from "@/lib/journeymen";
import {
  budgetForSide,
  cartCost,
  fundsForSide,
  raceRules,
  type InducementBudget,
  type InducementCartItem,
  type SideFunds,
} from "@/lib/rules/inducements";
import { computeTeamTv } from "@/lib/result";

/** The persisted team-row surface the derivation reads. */
export interface TeamValueRow {
  id?: string;
  raceId: string;
  roster: unknown;
  coaching: unknown;
  players: readonly (Partial<PlayerRowLike> & { valueBonus: number })[];
}

/**
 * The gold a team can actually spend on a match (inducements, Expensive
 * Mistakes, hiring): the unspent starting treasury plus the accumulated
 * `Team.treasury` delta, which alone is 0 for a new team.
 */
export function matchTreasuryOf(
  team: Pick<TeamValueRow, "raceId" | "roster" | "coaching"> & { treasury: number; startingTreasury?: number | null },
): number {
  const race = getRaceById(team.raceId);
  if (!race) return team.treasury;
  const balance = computeSpendableBalance(
    {
      startingTreasury: team.startingTreasury ?? undefined,
      treasury: team.treasury,
      roster: (Array.isArray(team.roster) ? team.roster : []) as PlayerEntry[],
      coaching: isCoachingStaff(team.coaching) ? team.coaching : DEFAULT_COACHING,
    },
    race,
  );
  return Math.max(0, balance);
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

type Side = "home" | "away";

/**
 * The book's inducement order (p. 94): the higher-value side spends its own
 * treasury FIRST; once it confirms, the lower-value side gets Δ value + what
 * the rival spent + up to 50.000 of its own treasury (`fundsForSide`). Equal
 * values: nobody spends treasury. `lowerMustWait` is true while the lower side
 * would have to wait for the higher side's confirmation.
 */
export function inducementPlanOf(
  home: TeamValueRow & { treasury: number },
  away: TeamValueRow & { treasury: number },
  opts: {
    carts: { home: readonly InducementCartItem[]; away: readonly InducementCartItem[] };
    done: { home: boolean; away: boolean };
    fielded?: { home?: FieldedJourneymen; away?: FieldedJourneymen };
  },
): { higher: Side | null; lowerMustWait: boolean; funds: { home: SideFunds; away: SideFunds } } {
  const rows = { home, away };
  const value = {
    home: currentTeamValue(home, { fielded: opts.fielded?.home }),
    away: currentTeamValue(away, { fielded: opts.fielded?.away }),
  };
  const higher: Side | null = value.home === value.away ? null : value.home > value.away ? "home" : "away";
  const spend = (side: Side) => cartCost(opts.carts[side], rows[side].raceId);
  const fundsOf = (side: Side): SideFunds => {
    const rival: Side = side === "home" ? "away" : "home";
    return fundsForSide({
      own: { value: value[side], treasury: rows[side].treasury },
      rival: { value: value[rival], treasury: rows[rival].treasury },
      // Only a CONFIRMED higher-side cart counts as the rival's spend.
      rivalSpend: higher === rival && opts.done[rival] ? spend(rival) : 0,
      ownSpend: spend(side),
    });
  };
  const lower: Side | null = higher === null ? null : higher === "home" ? "away" : "home";
  return {
    higher,
    lowerMustWait: higher !== null && lower !== null && !opts.done[higher],
    funds: { home: fundsOf("home"), away: fundsOf("away") },
  };
}

/**
 * Whether the inducement step is still open (p. 94): with different values the
 * match may only begin once the LOWER side confirmed — which itself requires the
 * higher side to have confirmed first. Equal values: nothing to wait for.
 */
export function inducementsPending(
  plan: { higher: Side | null },
  done: { home: boolean; away: boolean },
): boolean {
  if (plan.higher === null) return false;
  const lower: Side = plan.higher === "home" ? "away" : "home";
  return !done[lower] || !done[plan.higher];
}

/**
 * What a confirmed cart takes from the side's treasury (p. 94). The higher-value
 * side pays its whole cart from its treasury. The lower-value side spends the
 * free cash first (Δ value + the rival's confirmed spend) and only the rest —
 * at most the 50.000 top-up — comes out of its treasury. Equal values: nothing.
 */
export function inducementTreasuryCost(funds: SideFunds): number {
  if (funds.kind === "mayor") return funds.spent;
  if (funds.kind === "menor") {
    return Math.max(0, Math.min(funds.treasuryUsed, funds.spent - funds.delta - funds.rivalSpend));
  }
  return 0;
}
