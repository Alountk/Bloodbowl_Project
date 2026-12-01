import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/devGuard";
import { maybeCloseLeague } from "@/lib/standings";
import {
  preMatchFanFactor,
  rollPostMatchFanFactor,
  resolveInjury,
  computeWinnings,
  MIN_ATTENDANCE_FAN_FACTOR,
  MAX_ATTENDANCE_FAN_FACTOR,
  type MatchOutcome,
} from "@/lib/rules";
import {
  scoresMatchReportedTotals,
  deriveWinnerId,
  computeMvpGrantee,
  computeTeamPeAwards,
  computePettyCash,
  computeTeamTv,
  resolveCasualtyOutcomes,
  type ResultPlayerAction,
  type CasualtyVictim,
  type ResolvedCasualty,
} from "@/lib/result";
import { rollD3, rollD6, rollD16 } from "@/lib/random";
import { clearSuspensionUpdate, injurySuspensionUpdate } from "@/lib/playerInjuries";
import { ensurePlayersForTeam } from "@/lib/players";
import { isJourneymanId } from "@/lib/journeymen";
import { buildInducementSnapshot } from "@/lib/liveStore";
import type { InducementSnapshot, InducementSnapshotSide } from "@/lib/liveStore";
import { getRaceById } from "@/features/teams/data/races";
import {
  computeRosterCostFromPlayers,
  computeCoachingCost,
} from "@/features/teams/roster";
import {
  isCoachingStaff,
  DEFAULT_COACHING,
  type CoachingStaff,
  type PlayerEntry,
} from "@/features/teams/types";
import { parseMvpDraws, parseResolutionState, resolutionBegun } from "@/lib/liveMatch";

/**
 * Sentinel thrown inside the result `$transaction` when the legacy per-side
 * resolution wizard has already BEGUN for the fixture (slice F fix C): its
 * steps commit incremental mutations (treasury +winnings, dedicatedFans,
 * injuries[] appends) that a result load would double-apply. Mapped to a 409
 * (never a 500, never a partial write — the throw aborts the transaction).
 */
class ResolutionStartedError extends Error {
  constructor() {
    super("match resolution already started");
  }
}

/** A side drew while the report was being saved: it must be rebuilt. */
class DrawChangedError extends Error {}

interface TeamResultBody {
  score: number;
  heldBall: boolean;
  players: ResultPlayerAction[];
  /** Direct MVP selection (RAU-122); null on the legacy nominations path. */
  grantee: string | null;
  nominations: string[];
  casualties: CasualtyVictim[];
  // Wizard FF/rolls (RAU-122, all null on the legacy payload).
  ff: number | null;
  fanRoll: number | null;
  injuryRoll: (number | undefined)[] | null;
  permanentRoll: (number | undefined)[] | null;
}

/** Reads a finite number, else null (malformed payloads degrade, never throw). */
function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Reads a finite pre-match ATTENDANCE fan factor (`1D3 + dedicated fans`,
 * 2..10), else null. An out-of-range value — missing, non-numeric, 0, negative
 * or absurd — is treated as ABSENT so the caller falls back to its own rolled
 * value (POST) or persisted snapshot (PUT). An impossible attendance factor is
 * never trusted: on a correction it would otherwise recompute winnings from a
 * value the rules can never produce.
 */
function attendanceFfOrNull(value: unknown): number | null {
  const ff = numberOrNull(value);
  if (ff === null) return null;
  return ff >= MIN_ATTENDANCE_FAN_FACTOR && ff <= MAX_ATTENDANCE_FAN_FACTOR ? ff : null;
}

/** One side's total from a recorded `fan_factor` event payload, else null. */
function recordedAttendanceFf(payload: unknown, side: "home" | "away"): number | null {
  const sides = payload as Partial<Record<typeof side, { total?: unknown }>> | null | undefined;
  return attendanceFfOrNull(sides?.[side]?.total);
}

/**
 * Reads a number array, else null. A non-numeric entry (the `null` a sparse JSON
 * array serializes to) becomes an `undefined` HOLE, so the array keeps its LENGTH
 * and POSITIONS: the per-index `?? rollD16()` / `?? rollD6()` fallbacks then roll
 * the unset slot instead of later values shifting down onto the wrong victim
 * (RAU-122 s3b corrective). Dense numeric arrays parse exactly as before.
 */
function numberArrayOrNull(value: unknown): (number | undefined)[] | null {
  if (!Array.isArray(value)) return null;
  return value.map((n) =>
    typeof n === "number" && Number.isFinite(n) ? n : undefined,
  );
}

/**
 * RAU-122/s5a FIX-3: a correction's wizard-INPUT keys merge over the prior
 * snapshot. The COMPUTED fields (`score`, `winnings`, `postFf`, `casualties`,
 * `pe`) are replaced by the correction; an input key the payload omits must
 * PRESERVE the previously persisted value instead of overwriting it with
 * null/absent. Rolls are grouped by the VICTIM's team (not the reporting side),
 * so one side's resolved list is legitimately empty when the other side caused
 * its casualties: keep the prior rolls only when the correction resolves NONE.
 */
function mergeRolls(next: number[], prior: number[] | undefined): number[] {
  if (next.length === 0 && prior != null && prior.length > 0) return prior;
  return next;
}

/** Parses one side's inducement snapshot ({ budget, cards }); null when absent/malformed. */
function parseInducements(raw: unknown): InducementSnapshot | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as { home?: unknown; away?: unknown };
  if (!("home" in value) && !("away" in value)) return null;
  const side = (s: unknown): InducementSnapshotSide | null => {
    const candidate = s as Partial<InducementSnapshotSide> | null | undefined;
    if (!candidate || typeof candidate.budget !== "number" || !Array.isArray(candidate.cards)) {
      return null;
    }
    // RAU-122/s4c: a NON-LIVE acta sends a budget-only snapshot — the money spent
    // per team with no cart lines to name (`cards: []`). A present budget is the
    // signal that inducements were recorded, so it persists even when empty; the
    // live cart path (real cards) is unchanged. Only a genuinely absent/malformed
    // side stays null, so legacy rows invent no key.
    const cards = candidate.cards.filter((card) => card?.name && card.count > 0);
    return { budget: candidate.budget, cards };
  };
  return { home: side(value.home), away: side(value.away) };
}

