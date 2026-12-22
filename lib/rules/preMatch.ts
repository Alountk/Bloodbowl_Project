import { weatherFromRoll, type WeatherEffect } from "./weather";

/**
 * The real match's pre-match dice (rulebook, as the demo wizard models them):
 * each coach rolls THEIR OWN 1D6 for the weather (the 2D6 sum sets it) and 1D6
 * for the kick toss; the toss winner chooses who kicks and the OTHER team
 * receives and plays turn 1. Pure and persistence-free: the store reads/writes
 * the `LiveMatch.preMatch` JSON through these functions.
 *
 * A later rules option may let the server roll for both coaches; the manual
 * mode (each coach records their die) is the book's default.
 */

type Side = "home" | "away";
export type PreMatchDieKind = "weather" | "kick";

export interface PersistedPreMatch {
  weatherDice: { home: number | null; away: number | null };
  kickDice: { home: number | null; away: number | null };
  /** The side the toss winner chose to KICK; null until chosen. */
  kicking: Side | null;
  /** How many kick-toss ties were cleared (display only). */
  kickTies?: number;
}

export type PreMatchResult =
  | { ok: true; next: PersistedPreMatch; tie: boolean }
  | { ok: false; error: string };

export function emptyPreMatch(): PersistedPreMatch {
  return { weatherDice: { home: null, away: null }, kickDice: { home: null, away: null }, kicking: null };
}

const die = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 6 ? value : null;

function pair(value: unknown): { home: number | null; away: number | null } {
  const raw = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  return { home: die(raw.home), away: die(raw.away) };
}

/** Defensive read of the persisted column: foreign shapes collapse to null. */
export function parsePreMatch(value: unknown): PersistedPreMatch | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const parsed: PersistedPreMatch = {
    weatherDice: pair(raw.weatherDice),
    kickDice: pair(raw.kickDice),
    kicking: raw.kicking === "home" || raw.kicking === "away" ? raw.kicking : null,
  };
  if (typeof raw.kickTies === "number" && Number.isInteger(raw.kickTies) && raw.kickTies > 0) {
    parsed.kickTies = raw.kickTies;
  }
  return parsed;
}

/** The side with the higher kick die, once both rolled and they differ. */
export function kickWinner(preMatch: PersistedPreMatch): Side | null {
  const { home, away } = preMatch.kickDice;
  if (home == null || away == null || home === away) return null;
  return home > away ? "home" : "away";
}

/** Records ONE side's die. A recorded die never changes; a kick-toss tie
 * clears both kick dice so the toss is rolled again. */
export function recordPreMatchDie(
  preMatch: PersistedPreMatch,
  side: Side,
  kind: PreMatchDieKind,
  value: number,
): PreMatchResult {
  if (die(value) == null) return { ok: false, error: "Invalid pre-match die" };
  if (kind === "kick" && preMatch.kicking != null) {
    return { ok: false, error: "The kick toss is already decided" };
  }
  const field = kind === "weather" ? "weatherDice" : "kickDice";
  if (preMatch[field][side] != null) return { ok: false, error: "Pre-match die already recorded" };

  const dice = { ...preMatch[field], [side]: value };
  const next: PersistedPreMatch = { ...preMatch, [field]: dice };
  if (kind === "kick" && dice.home != null && dice.home === dice.away) {
    return {
      ok: true,
      tie: true,
      next: { ...next, kickDice: { home: null, away: null }, kickTies: (preMatch.kickTies ?? 0) + 1 },
    };
  }
  return { ok: true, tie: false, next };
}

/** The toss winner chooses which side kicks (the other receives). */
export function chooseKicking(preMatch: PersistedPreMatch, side: Side, kicking: Side): PreMatchResult {
  if (preMatch.kicking != null) return { ok: false, error: "The kick toss is already decided" };
  const winner = kickWinner(preMatch);
  if (winner == null) return { ok: false, error: "The kick toss is not decided yet" };
  if (winner !== side) return { ok: false, error: "Only the toss winner chooses" };
  return { ok: true, tie: false, next: { ...preMatch, kicking } };
}

/** The weather the two weather dice set (2D6 sum), or null until both rolled. */
export function preMatchWeather(preMatch: PersistedPreMatch): WeatherEffect | null {
  const { home, away } = preMatch.weatherDice;
  return home == null || away == null ? null : weatherFromRoll(home + away);
}

/** Both weather dice rolled and the kicker chosen: nothing left before kickoff. */
export function preMatchComplete(preMatch: PersistedPreMatch | null | undefined): boolean {
  if (!preMatch) return false;
  return preMatchWeather(preMatch) != null && preMatch.kicking != null;
}
