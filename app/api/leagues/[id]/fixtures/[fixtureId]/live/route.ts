import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { isAuthEnabled } from "@/lib/auth-mode";
import { resolveLiveAccess } from "@/lib/liveAccess";
import { liveHub, type HubSubscriber, type TickSnapshot } from "@/lib/liveHub";
import { rollD6, rollD3 } from "@/lib/random";
import {
  liveMatchRowToState,
  consentLiveMatch,
  retractLiveConsent,
  beginLiveMatch,
  applyTransition,
  pauseLiveMatch,
  resumeLiveMatch,
  proposeConcedeLiveMatch,
  declineConcedeLiveMatch,
  acceptConcedeLiveMatch,
  acknowledgeEventLiveMatch,
  liveEventRowToDto,
  type LiveEventDto,
  rollLiveMvp,
  resolveLiveMatch,
  nominateMvpLiveMatch,
  drawLiveMvp,
  hireJourneymanLiveMatch,
  resolutionWinningsSeen,
  resolutionFanRoll,
  resolutionAdvance,
  resolutionMvpConfirm,
  resolutionMvpReveal,
  resolutionCasualtiesDone,
  resolutionJourneymenDone,
  purchaseInducements,
  chooseKicker,
  confirmInducements,
  recordPreMatchDie,
  checkPreMatchLineup,
  recordPrayerRolls,
} from "@/lib/liveStore";
import { inducementsConfirmed, parsePersistedInducements, parsePrayerRolls } from "@/lib/rules/inducements";
import { parsePreMatch, preMatchComplete } from "@/lib/rules/preMatch";
import { parsePreMatchState } from "@/lib/preMatchState";
import { BLOCK_DIE_FACES, type BlockDieFace } from "@/lib/rules/blocks";
import { fieldedJourneymenOf, inducementPlanOf, inducementsPending, matchTreasuryOf } from "@/lib/teamValue";
import {
  applyEndTurn,
  applyTD,
  applyCompletion,
  applyScoredAction,
  applyKnockdown,
  applyWeatherChange,
  applyTimeOut,
  applyEndMatch,
  applyRequestTurn,
  REQUEST_TURN_COOLDOWN_MS,
  toLiveViewState,
  isDisplayEvent,
  deriveCasualtyOutcome,
  validateCasualtyRolls,
  isTurnReason,
  type FixtureStartState,
  type LiveMatchState,
  type TeamSide,
  type TurnReason,
} from "@/lib/liveMatch";
import {
  checkActorInvariant,
  resolveEventPermission,
  playerSide,
  CAUSE_REQUIRES_CAUSER,
  CASUALTY_CAUSES,
  type EventKind,
  type RosterSideMap,
  type CasualtyCause,
} from "@/lib/livePhase";
import { ensurePlayersForTeam } from "@/lib/players";
import {
  FIERCE_INNOCENTS_ID,
  fierceInnocentsExtra,
  isJourneymanOption,
  mergeRosterWithJourneymen,
  parsePersistedJourneymen,
  type ServedPlayer,
} from "@/lib/journeymen";
import { brawlinBrutesRace } from "@/features/teams/data/skills";
import type { PlayerEntry } from "@/features/teams/types";

export const dynamic = "force-dynamic";

const HEARTBEAT_MS = 15_000;
/** How often the pending gap-queue is drained after the snapshot (live fan-out). */
const FLUSH_MS = 250;

export interface FixtureContext {
  id: string;
  leagueId: string;
  round: number;
  homeTeamId: string;
  awayTeamId: string;
  scheduledAt: Date | null;
  homeScore: number | null;
  awayScore: number | null;
  winnerId: string | null;
  result: unknown | null;
  homeOwnerId: string | null;
  awayOwnerId: string | null;
  league: {
    ownerId: string;
    status: "open" | "started" | "finished";
    memberUserIds: string[];
  };
}

type Gateway =
  | { kind: "deny"; status: 401 | 403 | 404; error: string }
  | { kind: "allow"; context: FixtureContext };

/** A persisted LiveEvent row as loaded for the snapshot timeline. */
type PersistedLiveEventRow = {
  seq: number;
  kind: string;
  side: "home" | "away" | null;
  playerRosterId: string | null;
  half: number;
  turnNumber: number;
  payload: unknown;
  createdAt: Date;
  ackStatus: string;
  ackAt: Date | null;
  ackedBy: string | null;
};

/** The client event DTO — the shared shape (route + store + client), which now
 * carries the non-blocking ack state (design B). */
/** Maps persisted LiveEvent rows to the DTO shape (LM-6/`serializeLive` parity),
 * filtering OUT non-display kinds (LM-16): the snapshot feed carries only
 * `start|td|completion|casualty|foul|endHalf|endMatch|mvp`. `turn`/`turnStart`/
 * `requestTurn` stay in the DB (audit) and reach the client ONLY via the
 * unfiltered hub fan-out (D25: the live nudge is live-only). */
function toEventDtos(rows: PersistedLiveEventRow[]): LiveEventDto[] {
  return rows
    .filter((e) => isDisplayEvent(e.kind))
    .map((e) => liveEventRowToDto(e as unknown as Parameters<typeof liveEventRowToDto>[0]));
}

/**
 * Loads a fixture (scoped to the league) with its league membership + clock
 * config, then resolves the expose/control gate via `liveAccess`. 401 without a
 * session in both auth modes; 404 for a foreign/unknown league or a STARTED
 * fixture the user isn't part of (no existence leak); otherwise the context is
 * returned. The control path additionally checks fixture-coach ownership in the
 * handler (a league member who is not a fixture coach gets 403).
 */
async function loadFixtureGate(
  id: string,
  fixtureId: string,
  userId: string | null,
  action: "read" | "control",
): Promise<Gateway> {
  const fixture = await prisma.fixture.findFirst({
    where: { id: fixtureId, leagueId: id },
    select: {
      id: true,
      leagueId: true,
      round: true,
      homeTeamId: true,
      awayTeamId: true,
      scheduledAt: true,
      homeScore: true,
      awayScore: true,
      winnerId: true,
      result: true,
      homeTeam: { select: { userId: true } },
      awayTeam: { select: { userId: true } },
      league: {
        select: {
          ownerId: true,
          status: true,
          teams: { select: { userId: true }, where: { archivedAt: null } },
        },
      },
    },
  });

  const league = fixture?.league ?? null;
  const gate = resolveLiveAccess({
    authEnabled: isAuthEnabled(),
    userId,
    league: league
      ? {
          ownerId: league.ownerId,
          status: league.status,
          memberUserIds: league.teams.map((t) => t.userId),
        }
      : null,
    action,
  });

  if (gate === 401 || gate === 404 || !fixture || !league) {
    const status = gate === 401 ? 401 : 404;
    return { kind: "deny", status, error: status === 401 ? "Unauthorized" : "Not found" };
  }

  return {
    kind: "allow",
    context: {
      id: fixture.id,
      leagueId: fixture.leagueId,
      round: fixture.round,
      homeTeamId: fixture.homeTeamId,
      awayTeamId: fixture.awayTeamId,
      scheduledAt: fixture.scheduledAt,
      homeScore: fixture.homeScore,
      awayScore: fixture.awayScore,
      winnerId: fixture.winnerId,
      result: fixture.result,
      homeOwnerId: fixture.homeTeam?.userId ?? null,
      awayOwnerId: fixture.awayTeam?.userId ?? null,
      league: {
        ownerId: league.ownerId,
        status: league.status,
        memberUserIds: league.teams.map((t) => t.userId),
      },
    },
  };
}

/** The defender who floored `attackerId` in a both-down block, or null when
 * there is none left whose injury is still unrecorded. */
async function bothDownCauserOf(liveMatchId: string, attackerId: string): Promise<string | null> {
  const rows = await prisma.liveEvent.findMany({
    where: { liveMatchId, kind: { in: ["knockdown", "casualty"] } },
    orderBy: { seq: "desc" },
  });
  for (const row of rows ?? []) {
    const payload = (row.payload ?? {}) as Record<string, unknown>;
    if (row.kind === "casualty" && payload.victimRosterId === attackerId) return null;
    if (row.kind === "knockdown" && payload.face === "bothDown" && payload.causerRosterId === attackerId) {
      return typeof payload.victimRosterId === "string" ? payload.victimRosterId : null;
    }
  }
  return null;
}

/** The post-match commands that build the acta. Each store operation requires a
 * finished live match and refuses an already reported fixture. */
const CLOSING_COMMANDS = new Set<string>([
  "nominateMvp",
  "drawMvp",
  "rollMvp",
  "resolveMatch",
  "resolutionWinningsSeen",
  "resolutionFanRoll",
  "resolutionAdvance",
  "resolutionMvpConfirm",
  "resolutionMvpReveal",
  "resolutionCasualtiesDone",
  "resolutionJourneymenDone",
]);

/** The team's dedicated-fans characteristic (coaching.dedicatedFans), used as
 * the fan-factor `base` (D4, LM-22). Result-route `dedicatedFansOf` precedent. */
function dedicatedFansOf(coaching: unknown): number {
  if (typeof coaching !== "object" || coaching === null) return 0;
  const c = coaching as Record<string, unknown>;
  return typeof c.dedicatedFans === "number" ? c.dedicatedFans : 0;
}

/** Converts the loaded fixture context to the state machine's start guard input. */
function fixtureStartState(ctx: FixtureContext): FixtureStartState {
  const played = ctx.homeScore != null || ctx.awayScore != null || ctx.result != null;
  return { played, result: ctx.result != null };
}

/** Per-viewer side (D19): the session user's team in this fixture, if any. */
function viewerSide(ctx: FixtureContext, userId: string | null): "home" | "away" | null {
  if (userId === null) return null;
  if (userId === ctx.homeOwnerId) return "home";
  if (userId === ctx.awayOwnerId) return "away";
  return null;
}

/**
 * Materializes both teams' rosters (idempotent) and returns the two Team rows so
 * the begin handler can build the server-owned kickoff input from their
 * `treasury` and `coaching.dedicatedFans` (D3/D4). The Player rows are the live
 * feed/EventControls roster source; they are lazily created by the result route
 * today, so a live match's roster would otherwise be EMPTY (no names/dorsals).
 * A team row normally exists, but a fixture whose team was deleted returns
 * nothing for that side.
 */
async function materializeTeamRosters(
  ctx: FixtureContext,
): Promise<
  {
    id: string;
    treasury: number;
    coaching: unknown;
    raceId: string;
    roster: unknown;
    players: { valueBonus: number }[];
  }[]