/** Parses the team's reported casualty victims ({team, rosterPlayerId}).
 * RAU-13 defensive: a crafted journeyman id is dropped — the form can only
 * reference REAL roster players, and a Novato's injury never persists. */
function parseCasualties(raw: unknown): CasualtyVictim[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is Record<string, unknown> => typeof c === "object" && c !== null)
    .map((c) => ({
      team: c.team === "home" || c.team === "away" ? c.team : null,
      rosterPlayerId: typeof c.rosterPlayerId === "string" ? c.rosterPlayerId : null,
    }))
    .filter((c): c is CasualtyVictim => c.team !== null && c.rosterPlayerId !== null)
    .filter((c) => !isJourneymanId(c.rosterPlayerId));
}

function asPlayerActions(raw: unknown): ResultPlayerAction[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (p): p is Record<string, unknown> =>
        typeof p === "object" && p !== null && typeof p.rosterPlayerId === "string",
    )
    // RAU-13 defensive: a journeyman id cannot earn PE through the form — the
    // form references roster players only, and a Novato never gets PE.
    .filter((p) => !isJourneymanId(p.rosterPlayerId as string))
    .map((p) => ({
      rosterPlayerId: p.rosterPlayerId as string,
      tds: typeof p.tds === "number" ? p.tds : 0,
      casualties: typeof p.casualties === "number" ? p.casualties : 0,
      completions: typeof p.completions === "number" ? p.completions : 0,
      interceptions: typeof p.interceptions === "number" ? p.interceptions : 0,
      fouls: typeof p.fouls === "number" ? p.fouls : 0,
      throwTeamMates: typeof p.throwTeamMates === "number" ? p.throwTeamMates : 0,
      landedSafe: typeof p.landedSafe === "number" ? p.landedSafe : 0,
    }));
}

/** `drawnMvp` is the server-side closing-phase draw: when present it IS the
 * grantee (journeymen included) and whatever the client sent is ignored. */
function parseTeamResult(
  raw: unknown,
  drawnMvp?: string,
  savedMvp?: string,
): TeamResultBody | null {
  if (typeof raw !== "object" || raw === null) return null;
  const team = raw as Record<string, unknown>;
  const score = team.score;
  // RAU-122: `neverHeld` (wizard) inverts to `heldBall`; otherwise the client
  // `ballHeld` wins, falling back to the legacy `heldBall`.
  const neverHeld = typeof team.neverHeld === "boolean" ? team.neverHeld : null;
  const heldBall =
    neverHeld !== null
      ? !neverHeld
      : typeof team.ballHeld === "boolean"
        ? team.ballHeld
        : team.heldBall;
  if (typeof score !== "number" || typeof heldBall !== "boolean") return null;
  const players = asPlayerActions(team.players);
  const mvp = team.mvp as Record<string, unknown> | undefined;
  const nominations = Array.isArray(mvp?.nominations)
    ? (mvp.nominations as unknown[])
        .filter((n): n is string => typeof n === "string")
        // RAU-13 defensive: a journeyman can never be the MJP grantee.
        .filter((n) => !isJourneymanId(n))
    : [];
  // RAU-122 MVP rule: a non-empty valid `grantee` wins; a present-but-invalid
  // (empty/journeyman) grantee is rejected (400); an ABSENT grantee requires
  // exactly six legacy nominations (random-MVP stays out of scope).
  const grantee = drawnMvp ?? (typeof mvp?.grantee === "string" ? mvp.grantee : null);
  if (drawnMvp !== undefined) {
    // Already validated when it was drawn.
  } else if (grantee != null) {
    // A correction may keep a journeyman who is already the saved MVP (a
    // closing-phase draw can pick one); it can never hand it to another.
    if (grantee === "" || (isJourneymanId(grantee) && grantee !== savedMvp)) return null;
  } else if (nominations.length !== 6) {
    return null;
  }
  return {
    score,
    heldBall,
    players,
    grantee,
    nominations,
    casualties: parseCasualties(team.casualties),
    ff: attendanceFfOrNull(team.ff),
    fanRoll: numberOrNull(team.fanRoll),
    injuryRoll: numberArrayOrNull(team.injuryRoll),
    permanentRoll: numberArrayOrNull(team.permanentRoll),
  };
}

function coachingOf(team: { coaching?: unknown }): CoachingStaff {
  const coaching = team.coaching as unknown;
  return isCoachingStaff(coaching) ? coaching : DEFAULT_COACHING;
}

function dedicatedFansOf(team: { coaching?: unknown }): number {
  return coachingOf(team).dedicatedFans;
}

function raceTvParts(team: {
  raceId: string;
  roster: unknown;
  coaching: unknown;
  players: readonly { valueBonus: number }[];
}): { rosterCost: number; coachingCost: number; valueBonus: number } {
  const race = getRaceById(team.raceId);
  const roster = Array.isArray(team.roster) ? (team.roster as PlayerEntry[]) : [];
  const valueBonus = (team.players ?? []).reduce((total, p) => total + (p.valueBonus ?? 0), 0);
  if (!race) return { rosterCost: 0, coachingCost: 0, valueBonus };
  return {
    rosterCost: computeRosterCostFromPlayers(race, roster),
    coachingCost: computeCoachingCost(race, coachingOf(team)),
    valueBonus,
  };
}

/** Minimal Player write surface used by `persistCasualtyOutcomes`. */
type PlayerPersistenceTx = {
  findMany(args: Record<string, unknown>): Promise<
    { teamId: string; rosterPlayerId: string; injuries: unknown; alive: boolean }[]
  >;
  updateMany(args: Record<string, unknown>): Promise<unknown>;
};

/**
 * Appends each resolved casualty's injury band to the victim's Player row,
 * marking the victim dead when the outcome is Muerto and flagging a lasting
 * band (apaleado/grave/permanent) as unavailable for the NEXT match (RAU-12).
 * Runs inside the result `$transaction`. Behaviour mirrors
 * `ensurePlayersForTeam`'s skip-unknown: a victim with no backfilled Player row
 * is skipped, an already-dead Player is skipped (no revive / re-append), and
 * duplicate victim ids are applied once. The caller CLEARS both teams'
 * pre-existing suspension flags BEFORE invoking this (a player injured in THIS
 * match starts their suspension after it, not during).
 */
