import { NextResponse } from "next/server";
import { defaultFlowVersion } from "@/lib/matchFlow";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getDbRole, resolveLeagueAccess } from "@/lib/leagueAccess";
import { liveHub } from "@/lib/liveHub";
import { expireStaleLiveMatches } from "@/lib/liveStore";
import { deriveLiveClock, isDisplayEvent, parseMvpDraws, parseMvpGrantees, parseMvpNominations, parseResolutionState, type MvpDraws } from "@/lib/liveMatch";
import { enrichFixture } from "@/app/api/leagues/[id]/route";
import {
  mergeRosterWithJourneymen,
  parsePersistedJourneymen,
  type ServedPlayer,
} from "@/lib/journeymen";
import {
  inducementsConfirmed,
  parsePersistedInducements,
  parsePrayerRolls,
  type PersistedInducements,
  type SideFunds,
} from "@/lib/rules/inducements";
import { parsePreMatch, type PersistedPreMatch } from "@/lib/rules/preMatch";
import { fieldedJourneymenOf, inducementPlanOf, matchBudgetOf, matchTreasuryOf, type TeamValueRow } from "@/lib/teamValue";

/** A persisted live event, serialized for the timeline (LM-10). */
interface LiveEventDto {
  seq: number;
  kind: string;
  side: "home" | "away" | null;
  playerRosterId: string | null;
  half: number;
  turnNumber: number;
  payload: Record<string, unknown>;
  at: number;
}

/**
 * The shared live-match DTO (D8/D13/D19): consumed by MatchView, timeline,
 * prefill, and the live SSE/POST routes. Field-set parity with
 * `toLiveViewState` (unified clock) is asserted by a test.
 */
export interface LiveDto {
  seq: number;
  status: "pending" | "ready" | "live" | "finished";
  half: number;
  turnNumber: number;
  activeSide: "home" | "away";
  homeConsented: boolean;
  awayConsented: boolean;
  viewerSide: "home" | "away" | null;
  startedAt: number | null;
  elapsed: number;
  homeTurnMs: number;
  awayTurnMs: number;
  paused: boolean;
  homeScore: number;
  awayScore: number;
  finishedAt: number | null;
  /** RAU-38: the side that proposed to concede, or null when none is pending. */
  concedeProposedBy: "home" | "away" | null;
  /** RAU-39: the pending casualty proposal, or null when none is pending. */
  pendingCasualty: Record<string, unknown> | null;
  /** RAU-51: the persisted per-side MJP nominations (null per side = that coach
   * has not nominated yet) — the resolution modal renders its per-coach pickers
   * and gates the server roll on BOTH sides. */
  mvpNominations: { home: string[] | null; away: string[] | null };
  /** The per-side resolution wizard cursor (`{ home: { step, ... }, away: { step,
   * ... } }`) — the modal resumes at the persisted step after a close/refresh.
   * Defaults to the empty state (step "winnings") while the wizard never ran. */
  resolutionState: {
    home: {
      step: string;
      fansDone: boolean;
      fans: { roll: number; before: number; after: number; direction: "up" | "stay" | "down" } | null;
      mvpConfirmed: boolean;
      mvpRolled: boolean;
      casualtiesDone: boolean;
      journeymenDone: boolean;
    };
    away: {
      step: string;
      fansDone: boolean;
      fans: { roll: number; before: number; after: number; direction: "up" | "stay" | "down" } | null;
      mvpConfirmed: boolean;
      mvpRolled: boolean;
      casualtiesDone: boolean;
      journeymenDone: boolean;
    };
  };
  /** RAU-14: the persisted per-side journeymen (`{ home: [{ id, name }], away:
   * [{ id, name }] }`) — exposed even for a FINISHED/resolved match so the
   * post-resolve HIRE flow can reference them; null when the row has none. */
  journeymen: {
    home: { id: string; name: string; positionalKey?: string; extra?: boolean }[];
    away: { id: string; name: string; positionalKey?: string; extra?: boolean }[];
  } | null;
  /** The revealed MVP grantees (`{ home, away }` rosterPlayerIds), persisted by
   * the resolution reveal in `pendingResolution.mvp`; null per side until the
   * BOTH-sides reveal runs. The modal's casualties step shows them. */
  mvpGrantees: { home: string | null; away: string | null };
  /** Closing phase: each side's own draw, visible before the rival has drawn. */
  mvpDraws: MvpDraws;
  /** LM-29: the reason the current turn began (`voluntary|turnover|injury`),
   * persisted so a reload keeps it visible. Feed event lists are UNCHANGED —
   * the reason is state, never a feed row (LM-16 intact). Null for a legacy
   * match or an auto-started turn. */
  lastTurnReason?: "voluntary" | "turnover" | "injury" | null;
  /** LM-30/S2: the persisted per-side inducement cart, exposed on the fixture
   * GET so the ready-phase purchase step can render an existing cart on load
   * (the SSE snapshot also carries it; hub frames of unrelated transitions
   * omit it — the UI tolerates absence / re-reads the GET). */
  inducements?: PersistedInducements | null;
  /** LM-33/LM-34/S2: the persisted per-side recorded prayer faces, exposed on
   * the fixture GET so the ready-phase prayer block renders an existing record
   * on load (the SSE snapshot also carries it; hub frames of unrelated
   * transitions omit it). Null = nothing was ever recorded. */
  prayerRolls?: { home: number[]; away: number[] } | null;
  /** The pre-match dice (weather + kick toss + who kicks); null = none yet. */
  preMatch?: PersistedPreMatch | null;
  /** IND-2/S2: the server-derived eligible side + |ΔTV| budget for the READY
   * phase purchase step (lower-TV side only; null/0 when nobody may buy). */
  inducementBudget?: { side: "home" | "away" | null; budget: number } | null;
  /** Book order (p. 94), served per viewer: which side spends first, whether the
   * lower side still waits for it, and the viewer's OWN funds (null for a
   * spectator). Never carries the rival's treasury. */
  inducementPlan?: {
    higher: "home" | "away" | null;
    lowerMustWait: boolean;
    funds: SideFunds | null;
  } | null;
  events: LiveEventDto[];
}