> {
  const teams = await prisma.team.findMany({
    where: { id: { in: [ctx.homeTeamId, ctx.awayTeamId] } },
    select: {
      id: true,
      treasury: true,
      startingTreasury: true,
      coaching: true,
      roster: true,
      // The inducement gate (p. 94) derives each side's current value.
      raceId: true,
      players: { select: { valueBonus: true } },
    },
  });
  for (const team of teams) {
    const roster = Array.isArray(team.roster) ? (team.roster as unknown as PlayerEntry[]) : [];
    await ensurePlayersForTeam(team.id, roster);
  }
  return teams.map(({ id, treasury, startingTreasury, coaching, raceId, roster, players }) => ({
    id,
    treasury,
    startingTreasury,
    coaching,
    raceId,
    roster,
    players: players ?? [],
  }));
}

/** The «Novatos embravecidos» extras persisted at begin, per side (0 before it). */
async function persistedExtraJourneymen(fixtureId: string): Promise<{ home: number; away: number }> {
  const row = await prisma.liveMatch.findFirst({ where: { fixtureId }, select: { journeymen: true } });
  const persisted = parsePersistedJourneymen(row?.journeymen ?? null);
  const extraOf = (side: "home" | "away") => persisted?.[side].filter((j) => j.extra).length ?? 0;
  return { home: extraOf("home"), away: extraOf("away") };
}

/** True while a side with a value gap has not confirmed its inducements. */
function inducementStepOpen(
  home: Parameters<typeof inducementPlanOf>[0],
  away: Parameters<typeof inducementPlanOf>[1],
  row: { inducements?: unknown; journeymen?: unknown },
): boolean {
  const carts = parsePersistedInducements(row.inducements ?? null) ?? { home: [], away: [] };
  const done = { home: inducementsConfirmed(carts, "home"), away: inducementsConfirmed(carts, "away") };
  const plan = inducementPlanOf(home, away, {
    carts,
    done,
    fielded: {
      home: fieldedJourneymenOf(row.journeymen, "home"),
      away: fieldedJourneymenOf(row.journeymen, "away"),
    },
  });
  return inducementsPending(plan, done);
}

/**
 * Loads BOTH teams' served match rosters (roster-order merge + the race-bank
 * journeymen, `mergeRosterWithJourneymen`) — the same derivation the fixture
 * GET serves, so the journeyman NAMES the begin flow persists in the timeline
 * event match the FAB/combos exactly. Used by the begin handler (to build the
 * `journeymen` kickoff input) and by the foul/casualty actor-invariant gate
 * (LM-12 side map + the T26a casualty stamp, one load — see below).
 */