async function persistCasualtyOutcomes(
  player: PlayerPersistenceTx,
  teamIdFor: (role: "home" | "away") => string,
  resolved: readonly ResolvedCasualty[],
): Promise<void> {
  const deduped = Array.from(
    new Map(resolved.map((c) => [`${c.team}:${c.rosterPlayerId}`, c])).values(),
  );
  if (deduped.length === 0) return;
  const existing = await player.findMany({
    where: {
      OR: deduped.map((c) => ({ teamId: teamIdFor(c.team), rosterPlayerId: c.rosterPlayerId })),
    },
  });
  const rowByKey = new Map(existing.map((row) => [`${row.teamId}:${row.rosterPlayerId}`, row]));
  for (const c of deduped) {
    const teamId = teamIdFor(c.team);
    const row = rowByKey.get(`${teamId}:${c.rosterPlayerId}`);
    if (!row) continue; // unknown roster id — not backfilled → skip
    if (!row.alive) continue; // already dead → skip (no revive / re-append)
    const injuries = Array.isArray(row.injuries) ? row.injuries : [];
    await player.updateMany({
      where: { teamId, rosterPlayerId: c.rosterPlayerId },
      data: {
        // RAU-122: a permanent band records the attribute reduced by the 1D6.
        injuries: [
          ...injuries,
          { kind: c.outcome.kind, ...(c.outcome.attribute ? { attribute: c.outcome.attribute } : {}) },
        ] as never,
        ...injurySuspensionUpdate(c.outcome.kind, row.alive),
      },
    });
  }
}

/** Resolves every reported victim (RAU-122): client 1D16/permanent rolls when
 * supplied (aligned per side), server rolls otherwise. Returns the resolved
 * casualties plus the per-side rolls the extended snapshot stores for prefill. */
function resolveReportedCasualties(
  home: TeamResultBody,
  away: TeamResultBody,
): {
  resolved: ResolvedCasualty[];
  home: { injuryRoll: number[]; permanentRoll: number[] };
  away: { injuryRoll: number[]; permanentRoll: number[] };
} {
  const victims: CasualtyVictim[] = [...home.casualties, ...away.casualties];
  // Each victim keeps its causing team's client rolls. `permanentRoll` is
  // compressed to the permanent victims the client knew about, so a casualty the
  // server rolls never consumes one of those dice.
  const reported = [home, away].flatMap((team) => {
    let next = 0;
    return team.casualties.map((_, i) => {
      const client = team.injuryRoll?.[i];
      const injuryRoll = client ?? rollD16();
      const permanent = resolveInjury(injuryRoll, 0).kind === "permanent";
      const clientPermanent =
        permanent && client !== undefined ? team.permanentRoll?.[next++] : undefined;
      return { injuryRoll, permanent, clientPermanent };
    });
  });
  const injuryRolls = reported.map((roll) => roll.injuryRoll);
  const permanentRolls: number[] = [];
  const side = {
    home: { injuryRoll: [] as number[], permanentRoll: [] as number[] },
    away: { injuryRoll: [] as number[], permanentRoll: [] as number[] },
  };
  victims.forEach((victim, i) => {
    side[victim.team].injuryRoll.push(injuryRolls[i]);
    if (!reported[i].permanent) return;
    const permanentRoll = reported[i].clientPermanent ?? rollD6();
    permanentRolls.push(permanentRoll);
    side[victim.team].permanentRoll.push(permanentRoll);
  });
  return { resolved: resolveCasualtyOutcomes(victims, injuryRolls, permanentRolls), ...side };
}

