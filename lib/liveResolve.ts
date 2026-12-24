/**
 * Pure end-of-match resolution derivations for a LIVE match (RAU-49).
 *
 * The live resolve command (`resolveLiveMatch` in `lib/liveStore.ts`) closes a
 * finished live match the way the result route closes a reported one: it rolls
 * the MJP grantees, derives the PE awards from the persisted live events
 * (TD ★3, completion ★1, caused casualty ★2, MVP ★4), validates the 6-per-team
 * MVP nominations, and mirrors the result-route snapshot shape. Everything here
 * is side-effect-free and deterministic so the server award and the client's
 * resolution summary can share the SAME derivation (D23).
 *
 * A casualty event's `side` is the VICTIM's side (LM-12/RAU-39); its ★ goes to
 * the CAUSER (`payload.causerRosterId`, on the OPPOSITE side) by the SAME rule
 * the live cards show (`eventSpp`): any injury from a block or blitz pays,
 * a foul or a crowd push only under its prayer. No causer → no award.
 */

import { eventSpp } from "@/features/leagues/liveEventLabels";
import { matchActivePrayersFromRolls } from "@/lib/rules/inducements";
import { PE_TD, PE_MVP, PE_COMPLETION } from "./rules/pe";
import { INJURY_OUTCOMES, type InjuryOutcomeKind } from "./rules/injuries";

/** One player's total PE for the match (rosterPlayerId + earned PE). */
export interface PeAward {
  rosterPlayerId: string;
  pe: number;
}

/** The minimum per-event surface the PE/casualty derivations need. */
export interface ResolveEventLike {
  kind: string;
  side: "home" | "away" | null;
  playerRosterId: string | null;
  payload: Record<string, unknown>;
}

/** The lasting injury bands that award the ★2 casualty PE (bandToDisplay bucket). */
export const LASTING_BANDS = new Set(["apaleado", "grave", "permanent", "dead"]);

/** True for a lasting band (`apaleado|grave|permanent|dead`); a bruise is not. */
export function isLastingBand(band: string): boolean {
  return LASTING_BANDS.has(band);
}

/**
 * Derives each team's per-player PE from the persisted live events, BEFORE the
 * MVP grant (the MJP +4 is added separately via `addMvpPe` so the same roll
 * stays authoritative). TD ★3 and completion ★1 go to the event's side; a
 * casualty pays its causer (the OPPOSITE side).
 *
 * RAU-13: Journeymen earn PE like any match player — they play for the team
 * that match, so a Novato's TD/completion/lasting-casualty lands in the
 * snapshot. The resolve NEVER creates a `Player` row for them (they are not on
 * the roster), so the earned PE lives only in the snapshot until the hire
 * decision carries it into their new row.
 */
export function deriveLivePeAwards(
  events: readonly ResolveEventLike[],
  prayers: ReturnType<typeof matchActivePrayersFromRolls> = { home: [], away: [] },
): { home: PeAward[]; away: PeAward[] } {
  const home = new Map<string, number>();
  const away = new Map<string, number>();
  const add = (side: "home" | "away" | null, rosterPlayerId: string, pe: number) => {
    if (side === null) return;
    const map = side === "home" ? home : away;
    map.set(rosterPlayerId, (map.get(rosterPlayerId) ?? 0) + pe);
  };

  for (const event of events) {
    switch (event.kind) {
      case "td":
        if (event.playerRosterId) add(event.side, event.playerRosterId, PE_TD);
        break;
      case "completion":
        if (event.playerRosterId) add(event.side, event.playerRosterId, PE_COMPLETION);
        break;
      case "casualty": {
        // A journeyman CAUSER earns it too — they inflicted the injury for
        // the team that match.
        const causer = event.payload.causerRosterId;
        const causerSide = event.side === "home" ? "away" : event.side === "away" ? "home" : null;
        if (typeof causer === "string" && causerSide !== null) {
          const pe = eventSpp({ kind: "casualty", payload: event.payload }, prayers[causerSide]);
          if (pe > 0) add(causerSide, causer, pe);
        }
        break;
      }
      default:
        break;
    }
  }

  const toList = (map: Map<string, number>): PeAward[] =>
    Array.from(map.entries()).map(([rosterPlayerId, pe]) => ({ rosterPlayerId, pe }));
  return { home: toList(home), away: toList(away) };
}