async function loadServedRosters(
  ctx: FixtureContext,
  journeymanKeys: { home?: string; away?: string } = {},
  /** The «Novatos embravecidos» extras per side; omitted = the ones persisted at begin. */
  extras?: { home: number; away: number },
): Promise<{
  home: ServedPlayer[];
  away: ServedPlayer[];
  /** T26a: the per-side team `raceId` (the «Brutos Peleones» lookup) — the
   *  team rows already selected it; it used to be dropped. */
  raceIds: { home: string; away: string };
}> {
  const persistedExtras = extras ?? (await persistedExtraJourneymen(ctx.id));
  const [teamRows, players] = await Promise.all([
    prisma.team.findMany({
      where: { id: { in: [ctx.homeTeamId, ctx.awayTeamId] } },
      select: { id: true, raceId: true, roster: true },
    }),
    prisma.player.findMany({
      where: { teamId: { in: [ctx.homeTeamId, ctx.awayTeamId] } },
      select: {
        teamId: true,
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
    }),
  ]);
  const servedFor = (teamId: string, positionalKey?: string, extra?: number): ServedPlayer[] => {
    const team = teamRows.find((t) => t.id === teamId);
    return mergeRosterWithJourneymen(
      {
        id: teamId,
        raceId: team?.raceId ?? "human",
        roster: team?.roster,
        players: players.filter((p) => p.teamId === teamId),
      },
      { positionalKey, extra },
    );
  };
  const raceIdFor = (teamId: string): string =>
    teamRows.find((t) => t.id === teamId)?.raceId ?? "human";
  return {
    home: servedFor(ctx.homeTeamId, journeymanKeys.home, persistedExtras.home),
    away: servedFor(ctx.awayTeamId, journeymanKeys.away, persistedExtras.away),
    raceIds: { home: raceIdFor(ctx.homeTeamId), away: raceIdFor(ctx.awayTeamId) },
  };
}

/**
 * GET /api/leagues/[id]/fixtures/[fixtureId]/live
 *
 * SSE subscribe stream (LM-1, D1): same-origin JWT cookie, no separate token.
 * Stream lifecycle (D7 snapshot-first, LM-8):
 *   1. `event: snapshot` (no id) first — current live state, or nil. The
 *      snapshot carries the persisted events (full timeline) so a fresh or
 *      reloading client sees the nudges/TDs/casualties without a reconnect.
 *   2. `event: event id:<seq>` for every gap event with seq > snapshot.seq,
 *      deduped by seq so reconnects never replay stale events.
 *   3. `event: heartbeat` every 15s (never advances the Last-Event-ID cursor).
 *   4. Later hub publishes stream as `event: event` / `event: state`.
 * Abort cancels the stream and tears down the hub subscription. The
 * subscribe-to-hub happens BEFORE the DB snapshot read to close the subscribe
 * race: publishes buffered between subscribe and the snapshot emit are drained
 * and deduped after the snapshot (D7).
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; fixtureId: string }> },
) {
  const { id, fixtureId } = await params;
  const session = await auth();
  const userId = session?.user?.id ?? null;

  const gate = await loadFixtureGate(id, fixtureId, userId, "read");
  if (gate.kind === "deny") {
    return Response.json({ error: gate.error }, { status: gate.status });
  }
  const ctx = gate.context;

  // Rewind to the persisted live row (if any) so reconnects see the current
  // server-derived clocks and replay the gap since their cursor.
  const liveRow = await prisma.liveMatch.findFirst({ where: { fixtureId } });
  const live = liveRow ? liveMatchRowToState(liveRow) : null;
  const snapshotSeq = live?.seq ?? 0;

  // Load the persisted events so a fresh/reloading client receives the full
  // timeline (requestTurn nudges, TDs, casualties) in the snapshot instead of an
  // empty feed — the timeline must survive a reload.
  const persistedEvents = liveRow
    ? await prisma.liveEvent.findMany({
        where: { liveMatchId: liveRow.id },
        orderBy: { seq: "asc" },
      })
    : [];

  // The closure the hub calls for every publish. It queues gap events (> the
  // snapshot seq) for the stream to flush AFTER the snapshot frame, and drops
  // duplicate/stale seqs.
  const pending: { seq: number; payload: unknown }[] = [];
  const seen = new Set<number>();
  const notify: HubSubscriber["notify"] = (payload) => {
    const isAck =
      typeof payload === "object" &&
      payload !== null &&
      (payload as { kind?: unknown }).kind === "ack";
    const seq =
      typeof payload === "object" && payload !== null && typeof (payload as { seq?: unknown }).seq === "number"
        ? (payload as { seq: number }).seq
        : 0;
    // Design B: an `ack` frame modifies an EXISTING event (same seq, often ≤
    // the snapshot cursor) — it must NOT be dropped as stale, otherwise the
    // rival's ✓/✗ would only appear on a reload. Live subscribers upsert by
    // seq (idempotent), so replays are harmless.
    if (!isAck && seq <= snapshotSeq) return; // dup/stale — below or equal snapshot cursor
    if (seen.has(seq) && !isAck) return;
    seen.add(seq);
    pending.push({ seq, payload });
  };

  const subscriber: HubSubscriber = { notify };
  const now = Date.now();

  // LM-5 unified-clock ticker: when a live match exists, start the hub's 1s
  // info-only ticker that derives + publishes the ACTIVE side's accumulated
  // time. There is NO auto-end at zero and NO `onClockExpired` seam (D4 removed);
  // the ticker only recomputes the derived values from the persisted anchor.
  const snapshot: TickSnapshot | null =
    live && live.status === "live"
      ? {
          seq: live.seq,
          status: live.status,
          activeSide: live.activeSide,
          homeConsented: live.homeConsented,
          awayConsented: live.awayConsented,
          startedAt: live.startedAt,
          homeTurnMs: live.homeTurnMs,
          awayTurnMs: live.awayTurnMs,
          homeScore: live.homeScore,
          awayScore: live.awayScore,
          finishedAt: live.finishedAt,
          paused: live.paused,
          clockStartedAt: live.clockStartedAt,
        }
      : null;
  if (snapshot) {
    liveHub.startTicking(fixtureId, snapshot);
  }

  // Grace (LM-7): the ACTIVE coach's connection drives the 10s auto-pause. A
  // reconnect by the active coach resumes a paused clock. Identity is the user
  // cookie, so a new device with the same coach recovers control (LM-8).
  const activeCoachId = live
    ? live.activeSide === "home"
      ? ctx.homeOwnerId
      : ctx.awayOwnerId
    : null;

  // If the active coach reconnects while the match is paused, resume it.
  if (live && live.paused && userId === activeCoachId) {
    const rowForResume = await prisma.liveMatch.findFirst({ where: { fixtureId } });
    if (rowForResume) {
      try {
        await resumeLiveMatch(
          { liveMatchId: rowForResume.id, fixtureId, current: live, now },
          { prisma, hub: liveHub },
        );
      } catch {
        // Resume raced with a transition — a later publish reconciles.
      }
    }
  }

  const graceHandler = async (fixtureIdArg: string) => {
    if (fixtureIdArg !== fixtureId) return;
    const row = await prisma.liveMatch.findFirst({ where: { fixtureId } });
    if (!row) return;
    const current = liveMatchRowToState(row);
    if (current.status !== "live") return;
    try {
      await pauseLiveMatch(
        { liveMatchId: row.id, fixtureId, current, now: Date.now() },
        { prisma, hub: liveHub },
      );
    } catch {
      // A concurrent transition won the seq; the hub publishes the latest state.
    }
  };

  // Subscribe BEFORE the DB snapshot write to close the subscribe race.
  let dispose: (() => void) | null = liveHub.subscribe({
    fixtureId,
    subscriber,
    coachId: userId,
    activeCoachId,
    onGraceExpired: graceHandler,
  });

  let onCancel: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      let closed = false;

      const flush = () => {
        if (closed) return;
        pending.sort((a, b) => a.seq - b.seq);
        while (pending.length) {
          const item = pending.shift()!;
          controller.enqueue(
            encoder.encode(`event: event\nid: ${item.seq}\ndata: ${JSON.stringify(item.payload)}\n\n`),
          );
        }
      };

      const snapshotPayload = live
        ? {
            // D19: the snapshot carries the per-viewer side (computed server-side).
            ...toLiveViewState(live, Date.now(), {
              viewerSide: viewerSide(ctx, userId),
              // LM-30: the SSE snapshot exposes the persisted per-side cart
              // (null when the row never persisted one).
              inducements: parsePersistedInducements(liveRow?.inducements ?? null),
              // LM-34: the snapshot also exposes the per-side prayer rolls
              // (null when nothing was ever recorded).
              prayerRolls: parsePrayerRolls(liveRow?.prayerRolls ?? null),
              // The snapshot also exposes the pre-match dice (null = none).
              preMatch: parsePreMatchState(liveRow?.preMatch ?? null),
            }),
            seq: snapshotSeq,
            events: toEventDtos(persistedEvents),
          }
        : { seq: 0, live: null };

      // Snapshot-first (LM-8): no `id` field on the snapshot frame.
      controller.enqueue(
        encoder.encode(
          `event: snapshot\ndata: ${JSON.stringify({
            ...snapshotPayload,
            fixture: {
              id: ctx.id,
              leagueId: ctx.leagueId,
              round: ctx.round,
              homeTeamId: ctx.homeTeamId,
              awayTeamId: ctx.awayTeamId,
            },
          })}\n\n`,
        ),
      );

      flush();

      // Live fan-out (LM-8): hub publishes that arrive AFTER the snapshot are
      // buffered in `pending` and drained on a short interval so a live
      // transition (turn flip, nudge) reaches every connected coach WITHOUT a
      // reload. Flushing only once at start meant the queue never drained and
      // live frames were silently lost.
      const flushTimer = setInterval(() => {
        if (closed) return;
        flush();
      }, FLUSH_MS);

      const heartbeat = setInterval(() => {
        if (closed) return;
        controller.enqueue(encoder.encode("event: heartbeat\ndata: {}\n\n"));
      }, HEARTBEAT_MS);

      onCancel = () => {
        if (closed) return;
        closed = true;
        clearInterval(flushTimer);
        clearInterval(heartbeat);
        dispose?.();
        dispose = null;
      };
    },
    cancel() {
      onCancel?.();
      return Promise.resolve();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      "x-accel-buffering": "no",
    },
  });
}

/** Control command payloads (LM-4/D10/D11/LM-11). `mvp` is deliberately absent
 * (LM-14): it is NEVER a live command — the result route writes it. */
type ControlCommand =
  | { type: "consent"; side: TeamSide }
  | { type: "retractConsent"; side: TeamSide }
  | {
      type: "begin";
      /** The Lineman position each side fields its journeymen as (rulebook
       * p. 94; only Shambling Undead has a choice). Omitted = the core Lineman. */
      journeymen?: { home?: string; away?: string };
    }
  | { type: "endTurn"; side: TeamSide; reason?: TurnReason }
  | { type: "td"; side: TeamSide; playerRosterId: string; rivalTurn?: true }
  | { type: "completion"; side: TeamSide; playerRosterId: string }
  | {
      /** LM-13 (Slice E): the acta-vocabulary scored actions — interception ★2,
       * throw-team-mate ★1, landed-safe ★1 (bb2025-rules PE table). Same shape
       * and same LM-12 gate as `completion` (active coach, own side); the pure
       * recorder (`applyScoredAction`) additionally rejects a wrong-side or
       * non-live record with 409. Additive: no existing command changes. */
      type: "interception" | "throwTeamMate" | "landedSafe";
      side: TeamSide;
      playerRosterId: string;
    }
  | {
      type: "casualty";
      side: TeamSide;
      victimRosterId: string;
      /** The causer, REQUIRED for blitz/foul/block (the ACTIVE coach's own
       * player, opposite the victim). Absent for self-inflicted dodge/crowd.
       * The band is derived server-side from `roll16`. */
      causerRosterId?: string;
      cause: CasualtyCause;
      roll16: number;
      roll6?: number;
      /** LM-12 additive marker (absent for a plain block): the NON-active
       * coach's both-down record — rival blocker victim, own defender causer,
       * `cause: "block"`. Bound-checked by the route (D1). */
      bothDown?: boolean;
    }
  | {
      /** Design B (RAU-82): the RIVAL acknowledges an event card — "ok" (seen
       * & correct) or "nok" (discrepancy). Informational only, never blocks. */
      type: "acknowledgeEvent";
      eventSeq: number;
      status: "ok" | "nok";
    }
  | { type: "foul"; side: TeamSide; playerRosterId: string; victimRosterId: string }
  | {
      /** Block-dice «Derribo»: `side` is the tackler's. The armour verdict is
       * derived server-side from the roll and the victim's AV. */
      type: "knockdown";
      side: TeamSide;
      causerRosterId: string;
      victimRosterId: string;
      blockDice: BlockDieFace[];
      face: BlockDieFace;
      armourRoll?: number;
      victimAv?: number;
    }
  | {
      /** S2: the "Cambiar clima" capture — a kickoff can change the weather. */
      type: "weather";
      roll: number;
    }
  | { type: "requestTurn" }
  | { type: "takeTurn" }
  | { type: "timeOut" }
  | { type: "endMatch" }
  | { type: "concede" }
  | { type: "concedeRespond"; accept: boolean }
  | {
      /** RAU-49: server-owned PREVIEW roll for the resolution modal — validates
       * the persisted per-side MJP nominations (RAU-51: BOTH sides must have
       * nominated), rolls the MVP 1D6 + post-match FF dice and PERSISTS the
       * result as `LiveMatch.pendingResolution` (in the same transaction). The
       * `resolveMatch` command then reuses those EXACT rolls at commit, so the
       * previewed summary is what gets reported. Overwriting a previous preview
       * on re-roll is fine; 409 when already resolved or a side has not
       * nominated yet. */
      type: "rollMvp";
    }
  | {
      /** RAU-49: THE end-of-match closure — persists the PE awards, treasuries,
       * post-match FF, the MatchResult row, closes the fixture (idempotent for
       * a concede walkover) and runs `maybeCloseLeague` in ONE transaction.
       * RAU-51: rolls/reuses the persisted per-side nominations, never a body. */
      type: "resolveMatch";
    }
  | {
      /** Closing phase: one side's six nominations, drawn at once (final). */
      type: "drawMvp";
      side: "home" | "away";
      players: string[];
    }
  | {
      /** RAU-51: a coach submits THEIR OWN side's six MJP nominations (the
       * route enforces the caller owns that side's team). Persisted per-side on
       * `LiveMatch.mvpNominations`; replace-on-resubmit; both sides gate the
       * roll. 400 invalid/dead/suspended nominees, 409 not finished/resolved. */
      // RAU-51: a coach submits THEIR OWN side's six MJP nominations (the
      // route enforces the caller owns that side's team; dead/suspended players
      // are rejected server-side, RAU-12). Replaces that side's persisted
      // nominations; both sides gate the roll. */
      type: "nominateMvp";
      side: TeamSide;
      players: string[];
    }
  | {
      /** LM-30: the LOWER-TV side's coach buys inducements while the match is
       * `ready` (budget = |ΔTV|, IND-2; equal TVs → nobody). The route enforces
       * the caller owns that side; the store enforces it IS the lower side and
       * validates the replace-cart list against the catalog + budget (IND-3). */
      type: "purchaseInducements";
      side: TeamSide;
      items: { id: string; count: number }[];
    }
  | {
      /** Book order (p. 94): the caller's «done choosing» for the inducement
       * purchase. Locks that side's cart; the lower-value side may only confirm
       * after the higher-value one. The route enforces the caller owns the
       * side; the store enforces the order. */
      type: "confirmInducements";
      side: TeamSide;
    }
  | {
      /** Pre-match dice (rulebook): the caller records THEIR OWN die while
       * `ready`: 1D3 for the fan factor (version 2 only), 1D6 for the weather
       * (the 2D6 sum sets it) or for the kick toss. The route enforces the
       * side; the store enforces ready-only, the range and that a recorded die
       * never changes (a kick-toss tie clears both). */
      type: "preMatchDie";
      side: TeamSide;
      kind: "fan" | "weather" | "kick";
      die: number;
    }
  | {
      /** Version 2 only: the caller has checked their own line-up. */
      type: "preMatchLineup";
      side: TeamSide;
    }
  | {
      /** The kick-toss winner chooses which side kicks (the other receives and
       * plays turn 1). The route enforces the side; the store enforces that
       * the caller won the toss. */
      type: "chooseKicker";
      side: TeamSide;
      kicking: TeamSide;
    }
  | {
      /** LM-33: the ready-phase per-side prayer-roll capture — the caller
       * records THEIR OWN side's 1D16 faces (one per bought
       * `prayers-to-nuffle`). The route enforces the caller owns that side; the
       * store enforces ready-only + the full LM-33 validation (faces 1-16,
       * distinct, ≤ purchased count, extension-only once-rolled lock). */
      type: "recordPrayerRolls";
      side: TeamSide;
      rolls: number[];
    }
  | {
      /** RAU-14: the post-resolve journeyman decision. `hire: true` pays the
       * race Lineman cost from the treasury and makes the Novato a permanent
       * roster player; `hire: false` ("Dejar ir") just removes the option. The
       * route enforces the caller owns THAT side (like `nominateMvp`). */
      type: "hireJourneyman";
      side: TeamSide;
      journeymanId: string;
      hire: boolean;
    }
  | {
      /** Per-side wizard step 1 advance: winnings → fans (display-only). */
      type: "resolutionWinningsSeen";
      side: TeamSide;
    }
  | {
      /** Per-side wizard step 2: the server-owned dedicated-fans 1D6 roll. */
      type: "resolutionFanRoll";
      side: TeamSide;
    }
  | {
      /** Per-side wizard step advance: fans → mvp (requires the fan roll). */
      type: "resolutionAdvance";
      side: TeamSide;
      step: "fans" | "mvp";
    }
  | {
      /** Per-side wizard step 3: the FINAL MVP confirm (irrevocable). */
      type: "resolutionMvpConfirm";
      side: TeamSide;
    }
  | {
      /** Wizard step 4 gate: the MVP reveal (BOTH sides confirmed). */
      type: "resolutionMvpReveal";
      side: TeamSide;
    }
  | {
      /** Per-side wizard step 4 advance: the casualties were seen. */
      type: "resolutionCasualtiesDone";
      side: TeamSide;
    }
  | {
      /** Per-side wizard step 5 (LAST): the journeymen step is complete. */
      type: "resolutionJourneymenDone";
      side: TeamSide;
    };

function isControlCommand(value: unknown): value is ControlCommand {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (typeof c.type !== "string") return false;
  switch (c.type) {
    case "consent":
    case "retractConsent":
      return c.side === "home" || c.side === "away";
    case "begin":
    case "requestTurn":
    case "takeTurn":
    case "timeOut":
      return true;
    case "endTurn":
      // LM-28: the command SHAPE requires a valid team side. The optional
      // `reason` is validated SEPARATELY (an out-of-set value → 409, checked in
      // the dispatch before applyEndTurn, never here — so a malformed reason
      // reaches the 409 guard, not the generic 400 unsupported path).
      return c.side === "home" || c.side === "away";
    case "td":
      return (
        (c.side === "home" || c.side === "away") &&
        typeof c.playerRosterId === "string" &&
        (c.rivalTurn == null || c.rivalTurn === true)
      );
    case "completion":
    case "interception":
    case "throwTeamMate":
    case "landedSafe":
      return (c.side === "home" || c.side === "away") && typeof c.playerRosterId === "string";
    case "casualty":
      // Self-inflicted direct casualty: victim side + a KNOWN cause + roll16.
      // The `bothDown` marker is additive — accepted only absent or `true`
      // (a `false`/stray marker is NOT a well-formed command, D1).
      return (
        (c.side === "home" || c.side === "away") &&
        typeof c.victimRosterId === "string" &&
        typeof c.cause === "string" &&
        (CASUALTY_CAUSES as readonly string[]).includes(c.cause) &&
        typeof c.roll16 === "number" &&
        (c.bothDown == null || c.bothDown === true)
      );
    case "acknowledgeEvent":
      return (
        typeof c.eventSeq === "number" && (c.status === "ok" || c.status === "nok")
      );
    case "foul":
      // LM-6: `victimRosterId` is REQUIRED on a foul command.
      return (
        (c.side === "home" || c.side === "away") &&
        typeof c.playerRosterId === "string" &&
        typeof c.victimRosterId === "string"
      );
    case "knockdown": {
      const dice = c.blockDice;
      const isIntIn = (v: unknown, min: number, max: number) =>
        v == null || (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max);
      return (
        (c.side === "home" || c.side === "away") &&
        typeof c.causerRosterId === "string" &&
        typeof c.victimRosterId === "string" &&
        Array.isArray(dice) &&
        dice.length >= 1 &&
        dice.length <= 3 &&
        dice.every((d) => (BLOCK_DIE_FACES as readonly unknown[]).includes(d)) &&
        dice.includes(c.face) &&
        c.face !== "push" &&
        isIntIn(c.armourRoll, 2, 12) &&
        isIntIn(c.victimAv, 1, 11)
      );
    }
    case "weather":
      // S2: only the 2D6 travels (integer 2..12, the rulebook weather roll);
      // the server derives the weather from it.
      return typeof c.roll === "number" && Number.isInteger(c.roll) && c.roll >= 2 && c.roll <= 12;
    case "endMatch":
      return true;
    case "concede":
      return true;
    case "concedeRespond":
      return typeof c.accept === "boolean";
    case "rollMvp":
    case "resolveMatch":
      // RAU-51: the resolution commands no longer carry the nominations in the
      // body — the server rolls from the PERSISTED per-side `mvpNominations`.
      return true;
    case "drawMvp":
    case "nominateMvp":
      // RAU-51: the caller's side + their six roster ids (6-distinct + roster/
      // availability membership are validated in the store → 400).
      return (
        (c.side === "home" || c.side === "away") &&
        Array.isArray(c.players) &&
        c.players.every((p) => typeof p === "string")
      );
    case "hireJourneyman":
      // RAU-14: the caller's side + the synthetic journeyman id + the decision.
      return (
        (c.side === "home" || c.side === "away") &&
        typeof c.journeymanId === "string" &&
        typeof c.hire === "boolean"
      );
    case "purchaseInducements":
      // LM-30: the purchaser's side + a replace-cart line list ({id,count}[]).
      // Content validation (catalog ids, limits, eligibility, budget) is the
      // store's job (IND-3) — here only the SHAPE is checked.
      return (
        (c.side === "home" || c.side === "away") &&
        Array.isArray(c.items) &&
        c.items.every(
          (line) =>
            typeof line === "object" &&
            line !== null &&
            typeof (line as Record<string, unknown>).id === "string" &&
            typeof (line as Record<string, unknown>).count === "number",
        )
      );
    case "confirmInducements":
      return c.side === "home" || c.side === "away";
    case "preMatchDie":
      // SHAPE only: the die's range is the store's job (its 409 string is the UI
      // contract), so an out-of-range die must REACH the store.
      return (
        (c.side === "home" || c.side === "away") &&
        (c.kind === "fan" || c.kind === "weather" || c.kind === "kick") &&
        typeof c.die === "number"
      );
    case "preMatchLineup":
      return c.side === "home" || c.side === "away";
    case "chooseKicker":
      return (c.side === "home" || c.side === "away") && (c.kicking === "home" || c.kicking === "away");
    case "recordPrayerRolls":
      // LM-33: the caller's side + their rolled faces (SHAPE only: a number[]).
      // Face validation (1-16 ints, distinct, ≤ count, extension-only lock) is
      // the store's job — its 409 strings are the frozen UI contract, so a
      // garbage face must REACH the store, never die here as 400.
      return (
        (c.side === "home" || c.side === "away") &&
        Array.isArray(c.rolls) &&
        c.rolls.every((face) => typeof face === "number")
      );
    case "resolutionWinningsSeen":
    case "resolutionFanRoll":
    case "resolutionMvpConfirm":
    case "resolutionMvpReveal":
    case "resolutionCasualtiesDone":
    case "resolutionJourneymenDone":
      // Per-side wizard commands: the caller's own side only.
      return c.side === "home" || c.side === "away";
    case "resolutionAdvance":
      // The fans→mvp / winnings→fans step advance.
      return (
        (c.side === "home" || c.side === "away") &&
        (c.step === "fans" || c.step === "mvp")
      );
    default:
      return false;
  }
}

/**
 * POST /api/leagues/[id]/fixtures/[fixtureId]/live
 *
 * Control route (LM-2): gates via `liveAccess` then restricts to the fixture
 * coaches (home/away team owners) or the league admin. A league member who is
 * not a fixture coach → 403; a foreign/unknown league → 404 (no existence
 * leak). Runs the pure transition through the store (optimistic `seq` guard →
 * 409 on double-action) and fans the new view state out via the hub after
 * commit. Responses: 200 {view}, 400 (bad command), 403 (spectator), 404
 * (foreign), 409 (invalid transition / seq conflict / consent on played /
 * begin-not-ready).
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; fixtureId: string }> },
) {
  const { id, fixtureId } = await params;
  const session = await auth();
  const userId = session?.user?.id ?? null;

  const gate = await loadFixtureGate(id, fixtureId, userId, "control");
  if (gate.kind === "deny") {
    // OPEN control for a known-but-unauthorized user is 403; foreign/unknown is 404.
    const status = gate.status === 401 ? 401 : gate.status;
    return Response.json({ error: gate.error }, { status });
  }
  const ctx = gate.context;

  // Fixture-coach / admin check (LM-2): owner of home or away team, or the
  // league admin, acts; any other member is a spectator → 403.
  if (
    !ctx.homeOwnerId ||
    !ctx.awayOwnerId ||
    (userId !== ctx.homeOwnerId && userId !== ctx.awayOwnerId && userId !== ctx.league.ownerId)
  ) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  if (userId === null) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let command: unknown;
  try {
    command = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!isControlCommand(command)) {
    return Response.json({ error: "Unsupported command" }, { status: 400 });
  }

  // RAU-40: a finished league is definitive — no live control command (incl. a
  // concede accept/decline) may mutate it further. The SSE read stream above
  // stays open so the finished match remains watchable.
  // RAU-14 EXCEPTION: the post-resolve journeyman hire/let-go is NOT a
  // live-play control — it is the product-mandated post-"Match reported"
  // decision, which for the season's LAST fixture happens AFTER the resolve
  // finished the league atomically. The hire mutates only the team roster /
  // treasury and the persisted journeymen list, never the league or the result.
  // EXCEPTION: conceding the season's last fixture finishes the league BEFORE
  // the acta exists; its closing commands stay open until it is reported.
  const closingUnreported = ctx.result == null && CLOSING_COMMANDS.has(command.type);
  if (ctx.league.status === "finished" && command.type !== "hireJourneyman" && !closingUnreported) {
    return Response.json({ error: "League is finished" }, { status: 409 });
  }

  const now = Date.now();
  const deps = { prisma, hub: liveHub };
  const side = viewerSide(ctx, userId);

  // Lifecycle commands (LM-11/LM-3): consent creates/updates the row, retract
  // clears the boolean, begin takes a ready match live via the first turn.
  if (command.type === "consent") {
    try {
      const result = await consentLiveMatch(
        { fixtureId, fixture: fixtureStartState(ctx), side: command.side, now },
        deps,
      );
      // D19: the POST response carries the per-viewer side (hub frames don't).
      return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
    } catch (error) {
      if ((error as { status?: number }).status === 409) {
        return Response.json({ error: "Cannot consent on played/result fixture" }, { status: 409 });
      }
      throw error;
    }
  }

  if (command.type === "retractConsent") {
    const row = await prisma.liveMatch.findFirst({ where: { fixtureId } });
    if (!row) return Response.json({ error: "Not found" }, { status: 404 });
    try {
      const result = await retractLiveConsent(
        { liveMatchId: row.id, fixtureId, side: command.side, now },
        deps,
      );
      return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
    } catch (error) {
      if ((error as { status?: number }).status === 409) {
        return Response.json({ error: "Sequence conflict" }, { status: 409 });
      }
      throw error;
    }
  }

  if (command.type === "begin") {
    const row = await prisma.liveMatch.findFirst({ where: { fixtureId } });
    if (!row) return Response.json({ error: "Not found" }, { status: 404 });
    try {
      // Materialize both rosters so the live feed/controls resolve player names
      // and dorsals from the very first turn (D21), and return the two Team
      // rows so the kickoff input is built from their server-authoritative
      // treasury + coaching.dedicatedFans (D3/D4, LM-22/23).
      const teams = await materializeTeamRosters(ctx);
      const home = teams.find((t) => t.id === ctx.homeTeamId);
      const away = teams.find((t) => t.id === ctx.awayTeamId);
      // Book order (p. 94): the match only begins once the inducement step is
      // over. Server-enforced here, not just hidden in the UI.
      if (home && away && inducementStepOpen(home, away, row)) {
        return Response.json({ error: "Inducements are not finished yet" }, { status: 409 });
      }
      // Weather and kick toss are part of the pre-match sequence too.
      if (!preMatchComplete(parsePreMatch(row.preMatch))) {
        return Response.json({ error: "Pre-match dice are not finished yet" }, { status: 409 });
      }
      // RAU-13: the begin flow persists a `journeyman` timeline event per side
      // that fields novatos — the served rosters share the fixture GET's naming
      // (deterministic per match), so the feed and the FAB agree on the names.
      const requestedKeys = command.journeymen ?? {};
      const raceIds = (await loadServedRosters(ctx)).raceIds;
      for (const sideKey of ["home", "away"] as const) {
        const key = requestedKeys[sideKey];
        if (key !== undefined && !isJourneymanOption(raceIds[sideKey], key)) {
          return Response.json({ error: "Invalid journeyman position" }, { status: 400 });
        }
      }
      // «Novatos embravecidos» (p. 150): a side that bought it fields 2D3+1 extra
      // journeymen on top of the ones completing the 11 — rolled here, server-side.
      const cart = parsePersistedInducements(row.inducements);
      const boughtFierce = (side: "home" | "away") =>
        (cart?.[side] ?? []).some((item) => item.id === FIERCE_INNOCENTS_ID && item.count > 0);
      const extras = {
        home: boughtFierce("home") ? fierceInnocentsExtra(rollD3(), rollD3()) : 0,
        away: boughtFierce("away") ? fierceInnocentsExtra(rollD3(), rollD3()) : 0,
      };
      const served = await loadServedRosters(ctx, requestedKeys, extras);
      const journeymenSide = (side: "home" | "away") => {
        const jrny = served[side].filter((p) => p.journeyman);
        return jrny.length > 0 ? { count: jrny.length, names: jrny.map((p) => p.name) } : undefined;
      };
      // RAU-14: the PERSISTED journeymen (synthetic id + the served race-bank
      // name) ride the begin write so the post-resolve hire flow can reference
      // them — the same derivation as the timeline event above.
      const persistedJourneymen = (side: "home" | "away") =>
        served[side]
          .filter((p) => p.journeyman)
          .map((p) => ({
            id: p.rosterPlayerId,
            name: p.name,
            positionalKey: p.positionalKey,
            ...(p.extraJourneyman ? { extra: true as const } : {}),
          }));
      // LM-21/LM-16: every kickoff die is rolled server-side here; any rolls in
      // the POST body are ignored. D3 for a minor deduction, the D6 keep pair
      // for a catastrophe, and the per-team 1D6 em + 1D6 fan rolls.
      const diceFor = () => ({
        em: rollD6(),
        d3: rollD3(),
        keep: [rollD6(), rollD6()] as [number, number],
        fan: rollD6(),
      });
      // D1: an online league rolls the Expensive Mistake at a team's NEXT kickoff
      // after a played match — never before the team's first played match.
      const playedBefore = async (teamId: string): Promise<boolean> =>
        (await prisma.fixture.count({
          where: {
            id: { not: fixtureId },
            result: { isNot: null },
            OR: [{ homeTeamId: teamId }, { awayTeamId: teamId }],
          },
        })) > 0;
      const [homePlayed, awayPlayed] = await Promise.all([
        playedBefore(ctx.homeTeamId),
        playedBefore(ctx.awayTeamId),
      ]);
      const kickoff = {
        now,
        half: 1,
        turnNumber: 1,
        home: {
          teamId: ctx.homeTeamId,
          treasury: home ? matchTreasuryOf(home) : 0,
          dedicatedFans: dedicatedFansOf(home?.coaching),
          playedBefore: homePlayed,
        },
        away: {
          teamId: ctx.awayTeamId,
          treasury: away ? matchTreasuryOf(away) : 0,
          dedicatedFans: dedicatedFansOf(away?.coaching),
          playedBefore: awayPlayed,
        },
        dice: { home: diceFor(), away: diceFor() },
        journeymen: {
          home: journeymenSide("home"),
          away: journeymenSide("away"),
        },
      };
      const result = await beginLiveMatch(
        {
          liveMatchId: row.id,
          fixtureId,
          now,
          kickoff,
          // RAU-14: persist the fielded novatos atomically with the begin rows.
          journeymen: {
            home: persistedJourneymen("home"),
            away: persistedJourneymen("away"),
          },
        },
        deps,
      );
      return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
    } catch (error) {
      if ((error as { status?: number }).status === 409) {
        return Response.json({ error: "Sequence conflict" }, { status: 409 });
      }
      throw error;
    }
  }

  // LM-30: the ready-phase inducement purchase — restricted to the caller's OWN
  // side (like nominateMvp/hireJourneyman) and enforced by the store to be the
  // LOWER-TV side with a server-derived |ΔTV| budget. A side-less admin and a
  // coach targeting the rival side are rejected here (409); non-ready / lower-
  // TV / seq / cart errors come from the store (409/400).
  if (command.type === "purchaseInducements") {
    const row = await prisma.liveMatch.findFirst({ where: { fixtureId } });
    if (!row) return Response.json({ error: "Not found" }, { status: 404 });
    if (side === null) {
      return Response.json({ error: "No side to purchase" }, { status: 409 });
    }
    if (command.side !== side) {
      return Response.json({ error: "Not your team" }, { status: 409 });
    }
    try {
      const result = await purchaseInducements(
        {
          fixtureId,
          homeTeamId: ctx.homeTeamId,
          awayTeamId: ctx.awayTeamId,
          side: command.side,
          items: command.items,
          now,
        },
        deps,
      );
      return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 400) return Response.json({ error: "Invalid inducement cart" }, { status: 400 });
      if (status === 404) return Response.json({ error: "Not found" }, { status: 404 });
      if (status === 409) {
        const message = error instanceof Error ? error.message : "Cannot purchase in current state";
        return Response.json({ error: message }, { status: 409 });
      }
      throw error;
    }
  }

  // Book order (p. 94): the side's «done choosing» — own side only; the store
  // enforces ready-only and that the lower-value side waits for the higher one.
  if (command.type === "confirmInducements") {
    const row = await prisma.liveMatch.findFirst({ where: { fixtureId } });
    if (!row) return Response.json({ error: "Not found" }, { status: 404 });
    if (side === null) {
      return Response.json({ error: "No side to confirm" }, { status: 409 });
    }
    if (command.side !== side) {
      return Response.json({ error: "Not your team" }, { status: 409 });
    }
    try {
      const result = await confirmInducements(
        { fixtureId, homeTeamId: ctx.homeTeamId, awayTeamId: ctx.awayTeamId, side: command.side, now },
        deps,
      );
      return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 404) return Response.json({ error: "Not found" }, { status: 404 });
      if (status === 409) {
        const message = error instanceof Error ? error.message : "Cannot confirm in current state";
        return Response.json({ error: message }, { status: 409 });
      }
      throw error;
    }
  }

  // Version 2 line-up check — own side only (403); the store enforces
  // ready-only, the flow version and that it is recorded once.
  if (command.type === "preMatchLineup") {
    if (command.side !== side) {
      return Response.json({ error: "Not your team" }, { status: 403 });
    }
    try {
      const result = await checkPreMatchLineup({ fixtureId, side: command.side, now }, deps);
      return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
    } catch (error) {
      const status = (error as { status?: number }).status;
      const message = error instanceof Error ? error.message : "Cannot check the line-up";
      if (status === 404 || status === 409) {
        return Response.json({ error: message }, { status });
      }
      throw error;
    }
  }

  // Pre-match dice and the kicker choice — own side only; the store enforces
  // ready-only, the die range, the once-recorded lock and the toss winner. The
  // rule's 409 message passes through VERBATIM (frozen UI contract).
  if (command.type === "preMatchDie" || command.type === "chooseKicker") {
    if (side === null) {
      return Response.json({ error: "No side to record pre-match dice" }, { status: 409 });
    }
    if (command.side !== side) {
      return Response.json({ error: "Not your team" }, { status: 409 });
    }
    // The kick-off toss comes after the inducements: knowing who receives must
    // not inform what a coach buys.
    if (command.type === "preMatchDie" && command.kind === "kick") {
      const row = await prisma.liveMatch.findFirst({ where: { fixtureId } });
      if (!row) return Response.json({ error: "Not found" }, { status: 404 });
      const teams = await materializeTeamRosters(ctx);
      const home = teams.find((t) => t.id === ctx.homeTeamId);
      const away = teams.find((t) => t.id === ctx.awayTeamId);
      if (home && away && inducementStepOpen(home, away, row)) {
        return Response.json({ error: "Inducements are not finished yet" }, { status: 409 });
      }
    }
    try {
      const result =
        command.type === "preMatchDie"
          ? await recordPreMatchDie(
              { fixtureId, side: command.side, kind: command.kind, die: command.die, now },
              deps,
            )
          : await chooseKicker({ fixtureId, side: command.side, kicking: command.kicking, now }, deps);
      return Response.json({ view: { ...result.view, viewerSide: side }, tie: result.tie }, { status: 200 });
    } catch (error) {
      const status = (error as { status?: number }).status;
      const message = error instanceof Error ? error.message : "Cannot record pre-match dice";
      if (status === 404 || status === 409) {
        return Response.json({ error: message }, { status });
      }
      throw error;
    }
  }

  // LM-33: the ready-phase prayer-roll capture — restricted to the caller's OWN
  // side (like purchaseInducements); the store enforces ready-only, the
  // purchased count and the extension-only lock. Its 409/404 bodies pass
  // through VERBATIM (`error.message`) — the four LM-33 strings are the frozen
  // UI contract and the S2 prayer block maps them to its inline messages.
  if (command.type === "recordPrayerRolls") {
    if (side === null) {
      return Response.json({ error: "No side to record prayer rolls" }, { status: 409 });
    }
    if (command.side !== side) {
      return Response.json({ error: "Not your team" }, { status: 409 });
    }
    try {
      const result = await recordPrayerRolls(
        { fixtureId, side: command.side, rolls: command.rolls, now },
        deps,
      );
      return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
    } catch (error) {
      const status = (error as { status?: number }).status;
      const message = error instanceof Error ? error.message : "Cannot record prayer rolls";
      if (status === 404 || status === 409) {
        return Response.json({ error: message }, { status });
      }
      throw error;
    }
  }

  // Advance / record / end require an existing live match row.
  const row = await prisma.liveMatch.findFirst({ where: { fixtureId } });
  if (!row) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  const current = liveMatchRowToState(row);

  // requestTurn (LM-13/D17): the NON-active coach nudges the active coach. It
  // does NOT flip the turn nor change turn/clock state — only a labeled event
  // persists, rate-limited by the 60s cooldown.
  if (command.type === "requestTurn") {
    if (side === null) {
      return Response.json({ error: "No side to request a turn" }, { status: 409 });
    }
    if (side === current.activeSide) {
      // The active coach already has the turn.
      return Response.json({ error: "Already your turn" }, { status: 409 });
    }
    if (current.status !== "live") {
      return Response.json({ error: "Match not live" }, { status: 409 });
    }
    // Cooldown (D17): reject a nudge whose last persisted requestTurn is < 60s.
    const lastNudge = await prisma.liveEvent.findFirst({
      where: { liveMatchId: row.id, kind: "requestTurn" },
      orderBy: { id: "desc" },
    });
    const lastNudgeAt = lastNudge ? new Date(lastNudge.createdAt).getTime() : 0;
    if (now - lastNudgeAt < REQUEST_TURN_COOLDOWN_MS) {
      return Response.json({ error: "Request turn cooldown" }, { status: 409 });
    }

    const next = applyRequestTurn(current, { side }, now);
    try {
      await applyTransition({ liveMatchId: row.id, fixtureId, current, next, now }, deps);
    } catch (error) {
      if ((error as { status?: number }).status === 409) {
        return Response.json({ error: "Sequence conflict" }, { status: 409 });
      }
      throw error;
    }
    return Response.json({ view: toLiveViewState(next, now, { viewerSide: side }) }, { status: 200 });
  }

  // takeTurn (match-flow-v2): the NON-active coach takes the turn without
  // asking. It is the active side's pass, recorded by the other coach.
  if (command.type === "takeTurn") {
    if (row.flowVersion !== 2) {
      return Response.json({ error: "Not available for this match" }, { status: 409 });
    }
    if (side === null) {
      return Response.json({ error: "No side to take the turn" }, { status: 409 });
    }
    if (side === current.activeSide) {
      return Response.json({ error: "Already your turn" }, { status: 409 });
    }
    if (current.status !== "live") {
      return Response.json({ error: "Match not live" }, { status: 409 });
    }
    const next = applyEndTurn(current, { side: current.activeSide, reason: "voluntary" }, now);
    // At a half boundary the same side plays again, and the last turn ends the
    // match: passing would not give the caller a turn.
    if (next.status !== "live" || next.activeSide !== side) {
      return Response.json({ error: "No turn to take" }, { status: 409 });
    }
    try {
      await applyTransition({ liveMatchId: row.id, fixtureId, current, next, now }, deps);
    } catch (error) {
      if ((error as { status?: number }).status === 409) {
        return Response.json({ error: "Sequence conflict" }, { status: 409 });
      }
      throw error;
    }
    return Response.json({ view: toLiveViewState(next, now, { viewerSide: side }) }, { status: 200 });
  }

  // RAU-38 concede commands: a fixture coach with a side proposes to concede or
  // responds (accept/decline) to the rival's proposal. The state machine guards
  // live-only + responder roles; the admin/spectator without a side is rejected
  // with 409 (mirrors the requestTurn no-side guard). NOT turn-phase events —
  // they skip the LM-12 side gate below.
  if (command.type === "concede") {
    if (side === null) {
      return Response.json({ error: "No side to concede" }, { status: 409 });
    }
    try {
      const result = await proposeConcedeLiveMatch(
        { liveMatchId: row.id, fixtureId, side, now },
        deps,
      );
      return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
    } catch (error) {
      if ((error as { status?: number }).status === 409) {
        return Response.json({ error: "Cannot concede in current state" }, { status: 409 });
      }
      throw error;
    }
  }

  if (command.type === "concedeRespond") {
    if (side === null) {
      return Response.json({ error: "No side to respond" }, { status: 409 });
    }
    try {
      const result = command.accept
        ? await acceptConcedeLiveMatch(
            {
              liveMatchId: row.id,
              fixtureId,
              side,
              homeTeamId: ctx.homeTeamId,
              awayTeamId: ctx.awayTeamId,
              leagueId: ctx.leagueId,
              now,
            },
            deps,
          )
        : await declineConcedeLiveMatch({ liveMatchId: row.id, fixtureId, side, now }, deps);
      return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
    } catch (error) {
      if ((error as { status?: number }).status === 409) {
        return Response.json({ error: "Cannot respond to concede in current state" }, { status: 409 });
      }
      throw error;
    }
  }

  // RAU-49/RAU-51: the end-of-match RESOLUTION commands. `nominateMvp` is the
  // per-coach nomination of their OWN side (the route enforces the caller owns
  // that side's team); `rollMvp` is a server-owned preview that requires BOTH
  // sides nominated and reveals the rolled MVP grantees + post-match FF,
  // persisting them as `pendingResolution` so the commit reuses the SAME rolls;
  // the `resolveMatch` command is THE CLOSURE — it persists the PE awards, the
  // treasuries, the FF snapshot, the `MatchResult` row, closes the fixture
  // (idempotent for the concede walkover) and runs `maybeCloseLeague` in ONE
  // transaction. All three skip the LM-12 side gate below (they are not
  // turn-phase events); the coach/admin gate + the finished-league guard already
  // ran. `nominateMvp` is additionally restricted to the side's OWN owner.
  // Closing phase: each coach draws their own side; the league admin may draw
  // either one so an absent coach never blocks the match report.
  if (command.type === "drawMvp") {
    if (userId !== ctx.league.ownerId && command.side !== side) {
      return Response.json({ error: "Not your team" }, { status: 409 });
    }
    try {
      const result = await drawLiveMvp(
        {
          fixtureId,
          teamId: command.side === "home" ? ctx.homeTeamId : ctx.awayTeamId,
          side: command.side,
          players: command.players,
          now,
        },
        deps,
      );
      return Response.json(
        { view: { ...result.view, viewerSide: side }, draw: result.draw, mvp: result.mvp },
        { status: 200 },
      );
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 400) return Response.json({ error: "Invalid MVP nominations" }, { status: 400 });
      if (status === 409) {
        return Response.json({ error: "Cannot draw the MVP in current state" }, { status: 409 });
      }
      if (status === 404) return Response.json({ error: "Not found" }, { status: 404 });
      throw error;
    }
  }

  if (command.type === "nominateMvp") {
    if (side === null) {
      return Response.json({ error: "No side to nominate" }, { status: 409 });
    }
    if (command.side !== side) {
      return Response.json({ error: "Not your team" }, { status: 409 });
    }
    try {
      const result = await nominateMvpLiveMatch(
        {
          fixtureId,
          teamId: command.side === "home" ? ctx.homeTeamId : ctx.awayTeamId,
          side: command.side,
          players: command.players,
          now,
        },
        deps,
      );
      return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 400) return Response.json({ error: "Invalid MVP nominations" }, { status: 400 });
      if (status === 409) {
        return Response.json({ error: "Cannot nominate MVP in current state" }, { status: 409 });
      }
      if (status === 404) return Response.json({ error: "Not found" }, { status: 404 });
      throw error;
    }
  }

  if (command.type === "rollMvp") {
    try {
      const roll = await rollLiveMvp(
        {
          fixtureId,
          homeTeamId: ctx.homeTeamId,
          awayTeamId: ctx.awayTeamId,
          now,
        },
        deps,
      );
      return Response.json({ view: toLiveViewState(current, now, { viewerSide: side }), roll }, { status: 200 });
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 400) return Response.json({ error: "Invalid MVP nominations" }, { status: 400 });
      if (status === 409) {
        if ((error as Error).message === "both sides must nominate first") {
          return Response.json({ error: "Both sides must nominate first" }, { status: 409 });
        }
        if ((error as Error).message === "seq conflict") {
          return Response.json({ error: "The match changed, reload the match" }, { status: 409 });
        }
        return Response.json({ error: "Cannot roll MVP for a resolved match" }, { status: 409 });
      }
      if (status === 404) return Response.json({ error: "Not found" }, { status: 404 });
      throw error;
    }
  }

  if (command.type === "resolveMatch") {
    try {
      // Lazy Player backfill parity with the result route: the PE/casualty
      // writes target Player rows keyed by (teamId, rosterPlayerId).
      await materializeTeamRosters(ctx);
      const resolved = await resolveLiveMatch(
        {
          fixtureId,
          leagueId: ctx.leagueId,
          homeTeamId: ctx.homeTeamId,
          awayTeamId: ctx.awayTeamId,
          loadedBy: userId as string,
          now,
        },
        deps,
      );
      return Response.json(
        { view: toLiveViewState(current, now, { viewerSide: side }), resolved },
        { status: 200 },
      );
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 400) return Response.json({ error: "Invalid MVP nominations" }, { status: 400 });
      if (status === 409) {
        if ((error as Error).message === "both sides must nominate first") {
          return Response.json({ error: "Both sides must nominate first" }, { status: 409 });
        }
        if ((error as Error).message === "seq conflict") {
          return Response.json({ error: "The match changed, reload the match" }, { status: 409 });
        }
        return Response.json({ error: "Cannot resolve match in current state" }, { status: 409 });
      }
      if (status === 404) return Response.json({ error: "Not found" }, { status: 404 });
      throw error;
    }
  }

  // RAU-14: the post-resolve journeyman decision (hire / let go). Restricted to
  // the side's OWN owner like `nominateMvp` — each coach decides their own
  // Novatos; an admin/bye viewer without a side is rejected with 409.
  if (command.type === "hireJourneyman") {
    if (side === null) {
      return Response.json({ error: "No side to hire" }, { status: 409 });
    }
    if (command.side !== side) {
      return Response.json({ error: "Not your team" }, { status: 409 });
    }
    try {
      const result = await hireJourneymanLiveMatch(
        {
          fixtureId,
          teamId: command.side === "home" ? ctx.homeTeamId : ctx.awayTeamId,
          side: command.side,
          journeymanId: command.journeymanId,
          hire: command.hire,
          now,
        },
        deps,
      );
      return Response.json(result, { status: 200 });
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 400) return Response.json({ error: "Unknown journeyman" }, { status: 400 });
      if (status === 404) return Response.json({ error: "Not found" }, { status: 404 });
      if (status === 409) {
        const message = error instanceof Error ? error.message : "Cannot hire in current state";
        return Response.json({ error: message }, { status: 409 });
      }
      throw error;
    }
  }

  // The per-side RESOLUTION WIZARD commands (RAU-52 rework): each coach advances
  // THEIR OWN side's step cursor (winnings → fans → mvp → mvp-done → casualties
  // → journeymen → done). Every command is restricted to the caller's OWN side
  // (like `nominateMvp`), persists the side's progress server-side (a refresh
  // resumes at the persisted step), and is idempotent — a re-sent command after
  // the side already advanced returns the current view.
  if (
    command.type === "resolutionWinningsSeen" ||
    command.type === "resolutionFanRoll" ||
    command.type === "resolutionAdvance" ||
    command.type === "resolutionMvpConfirm" ||
    command.type === "resolutionMvpReveal" ||
    command.type === "resolutionCasualtiesDone" ||
    command.type === "resolutionJourneymenDone"
  ) {
    if (side === null) {
      return Response.json({ error: "No side to resolve" }, { status: 409 });
    }
    if (command.side !== side) {
      return Response.json({ error: "Not your team" }, { status: 409 });
    }
    const input = {
      fixtureId,
      teamId: command.side === "home" ? ctx.homeTeamId : ctx.awayTeamId,
      side: command.side,
      now,
      // The close context: the LAST wizard command that reaches BOTH-done
      // auto-closes the match atomically (RAU-40 kept).
      leagueId: ctx.leagueId,
      homeTeamId: ctx.homeTeamId,
      awayTeamId: ctx.awayTeamId,
      loadedBy: userId as string,
    };
    try {
      switch (command.type) {
        case "resolutionWinningsSeen": {
          const result = await resolutionWinningsSeen(input, deps);
          return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
        }
        case "resolutionFanRoll": {
          const result = await resolutionFanRoll(input, deps);
          return Response.json(
            { view: { ...result.view, viewerSide: side }, fans: result.fans },
            { status: 200 },
          );
        }
        case "resolutionAdvance": {
          const result = await resolutionAdvance({ ...input, step: command.step }, deps);
          return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
        }
        case "resolutionMvpConfirm": {
          const result = await resolutionMvpConfirm(input, deps);
          return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
        }
        case "resolutionMvpReveal": {
          const result = await resolutionMvpReveal(input, deps);
          return Response.json(
            { view: { ...result.view, viewerSide: side }, mvp: result.mvp },
            { status: 200 },
          );
        }
        case "resolutionCasualtiesDone": {
          const result = await resolutionCasualtiesDone(input, deps);
          return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
        }
        case "resolutionJourneymenDone": {
          const result = await resolutionJourneymenDone(input, deps);
          return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
        }
      }
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 400) return Response.json({ error: "Invalid resolution command" }, { status: 400 });
      if (status === 404) return Response.json({ error: "Not found" }, { status: 404 });
      if (status === 409) {
        const message = error instanceof Error ? error.message : "Cannot advance the resolution in current state";
        return Response.json({ error: message }, { status: 409 });
      }
      throw error;
    }
  }

  // Design B (RAU-82): the RIVAL acknowledges an event card — informational
  // only, never blocks the match (the event was already consumed at record
  // time). Only a coach with a side may ack; the store enforces the
  // author-vs-rival side rule and persists the ack on the LiveEvent row.
  if (command.type === "acknowledgeEvent") {
    if (side === null || userId === null) {
      return Response.json({ error: "No side to acknowledge an event" }, { status: 409 });
    }
    try {
      const result = await acknowledgeEventLiveMatch(
        {
          liveMatchId: row.id,
          fixtureId,
          eventSeq: command.eventSeq,
          side,
          userId,
          status: command.status,
          now,
        },
        deps,
      );
      return Response.json({ view: { ...result.view, viewerSide: side } }, { status: 200 });
    } catch (error) {
      if ((error as { status?: number }).status === 409) {
        return Response.json({ error: "Cannot acknowledge this event" }, { status: 409 });
      }
      throw error;
    }
  }

  // S2 weather capture ("Cambiar clima"): the side-less weather event rides
  // the SAME ACTIVE-coach window as its "+ Evento" siblings (MVA-4) — a
  // side-less admin (D14 lifecycle-only) or the non-active coach may not
  // record it (409, no mutation).
  if (
    (command.type === "weather" || command.type === "timeOut") &&
    (side === null || side !== current.activeSide)
  ) {
    return Response.json({ error: "Not your turn" }, { status: 409 });
  }

  // «Tiempo muerto» comes from the kick-off table, so once per drive: the latest
  // drive boundary or time out must not already be a time out (a retried press).
  if (command.type === "timeOut") {
    const latest = await prisma.liveEvent.findFirst({
      where: { liveMatchId: row.id, kind: { in: ["start", "td", "endHalf", "timeOut"] } },
      orderBy: { seq: "desc" },
    });
    if (latest?.kind === "timeOut") {
      return Response.json({ error: "Ya se ha usado el tiempo muerto en esta entrada" }, { status: 409 });
    }
  }

  // T26a (L88): the casualty SPP stamp — computed ONLY for caused casualties
  // (a causer present); self-inflicted crowd/dodge carries NO flags (absence
  // is the contract). Consumed by `recordCasualty` at the transition below.
  let casualtyStamp: { causerSkills?: readonly string[]; brawlinBrutes?: boolean } | undefined;

  // Side-aware event gate (LM-12/D14): only run the pure side matrix for the
  // event commands (endTurn/pass, TD, completion, casualty, foul); a deny maps
  // to 409 (the only callers reaching here are fixture coaches or the no-team
  // admin — a spectator member was already 403'd by the coach/admin gate above,
  // and a foreign user 404'd by `loadFixtureGate`).
  if (command.type === "knockdown") {
    // Only the coach whose turn it is blocks.
    if (command.side !== side || side !== current.activeSide) {
      return Response.json({ error: "Not your turn" }, { status: 409 });
    }
    const served = await loadServedRosters(ctx);
    const rival = command.side === "home" ? "away" : "home";
    if (
      !served[command.side].some((p) => p.rosterPlayerId === command.causerRosterId) ||
      !served[rival].some((p) => p.rosterPlayerId === command.victimRosterId)
    ) {
      return Response.json({ error: "Invalid actor side" }, { status: 409 });
    }
  }

  // «Ambos caen»: the attacker's injury arrives as an own-side block casualty.
  // The causer (the defender, who earns the SPP) comes from the persisted
  // knockdown, never from the client, and each knockdown pays out once.
  let bothDownFromKnockdown = false;
  if (
    command.type === "casualty" &&
    command.side === side &&
    command.cause === "block" &&
    command.causerRosterId == null
  ) {
    const causer = await bothDownCauserOf(row.id, command.victimRosterId);
    if (causer != null) {
      bothDownFromKnockdown = true;
      command.causerRosterId = causer;
      command.bothDown = true;
    }
  }

  if (
    command.type === "endTurn" ||
    command.type === "td" ||
    command.type === "completion" ||
    command.type === "interception" ||
    command.type === "throwTeamMate" ||
    command.type === "landedSafe" ||
    command.type === "casualty" ||
    command.type === "foul"
  ) {
    const kind: EventKind =
      command.type === "endTurn"
        ? "passTurn"
        : command.type === "td"
          ? "td"
          : command.type === "completion"
            ? "completion"
            : command.type === "interception"
              ? "interception"
              : command.type === "throwTeamMate"
                ? "throwTeamMate"
                : command.type === "landedSafe"
                  ? "landedSafe"
                  : command.type === "casualty"
                    ? "casualty"
                    : "foul";
    const victimSide = command.type === "casualty" ? command.side : undefined;
    // D1: for a casualty pass the cause + `bothDown` marker INTO the pure side
    // matrix so the ONE additive non-active both-down shape can open the gate
    // (and only that shape — every other marker combination still denies here).
    const casualtyCause = command.type === "casualty" ? command.cause : undefined;
    const casualtyBothDown = command.type === "casualty" ? command.bothDown : undefined;
    if (
      resolveEventPermission({
        callerSide: side,
        activeSide: current.activeSide,
        kind,
        victimSide,
        cause: casualtyCause,
        bothDown: casualtyBothDown,
        rivalTurn: command.type === "td" ? command.rivalTurn : undefined,
      }) === "deny"
    ) {
      return Response.json({ error: "Not your turn" }, { status: 409 });
    }

    // A rival-turn TD is recorded only by the coach who scored it.
    if (command.type === "td" && command.rivalTurn === true && command.side !== side) {
      return Response.json({ error: "Not your team" }, { status: 409 });
    }

    if (command.type === "casualty") {
      // Design B (RAU-82): casualties are recorded DIRECTLY — one phase, the
      // event is consumed instantly and the rival's ack is informational.
      // D1 SHAPE GATE (LM-12): `bothDown` is accepted ONLY on the NON-active
      // both-down block form — rival victim, own (defender) causer, cause
      // `block`, and a caller who is NOT the active coach. Any other marker
      // combination (the active's defender record, an own-victim, a non-block
      // cause, or a missing causer) is REJECTED with no mutation.
      if (command.bothDown === true && !bothDownFromKnockdown) {
        const validBothDown =
          side !== current.activeSide &&
          command.side !== side &&
          command.cause === "block" &&
          command.causerRosterId != null;
        if (!validBothDown) {
          return Response.json(
            { error: "bothDown marker only valid on the non-active both-down block form" },
            { status: 409 },
          );
        }
        // Valid non-active both-down: it is an OPPONENT-victim `block` casualty
        // with the causer already required below (the actor invariant validates
        // the causer resolves OPPOSITE the victim).
      }
      if (command.side === side && !bothDownFromKnockdown) {
        if (command.cause !== "dodge" && command.cause !== "crowd") {
          return Response.json({ error: "Self-inflicted casualties are dodge/crowd only" }, { status: 409 });
        }
        if (command.causerRosterId != null) {
          return Response.json({ error: "Invalid actor side" }, { status: 409 });
        }
      } else if (!bothDownFromKnockdown) {
        if (!CAUSE_REQUIRES_CAUSER.has(command.cause)) {
          return Response.json({ error: "Caused casualties require a causer cause" }, { status: 409 });
        }
        if (command.causerRosterId == null) {
          return Response.json({ error: "A causer is required for this cause" }, { status: 409 });
        }
      }
    }

    // LM-12 actor-side invariants (D1): a foul's victim MUST resolve to a
    // roster player on the side OPPOSITE the aggressor. The pure check needs the
    // materialized rosters, so we load them here (after the side gate, only for
    // foul/casualty). A deny → 409 with no mutation.
    if (command.type === "foul" || command.type === "casualty") {
      // T26a: ONE served-rosters load feeds BOTH the LM-12 side map and the
      // casualty stamp (causer skills + causer-side raceId) — the previous
      // `loadRosterSideMap` round-trip re-queried the same rows and dropped
      // everything but the id sets. The invariant gate is unchanged: the same
      // two Sets derived from the same rows (incl. RAU-13 journeymen — a
      // served journeyman must pass the actor invariants like any roster
      // player; nothing is persisted for it after the match).
      const served = await loadServedRosters(ctx);
      const rosters: RosterSideMap = {
        home: new Set(served.home.map((p) => p.rosterPlayerId)),
        away: new Set(served.away.map((p) => p.rosterPlayerId)),
      };
      const actorSide = command.side; // foul = aggressor side; casualty = victim side
      const opponentId =
        command.type === "foul"
          ? command.victimRosterId
          : command.type === "casualty"
            ? command.causerRosterId
            : undefined;
      if (
        checkActorInvariant({
          kind: command.type,
          actorSide,
          opponentId,
          cause: command.type === "casualty" ? command.cause : undefined,
          rosters,
        }) === "deny"
      ) {
        return Response.json({ error: "Invalid actor side" }, { status: 409 });
      }
      // T26a (L88): the SPP stamp — ONLY for caused casualties (the invariant
      // above proved the causer resolves OPPOSITE the victim, so `playerSide`
      // resolves the EARNEE's side). A foul or a self-inflicted crowd/dodge
      // (no causer) carries NO flags (foul SPP is prayer-13-only).
      if (command.type === "casualty" && command.causerRosterId != null) {
        const causerSide = playerSide(rosters, command.causerRosterId);
        if (causerSide != null) {
          const causer = served[causerSide].find(
            (p) => p.rosterPlayerId === command.causerRosterId,
          );
          const rawSkills: unknown = causer?.skills;
          casualtyStamp = {
            // The causer's skill refs, filtered to strings — an honest `[]`
            // presence marker when the causer has no skills at all.
            causerSkills: Array.isArray(rawSkills)
              ? rawSkills.filter((s): s is string => typeof s === "string")
              : [],
            // The earner's team race (cmd.side is the VICTIM's side here).
            brawlinBrutes: brawlinBrutesRace(served.raceIds[causerSide]),
          };
        }
      }
    }
  }

  let next: LiveMatchState | null = null;
  if (command.type === "endTurn") {
    // LM-28: reject an out-of-set or malformed reason with 409 + NO mutation
    // BEFORE applyEndTurn (the side gate / live-only gate already 409 above;
    // this closes the last invalid input that must never mutate).
    if (command.reason != null && !isTurnReason(command.reason)) {
      return Response.json({ error: "Invalid turn reason" }, { status: 409 });
    }
    try {
      // LM-28: an optional, pre-validated reason is forwarded into the pure
      // transition (the check above proved it legal; absent → voluntary default).
      next = applyEndTurn(
        current,
        { side: command.side, reason: command.reason ?? "voluntary" },
        now,
      );
    } catch {
      return Response.json({ error: "Invalid transition" }, { status: 409 });
    }
  } else if (command.type === "td") {
    // T26a (L88): the «Brutos Peleones» TD modifier keys on the SCORER's
    // team race (the earner) — a small team-only race lookup, OUTSIDE the
    // try below so a database failure surfaces as itself, never as a 409
    // "Invalid transition". Stamped only when true; `applyTD` keeps the
    // payload `{}` otherwise (additive).
    const teamRows =
      (await prisma.team.findMany({
        where: { id: { in: [ctx.homeTeamId, ctx.awayTeamId] } },
        select: { id: true, raceId: true },
      })) ?? [];
    const scorerTeamId = command.side === "home" ? ctx.homeTeamId : ctx.awayTeamId;
    const scorerRaceId = teamRows.find((t) => t.id === scorerTeamId)?.raceId ?? "human";
    try {
      next = applyTD(
        current,
        {
          side: command.side,
          playerRosterId: command.playerRosterId,
          ...(command.rivalTurn === true ? { rivalTurn: true } : {}),
          ...(brawlinBrutesRace(scorerRaceId) ? { brawlinBrutes: true } : {}),
        },
        now,
      );
    } catch {
      return Response.json({ error: "Invalid transition" }, { status: 409 });
    }
  } else if (command.type === "completion") {
    // LM-15: the active-coach branch is enforced by the side gate above. A
    // completion appends a ★1 event with NO turn flip.
    next = applyCompletion(current, { side: command.side, playerRosterId: command.playerRosterId }, now);
  } else if (
    command.type === "interception" ||
    command.type === "throwTeamMate" ||
    command.type === "landedSafe"
  ) {
    // LM-13 (Slice E): the acta-vocabulary scored actions ride the SAME gate as
    // completion (side gate above) and the TD-style pure guard (live + active
    // side) — a wrong-side/wrong-turn record throws and maps to 409. Appends the
    // ★N event with NO turn flip.
    try {
      next = applyScoredAction(
        current,
        { kind: command.type, side: command.side, playerRosterId: command.playerRosterId },
        now,
      );
    } catch {
      return Response.json({ error: "Invalid transition" }, { status: 409 });
    }
  } else if (command.type === "casualty") {
    // Design B: casualties are recorded DIRECTLY (one phase, no confirm) — the
    // band is derived server-side from the 1D16 roll. A roll/derivation failure
    // (e.g. a permanent band without the 1D6) maps to 409, never a 500.
    try {
      next = recordCasualty(current, command, now, casualtyStamp);
    } catch {
      return Response.json({ error: "Invalid casualty roll" }, { status: 409 });
    }
  } else if (command.type === "knockdown") {
    try {
      next = applyKnockdown(current, command, now);
    } catch {
      return Response.json({ error: "Invalid transition" }, { status: 409 });
    }
  } else if (command.type === "foul") {
    next = recordFoul(current, command, now);
  } else if (command.type === "weather") {
    // S2: appends the side-less weather event like every recorded event, with
    // NO turn flip. The LIVE guard throws and maps to 409 (no mutation) like
    // the scored actions.
    try {
      next = applyWeatherChange(current, { roll: command.roll }, now);
    } catch {
      return Response.json({ error: "Invalid transition" }, { status: 409 });
    }
  } else if (command.type === "timeOut") {
    try {
      next = applyTimeOut(current, now);
    } catch {
      return Response.json({ error: "Invalid transition" }, { status: 409 });
    }
  } else if (command.type === "endMatch") {
    try {
      next = applyEndMatch(current, now);
    } catch {
      return Response.json({ error: "Invalid transition" }, { status: 409 });
    }
  }

  if (!next) {
    return Response.json({ error: "Unsupported command" }, { status: 400 });
  }

  try {
    await applyTransition({ liveMatchId: row.id, fixtureId, current, next, now }, deps);
  } catch (error) {
    if ((error as { status?: number }).status === 409) {
      return Response.json({ error: "Sequence conflict" }, { status: 409 });
    }
    throw error;
  }

  return Response.json({ view: toLiveViewState(next, now, { viewerSide: side }) }, { status: 200 });
}

/** Records a casualty DIRECTLY (design B, RAU-82): the band is DERIVED
 * server-side from the 1D16 roll via the rulebook table (with the 1D6 attribute
 * roll when the band is permanent), never client-chosen. The event is consumed
 * instantly — the rival's ✓/✗ acknowledgement is informational only. The
 * payload carries the causer when the cause requires one (blitz/foul/block);
 * self-inflicted dodge/crowd carries none (the invariant gate already
 * rejected a causer). T26a (L88): the optional `stamp` adds the SPP flags —
 * `causerSkills` (honest `[]` marker) and the «Brutos Peleones» earner flag —
 * ONLY for caused casualties (stamp absent = no flags). */
function recordCasualty(
  state: LiveMatchState,
  cmd: Extract<ControlCommand, { type: "casualty" }>,
  now: number,
  stamp?: { causerSkills?: readonly string[]; brawlinBrutes?: boolean },
): LiveMatchState {
  validateCasualtyRolls(cmd.roll16, cmd.roll6);
  const { band, permanentAttribute: permanentAttributeOutcome } = deriveCasualtyOutcome(cmd.roll16, cmd.roll6);
  return {
    ...state,
    seq: state.seq,
    events: [
      ...state.events,
      {
        seq: state.seq + 1,
        kind: "casualty",
        side: cmd.side,
        playerRosterId: cmd.victimRosterId,
        half: state.half,
        turnNumber: state.turnNumber,
        payload: {
          victimRosterId: cmd.victimRosterId,
          ...(cmd.causerRosterId != null ? { causerRosterId: cmd.causerRosterId } : {}),
          cause: cmd.cause,
          roll16: cmd.roll16,
          ...(cmd.roll6 != null ? { roll6: cmd.roll6 } : {}),
          band,
          /** LM-12/D1: the non-active both-down casualty carries the additive
           * marker onto the persisted payload (absent for a plain block). */
          ...(cmd.bothDown === true ? { bothDown: true } : {}),
          /** T26a (L88): the SPP flags for CAUSED casualties — the causer's
           * skill refs (honest `[]` presence marker) and the «Brutos
           * Peleones» earner marker. Absent without a stamp (self-inflicted
           * crowd/dodge: absence is the contract). */
          ...(stamp?.causerSkills != null ? { causerSkills: [...stamp.causerSkills] } : {}),
          ...(stamp?.brawlinBrutes === true ? { brawlinBrutes: true } : {}),
          ...(permanentAttributeOutcome != null ? { permanentAttribute: permanentAttributeOutcome } : {}),
        },
        at: now,
      },
    ],
  };
}

/** Records a foul event (D10: no parallel dice path; result POST stays
 * authoritative). LM-6: the payload carries the REQUIRED `victimRosterId`. */
function recordFoul(state: LiveMatchState, cmd: Extract<ControlCommand, { type: "foul" }>, now: number): LiveMatchState {
  return {
    ...state,
    events: [
      ...state.events,
      {
        seq: state.seq + 1,
        kind: "foul",
        side: cmd.side,
        playerRosterId: cmd.playerRosterId,
        half: state.half,
        turnNumber: state.turnNumber,
        payload: { victimRosterId: cmd.victimRosterId },
        at: now,
      },
    ],
  };
}