/**
 * POST /api/leagues/[id]/fixtures/[fixtureId]/result
 * Loads a match result. Authorized callers are the league owner (admin), a
 * `leagues.manage` holder (developer/admin), or either fixture captain (owner
 * of the home/away team); an authenticated non-participant receives 404
 * (no-leak). The route validates that each team's
 * per-player TD credits sum to its reported score (400 otherwise) and, in ONE
 * transaction, persists the fixture scores + derived winner, the report record
 * (weather, scoreboard snapshot incl. per-team winnings and MVP grantees, petty
 * cash), each team's winnings to the
 * treasury, post-match fan factor, per-player PE (incl. the MJP 4-PE grant),
 * and each reported casualty's server-resolved 1D16 injury persisted on the
 * victim's Player row (`injuries[]` appended, `alive:false` on death, and a
 * lasting band — apaleado/grave/permanent — flagged `missNextMatch` after
 * clearing both teams' served suspensions, RAU-12)
 * (bb2025-rules R5). A fixture already played or
 * forfeited returns 409 with no re-award (idempotency).
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; fixtureId: string }> },
) {
  const { id, fixtureId } = await params;
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const fixture = await prisma.fixture.findFirst({
    where: { id: fixtureId },
    include: {
      league: { select: { id: true, status: true, ownerId: true } },
      homeTeam: {
        select: {
          id: true,
          userId: true,
          raceId: true,
          roster: true,
          coaching: true,
          treasury: true,
          players: { select: { rosterPlayerId: true, valueBonus: true } },
        },
      },
      awayTeam: {
        select: {
          id: true,
          userId: true,
          raceId: true,
          roster: true,
          coaching: true,
          treasury: true,
          players: { select: { rosterPlayerId: true, valueBonus: true } },
        },
      },
      // D20: when a live match exists, the result transaction appends the
      // home+away mvp events to its LiveEvent list and bumps the row seq.
      // LM-30/S3: the select also carries the live row's persisted inducement
      // cart so the close snapshot can resolve the per-side inducements.
      liveMatch: {
        select: {
          id: true,
          status: true,
          pendingResolution: true,
          // The pre-match attendance roll a finished live match reports.
          events: {
            where: { kind: "fan_factor" },
            orderBy: { seq: "desc" },
            take: 1,
            select: { payload: true },
          },
          half: true,
          turnNumber: true,
          finishedAt: true,
          inducements: true,
        },
      },
    },
  });
  if (!fixture || fixture.leagueId !== id) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  // RAU-40: a finished league is definitive — no result may be loaded or
  // corrected (the stored champion is final). Reject BEFORE the fixture-level
  // "already has a result" check so the league state is reported, not the fixture.
  if (fixture.league.status === "finished") {
    return NextResponse.json({ error: "League is finished" }, { status: 409 });
  }
  if (fixture.league.status !== "started") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const isAdmin = fixture.league.ownerId === userId;
  const isCaptain =
    fixture.homeTeam.userId === userId || fixture.awayTeam.userId === userId;
  // Admin/captain, or a `leagues.manage` holder (developer/admin). A failed
  // check maps to 404 so a plain user cannot tell a foreign fixture from a
  // missing one (no existence leak).
  if (!isAdmin && !isCaptain) {
    const guard = await requirePermission("leagues.manage");
    if (!guard.ok) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
  }

  if (fixture.winnerId != null || fixture.homeScore != null || fixture.awayScore != null) {
    return NextResponse.json(
      { error: "This fixture already has a result" },
      { status: 409 },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (typeof rawBody !== "object" || rawBody === null) {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  const raw = rawBody as Record<string, unknown>;
  // Closing phase: once either team of a finished live match has drawn its MVP,
  // the report waits for BOTH and uses those server-side draws. With no draw at
  // all the classic report wizard, which has no draw step, works as before.
  const finishedLive = fixture.liveMatch?.status === "finished";
  const draws = parseMvpDraws(finishedLive ? fixture.liveMatch?.pendingResolution : null);
  if (Boolean(draws.home) !== Boolean(draws.away)) {
    return NextResponse.json({ error: "Both teams must draw their MVP first" }, { status: 409 });
  }
  const closingPhase = draws.home !== null && draws.away !== null;
  const home = parseTeamResult(raw.home, draws.home?.playerId);
  const away = parseTeamResult(raw.away, draws.away?.playerId);
  if (!home || !away) {
    return NextResponse.json({ error: "Invalid result payload" }, { status: 400 });
  }
  if (!scoresMatchReportedTotals(home.players, home.score, away.players, away.score)) {
    return NextResponse.json(
      { error: "Per-player touchdowns must equal the reported score" },
      { status: 400 },
    );
  }

  const homeTeamId = fixture.homeTeam.id;
  const awayTeamId = fixture.awayTeam.id;
  const winnerId = deriveWinnerId(home.score, away.score, homeTeamId, awayTeamId);

  // RAU-122: winnings use the FINAL input FF as-is (no 1D3); a legacy payload
  // without FF falls back to the server-rolled pre-match attendance factor.
  // The closing phase reports the recorded pre-match roll; the client or a
  // server roll only fill in when none was recorded.
  const attendance = closingPhase ? fixture.liveMatch?.events?.[0]?.payload : undefined;
  const homeFf = recordedAttendanceFf(attendance, "home") ?? home.ff ?? preMatchFanFactor({ roll3: rollD3(), dedicatedFans: dedicatedFansOf(fixture.homeTeam) });
  const awayFf = recordedAttendanceFf(attendance, "away") ?? away.ff ?? preMatchFanFactor({ roll3: rollD3(), dedicatedFans: dedicatedFansOf(fixture.awayTeam) });
  const homeOutcome: MatchOutcome = home.score > away.score ? "win" : home.score < away.score ? "loss" : "draw";
  const awayOutcome: MatchOutcome = away.score > home.score ? "win" : away.score < home.score ? "loss" : "draw";
  // The post-match fan-factor roll runs against the dedicated-fans ATTRIBUTE
  // (mirrors the live `resolutionFanRoll`). The server rolls it in the closing
  // phase; otherwise the client 1D6 is used as-is.
  const homeFan = rollPostMatchFanFactor({ ff: dedicatedFansOf(fixture.homeTeam), result: homeOutcome, roll6: (closingPhase ? null : home.fanRoll) ?? rollD6() });
  const awayFan = rollPostMatchFanFactor({ ff: dedicatedFansOf(fixture.awayTeam), result: awayOutcome, roll6: (closingPhase ? null : away.fanRoll) ?? rollD6() });
  const homeWinnings = computeWinnings({ ffHome: homeFf, ffAway: awayFf, ownTds: home.score, heldBall: home.heldBall });
  const awayWinnings = computeWinnings({ ffHome: awayFf, ffAway: homeFf, ownTds: away.score, heldBall: away.heldBall });

  // RAU-122: a direct `mvp.grantee` wins; the legacy 6-nomination path keeps
  // the server 1D6 (random-MVP stays out of scope).
  const homeMvp = home.grantee ?? computeMvpGrantee(home.nominations, rollD6());
  const awayMvp = away.grantee ?? computeMvpGrantee(away.nominations, rollD6());
  const homeAwards = computeTeamPeAwards(home.players, homeMvp);
  const awayAwards = computeTeamPeAwards(away.players, awayMvp);

  // Client 1D16 / permanent 1D6 when supplied; server rolls otherwise.
  const { resolved: resolvedCasualties, home: homeRolls, away: awayRolls } =
    resolveReportedCasualties(home, away);
  const homeTeamVictims = resolvedCasualties.filter((c) => c.team === "home");
  const awayTeamVictims = resolvedCasualties.filter((c) => c.team === "away");

  const homeParts = raceTvParts(fixture.homeTeam);
  const awayParts = raceTvParts(fixture.awayTeam);
  const homeTv = computeTeamTv(homeParts.rosterCost, homeParts.coachingCost, homeParts.valueBonus);
  const awayTv = computeTeamTv(awayParts.rosterCost, awayParts.coachingCost, awayParts.valueBonus);
  const pettyCash = computePettyCash(homeTv, awayTv);

  // LM-30/S3: a fixture with a LiveMatch uses the shared close-time cart
  // snapshot (parity with resolveLiveMatch/runWizardClose); a non-live wizard
  // result persists the payload's own per-side inducements (RAU-122).
  const parsedInducements = parseInducements(raw.inducements);
  const inducements = fixture.liveMatch
    ? buildInducementSnapshot(fixture.liveMatch, fixture.homeTeam, fixture.awayTeam)
    : parsedInducements ?? { home: null, away: null };
  const duration = numberOrNull(raw.duration);

  // D4/RAU-122: each side's winnings + MVP grantees, plus the full wizard input
  // (FF, neverHeld, raw rolls, actions, duration) so correct mode can prefill.
  const scoreboard = {
    home: {
      score: home.score,
      // The dedicated fans before the post-match roll, to tell the change.
      fansBefore: homeFan.before,
      postFf: homeFan.after,
      winnings: homeWinnings,
      ff: homeFf,
      neverHeld: !home.heldBall,
      fanRoll: homeFan.roll6,
      injuryRoll: homeRolls.injuryRoll,
      permanentRoll: homeRolls.permanentRoll,
      actions: home.players,
      casualties: homeTeamVictims,
      pe: homeAwards,
      ...(inducements.home ? { inducements: inducements.home } : {}),
    },
    away: {
      score: away.score,
      // The dedicated fans before the post-match roll, to tell the change.
      fansBefore: awayFan.before,
      postFf: awayFan.after,
      winnings: awayWinnings,
      ff: awayFf,
      neverHeld: !away.heldBall,
      fanRoll: awayFan.roll6,
      injuryRoll: awayRolls.injuryRoll,
      permanentRoll: awayRolls.permanentRoll,
      actions: away.players,
      casualties: awayTeamVictims,
      pe: awayAwards,
      ...(inducements.away ? { inducements: inducements.away } : {}),
    },
    winnerId,
    mvp: { home: homeMvp, away: awayMvp },
    duration,
  };

  await ensurePlayersForTeam(homeTeamId, Array.isArray(fixture.homeTeam.roster) ? (fixture.homeTeam.roster as unknown as PlayerEntry[]) : []);
  await ensurePlayersForTeam(awayTeamId, Array.isArray(fixture.awayTeam.roster) ? (fixture.awayTeam.roster as unknown as PlayerEntry[]) : []);

  let updated;
  try {
    updated = await prisma.$transaction(async (tx) => {
      // Slice F fix C: the legacy per-side resolution wizard (RAU-52) commits
      // INCREMENTAL, already-applied mutations per side — treasury +winnings
      // (`resolutionWinningsSeen`), dedicatedFans (`resolutionFanRoll`),
      // injuries[] appends (`resolutionCasualtiesDone`) — guarded only by its
      // own in-tx `matchResult` check. Once ANY side has taken wizard step ≥ 1,
      // this load would pass the outer already-reported pre-check and
      // DOUBLE-APPLY them. The wizard-progress cursor is therefore re-read HERE
      // — inside this transaction, never as a read-then-write outside it — and
      // a begun wizard rejects with 409 before any mutation. (The reverse order
      // is safe: the wizard's own `matchResult` guard 409s after this commit.)
      let lockedSeq = 0;
      if (fixture.liveMatch) {
        // Lock the live row first (a no-op write): a draw now either committed
        // already, and the re-read sees it, or waits and then fails its own
        // sequence guard against the bump below.
        await tx.liveMatch.updateMany({
          where: { id: fixture.liveMatch.id },
          data: { seq: { increment: 0 } },
        });
        const progress = await tx.liveMatch.findUnique({
          where: { id: fixture.liveMatch.id },
          select: { seq: true, resolutionState: true, pendingResolution: true },
        });
        lockedSeq = progress?.seq ?? 0;
        if (resolutionBegun(parseResolutionState(progress?.resolutionState ?? null))) {
          throw new ResolutionStartedError();
        }
        const current = parseMvpDraws(finishedLive ? progress?.pendingResolution : null);
        if (JSON.stringify(current) !== JSON.stringify(draws)) {
          throw new DrawChangedError();
        }
      }
      // D20/LM-mvp: a fixture with a LiveMatch appends the home+away MJP grantee
      // `mvp` events to that LiveMatch's event list INSIDE this transaction. The
      // next seq is read as max(seq) in-tx and the row seq is bumped, so two
      // concurrent result submits can never collide on `@@unique([liveMatchId,
      // seq])` — the constraint is the double-submit arbiter (P2002 → 409 below).
      // It runs FIRST so a seq conflict aborts the whole result before any score
      // mutation commits (all writes are atomic either way). A fixture without a
      // LiveMatch (legacy/walkover) writes no mvp event.
      if (fixture.liveMatch) {
        const lm = fixture.liveMatch;
        const agg = await tx.liveEvent.aggregate({
          where: { liveMatchId: lm.id },
          _max: { seq: true },
        });
        const maxSeq = agg._max.seq ?? 0;
        const homeSeq = maxSeq + 1;
        const awaySeq = maxSeq + 2;
        // Validator refinement: the mvp feed minute is the load time — `at` =
        // `lm.finishedAt` when present, else `now`.
        const atMs = lm.finishedAt ? new Date(lm.finishedAt).getTime() : Date.now();
        await tx.liveEvent.createMany({
          data: [
            {
              liveMatchId: lm.id,
              seq: homeSeq,
              kind: "mvp",
              side: "home",
              playerRosterId: homeMvp,
              half: lm.half,
              turnNumber: lm.turnNumber,
              payload: {},
              createdAt: new Date(atMs),
            },
            {
              liveMatchId: lm.id,
              seq: awaySeq,
              kind: "mvp",
              side: "away",
              playerRosterId: awayMvp,
              half: lm.half,
              turnNumber: lm.turnNumber,
              payload: {},
              createdAt: new Date(atMs),
            },
          ],
        });
        // Bump the LiveMatch row seq past BOTH mvp seqs so the next live/result
        // transition's event (seq = row.seq + 1) never collides (D20), and
        // always past the locked value so a waiting draw fails its seq guard.
        await tx.liveMatch.updateMany({
          where: { id: lm.id },
          data: { seq: Math.max(awaySeq, lockedSeq + 1) },
        });
      }
      await tx.fixture.update({
        where: { id: fixtureId },
        data: { homeScore: home.score, awayScore: away.score, winnerId },
      });
      // RAU-40: if this was the LAST unplayed fixture of the season, the league
      // closes atomically here — status "finished" + the standings champion.
      await maybeCloseLeague(tx, id);
      const report = await tx.matchResult.create({
        data: {
          fixtureId,
          weather: typeof raw.weather === "string" ? raw.weather : null,
          scores: scoreboard as never,
          pettyCash,
          loadedBy: userId,
        },
      });
      await tx.team.update({
        where: { id: homeTeamId },
        data: { treasury: { increment: homeWinnings } },
      });
      await tx.team.update({
        where: { id: awayTeamId },
        data: { treasury: { increment: awayWinnings } },
      });
      // RAU-122: the non-live path applies the post-match dedicated-fans change
      // exactly like the live resolution (mirrors `resolutionFanRoll`).
      await tx.team.updateMany({
        where: { id: homeTeamId },
        data: { coaching: { ...coachingOf(fixture.homeTeam), dedicatedFans: homeFan.after } as never },
      });
      await tx.team.updateMany({
        where: { id: awayTeamId },
        data: { coaching: { ...coachingOf(fixture.awayTeam), dedicatedFans: awayFan.after } as never },
      });
      for (const award of homeAwards) {
        await tx.player.updateMany({
          where: { teamId: homeTeamId, rosterPlayerId: award.rosterPlayerId },
          data: { pe: { increment: award.pe } },
        });
      }
      for (const award of awayAwards) {
        await tx.player.updateMany({
          where: { teamId: awayTeamId, rosterPlayerId: award.rosterPlayerId },
          data: { pe: { increment: award.pe } },
        });
      }
      // RAU-12 clear: suspensions from BEFORE this match are served — every
      // player of both teams is available again, THEN the new lasting victims
      // below are re-flagged (order matters: a player injured in THIS match
      // starts their suspension AFTER it).
      await tx.player.updateMany({
        where: { teamId: { in: [homeTeamId, awayTeamId] } },
        data: clearSuspensionUpdate(),
      });
      await persistCasualtyOutcomes(
        tx.player as unknown as PlayerPersistenceTx,
        (role) => (role === "home" ? homeTeamId : awayTeamId),
        resolvedCasualties,
      );
      return report;
    });
  } catch (error) {
    // Slice F fix C: the legacy resolution wizard already began — reject with
    // 409 and NO mutation (the transaction aborted at the guard).
    if (error instanceof ResolutionStartedError) {
      return NextResponse.json(
        { error: "Match resolution already in progress" },
        { status: 409 },
      );
    }
    if (error instanceof DrawChangedError) {
      return NextResponse.json(
        { error: "The MVP draw changed, reload the match" },
        { status: 409 },
      );
    }
    // D20: a concurrent double-submit trips `@@unique([liveMatchId, seq])`
    // (Prisma P2002) inside the transaction — map it to a 409 so no duplicate
    // mvp write ever persists.
    if ((error as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { error: "Concurrent result load conflict" },
        { status: 409 },
      );
    }
    throw error;
  }

  return NextResponse.json({
    fixtureId,
    status: "played",
    homeScore: home.score,
    awayScore: away.score,
    winnerId,
    winnings: { home: homeWinnings, away: awayWinnings },
    pettyCash,
    resultId: updated.id,
  });
}

/** One side of a persisted correction snapshot (the merge/guard baseline). */
interface CorrectionSnapshotSide {
  score: number;
  fansBefore?: number;
  postFf?: number;
  winnings?: number;
  ff?: number;
  fanRoll?: number;
  injuryRoll?: number[];
  permanentRoll?: number[];
  actions?: ResultPlayerAction[];
  casualties?: ResolvedCasualty[];
  pe: { rosterPlayerId: string; pe: number }[];
  inducements?: { budget: number; cards: { name: string; count: number }[] } | null;
}

