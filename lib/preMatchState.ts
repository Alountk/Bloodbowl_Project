/**
 * What version 2 matches add to the `LiveMatch.preMatch` JSON (match-flow-v2):
 * each coach's 1D3 fan die (R1) and line-up check (R12). Pure; the dice toss
 * rules stay in `lib/rules/preMatch.ts`, whose writes keep these fields.
 */
import { parsePreMatch, type PersistedPreMatch, type PreMatchResult } from "./rules/preMatch";

type Side = "home" | "away";

export interface PreMatchState extends PersistedPreMatch {
  /** Each coach's 1D3 for the fan factor; absent until one is recorded. */
  fanDice?: { home: number | null; away: number | null };
  /** Each coach's line-up check; absent until one is recorded. */
  playersChecked?: { home: boolean; away: boolean };
}

const fanDie = (value: unknown): number | null => (value === 1 || value === 2 || value === 3 ? value : null);

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** `parsePreMatch` plus the version 2 fields. */
export function parsePreMatchState(value: unknown): PreMatchState | null {
  const parsed: PreMatchState | null = parsePreMatch(value);
  if (!parsed) return null;
  const { fanDice, playersChecked } = recordOf(value);
  if (fanDice !== undefined) {
    const raw = recordOf(fanDice);
    parsed.fanDice = { home: fanDie(raw.home), away: fanDie(raw.away) };
  }
  if (playersChecked !== undefined) {
    const raw = recordOf(playersChecked);
    parsed.playersChecked = { home: raw.home === true, away: raw.away === true };
  }
  return parsed;
}

/** Records ONE side's fan die. A recorded die never changes. */
export function recordFanDie(preMatch: PreMatchState, side: Side, value: number): PreMatchResult {
  if (fanDie(value) == null) return { ok: false, error: "Invalid pre-match die" };
  const fanDice = preMatch.fanDice ?? { home: null, away: null };
  if (fanDice[side] != null) return { ok: false, error: "Pre-match die already recorded" };
  const next: PreMatchState = { ...preMatch, fanDice: { ...fanDice, [side]: value } };
  return { ok: true, tie: false, next };
}

/** Records that ONE coach has checked their line-up. */
export function recordLineupCheck(preMatch: PreMatchState, side: Side): PreMatchResult {
  const checked = preMatch.playersChecked ?? { home: false, away: false };
  if (checked[side]) return { ok: false, error: "Line-up already checked" };
  const next: PreMatchState = { ...preMatch, playersChecked: { ...checked, [side]: true } };
  return { ok: true, tie: false, next };
}

/** The server's kickoff fan die is a D6 read as a D3; this is the face that
 * reads back as the coach's D3. */
export const d6OfFanDie = (die: number): number => die * 2;