/** A raw Prisma LiveMatch row (with nested events) cast structurally. */
interface LiveMatchRow {
  id: string;
  status: "pending" | "ready" | "live" | "finished";
  half: number;
  turnNumber: number;
  activeSide: "home" | "away";
  homeConsented: boolean;
  awayConsented: boolean;
  startedAt: Date | null;
  homeTurnMs: number;
  awayTurnMs: number;
  homeScore: number;
  awayScore: number;
  seq: number;
  paused: boolean;
  clockStartedAt: Date | null;
  finishedAt: Date | null;
  concedeProposedBy: "home" | "away" | null;
  pendingCasualty: unknown;
  /** RAU-51: the persisted per-side MJP nominations JSON (null = none yet). */
  mvpNominations: unknown;
  /** The persisted per-side resolution wizard cursor JSON (null = never ran). */
  resolutionState: unknown;
  /** RAU-14: the persisted per-side journeymen JSON (null until the match begins). */
  journeymen: unknown;
  /** RAU-49: the persisted reveal/preview JSON (the MVP grantees, `pendingResolution`). */
  pendingResolution: unknown;
  /** LM-28/LM-29: the reason the current turn began (`voluntary|turnover|injury`),
   * null for an auto-started/legacy turn. Optional (null after additive deploy). */
  lastTurnReason?: "voluntary" | "turnover" | "injury" | null;
  /** RAU-44: the persisted per-team live winnings JSON (`{ home, away }`),
   * null until the match reaches `finished`. */
  winnings: unknown;
  /** LM-30: the persisted per-side inducement cart JSON (null = never bought).
   * Column added in S1; absent on rows predating the additive migration. */
  inducements?: unknown;
  /** LM-33: the persisted per-side prayer-roll faces JSON (null = never
   * recorded). Column added in S1; absent on rows predating the migration. */
  prayerRolls?: unknown;
  preMatch?: unknown;
  events: {
    seq: number;
    kind: string;
    side: "home" | "away" | null;
    playerRosterId: string | null;
    half: number;
    turnNumber: number;
    payload: unknown;
    createdAt: Date;
  }[];
}