/** The persisted `MatchResult.scores` snapshot the correction reads as baseline. */
interface CorrectionSnapshot {
  home: CorrectionSnapshotSide;
  away: CorrectionSnapshotSide;
  mvp?: { home: string; away: string };
  duration?: number;
}

/** Bounded retry budget: one initial attempt plus two retries, never a loop. */
const MAX_TRANSACTION_ATTEMPTS = 3;

/** True when Postgres aborted a transaction on a serialization conflict. */
function isSerializationConflict(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "P2034";
}

/**
 * Runs `run` in a Serializable transaction, retrying the WHOLE transaction when
 * Postgres aborts it on a write conflict (Prisma P2034). Under Serializable two
 * overlapping corrections can no longer both read the same baseline and apply
 * the same delta; the loser is aborted and re-runs against the winner's
 * committed state. The retry is BOUNDED (`MAX_TRANSACTION_ATTEMPTS`) — no
 * unbounded loop and no sleep — and returns `{ ok: false }` when every attempt
 * conflicts, so the caller surfaces a clear failure instead of a silent partial
 * result. Non-conflict errors propagate unchanged.
 */
async function runSerializableTransaction<T>(
  run: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false }> {
  for (let attempt = 0; attempt < MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
    try {
      const value = await prisma.$transaction(run, {
        isolationLevel: "Serializable",
      });
      return { ok: true, value };
    } catch (error) {
      if (!isSerializationConflict(error)) throw error;
    }
  }
  return { ok: false };
}

