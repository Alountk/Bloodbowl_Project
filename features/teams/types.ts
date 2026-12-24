import type { SkillId } from "./data/skills";
import type { PlayerAttribute } from "@/lib/rules/improvements";

export interface Positional {
  /** Unique within a race, e.g. "lineman" */
  key: string;
  /** Display name, e.g. "Lineman" */
  name: string;
  /** Role for UI grouping, e.g. "Lineman", "Blitzer", "Thrower" */
  role?: string;
  /** Cost in gold coins */
  cost: number;
  /** Maximum quantity allowed on a roster */
  max: number;
  /** Minimum roster quantity; defaults to 0 when absent; must never exceed max. */
  min?: number;
  /** Primary skill-access letters ⊆ {A,F,G,M,P,T}; [] renders "—". */
  accessPrimary: string[];
  /** Secondary skill-access letters ⊆ {A,F,G,M,P,T}; [] renders "—". */
  accessSecondary: string[];
  /** Movement Allowance (numeric) */
  ma: number;
  /** Strength (numeric) */
  st: number;
  /** Agility (roll target, "3+" style) */
  ag: string;
  /** Passing (roll target, "4+" style, "—" if unavailable) */
  pa: string;
  /** Armour Value ("8+" style) */
  av: string;
  /** Stable catalog ids of starting skills (see features/teams/data/skills.ts) */
  skills: SkillId[];
}

export interface Race {
  id: string;
  name: string;
  rerollCost: number;
  positionals: Positional[];
}

/** @deprecated Use PlayerEntry[] instead */
export interface RosterEntry {
  positionalKey: string;
  quantity: number;
}

export interface PlayerEntry {
  id: string;
  name: string;
  positionalKey: string;
  /**
   * True for a journeyman hired into the roster (RAU-14/RAU-52): their cost was
   * already paid IN CASH from the treasury at hire time, so the spendable
   * balance must NOT count this entry's roster cost again. Drafted entries
   * (RAU-11 hires) never set it.
   */
  hired?: boolean;
  /**
   * RAU-14: the player's experience (PE), attached server-side when a roster is
   * served to roster views (scouting, league member lists). Progression rows
   * live in the `Player` table; `pe` here is a read-only projection for display.
   */
  pe?: number;
}

/**
 * Career match statistics aggregated from the team's `MatchResult` snapshots:
 * casualties suffered (per reported victim) and MVP awards won (persisted
 * `scores.mvp` id first, else the max-`pe` fallback convention).
 */
export interface PlayerStats {
  casualties: number;
  mvp: number;
}

/**
 * Progression read model for a roster player rendered by the team detail
 * roster (BB2025 PE spending, skills, value, career stats). Owned by the
 * `Player` row; `rosterPlayerId` bridges it to the roster `PlayerEntry.id`.
 */
export interface PlayerProgressionCore {
  rosterPlayerId: string;
  pe: number;
  skills: string[];
  improvements: number;
  valueBonus: number;
  alive: boolean;
  /** RAU-12: unavailable for the team's NEXT match (a lasting-band casualty of the previous one). */
  missNextMatch: boolean;
  /** Recorded injury outcomes (rulebook bands) carried from the Player row. */
  injuries?: string[];
  /** Named attribute increases applied (e.g. `{ st: 1 }`), keyed by attribute. */
  attributeIncreases?: Partial<Record<PlayerAttribute, number>>;
  /** Points lost to permanent injuries. */
  attributeDecreases?: Partial<Record<PlayerAttribute, number>>;
  /** Career CAS/MVP aggregates from the team's MatchResult snapshots. */
  stats?: PlayerStats;
}

export interface CoachingStaff {
  rerolls: number;
  dedicatedFans: number;
  assistantCoaches: number;
  cheerleaders: number;
  apothecary: boolean;
}

export const DEFAULT_COACHING: CoachingStaff = {
  rerolls: 0,
  // BB2025: a team always begins with a Dedicated Fans characteristic of 1.
  dedicatedFans: 1,
  assistantCoaches: 0,
  cheerleaders: 0,
  apothecary: false,
};

export function isCoachingStaff(value: unknown): value is CoachingStaff {
  if (typeof value !== "object" || value === null) return false;
  const staff = value as Record<string, unknown>;
  return (
    typeof staff.rerolls === "number" &&
    typeof staff.dedicatedFans === "number" &&
    typeof staff.assistantCoaches === "number" &&
    typeof staff.cheerleaders === "number" &&
    typeof staff.apothecary === "boolean"
  );
}

export interface Team {
  id: string;
  name: string;
  raceId: string;
  roster: PlayerEntry[];
  coaching: CoachingStaff;
  /** The league this team belongs to, or null when unassigned. */
  leagueId: string | null;
  /**
   * RAU-78: the team shield's adapter-issued storage value (a `/uploads/shields/`
   * URL) rendered by `TeamEmblem` in place of the deterministic placeholder.
   * Nullable when the team has no shield. Optional because legacy API responses
   * and test fixtures omit it; the render surfaces fall back to the placeholder
   * on null AND missing (TS-6).
   */
  emblem?: string | null;
  /**
   * Post-match winnings balance in gold coins, accumulated on `Team.treasury`
   * (0 for a fresh team). The spendable balance is
   * `startingTreasury + treasury - rosterCost - coachingCost`.
   */
  treasury: number;
  /**
   * RAU-56: the treasury base this team was created with — the 1M rulebook
   * default, or the league ruleset's `startingTreasury` when the team was
   * created while joining a league. Optional because legacy API responses and
   * test fixtures omit it; the spendable-balance formula defaults to 1M.
   */
  startingTreasury?: number;
}

/** A user-owned group of teams, scoped via `ownerId`. */
export interface League {
  id: string;
  name: string;
  description: string | null;
  ownerId: string;
  createdAt: string;
}