/**
 * Adds the MJP grantee's +4 PE to a team's awards (upsert). The grantee is
 * ALWAYS owed at least the 4 PE even when they recorded no action (mirrors the
 * result route's `computeTeamPeAwards`). RAU-13: the grantee may be a
 * Journeyman — they play for the team that match, so they are MVP-eligible and
 * their +4 lands in the snapshot like any match player's.
 */
export function addMvpPe(awards: readonly PeAward[], grantee: string): PeAward[] {
  const byId = new Map(awards.map((a) => [a.rosterPlayerId, a.pe]));
  byId.set(grantee, (byId.get(grantee) ?? 0) + PE_MVP);
  return Array.from(byId.entries()).map(([rosterPlayerId, pe]) => ({ rosterPlayerId, pe }));
}

/**
 * A casualty victim derived from a persisted casualty event: the victim's side,
 * rosterPlayerId and the SERVER-DERIVED band (persisted at confirm time, never
 * re-rolled). Mirrors the result route's `ResolvedCasualty` snapshot shape.
 */
export interface LiveCasualtyVictim {
  team: "home" | "away";
  rosterPlayerId: string;
  band: string;
  /** The characteristic a permanent injury reduced. */
  attribute?: string;
}

/** Collects the casualties from the live events (band already server-derived).
 * RAU-13: a Journeyman VICTIM IS included — the snapshot documents the match,
 * and the hire flow reads it to carry their injuries into the new `Player`
 * row. `persistResolveCasualties` still skips them at resolve (no row exists
 * for a synthetic id yet).
 *
 * A player can appear in MULTIPLE casualty events of the same match (the
 * resolution wizard can record the same victim twice). The collection is keyed
 * by `rosterPlayerId` in the resolution modal AND the injuries are persisted
 * per player, so it DEDUPES per (team, player) keeping the MOST SEVERE band
 * (`INJURY_OUTCOMES` order) — a double "apaleado" is one injury, not two, and
 * never a duplicate React key. First-seen order is preserved. */
export function casualtyVictimsFromEvents(
  events: readonly ResolveEventLike[],
): LiveCasualtyVictim[] {
  const severityOf = (band: string): number =>
    INJURY_OUTCOMES.indexOf(band as InjuryOutcomeKind);
  const best = new Map<string, LiveCasualtyVictim>();
  for (const event of events) {
    if (event.kind !== "casualty" || event.side == null || !event.playerRosterId) continue;
    const band = event.payload.band;
    if (typeof band !== "string") continue;
    const key = `${event.side}:${event.playerRosterId}`;
    const prev = best.get(key);
    if (!prev || severityOf(band) > severityOf(prev.band)) {
      const attribute = event.payload.permanentAttribute;
      best.set(key, {
        team: event.side,
        rosterPlayerId: event.playerRosterId,
        band,
        ...(typeof attribute === "string" ? { attribute } : {}),
      });
    }
  }
  return [...best.values()];
}

/**
 * Validates a team's six MJP nominations: exactly 6 DISTINCT ids (duplicates
 * and foreign ids are rejected). The eligibility sets are a side's roster ids
 * PLUS its fielded Journeyman ids (RAU-13: a Novato is MVP-eligible like any
 * match player) — the liveStore callers build them from the team roster and
 * the persisted `LiveMatch.journeymen`. Returns an error message (the i18n key
 * fragment) or null when valid.
 */
export function validateMvpNominations(
  rawHome: unknown,
  rawAway: unknown,
  homeRosterIds: ReadonlySet<string>,
  awayRosterIds: ReadonlySet<string>,
): string | null {
  const check = (raw: unknown, rosterIds: ReadonlySet<string>): string | null => {
    if (!Array.isArray(raw) || raw.length !== 6) return "mvp.six";
    const seen = new Set<string>();
    for (const nomination of raw) {
      if (typeof nomination !== "string" || nomination.length === 0) return "mvp.ids";
      if (seen.has(nomination)) return "mvp.duplicate";
      seen.add(nomination);
      if (!rosterIds.has(nomination)) return "mvp.foreign";
    }
    return null;
  };
  return check(rawHome, homeRosterIds) ?? check(rawAway, awayRosterIds);
}