/**
 * Pure: serializes a LiveMatch row into the shared unified-clock DTO. Uses
 * `deriveLiveClock` (shared with `toLiveViewState`) so the active side's
 * accumulation at read time is derived identically — field-set parity is
 * asserted by a test. `viewerSide` is per-viewer (D19).
 */
export function serializeLive(
  row: LiveMatchRow,
  viewerSide: "home" | "away" | null,
  now: number,
): LiveDto {
  const clock = deriveLiveClock(
    {
      status: row.status,
      activeSide: row.activeSide,
      paused: row.paused,
      clockStartedAt: row.clockStartedAt ? new Date(row.clockStartedAt).getTime() : null,
      homeTurnMs: row.homeTurnMs,
      awayTurnMs: row.awayTurnMs,
    },
    now,
  );
  return {
    seq: row.seq,
    status: row.status,
    half: row.half,
    turnNumber: row.turnNumber,
    activeSide: row.activeSide,
    homeConsented: row.homeConsented,
    awayConsented: row.awayConsented,
    viewerSide,
    startedAt: row.startedAt ? new Date(row.startedAt).getTime() : null,
    elapsed: clock.elapsed,
    homeTurnMs: clock.homeTurnMs,
    awayTurnMs: clock.awayTurnMs,
    paused: clock.paused,
    homeScore: row.homeScore,
    awayScore: row.awayScore,
    finishedAt: row.finishedAt ? new Date(row.finishedAt).getTime() : null,
    concedeProposedBy: row.concedeProposedBy,
    pendingCasualty:
      typeof row.pendingCasualty === "object" && row.pendingCasualty !== null && !Array.isArray(row.pendingCasualty)
        ? (row.pendingCasualty as Record<string, unknown>)
        : null,
    mvpNominations: parseMvpNominations(row.mvpNominations),
    // The per-side resolution wizard cursor — the modal resumes at the persisted
    // step after a close/refresh (defaults to "winnings" while never started).
    resolutionState: parseResolutionState(row.resolutionState),
    // RAU-14: the persisted journeymen ride the live DTO even once the match is
    // finished/resolved (the post-resolve hire flow reads them off `live`).
    journeymen: parsePersistedJourneymen(row.journeymen),
    // The revealed MVP grantees (persisted at the BOTH-sides reveal) — the
    // casualties step shows them; null until the reveal runs.
    mvpGrantees: parseMvpGrantees(row.pendingResolution),
    mvpDraws: parseMvpDraws(row.pendingResolution),
    // LM-29: expose the current turn's reason (OPTIONAL: absent for old rows).
    // It is STATE, never feed — the filter below keeps turn/turnStart/requestTurn
    // out of the served event list regardless.
    lastTurnReason: row.lastTurnReason ?? null,
    // LM-30/S2: expose the persisted per-side cart on the fixture GET (null for
    // a legacy row that predates the column — the ready UI then shows the
    // empty purchase step, never a stale cart).
    inducements: parsePersistedInducements(row.inducements),
    // LM-34/S2d: expose the persisted per-side prayer rolls (null when nothing
    // was recorded) — parity with the cart above.
    prayerRolls: parsePrayerRolls(row.prayerRolls),
    preMatch: parsePreMatch(row.preMatch),
    // LM-16: only display-worthy kinds reach the fixture GET; `turn`/`turnStart`/
    // `requestTurn` stay in the DB (audit/replay) and are never shown here.
    events: row.events
      .filter((e) => isDisplayEvent(e.kind))
      .map((e) => ({
        seq: e.seq,
        kind: e.kind,
        side: e.side,
        playerRosterId: e.playerRosterId,
        half: e.half,
        turnNumber: e.turnNumber,
        payload:
          typeof e.payload === "object" && e.payload !== null && !Array.isArray(e.payload)
            ? (e.payload as Record<string, unknown>)
            : {},
        at: new Date(e.createdAt).getTime(),
      })),
  };
}

/** The persisted per-team winnings served for a finished live match (RAU-44):
 * `{ home, away }` from the LiveMatch row's `winnings`, or null when the JSON
 * is absent/malformed (defensive — never crash on a stale/foreign shape). */