/**
 * PUT /api/leagues/[id]/fixtures/[fixtureId]/result
 * Correction of a played fixture, accepted from the league admin, a
 * `leagues.manage` holder (developer/admin), OR either participant coach; a
 * foreign actor is rejected with 404 (no existence leak).
 * The correction records an audit `MatchResultCorrection` row (before/after
 * snapshot, actor, correctedAt) and re-runs the PE rules against the corrected
 * payload, applying only the positive `max(0, new - old)` deltas so PE already
 * spent is never revoked.
 */
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string; fixtureId: string }> },
) {
  const { id, fixtureId } = await params;
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const fixture = await prisma.fixture.findFirst({
    where: { id: fixtureId },
    include: {
      league: { select: { id: true, status: true, ownerId: true } },
      homeTeam: {
        select: {
          id: true,
          userId: true,
          raceId: true,
          roster: true,
          coaching: true,
          players: { select: { rosterPlayerId: true, valueBonus: true } },
        },
      },
      awayTeam: {
        select: {
          id: true,
          userId: true,
          raceId: true,
          roster: true,
          coaching: true,
          players: { select: { rosterPlayerId: true, valueBonus: true } },
        },
      },
      result: true,
    },
  });
  if (!fixture || fixture.leagueId !== id) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  // RAU-40: a finished league is definitive — no result may be loaded or
  // corrected (the stored champion is final). Reject BEFORE the fixture-level
  // "already has a result" check so the league state is reported, not the fixture.
  if (fixture.league.status === "finished") {
    return NextResponse.json({ error: "League is finished" }, { status: 409 });
  }
  if (fixture.league.status !== "started") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const isAdmin = fixture.league.ownerId === userId;
  const isCaptain =
    fixture.homeTeam.userId === userId || fixture.awayTeam.userId === userId;
  // A correction is accepted from the league admin OR either participant coach,
  // or a `leagues.manage` holder (developer/admin). A failed check maps to 404
  // (no existence leak). The privileged actor is recorded verbatim in the
  // correction audit row below.
  if (!isAdmin && !isCaptain) {
    const guard = await requirePermission("leagues.manage");
    if (!guard.ok) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
  }

  if (!fixture.result) {
    return NextResponse.json(
      { error: "This fixture has no result to correct" },
      { status: 409 },
    );
  }
  const resultId = fixture.result.id;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (typeof rawBody !== "object" || rawBody === null) {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  const raw = rawBody as Record<string, unknown>;
  const savedMvp = (fixture.result.scores as unknown as CorrectionSnapshot | null)?.mvp;
  const home = parseTeamResult(raw.home, undefined, savedMvp?.home);
  const away = parseTeamResult(raw.away, undefined, savedMvp?.away);
  if (!home || !away) {
    return NextResponse.json({ error: "Invalid result payload" }, { status: 400 });
  }
  if (!scoresMatchReportedTotals(home.players, home.score, away.players, away.score)) {
    return NextResponse.json(
      { error: "Per-player touchdowns must equal the reported score" },
      { status: 400 },
    );
  }

  const homeTeamId = fixture.homeTeam.id;
  const awayTeamId = fixture.awayTeam.id;
  const winnerId = deriveWinnerId(home.score, away.score, homeTeamId, awayTeamId);

  // Correction re-runs the PE rules; the previous awards live in the snapshot.
  // Everything BASELINE-dependent (FF fallback, previous winnings, previous PE,
  // the merged snapshot, and the treasury delta) is resolved from the
  // IN-TRANSACTION snapshot below, so the money-safety guard's inputs are read
  // atomically together under Serializable isolation.
  const homeMvp = home.grantee ?? computeMvpGrantee(home.nominations, rollD6());
  const awayMvp = away.grantee ?? computeMvpGrantee(away.nominations, rollD6());
  const homeAwards = computeTeamPeAwards(home.players, homeMvp);
  const awayAwards = computeTeamPeAwards(away.players, awayMvp);
  const sumAwards = (list: { rosterPlayerId: string; pe: number }[]) =>
    new Map(list.map((a) => [a.rosterPlayerId, a.pe]));

  // The correction re-resolves the reported victims (client 1D16/permanent 1D6
  // when supplied, server rolls otherwise).
  const { resolved: resolvedCasualties, home: homeRolls, away: awayRolls } =
    resolveReportedCasualties(home, away);
  const homeTeamVictims = resolvedCasualties.filter((c) => c.team === "home");
  const awayTeamVictims = resolvedCasualties.filter((c) => c.team === "away");

  // RAU-122/s5b F1: inducement precedence on correction — the wizard INPUT
  // (prefilled from the snapshot) wins; a payload that omits it falls back to
  // the previously persisted per-side snapshot (a correction must never DROP a
  // persisted inducement); when neither exists (legacy single-row `pettyCash`),
  // the key is omitted — no invention. The live POST path keeps its cart snapshot.
  const ind = parseInducements(raw.inducements);
  const rawHome = (raw.home ?? {}) as Record<string, unknown>;
  const rawAway = (raw.away ?? {}) as Record<string, unknown>;

  const outcome = await runSerializableTransaction(async (tx) => {
    // RAU-122/s5a FIX-4 + Serializable close: read the ENTIRE baseline INSIDE the
    // transaction. Under Serializable, Postgres aborts a conflicting correction
    // (P2034) instead of letting two overlapping corrections read the same
    // baseline; `runSerializableTransaction` re-runs this callback against the
    // winner's committed state, so the guard's inputs stay consistent.
    const fresh = await tx.fixture.findFirst({
      where: { id: fixtureId },
      include: { result: true },
    });
    const freshScores = (fresh?.result?.scores ?? {}) as unknown as CorrectionSnapshot;
    const freshResultId = fresh?.result?.id ?? resultId;
    const prevHomePe = sumAwards(freshScores?.home?.pe ?? []);
    const prevAwayPe = sumAwards(freshScores?.away?.pe ?? []);

    // RAU-122/s5a FIX-1: a correction RECOMPUTES winnings from the corrected data
    // — the input FF as-is (no 1D3), the team's own TDs, and never-held-ball —
    // instead of copying the prior report forward. The FF resolves from the
    // payload, then the IN-TX snapshot. NEVER fall back to FF 0: if EITHER side's
    // FF is unknown, `computeWinnings` (which couples both sides) cannot be
    // trusted, so BOTH sides keep their previously persisted winnings and move
    // NO money.
    const homeFf = home.ff ?? freshScores?.home?.ff;
    const awayFf = away.ff ?? freshScores?.away?.ff;
    const canRecomputeWinnings = homeFf != null && awayFf != null;
    const homeWinnings = canRecomputeWinnings
      ? computeWinnings({ ffHome: homeFf, ffAway: awayFf, ownTds: home.score, heldBall: home.heldBall })
      : freshScores?.home?.winnings;
    const awayWinnings = canRecomputeWinnings
      ? computeWinnings({ ffHome: awayFf, ffAway: homeFf, ownTds: away.score, heldBall: away.heldBall })
      : freshScores?.away?.winnings;

    // D4/RAU-122/s5a: the correction recomputes the MJP grantee (mirrors the PE
    // re-run) and RECOMPUTES winnings from the corrected payload — never the
    // prior report's copy. FIX-3: the COMPUTED fields (`score`, `winnings`,
    // `postFf`, `casualties`, `pe`) are replaced by the correction, while the
    // wizard-INPUT keys (`ff`, `neverHeld`, `fanRoll`, `injuryRoll`,
    // `permanentRoll`, `actions`, `duration`) MERGE over the IN-TX snapshot: a
    // key the payload omits preserves the previously persisted value instead of
    // nulling it. `neverHeld` is always derived from the mandatory ball-held input
    // (`heldBall`/`ballHeld`/`neverHeld`), so it is never omitted.
    const scoreboard = {
      home: {
        score: home.score,
        ...(freshScores?.home?.fansBefore != null
          ? { fansBefore: freshScores.home.fansBefore }
          : {}),
        postFf: freshScores?.home?.postFf ?? 0,
        ...(homeWinnings != null ? { winnings: homeWinnings } : {}),
        ff: homeFf,
        neverHeld: !home.heldBall,
        fanRoll: home.fanRoll != null ? home.fanRoll : freshScores?.home?.fanRoll,
        injuryRoll: mergeRolls(homeRolls.injuryRoll, freshScores?.home?.injuryRoll),
        permanentRoll: mergeRolls(homeRolls.permanentRoll, freshScores?.home?.permanentRoll),
        actions: Array.isArray(rawHome.players) ? home.players : freshScores?.home?.actions,
        ...(ind?.home != null
          ? { inducements: ind.home }
          : freshScores?.home?.inducements != null
            ? { inducements: freshScores.home.inducements }
            : {}),
        casualties: homeTeamVictims,
        pe: homeAwards,
      },
      away: {
        score: away.score,
        ...(freshScores?.away?.fansBefore != null
          ? { fansBefore: freshScores.away.fansBefore }
          : {}),
        postFf: freshScores?.away?.postFf ?? 0,
        ...(awayWinnings != null ? { winnings: awayWinnings } : {}),
        ff: awayFf,
        neverHeld: !away.heldBall,
        fanRoll: away.fanRoll != null ? away.fanRoll : freshScores?.away?.fanRoll,
        injuryRoll: mergeRolls(awayRolls.injuryRoll, freshScores?.away?.injuryRoll),
        permanentRoll: mergeRolls(awayRolls.permanentRoll, freshScores?.away?.permanentRoll),
        actions: Array.isArray(rawAway.players) ? away.players : freshScores?.away?.actions,
        ...(ind?.away != null
          ? { inducements: ind.away }
          : freshScores?.away?.inducements != null
            ? { inducements: freshScores.away.inducements }
            : {}),
        casualties: awayTeamVictims,
        pe: awayAwards,
      },
      winnerId,
      mvp: { home: homeMvp, away: awayMvp },
      duration: numberOrNull(raw.duration) ?? freshScores?.duration,
    };

    // FIX-1/FIX-2: apply a delta ONLY when BOTH the newly recomputed winnings AND
    // the previously persisted winnings are trustworthy; otherwise move ZERO.
    // A negative delta is allowed (`Team.treasury` is a signed accumulator) and
    // is NEVER clamped.
    const homeWinningsDelta =
      canRecomputeWinnings && freshScores?.home?.winnings != null
        ? homeWinnings! - freshScores.home.winnings
        : 0;
    const awayWinningsDelta =
      canRecomputeWinnings && freshScores?.away?.winnings != null
        ? awayWinnings! - freshScores.away.winnings
        : 0;
    await tx.fixture.update({
      where: { id: fixtureId },
      data: { homeScore: home.score, awayScore: away.score, winnerId },
    });
    await tx.matchResult.update({
      where: { id: freshResultId },
      data: { scores: scoreboard as never, weather: typeof raw.weather === "string" ? raw.weather : null },
    });
    await tx.matchResultCorrection.create({
      data: {
        resultId: freshResultId,
        correctedBy: userId,
        correctedAt: new Date(),
        before: freshScores as never,
        after: scoreboard as never,
      },
    });
    // RAU-122/s5a: adjust each team's treasury by the winnings delta. No floor —
    // `Team.treasury` is a signed Int accumulator, so a negative increment (a
    // correction that earns less than the prior report) is applied verbatim. A
    // ZERO delta writes nothing (no no-op money movement).
    if (homeWinningsDelta !== 0) {
      await tx.team.update({
        where: { id: homeTeamId },
        data: { treasury: { increment: homeWinningsDelta } },
      });
    }
    if (awayWinningsDelta !== 0) {
      await tx.team.update({
        where: { id: awayTeamId },
        data: { treasury: { increment: awayWinningsDelta } },
      });
    }
    const apply: { teamId: string; award: { rosterPlayerId: string; pe: number } }[] = [
      ...homeAwards.map((a) => ({ teamId: homeTeamId, award: a })),
      ...awayAwards.map((a) => ({ teamId: awayTeamId, award: a })),
    ];
    for (const { teamId, award } of apply) {
      const prev = teamId === homeTeamId ? prevHomePe.get(award.rosterPlayerId) ?? 0 : prevAwayPe.get(award.rosterPlayerId) ?? 0;
      const delta = Math.max(0, award.pe - prev);
      if (delta === 0) continue; // spent PE never revoked
      await tx.player.updateMany({
        where: { teamId, rosterPlayerId: award.rosterPlayerId },
        data: { pe: { increment: delta } },
      });
    }
    // RAU-12 clear-then-set: the corrected result is an applied match, so the
    // served suspensions from before it are cleared and the corrected lasting
    // victims re-flagged (mirrors the POST transaction).
    await tx.player.updateMany({
      where: { teamId: { in: [homeTeamId, awayTeamId] } },
      data: clearSuspensionUpdate(),
    });
    await persistCasualtyOutcomes(
      tx.player as unknown as PlayerPersistenceTx,
      (role) => (role === "home" ? homeTeamId : awayTeamId),
      resolvedCasualties,
    );
    return true;
  });

  if (!outcome.ok) {
    // Every Serializable attempt conflicted: surface a clear failure instead of
    // returning a silently unapplied correction (mirrors the POST concurrency 409).
    return NextResponse.json(
      { error: "Concurrent correction conflict" },
      { status: 409 },
    );
  }

  return NextResponse.json({
    fixtureId,
    status: "played",
    homeScore: home.score,
    awayScore: away.score,
    winnerId,
  });
}