/**
 * RAU-51: validates ONE side's six MJP nominations — exactly 6 DISTINCT ids
 * belonging to that side's eligible players (`rosterIds` = roster ∪ fielded
 * Journeymen, RAU-13) — PLUS the RAU-12 availability guard: every nominee must
 * be alive and not suspended for the next match (`availability` is the side's
 * Player rows keyed by rosterPlayerId; a roster entry or Journeyman WITHOUT a
 * lazy Player row counts as available, mirroring `mergeRosterPlayers`). Returns
 * an error-message fragment or null when valid.
 */
export function validateSingleMvpNomination(
  raw: unknown,
  rosterIds: ReadonlySet<string>,
  availability?: ReadonlyMap<string, { alive: boolean; missNextMatch: boolean }>,
): string | null {
  if (!Array.isArray(raw) || raw.length !== 6) return "mvp.six";
  const seen = new Set<string>();
  for (const nomination of raw) {
    if (typeof nomination !== "string" || nomination.length === 0) return "mvp.ids";
    if (seen.has(nomination)) return "mvp.duplicate";
    seen.add(nomination);
    if (!rosterIds.has(nomination)) return "mvp.foreign";
    const player = availability?.get(nomination);
    if (player && (!player.alive || player.missNextMatch)) return "mvp.unavailable";
  }
  return null;
}

/** One side of a persisted `MatchResult.scores` snapshot (minimum surface for
 * the hire-time carry-over). */
export interface SnapshotSideLike {
  pe?: { rosterPlayerId: string; pe: number }[] | null;
  casualties?: { team?: string; rosterPlayerId?: string; outcome?: { kind?: string } }[] | null;
}

/**
 * The PE a Journeyman EARNED during the match and the injury bands they
 * SUFFERED, read from the persisted `MatchResult` snapshot (the resolve already
 * wrote it — the single source of truth at hire time, RAU-13). PE covers the
 * TD/completion/lasting-casualty awards plus the MJP +4 when granted; injuries
 * are every casualty band where they were the victim (mirrors
 * `persistCasualtyOutcomes`'s `{ kind }` records).
 */
export function journeymanSnapshotEarned(
  side: SnapshotSideLike | null | undefined,
  journeymanId: string,
): { pe: number; injuries: string[] } {
  const pe = side?.pe?.find((a) => a.rosterPlayerId === journeymanId)?.pe ?? 0;
  const injuries: string[] = [];
  for (const casualty of side?.casualties ?? []) {
    if (casualty.rosterPlayerId !== journeymanId) continue;
    if (typeof casualty.outcome?.kind === "string") injuries.push(casualty.outcome.kind);
  }
  return { pe, injuries };
}

/**
 * The PE a Journeyman EARNED during the match + the injury bands they SUFFERED,
 * derived directly from the LIVE EVENTS (the WIZARD hire runs at step 5, BEFORE
 * the close writes the `MatchResult` snapshot — so the events + the revealed MVP
 * grantees are the single source of truth at hire time). PE covers the
 * TD/completion/lasting-casualty awards plus the MJP +4 when the reveal granted
 * it; injuries are every casualty band where they were the victim.
 */
export function journeymanMatchEarned(
  events: readonly ResolveEventLike[],
  side: "home" | "away",
  mvp: { home: string | null; away: string | null } | null,
  journeymanId: string,
  prayers?: ReturnType<typeof matchActivePrayersFromRolls>,
): { pe: number; injuries: string[] } {
  const derived = deriveLivePeAwards(events, prayers)[side];
  const earned = derived.find((a) => a.rosterPlayerId === journeymanId)?.pe ?? 0;
  const mvpPe = mvp?.[side] === journeymanId ? PE_MVP : 0;
  const injuries = casualtyVictimsFromEvents(events)
    .filter((c) => c.team === side && c.rosterPlayerId === journeymanId)
    .map((c) => c.band);
  return { pe: earned + mvpPe, injuries };
}