export function parseLiveWinnings(value: unknown): { home: number; away: number } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.home !== "number" || typeof v.away !== "number") return null;
  return { home: v.home, away: v.away };
}

/**
 * Builds the served `players` roster for a team side (D21/RAU-9/RAU-13): the
 * squad ALWAYS carries every roster entry (id → rosterPlayerId, name,
 * positionalKey) so the Design-A feed and EventControls mini-form resolve
 * names/positions/dorsals even during a LIVE match before the lazy `Player`
 * progression rows exist. When a `Player` row is present it is overlaid
 * (progression fields, alive) so a played match keeps the authoritative
 * post-result state. Dorsal = roster index + 1 — the served order IS the roster
 * JSON order (RAU-9 reorders the dorsal by reordering the roster), with the
 * id-asc `players` rows as the overlay source and the fallback when the roster
 * JSON is missing/unparseable.
 *
 * RAU-13: `includeJourneymen` controls the match-only Journeymen (Novatos) —
 * appended AFTER the roster when fewer than 11 players are available, so the
 * dorsal sequence continues. Journeymen exist ONLY for matches the teams will/
 * are/did play LIVE: an unplayed fixture (pending/scheduled) and every fixture
 * with a `LiveMatch` row. A PLAYED fixture with no live match (the manual result
 * form / a walkover) never serves journeymen — that flow cannot reference them.
 */
function mergeRosterPlayers(
  team: { id: string; raceId: string; roster: unknown; players: MatchPlayerRow[] },
  includeJourneymen: boolean,
  positionalKey?: string,
  extra?: number,
): ServedPlayer[] {
  return mergeRosterWithJourneymen(team, { includeJourneymen, positionalKey, extra });
}

/** A Prisma `Player` row as served for a match roster (the merge overlay). */
interface MatchPlayerRow {
  rosterPlayerId: string;
  name: string;
  positionalKey: string;
  pe: number;
  skills: unknown;
  injuries: unknown;
  alive: boolean;
  missNextMatch: boolean;
  valueBonus: number;
}

/** A team row carrying the gold it can spend, as the inducement plan reads it. */
function fundsRow(team: TeamValueRow, startingTreasury: number | undefined, delta: number) {
  return { ...team, treasury: matchTreasuryOf({ ...team, startingTreasury, treasury: delta }) };
}

