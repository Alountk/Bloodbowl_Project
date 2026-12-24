import type { PlayerAttribute } from "./rules/improvements";
/**
 * RAU-12 next-match availability rules (BB2025): a player who suffers a
 * LASTING injury (apaleado, grave, permanent) in a match is unavailable for
 * the team's NEXT match. Bruises never block; dead players stay dead.
 *
 * Apply order matters: when a match is applied the team's players who were
 * suspended from BEFORE this match have served their suspension, so the store
 * CLEARS every player of both teams first, THEN re-sets the newly injured —
 * a player injured in THIS match starts their suspension AFTER it, not during.
 */

/** The rulebook bands that make a player miss the NEXT match (RAU-12). */
export const LASTING_BANDS = ["apaleado", "grave", "permanent"] as const;

export type LastingBand = (typeof LASTING_BANDS)[number];

/** True when the band marks a player unavailable for the next match. */
export function isLastingBand(band: string): boolean {
  return (LASTING_BANDS as readonly string[]).includes(band);
}

/** Clear: a match was just applied — pre-existing suspensions are served. */
export function clearSuspensionUpdate(): { missNextMatch: boolean } {
  return { missNextMatch: false };
}

/** Set: a victim's persisted band marks their next-match availability. Dead
 * victims keep `missNextMatch` false (the flag is irrelevant once dead); the
 * alive flag follows the band exactly as before the suspension rules. */
export function injurySuspensionUpdate(
  band: string,
  alive: boolean,
): { missNextMatch: boolean; alive: boolean } {
  return {
    missNextMatch: isLastingBand(band),
    alive: band === "dead" ? false : alive,
  };
}

/** Niggling injuries: only a serious injury (`grave`) leaves one. */
export function nigglingCount(injuries: readonly string[] | undefined): number {
  return injuries?.filter((kind) => kind === "grave").length ?? 0;
}

/**
 * A persisted `Player.injuries` entry is `{ kind, attribute? }` (older data may
 * hold the bare kind). `attribute` is the characteristic a permanent injury cut.
 */
type InjuryEntry = string | { kind?: unknown; attribute?: unknown } | null;

export function injuryKinds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return (raw as InjuryEntry[])
    .map((entry) => (typeof entry === "string" ? entry : entry?.kind))
    .filter((kind): kind is string => typeof kind === "string");
}

const REDUCED_ATTRIBUTE: Record<string, PlayerAttribute> = { ar: "av", mv: "ma", ps: "pa", ag: "ag", st: "st" };

/** How many points each characteristic has lost to permanent injuries. */
export function attributeDecreases(raw: unknown): Partial<Record<PlayerAttribute, number>> {
  const lost: Partial<Record<PlayerAttribute, number>> = {};
  if (!Array.isArray(raw)) return lost;
  for (const entry of raw as InjuryEntry[]) {
    const attr = typeof entry === "object" ? REDUCED_ATTRIBUTE[String(entry?.attribute)] : undefined;
    if (attr) lost[attr] = (lost[attr] ?? 0) + 1;
  }
  return lost;
}