/**
 * GET /api/leagues/[id]/fixtures/[fixtureId]
 * Returns a single fixture together with its persisted `MatchResult` snapshot
 * and both teams' enriched rosters. The fixture is enriched via `enrichFixture`
 * (derived status + resolved owner refs) and its nested `homeTeam`/`awayTeam`
 * are stripped (D3) so the response is normalized: `{ fixture, result,
 * homeTeam, awayTeam }`.
 *
 * Visibility follows the league detail gate (D6): unauthenticated → 401; the
 * fixture is looked up scoped to the league (`findFirst({id, leagueId})`) so a
 * missing fixture or one in another league → 404 with no existence leak; a
 * STARTED (or FINISHED) league is visible only to the league owner, any current
 * member, or a `leagues.manage` holder (developer/admin), else 404 (identical
 * body, no status leak); an OPEN league is visible to any authenticated user
 * (defensive — no fixtures exist while open).
 *
 * A walkover (fixture forfeited: scores set, no `MatchResult` row) returns
 * `result: null` (MV-2). Read-only, identical in both `AUTH_MODE` variants —
 * the route never reads the env, only `auth()`.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; fixtureId: string }> },
) {
  const { id, fixtureId } = await params;
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // LMR-3: lazily auto-close an abandoned (>8h) live match on this fixture
  // BEFORE reading it, so the served `live` DTO is never stale. The sweep is
  // seq-guarded and idempotent; a failure must not break the read.
  try {
    await expireStaleLiveMatches({ prisma, hub: liveHub }, { fixtureId });
  } catch {
    // Transparent maintenance — the next GET retries.
  }

  const fixture = await prisma.fixture.findFirst({
    where: { id: fixtureId, leagueId: id },
    include: {
      league: {
        select: {
          status: true,
          ownerId: true,
          teams: { select: { userId: true }, where: { archivedAt: null } },
        },
      },
      liveMatch: {
        include: { events: { orderBy: { seq: "asc" } } },
      },
      homeTeam: {
        select: {
          id: true,
          name: true,
          raceId: true,
          userId: true,
          // Inducement plan (p. 94): read server-side only and STRIPPED from the
          // served team below — a team's treasury is never exposed here.
          treasury: true,
          startingTreasury: true,
          user: { select: { id: true, name: true, avatar: true } },
          roster: true,
          // IND-2: the coaching JSON feeds the team-value derivation the
          // ready-phase budget rides on (computeCoachingCost).
          coaching: true,
          players: {
            // D21: deterministic RAW row order — the served players follow the
            // roster JSON via mergeRosterPlayers (RAU-9 dorsal = roster order);
            // id-asc is the overlay map source + the missing-roster fallback.
            orderBy: { id: "asc" },
            select: {
              rosterPlayerId: true,
              name: true,
              positionalKey: true,
              pe: true,
              skills: true,
              injuries: true,
              alive: true,
              missNextMatch: true,
              valueBonus: true,
            },
          },
        },
      },
      awayTeam: {
        select: {
          id: true,
          name: true,
          raceId: true,
          userId: true,
          // Inducement plan (p. 94): read server-side only and STRIPPED from the
          // served team below — a team's treasury is never exposed here.
          treasury: true,
          startingTreasury: true,
          user: { select: { id: true, name: true, avatar: true } },
          roster: true,
          // IND-2: the coaching JSON feeds the team-value derivation the
          // ready-phase budget rides on (computeCoachingCost).
          coaching: true,
          players: {
            orderBy: { id: "asc" }, // D21 fallback; served order = roster JSON (RAU-9)
            select: {
              rosterPlayerId: true,
              name: true,
              positionalKey: true,
              pe: true,
              skills: true,
              injuries: true,
              alive: true,
              missNextMatch: true,
              valueBonus: true,
            },
          },
        },
      },
      result: true,
    },
  });
  // Missing fixture or one in another league → 404 (no existence leak).
  if (!fixture) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Started/finished league: owner, any current member, or a `leagues.manage`
  // holder (developer/admin); a foreign plain user gets the identical 404 (a
  // finished league keeps its member shield, RAU-40). LAC-3: resolve the caller
  // once — the DB role is authoritative, never the JWT.
  if (fixture.league.status === "started" || fixture.league.status === "finished") {
    const isMember = fixture.league.teams.some((team) => team.userId === userId);
    const role = await getDbRole(userId);
    const access = resolveLeagueAccess({
      userId,
      role,
      ownerId: fixture.league.ownerId,
      isMember,
    });
    if (access === "foreign") {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
  }

  // D3: `fixture` = enriched output with nested teams stripped; `result` stays
  // top-level (null for a walkover); teams carry the normalized roster/coach.
  // The nested `liveMatch` is also stripped from `fixture` and surfaced as the
  // shared `live` DTO (D8/D13).
  const enriched = enrichFixture(fixture as never);
  type Gold = { treasury?: number; startingTreasury?: number };
  const { treasury: homeTreasury, startingTreasury: homeStart, ...homeTeam } = fixture.homeTeam as typeof fixture.homeTeam & Gold;
  const { treasury: awayTreasury, startingTreasury: awayStart, ...awayTeam } = fixture.awayTeam as typeof fixture.awayTeam & Gold;
  const {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    homeTeam: _strippedHome,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    awayTeam: _strippedAway,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    liveMatch: _strippedLive,
    ...fixtureRest
  } = enriched;

  // D19: per-viewer side computed server-side from the session + team owners.
  const side: "home" | "away" | null =
    userId === fixture.homeTeam.userId
      ? "home"
      : userId === fixture.awayTeam.userId
        ? "away"
        : null;

  const live = fixture.liveMatch
    ? serializeLive(fixture.liveMatch as LiveMatchRow, side, Date.now())
    : null;
  // LM-30/S2: the fixture GET serves the SERVER-derived ready-phase inducement
  // budget (eligible side + |ΔTV|) computed over the persisted team rows — the
  // same derivation the purchase command enforces (IND-2), so the ready UI can
  // gate/show the step without trusting client-computed TV.
  const homeBudgetTeam =
    fixture.homeTeam && "raceId" in fixture.homeTeam ? (fixture.homeTeam as never) : null;
  const awayBudgetTeam =
    fixture.awayTeam && "raceId" in fixture.awayTeam ? (fixture.awayTeam as never) : null;
  if (live && homeBudgetTeam && awayBudgetTeam) {
    // Current team value: roster + coaching + bonuses + journeymen (p. 94), with
    // Disposable Linemen at 0 (p. 155); fixed from the persisted journeymen once begun.
    const journeymenJson = (fixture.liveMatch as { journeymen?: unknown } | null)?.journeymen;
    live.inducementBudget = matchBudgetOf(homeBudgetTeam, awayBudgetTeam, {
      home: { fielded: fieldedJourneymenOf(journeymenJson, "home") },
      away: { fielded: fieldedJourneymenOf(journeymenJson, "away") },
    });
    // Book order (p. 94): the higher-value side spends its treasury first, then
    // the lower-value side gets Δ + the rival's confirmed spend + up to 50.000.
    // Served PER VIEWER: a coach only receives their OWN funds (a treasury is
    // never shown to the rival); a spectator/admin receives none.
    const carts = live.inducements ?? { home: [], away: [] };
    const plan = inducementPlanOf(
      // A confirmed cart already left the treasury: add it back so the funds
      // shown are the ones the cart was bought with.
      fundsRow(homeBudgetTeam as TeamValueRow, homeStart, (homeTreasury ?? 0) + (carts.paid?.home ?? 0)),
      fundsRow(awayBudgetTeam as TeamValueRow, awayStart, (awayTreasury ?? 0) + (carts.paid?.away ?? 0)),
      {
        carts,
        done: { home: inducementsConfirmed(carts, "home"), away: inducementsConfirmed(carts, "away") },
        fielded: {
          home: fieldedJourneymenOf(journeymenJson, "home"),
          away: fieldedJourneymenOf(journeymenJson, "away"),
        },
      },
    );
    live.inducementPlan = {
      higher: plan.higher,
      lowerMustWait: plan.lowerMustWait,
      funds: side ? plan.funds[side] : null,
    };
  }

  // RAU-13: journeymen are served for every match the teams play (or will play)
  // LIVE — an unplayed fixture, or any fixture with a LiveMatch row. A played
  // fixture without a live match (manual result / walkover) never had them.
  const includeJourneymen =
    fixture.liveMatch != null ||
    (fixture.result == null && fixture.homeScore == null && fixture.awayScore == null);

  return NextResponse.json({
    fixture: fixtureRest,
    result: fixture.result ?? null,
    homeTeam: {
      ...homeTeam,
      players: mergeRosterPlayers(
        homeTeam as never,
        includeJourneymen,
        live?.journeymen?.home[0]?.positionalKey,
        live?.journeymen?.home.filter((j) => j.extra).length,
      ),
    },
    awayTeam: {
      ...awayTeam,
      players: mergeRosterPlayers(
        awayTeam as never,
        includeJourneymen,
        live?.journeymen?.away[0]?.positionalKey,
        live?.journeymen?.away.filter((j) => j.extra).length,
      ),
    },
    live,
    // Fixed on the match once it exists; before that, what a new one would get.
    flowVersion: fixture.liveMatch?.flowVersion ??
      (fixture.result == null && fixture.homeScore == null ? defaultFlowVersion() : 1),
    // RAU-44: the winnings persisted at live finish are surfaced ONLY once the
    // match is finished (a pending/live row has none). Once the result is
    // loaded, `result.scores.*.winnings` are the official numbers and this is
    // ignored by the summary/feed (result non-null wins).
    liveWinnings:
      fixture.liveMatch?.status === "finished"
        ? parseLiveWinnings(fixture.liveMatch.winnings)
        : null,
  });
}
