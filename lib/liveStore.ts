/**
 * Live-match persistence + fan-out store (LM-6, D16/D18).
 *
 * The control POST uses these functions to run the pure transition (from
 * `lib/liveMatch.ts`) and persist it atomically under an optimistic `seq`
 * guard, then publish to the hub AFTER commit:
 *
 * - `consentLiveMatch` creates the LiveMatch row on FIRST consent (D16) or
 *   applies a subsequent consent as a transition; when both booleans are true
 *   the persisted status becomes `ready` (LM-11).
 * - `retractLiveConsent` clears a side's boolean and returns the row to
 *   `pending`.
 * - `beginLiveMatch` runs `ready → live` ONLY via the first turn (LM-3).
 * - `applyTransition` bumps an existing LiveMatch row via `updateMany({ where: {
 *   id, seq: prev } })`; a 0-row result ⇒ double action / seq conflict → 409. The
 *   delta LiveEvent(s) are created in the same transaction so the guard and the
 *   append are atomic. Publish happens only after the transaction commits.
 *
 * The unified clock (LM-5) makes the DB the source of truth: the active side's
 * accumulator is bumped at boundaries (`applyTransition` callers already folded
 * in-flight via `accumulate`; `pauseLiveMatch` bumps it on grace expiry per LM-7/
 * D18) and `clockStartedAt` is the running segment start (null while paused or
 * pre-live). `seq` remains monotonically increasing (LM-6).
 */

import { defaultFlowVersion } from "@/lib/matchFlow";
import { matchActivePrayersFromRolls,
  cartCost,
} from "@/lib/rules/inducements";
import { Prisma, type LiveMatch, type LiveEvent, type Player } from "@prisma/client";
import {
  beginMatch,
  type LiveMatchTransitionEvent,
  consentStart,
  retractConsent,
  proposeConcede,
  declineConcede,
  acceptConcede,
  toLiveViewState,
  isStartableFixture,
  parseMvpNominations,
  parseMvpGrantees,
  resolutionBegun,
  parseResolutionState,
  EMPTY_MVP_NOMINATIONS,
  EMPTY_RESOLUTION_STATE,
  type FixtureStartState,
  type LiveMatchState,
  type MvpNominations,
  type ResolutionSideState,
  type ResolutionState,
  type TeamSide,
  hasMvpDraw,
  parseMvpDraws,
  type MvpDraw,
} from "./liveMatch";
import { eventAuthorSide, isAckableKind } from "./livePhase";
import { buildKickoffEvents, type BuildKickoffEventsInput } from "./kickoff";
import { maybeCloseLeague } from "./standings";
import { computeWinnings, recordedAttendanceFf, preMatchFanFactor, rollPostMatchFanFactor, type MatchOutcome, type FanFactorDirection } from "@/lib/rules";
import { rollD3, rollD6 } from "@/lib/random";
import { clearSuspensionUpdate, injurySuspensionUpdate, isLastingBand } from "@/lib/playerInjuries";
import {
  computeMvpGrantee,
  computePettyCash,
  deriveWinnerId,
} from "@/lib/result";
import {
  addMvpPe,
  casualtyVictimsFromEvents,
  deriveLivePeAwards,
  journeymanMatchEarned,
  journeymanSnapshotEarned,
  validateMvpNominations,
  validateSingleMvpNomination,
  type ResolveEventLike,
  type SnapshotSideLike,
} from "./liveResolve";
import { DEFAULT_COACHING, isCoachingStaff, type PlayerEntry } from "@/features/teams/types";
import { dedicatedFansUpdate } from "@/features/teams/roster";
import { getRaceById } from "@/features/teams/data/races";
import {
  MAX_PLAYERS,
} from "@/features/teams/roster";
import { createId } from "@/features/teams/id";
import {
  linemanPositionalOf,
  parsePersistedJourneymen,
  type PersistedJourneyman,
  type PersistedJourneymen,
} from "./journeymen";
import {
  chooseKicking,
  emptyPreMatch,
  parsePreMatch,
  recordPreMatchDie as recordDie,
  type PreMatchDieKind,
  type PreMatchResult,
  preMatchWeather,
} from "./rules/preMatch";
import {
  d6OfFanDie,
  parsePreMatchState,
  recordFanDie,
  recordLineupCheck,
  type PreMatchState,
} from "./preMatchState";
import {
  currentTeamValue,
  fieldedJourneymenOf,
  inducementPlanOf,
  inducementTreasuryCost,
  matchBudgetOf,
  matchTreasuryOf,
  type TeamValueRow,
} from "./teamValue";
import {
  emptyPersistedInducements,
  inducementsConfirmed,
  getInducement,
  parsePersistedInducements,
  parsePrayerRolls,
  validateCart,
  type InducementCartItem,
  type PersistedInducements,
  type PersistedPrayerRolls,
} from "./rules/inducements";

/** Minimal Prisma transaction surface the store uses (injectable for tests). */
export interface StoreTx {
  liveMatch: {
    updateMany(args: Prisma.LiveMatchUpdateManyArgs): Promise<{ count: number }>;
    create?(args: Prisma.LiveMatchCreateArgs): Promise<LiveMatch>;
    /** LMR-2: the reset deletes the fixture's LiveMatch row (its LiveEvents
     * cascade by FK) in the SAME transaction that clears the fixture scores. */
    deleteMany(args: Prisma.LiveMatchDeleteManyArgs): Promise<{ count: number }>;
    /** RAU-44: the finish-time idempotency read — already-persisted winnings
     * are never recomputed/overwritten (the row is terminal once finished). */
    findUnique(args: {
      where: { id: string };
      select: { winnings: true };
    }): Promise<{ winnings: Prisma.JsonValue | null } | null>;
  };
  liveEvent: {
    /** The kickoff `fan_factor` row, read by the finish-time winnings. */
    findFirst(args: Prisma.LiveEventFindFirstArgs): Promise<LiveEvent | null>;
    create(args: Prisma.LiveEventCreateArgs): Promise<LiveEvent>;
    /** RAU-49: appends the home+away mvp events (LM-mvp parity) and resolves the
     * next event seq in the same transaction as the resolve write. */
    aggregate(args: {
      where: { liveMatchId: string };
      _max: { seq: true };
    }): Promise<{ _max: { seq: number | null } | null }>;
    createMany(args: Prisma.LiveEventCreateManyArgs): Promise<{ count: number }>;
  };
  team: {
    updateMany(args: Prisma.TeamUpdateManyArgs): Promise<{ count: number }>;
    /** RAU-44: reads each side's `coaching` JSON to derive its roster
     * dedicated-fans characteristic for the finish-time winnings formula. The
     * RAU-49 resolve widens the read to the roster/race/players (roster
     * validation, dedicated fans, petty-cash TV) and RAU-51 adds each player's
     * `alive`/`missNextMatch` so `nominateMvp` can reject dead/suspended
     * nominees — all callers pass the FULL select so one concrete signature
     * serves every read. */
    findMany(args: {
      where: { id: { in: string[] } };
      select: {
        id: true;
        raceId: true;
        roster: true;
        coaching: true;
        /** RAU-14: the hire command reads the team's treasury for the balance
         * guard + the paid decrement. */
        treasury: true;
        startingTreasury: true;
        players: {
          select: { rosterPlayerId: true; valueBonus: true; alive: true; missNextMatch: true };
        };
      };
    }): Promise<
      {
        id: string;
        raceId: string;
        roster: Prisma.JsonValue | null;
        coaching: Prisma.JsonValue | null;
        treasury: number;
        startingTreasury?: number;
        players: { rosterPlayerId: string; valueBonus: number; alive: boolean; missNextMatch: boolean }[];
      }[]
    >;
  };
  /** RAU-49: the resolve transaction needs the MatchResult existence guard
   * (a fixture already has a result → already resolved) and the report write.
   * RAU-13: the hire ALSO reads the persisted `scores` snapshot — the single
   * source of truth for the journeyman's earned PE + injuries. */
  matchResult: {
    findUnique(args: {
      where: { fixtureId: string };
    }): Promise<{ id: string; scores: Prisma.JsonValue | null } | null>;
    create(args: Prisma.MatchResultCreateArgs): Promise<{ id: string }>;
  };
  /** RAU-49: the lazy Player writes — per-player PE increments and the casualty
   * injury appends (skip-unknown/dead semantics mirror the result route).
   * RAU-13: the hire CREATEs the journeyman's row (they are not on the roster
   * until now, so `ensurePlayersForTeam` never made one). */
  player: {
    findMany(args: Prisma.PlayerFindManyArgs): Promise<
      { teamId: string; rosterPlayerId: string; injuries: Prisma.JsonValue | null; alive: boolean }[]
    >;
    updateMany(args: Prisma.PlayerUpdateManyArgs): Promise<{ count: number }>;
    create(args: Prisma.PlayerCreateArgs): Promise<Player>;
  };
  /** RAU-38: the accept-concede transaction closes the fixture (winner + scores)
   * in the SAME tx as the `concede` event rows. */
  fixture: {
    update(args: Prisma.FixtureUpdateArgs): Promise<unknown>;
    /** RAU-40: the tx must be able to re-read the league's fixtures so the
     * accept-concede can auto-close the season when this was the last one. */
    findMany(args: Prisma.FixtureFindManyArgs): Promise<{ homeTeamId: string; awayTeamId: string; homeScore: number | null; awayScore: number | null; winnerId: string | null }[]>;
    /** RAU-44: resolves the fixture's two team ids for the finish-time
     * dedicated-fans read. RAU-49 widens the read to the persisted scores so
     * the resolve can skip the fixture-close for an already-closed concede —
     * both callers pass the FULL select so one concrete signature serves both. */
    findUnique(args: {
      where: { id: string };
      select: {
        homeTeamId: true;
        awayTeamId: true;
        homeScore: true;
        awayScore: true;
        winnerId: true;
        /** LMR-3: the stale sweep closes the season with `maybeCloseLeague`,
         * which needs the fixture's league — both callers pass the FULL select. */
        leagueId: true;
      };
    }): Promise<{
      homeTeamId: string;
      awayTeamId: string;
      homeScore: number | null;
      awayScore: number | null;
      winnerId: string | null;
      leagueId: string;
    } | null>;
  };
  /** RAU-40: the league row surface `maybeCloseLeague` needs (status read +
   * finished/champion write) inside the accept-concede transaction. */
  league: {
    findUnique(args: {
      where: { id: string };
      select: { status: true };
    }): Promise<{ status: "open" | "started" | "finished" } | null>;
    update(args: {
      where: { id: string };
      data: { status: "finished"; championTeamId: string | null };
    }): Promise<unknown>;
  };
}

/** Minimal Prisma + hub surfaces the store needs (injectable for tests). */
export interface StoreDeps {
  prisma: {
    $transaction<T>(fn: (tx: StoreTx) => Promise<T>): Promise<T>;
    liveMatch: {
      create(args: Prisma.LiveMatchCreateArgs): Promise<LiveMatch>;
      findFirst(args: Prisma.LiveMatchFindFirstArgs): Promise<LiveMatch | null>;
      /** LMR-3: the lazy stale sweep reads the in-scope `live` rows older than
       * 8h (scope by league or fixture) before freezing each one. */
      findMany(args: Prisma.LiveMatchFindManyArgs): Promise<LiveMatch[]>;
    };
    liveEvent: {
      findFirst(args: Prisma.LiveEventFindFirstArgs): Promise<LiveEvent | null>;
      update(args: Prisma.LiveEventUpdateArgs): Promise<LiveEvent>;
    };
  };
  hub: {
    publish(fixtureId: string, payload: unknown): void;
  };
  /** RAU-44: the finish-time pre-match FF 1D3 source — injectable so tests are
   * deterministic; defaults to the server-owned real roll. */
  rollD3?: () => number;
  /** RAU-49: the resolve-time MVP 1D6 + post-match FF 1D6 source — injectable
   * so tests are deterministic; defaults to the server-owned real roll. */
  rollD6?: () => number;
}

/** The persisted row fields the store maps to/from a pure state. */
interface LiveMatchRowFields {
  id: string;
  fixtureId: string;
  status: LiveMatch["status"];
  half: number;
  turnNumber: number;
  activeSide: TeamSide;
  homeConsented: boolean;
  awayConsented: boolean;
  startedAt: Date | string | null;
  homeTurnMs: number;
  awayTurnMs: number;
  homeScore: number;
  awayScore: number;
  seq: number;
  paused: boolean;
  clockStartedAt: Date | string | null;
  finishedAt: Date | string | null;
  /** RAU-38: the side that proposed to concede (null until proposed/resolved). */
  concedeProposedBy: TeamSide | null;
  /** RAU-51: the persisted per-side MJP nominations JSON (`{ home, away }`,
   * null per side = that coach has not nominated yet). */
  mvpNominations: Prisma.JsonValue | null;
  /** The persisted per-side resolution wizard cursor JSON (`{ home, away }`),
   * null until the wizard's FIRST action persists it. */
  resolutionState: Prisma.JsonValue | null;
  /** LM-28/LM-29: the reason the current turn began
   * (`voluntary|turnover|injury`), null for an auto-started/legacy turn.
   * OPTIONAL so a pre-column row cast still satisfies the row shape. */
  lastTurnReason?: string | null;
}

/** Converts a persisted LiveMatch row (ISO statuses/timestamps) into a pure state. */
export function liveMatchRowToState(
  row: Partial<LiveMatch> & LiveMatchRowFields,
): LiveMatchState {
  // The kick toss winner chose who KICKS; the rival receives and plays first.
  const kicking = parsePreMatch(row.preMatch ?? null)?.kicking ?? null;
  return {
    ...(kicking ? { firstSide: kicking === "home" ? ("away" as const) : ("home" as const) } : {}),
    seq: row.seq,
    status: row.status,
    half: row.half,
    turnNumber: row.turnNumber,
    activeSide: row.activeSide,
    homeConsented: row.homeConsented,
    awayConsented: row.awayConsented,
    startedAt: row.startedAt ? new Date(row.startedAt).getTime() : null,
    homeTurnMs: row.homeTurnMs,
    awayTurnMs: row.awayTurnMs,
    homeScore: row.homeScore,
    awayScore: row.awayScore,
    paused: row.paused,
    clockStartedAt: row.clockStartedAt ? new Date(row.clockStartedAt).getTime() : null,
    finishedAt: row.finishedAt ? new Date(row.finishedAt).getTime() : null,
    concedeProposedBy: row.concedeProposedBy,
    mvpNominations: parseMvpNominations(row.mvpNominations ?? null),
    resolutionState: parseResolutionState(row.resolutionState ?? null),
    lastTurnReason:
      row.lastTurnReason === "voluntary" ||
      row.lastTurnReason === "turnover" ||
      row.lastTurnReason === "injury"
        ? row.lastTurnReason
        : null,
    events: [],
  };
}

function rowData(next: LiveMatchState): Prisma.LiveMatchUpdateManyMutationInput {
  return {
    status: next.status,
    half: next.half,
    turnNumber: next.turnNumber,
    activeSide: next.activeSide,
    homeConsented: next.homeConsented,
    awayConsented: next.awayConsented,
    startedAt: next.startedAt != null ? new Date(next.startedAt) : null,
    homeTurnMs: next.homeTurnMs,
    awayTurnMs: next.awayTurnMs,
    homeScore: next.homeScore,
    awayScore: next.awayScore,
    paused: next.paused,
    clockStartedAt: next.clockStartedAt != null ? new Date(next.clockStartedAt) : null,
    finishedAt: next.finishedAt != null ? new Date(next.finishedAt) : null,
    concedeProposedBy: next.concedeProposedBy,
    mvpNominations: next.mvpNominations as unknown as
      | Prisma.NullableJsonNullValueInput
      | Prisma.InputJsonValue,
    resolutionState: next.resolutionState as unknown as
      | Prisma.NullableJsonNullValueInput
      | Prisma.InputJsonValue,
    // LM-28/LM-29: persist the current turn's reason (or its explicit clear).
    lastTurnReason: next.lastTurnReason,
  };
}

/** The team's dedicated-fans characteristic from its persisted `coaching` JSON
 * (result-route `dedicatedFansOf` precedent); a malformed/absent value falls
 * back to the roster default (1). */
function dedicatedFansOf(coaching: Prisma.JsonValue | null): number {
  return isCoachingStaff(coaching) ? coaching.dedicatedFans : DEFAULT_COACHING.dedicatedFans;
}

/**
 * RAU-44: computes the per-team match winnings for a transition that FINISHES
 * the live match (`next.status === "finished"`), mirroring the result route's
 * server-owned formula — per team a fresh 1D3 + the roster dedicated fans gives
 * the pre-match FF, then `computeWinnings` with `heldBall: true` (a live end
 * never grants the +10k "never held the ball" bonus; the admin corrects it when
 * the result is loaded). Treasury is NOT touched here — it still applies at
 * result-load, so nothing is double-applied. Returns null unless the match JUST
 * finished AND the row has no persisted winnings yet (idempotent: a finished
 * row is terminal, so this guards a re-entrant/retried finish).
 */
async function computeLiveWinnings(
  input: {
    liveMatchId: string;
    fixtureId: string;
    next: LiveMatchState;
    /** RAU-44: the walkover scoreboard for a CONCEDED match (2-0 to the winner).
     * The live state's own scoreboard stays 0-0 on a concede, so without this the
     * winner would lose the 2-TD winnings boost. Auto-finishes pass undefined. */
    finalScore?: { homeScore: number; awayScore: number };
  },
  tx: StoreTx,
  deps: StoreDeps,
): Promise<{ home: number; away: number } | null> {
  if (input.next.status !== "finished") return null;

  const existing = await tx.liveMatch.findUnique({
    where: { id: input.liveMatchId },
    select: { winnings: true },
  });
  if (existing?.winnings != null) return null;

  const fixture = await tx.fixture.findUnique({
    where: { id: input.fixtureId },
    select: { homeTeamId: true, awayTeamId: true, homeScore: true, awayScore: true, winnerId: true, leagueId: true },
  });
  if (!fixture) return null;

  const teams = await tx.team.findMany({
    where: { id: { in: [fixture.homeTeamId, fixture.awayTeamId] } },
    select: {
      id: true,
      raceId: true,
      roster: true,
      coaching: true,
      treasury: true,
      startingTreasury: true,
      players: { select: { rosterPlayerId: true, valueBonus: true, alive: true, missNextMatch: true } },
    },
  });
  const byId = new Map(teams.map((team) => [team.id, team]));

  // The attendance rolled at kickoff (p. 103) stands; a match without the
  // recorded event rolls it here.
  const recorded = await tx.liveEvent.findFirst({
    where: { liveMatchId: input.liveMatchId, kind: "fan_factor" },
    select: { payload: true },
  });

  const roll = deps.rollD3 ?? rollD3;
  const preHomeFf = recordedAttendanceFf(recorded?.payload, "home") ?? preMatchFanFactor({
    roll3: roll(),
    dedicatedFans: dedicatedFansOf(byId.get(fixture.homeTeamId)?.coaching ?? null),
  });
  const preAwayFf = recordedAttendanceFf(recorded?.payload, "away") ?? preMatchFanFactor({
    roll3: roll(),
    dedicatedFans: dedicatedFansOf(byId.get(fixture.awayTeamId)?.coaching ?? null),
  });

  const homeScore = input.finalScore?.homeScore ?? input.next.homeScore;
  const awayScore = input.finalScore?.awayScore ?? input.next.awayScore;

  // Rulebook p. 101 (conceding): the conceding team earns nothing; the rival
  // earns the FULL attendance plus 10k per touchdown. `finalScore` is only ever
  // passed by a concession, where the conceding side's score is 0.
  if (input.finalScore) {
    const full = (tds: number) => (tds > 0 ? (preHomeFf + preAwayFf + tds) * 10000 : 0);
    return { home: full(homeScore), away: full(awayScore) };
  }

  return {
    home: computeWinnings({
      ffHome: preHomeFf,
      ffAway: preAwayFf,
      ownTds: homeScore,
      heldBall: true,
    }),
    away: computeWinnings({
      ffHome: preAwayFf,
      ffAway: preHomeFf,
      ownTds: awayScore,
      heldBall: true,
    }),
  };
}

/** Shared optimistic-guard persistence: bump seq, write fields, append delta events. */
async function persistAndPublish(
  input: {
    liveMatchId: string;
    fixtureId: string;
    currentSeq: number;
    next: LiveMatchState;
    now: number;
    /** Optional per-team treasury decrements to commit in the SAME transaction as
     * the event rows (LM-23 atomicity): a failure rolls back events AND treasury. */
    treasuryUpdates?: { teamId: string; amountLost: number }[];
    /** RAU-14: the fielded journeymen to persist on the LiveMatch row at begin
     * (additive, never re-typed). Undefined → the field is not touched. */
    journeymen?: PersistedJourneymen;
    /** RAU-38: when set, closes the fixture (winner + scores) in the SAME
     * transaction as the event rows — a concession's victory is atomic with its
     * `concede` event, never a partial state. `leagueId` lets the store run the
     * RAU-40 season-close check (last fixture → finished + champion) atomically. */
    closeFixture?: {
      winnerId: string;
      homeScore: number;
      awayScore: number;
      leagueId: string;
    };
  },
  deps: StoreDeps,
): Promise<number> {
  const eventsToPersist = input.next.events.filter((e) => e.seq > input.currentSeq);
  // Advance the row seq past BOTH the previous value and every newly-appended
  // delta event. Most transitions emit exactly one event (seq = currentSeq+1),
  // but `beginMatch` emits the kickoff-plus-start/turnStart set, so the row must
  // advance to the highest event seq — otherwise the next transition's event
  // collides on `@@unique([liveMatchId, seq])` (P2002).
  const highestEventSeq = eventsToPersist.reduce((max, e) => Math.max(max, e.seq), input.currentSeq);
  const nextSeq = Math.max(input.currentSeq + 1, highestEventSeq);

  await deps.prisma.$transaction(async (tx) => {
    // RAU-44: a finish transition computes + persists the deterministic per-team
    // winnings IN this SAME transaction (atomic with the event rows below) so
    // the finished feed can show "Ganancias" immediately at end. The reads are
    // static roster data; the write rides the seq-guarded updateMany so a
    // concurrent finish can never double-apply (finished is terminal anyway).
    const liveWinnings = await computeLiveWinnings(
      { ...input, finalScore: input.closeFixture },
      tx,
      deps,
    );
    const updated = await tx.liveMatch.updateMany({
      where: { id: input.liveMatchId, seq: input.currentSeq },
      data: {
        ...rowData(input.next),
        seq: nextSeq,
        ...(liveWinnings ? { winnings: liveWinnings } : {}),
        // RAU-14: the begin write persists the fielded journeymen atomically
        // with the kickoff rows; later transitions never touch the field.
        ...(input.journeymen !== undefined ? { journeymen: input.journeymen as unknown as Prisma.InputJsonValue } : {}),
      },
    });
    if (updated.count === 0) {
      throw Object.assign(new Error("seq conflict"), { status: 409 });
    }
    for (const event of eventsToPersist) {
      await tx.liveEvent.create({
        data: {
          liveMatchId: input.liveMatchId,
          seq: event.seq,
          kind: event.kind,
          side: event.side,
          playerRosterId: event.playerRosterId,
          half: event.half,
          turnNumber: event.turnNumber,
          payload: event.payload as never,
        },
      });
    }
    // LM-23: the treasury decrements are part of the SAME transaction as the
    // event rows, so a failure rolls BOTH back. The delta is ≤ half treasury
    // (serious-incident) or the kept remainder (catastrophe), never negative.
    for (const update of input.treasuryUpdates ?? []) {
      await tx.team.updateMany({
        where: { id: update.teamId },
        data: { treasury: { decrement: update.amountLost } },
      });
    }
    // RAU-38: the conceded match's victory (fixture winner + walkover-style
    // scores) commits atomically with the `concede` event rows — a failed
    // fixture write rolls back the events too.
    if (input.closeFixture) {
      await tx.fixture.update({
        where: { id: input.fixtureId },
        data: {
          winnerId: input.closeFixture.winnerId,
          homeScore: input.closeFixture.homeScore,
          awayScore: input.closeFixture.awayScore,
        },
      });
      // RAU-40: a concession counts as played — when it was the season's LAST
      // fixture the league closes in this SAME transaction (finished + champion).
      await maybeCloseLeague(tx, input.closeFixture.leagueId);
    }
  });

  const bounded = { ...input.next, seq: nextSeq };
  // The fan-out frame carries the view PLUS this transition's delta events so a
  // connected client can apply the new state and append the events to its
  // timeline in one frame (no reload, no second DB read). `eventsToPersist` is
  // always the event rows created in the SAME transaction (empty for
  // pause/resume/retract-style transitions that emit no event).
  deps.hub.publish(input.fixtureId, {
    ...toLiveViewState(bounded, input.now),
    events: eventsToPersist,
  });
  return nextSeq;
}

export interface ApplyTransitionInput {
  liveMatchId: string;
  fixtureId: string;
  current: LiveMatchState;
  next: LiveMatchState;
  now: number;
}

/**
 * Persists one transition: optimistic `updateMany` on the previous `seq` (a
 * 0-row result → seq conflict / double action), appends the delta event rows in
 * the SAME transaction, then publishes the new view state after commit. Throws
 * with `status: 409` when the guard reports 0 rows.
 */
export async function applyTransition(
  input: ApplyTransitionInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const nextSeq = await persistAndPublish(
    {
      liveMatchId: input.liveMatchId,
      fixtureId: input.fixtureId,
      currentSeq: input.current.seq,
      next: input.next,
      now: input.now,
    },
    deps,
  );
  return { seq: nextSeq, view: toLiveViewState({ ...input.next, seq: nextSeq }, input.now) };
}

export interface ResetLiveMatchInput {
  fixtureId: string;
  /** The LiveMatch row's current seq (read by the route before the reset) —
   * the published frame advances it by one so it beats the snapshot cursor. */
  prevSeq: number;
}

/**
 * LMR-2: manually resets a stranded live match. In ONE transaction it deletes
 * the fixture's LiveMatch row (its LiveEvents cascade by FK) and nulls the
 * fixture's `winnerId`/`homeScore`/`awayScore`; `scheduledAt` is left untouched
 * so the fixture derives `scheduled` (or `pending` when it never had a date) and
 * becomes replayable. After commit it publishes a `live: null` frame with
 * `seq = prevSeq + 1` so every connected subscriber drops the live view
 * (the SSE route only forwards frames whose seq exceeds its snapshot cursor).
 */
export async function resetLiveMatch(
  input: ResetLiveMatchInput,
  deps: StoreDeps,
): Promise<void> {
  await deps.prisma.$transaction(async (tx) => {
    await tx.liveMatch.deleteMany({ where: { fixtureId: input.fixtureId } });
    await tx.fixture.update({
      where: { id: input.fixtureId },
      data: { winnerId: null, homeScore: null, awayScore: null },
    });
  });
  deps.hub.publish(input.fixtureId, { seq: input.prevSeq + 1, live: null });
}

/** LMR-3: a `live` match with no activity for 8 wall-clock hours is abandoned. */
export const STALE_LIVE_MS = 8 * 60 * 60 * 1000;

/** LMR-3: the scope of a stale sweep — a whole league or a single fixture. */
export interface StaleLiveMatchScope {
  leagueId?: string;
  fixtureId?: string;
}

/**
 * LMR-3: pure predicate — ONLY a `live` row whose `startedAt` is more than 8
 * wall-clock hours in the past is stale. `pending`/`ready`/`finished` rows and a
 * live row that never started (`startedAt` null) are never swept.
 */
export function isStaleLiveMatch(
  row: { status: string; startedAt: Date | string | null },
  now: number,
): boolean {
  if (row.status !== "live" || row.startedAt == null) return false;
  const startedAt =
    row.startedAt instanceof Date ? row.startedAt.getTime() : new Date(row.startedAt).getTime();
  return now - startedAt > STALE_LIVE_MS;
}

/**
 * LMR-3/LMR-4/LMR-5: the lazy auto-close sweep, called at the top of the league
 * and fixture GETs (no cron). It finds the in-scope `live` rows older than 8h
 * and, PER ROW, runs a minimal seq-guarded transaction (deliberately NOT
 * `persistAndPublish`): it re-checks the row is still `live`, flips it to
 * `finished` (`finishedAt = now`, `seq + 1`), freezes the LIVE scoreboard onto
 * the fixture, derives the winner from that scoreboard (`null` on a draw) and
 * runs `maybeCloseLeague` in the same transaction. A 0-row update is a lost
 * optimistic race → that row no-ops. After a committed close it publishes a
 * `finished` view frame whose `seq` (`prevSeq + 1`) beats a subscriber's
 * snapshot cursor (LM-31).
 *
 * Option A (documented in the proposal): auto-close awards NO PE, winnings,
 * MVP, or fan factor and writes no `endMatch` event — progression stays
 * deferred to the resolution wizard. Idempotent: a re-run finds no `live` row
 * (already `finished`) and does nothing. Returns the number of rows closed.
 */
export async function expireStaleLiveMatches(
  deps: StoreDeps,
  scope: StaleLiveMatchScope = {},
  now: number = Date.now(),
): Promise<number> {
  const stale = await deps.prisma.liveMatch.findMany({
    where: {
      status: "live",
      startedAt: { lt: new Date(now - STALE_LIVE_MS) },
      ...(scope.fixtureId ? { fixtureId: scope.fixtureId } : {}),
      ...(scope.leagueId ? { fixture: { leagueId: scope.leagueId } } : {}),
    },
  });

  let closed = 0;
  for (const row of stale) {
    // Defensive: the query already filters, but never freeze a non-stale row.
    if (!isStaleLiveMatch({ status: row.status, startedAt: row.startedAt }, now)) continue;

    const committed = await deps.prisma.$transaction(async (tx) => {
      const fixture = await tx.fixture.findUnique({
        where: { id: row.fixtureId },
        select: {
          homeTeamId: true,
          awayTeamId: true,
          homeScore: true,
          awayScore: true,
          winnerId: true,
          leagueId: true,
        },
      });
      if (!fixture) return false;

      // Optimistic seq + status guard: a concurrent sweep that already closed
      // the row leaves 0 rows here → this reader loses the race and no-ops.
      const updated = await tx.liveMatch.updateMany({
        where: { id: row.id, seq: row.seq, status: "live" },
        data: { status: "finished", finishedAt: new Date(now), seq: row.seq + 1 },
      });
      if (updated.count === 0) return false;

      // Freeze the LIVE scoreboard (Option A: no PE/winnings/MVP/FF) and derive
      // the winner from it — a draw records no winner.
      const winnerId = deriveWinnerId(row.homeScore, row.awayScore, fixture.homeTeamId, fixture.awayTeamId);
      await tx.fixture.update({
        where: { id: row.fixtureId },
        data: { winnerId, homeScore: row.homeScore, awayScore: row.awayScore },
      });
      // The frozen scoreboard counts for the league; this may close the season.
      await maybeCloseLeague(tx, fixture.leagueId);
      return true;
    });

    if (!committed) continue;
    closed++;
    const finished: LiveMatchState = {
      ...liveMatchRowToState(row),
      status: "finished",
      finishedAt: now,
      seq: row.seq + 1,
      events: [],
    };
    deps.hub.publish(row.fixtureId, { ...toLiveViewState(finished, now), events: [] });
  }
  return closed;
}

/**
 * Creates an initial pending LiveMatch row whose ONE consented boolean is set
 * (D16: the row exists only once a coach consents). Used by `consentLiveMatch`
 * when no row exists yet. Publishes the pending view.
 */
async function createFirstConsent(
  input: { fixtureId: string; side: TeamSide; now: number },
  deps: StoreDeps,
): Promise<{ liveMatchId: string; view: ReturnType<typeof toLiveViewState> }> {
  const homeConsented = input.side === "home";
  const awayConsented = input.side === "away";
  const state: LiveMatchState = {
    seq: 0,
    status: "pending",
    half: 1,
    turnNumber: 1,
    activeSide: "home",
    homeConsented,
    awayConsented,
    startedAt: null,
    homeTurnMs: 0,
    awayTurnMs: 0,
    homeScore: 0,
    awayScore: 0,
    paused: false,
    clockStartedAt: null,
    finishedAt: null,
    concedeProposedBy: null,
    mvpNominations: EMPTY_MVP_NOMINATIONS,
    resolutionState: EMPTY_RESOLUTION_STATE,
    lastTurnReason: null,
    events: [],
  };

  const liveMatchId = await deps.prisma.$transaction(async (tx) => {
    const created = await tx.liveMatch.create!({
      data: {
        fixtureId: input.fixtureId,
        status: "pending" as const,
        half: 1,
        turnNumber: 1,
        activeSide: "home" as const,
        homeConsented,
        awayConsented,
        startedAt: null,
        homeTurnMs: 0,
        awayTurnMs: 0,
        homeScore: 0,
        awayScore: 0,
        seq: 0,
        paused: false,
        clockStartedAt: null,
        flowVersion: defaultFlowVersion(),
      },
    });
    return created.id;
  });

  const view = toLiveViewState(state, input.now);
  deps.hub.publish(input.fixtureId, view);
  return { liveMatchId, view };
}

export interface ConsentLiveMatchInput {
  fixtureId: string;
  fixture: FixtureStartState;
  side: TeamSide;
  now: number;
}

/**
 * Records a coach's consent (LM-11, D16): the LiveMatch row is created on the
 * FIRST consent (create-on-first-consent); a subsequent consent transitions an
 * existing row. Both consents → `ready`. Doubly-consenting the same side is an
 * idempotent no-op. Rejects a played/result-loaded fixture with 409 before any
 * write. P2002 race on create → re-read + apply the transition.
 */
export async function consentLiveMatch(
  input: ConsentLiveMatchInput,
  deps: StoreDeps,
): Promise<{ liveMatchId: string; view: ReturnType<typeof toLiveViewState> }> {
  if (!isStartableFixture(input.fixture)) {
    throw Object.assign(new Error("consent not allowed on played/result fixture"), { status: 409 });
  }

  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) {
    return createFirstConsent({ fixtureId: input.fixtureId, side: input.side, now: input.now }, deps);
  }

  const current = liveMatchRowToState(row);
  const next = consentStart(current, { side: input.side });
  if (next === current) {
    return { liveMatchId: row.id, view: toLiveViewState(current, input.now) };
  }
  const nextSeq = await persistAndPublish(
    { liveMatchId: row.id, fixtureId: input.fixtureId, currentSeq: current.seq, next, now: input.now },
    deps,
  );
  return { liveMatchId: row.id, view: toLiveViewState({ ...next, seq: nextSeq }, input.now) };
}

export interface RetractLiveConsentInput {
  liveMatchId: string;
  fixtureId: string;
  side: TeamSide;
  now: number;
}

/**
 * Clears a coach's consent, returning the match to `pending` (LM-11). No-op when
 * that side never consented.
 */
export async function retractLiveConsent(
  input: RetractLiveConsentInput,
  deps: StoreDeps,
): Promise<{ view: ReturnType<typeof toLiveViewState> }> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  const current = liveMatchRowToState(row);
  const next = retractConsent(current, { side: input.side });
  if (next === current) {
    return { view: toLiveViewState(current, input.now) };
  }
  const nextSeq = await persistAndPublish(
    { liveMatchId: row.id, fixtureId: input.fixtureId, currentSeq: current.seq, next, now: input.now },
    deps,
  );
  return { view: toLiveViewState({ ...next, seq: nextSeq }, input.now) };
}

export interface BeginLiveMatchInput {
  liveMatchId: string;
  fixtureId: string;
  now: number;
  /** Optional kickoff input (LM-21/22/23): when present, the begin transition
   * builds the em/em/fan_factor events and commits the treasury deltas atomically. */
  kickoff?: BuildKickoffEventsInput;
  /** RAU-14: the journeymen (Novatos) fielded at begin, persisted on the
   * LiveMatch row so the post-resolve HIRE flow can reference them. Built by
   * the route from the SAME served rosters that name the `journeyman` timeline
   * events (deterministic per match). Omit → the row keeps SQL NULL (a match
   * with no journeymen has nothing to hire). */
  journeymen?: PersistedJourneymen;
}

/** R1: a coach's recorded fan die replaces that side's server roll. */
function withCoachFanDice(
  kickoff: BuildKickoffEventsInput,
  preMatch: PreMatchState | null,
): BuildKickoffEventsInput {
  const diceOf = (side: TeamSide) => {
    const die = preMatch?.fanDice?.[side];
    return die == null ? kickoff.dice[side] : { ...kickoff.dice[side], fan: d6OfFanDie(die) };
  };
  return { ...kickoff, dice: { home: diceOf("home"), away: diceOf("away") } };
}

/**
 * Begins the first turn: `ready → live` ONLY via `beginMatch` (LM-3/LM-11).
 * When a kickoff input is supplied, builds the kickoff events via
 * `buildKickoffEvents` (LM-21) and passes the treasury deltas into
 * `persistAndPublish` so they commit in the same transaction as the event rows
 * (LM-23). A retried begin (already-live) is mapped to 409 (LM-21 idempotency);
 * the optimistic seq guard also returns 409 on a concurrent double-begin.
 */
export async function beginLiveMatch(
  input: BeginLiveMatchInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  const current = liveMatchRowToState(row);

  const preMatch = parsePreMatchState(row.preMatch);
  const kickoff = input.kickoff
    ? buildKickoffEvents(withCoachFanDice(input.kickoff, row.flowVersion === 2 ? preMatch : null))
    : { events: [], treasuryUpdates: [] as { teamId: string; amountLost: number }[] };

  // The weather rolled before the match stands as the opening weather event.
  const weather = preMatch ? preMatchWeather(preMatch) : null;
  const weatherEvents: LiveMatchTransitionEvent[] =
    preMatch && weather
      ? [
          {
            kind: "weather",
            side: null,
            playerRosterId: null,
            half: 1,
            turnNumber: 1,
            payload: {
              value: weather.kind,
              roll: (preMatch.weatherDice.home ?? 0) + (preMatch.weatherDice.away ?? 0),
            },
            at: input.now,
          },
        ]
      : [];

  let next: LiveMatchState;
  try {
    next = beginMatch(current, input.now, [...kickoff.events, ...weatherEvents]);
  } catch (error) {
    // LM-21: a begin on an already-live match is a retry → 409, never a 500.
    if (error instanceof Error && error.message.includes("begin only from ready")) {
      throw Object.assign(error, { status: 409 });
    }
    throw error;
  }

  const nextSeq = await persistAndPublish(
    {
      liveMatchId: row.id,
      fixtureId: input.fixtureId,
      currentSeq: current.seq,
      next,
      now: input.now,
      treasuryUpdates: kickoff.treasuryUpdates,
      // RAU-14: persist the fielded journeymen atomically with the begin event
      // rows — the post-resolve hire flow reads them off the row.
      journeymen: input.journeymen,
    },
    deps,
  );
  return { seq: nextSeq, view: toLiveViewState({ ...next, seq: nextSeq }, input.now) };
}

export interface PurchaseInducementsInput {
  fixtureId: string;
  homeTeamId: string;
  awayTeamId: string;
  /** The purchasing side (the route enforces the caller owns that team, LM-2;
   * this store fn enforces it is the LOWER-TV side, IND-2/LM-30). */
  side: TeamSide;
  /** Replace-cart lines for the side (IND-3): an EMPTY list clears it. */
  items: InducementCartItem[];
  now: number;
}

/**
 * LM-30: the ready-phase inducement purchase. Server-owned budget derivation —
 * the per-team TVs come from `raceTvParts` + `computeTeamTv` over the PERSISTED
 * team rows (never client input, IND-2), the |ΔTV| budget belongs to the
 * lower-TV side only (equal TVs → no eligible side), and the cart is validated
 * against the purchaser's race + budget (IND-1/IND-3/IND-5) BEFORE the write.
 *
 * The cart is a column OUTSIDE the state machine (like `journeymen`): the write
 * is a DEDICATED row-scoped `updateMany` under the optimistic `seq` guard that
 * touches ONLY `inducements` + the seq bump — a concurrent `begin`/consent (seq
 * winner) turns this command into 409, and no state-machine transition ever
 * re-persists (or drops) the cart. After commit the new view (cart included) is
 * fanned out to the hub; `begin` stays untouched and works with an empty cart
 * or a zero budget.
 *
 * Guards: 404 no live row/team, 409 match not ready / not the lower-TV side /
 * stale-seq, 400 invalid cart. No mutation happens for any rejection.
 *
 * LM-33 alignment: the SAME write also aligns THAT side's recorded prayer
 * rolls to the replaced cart — a `prayers-to-nuffle` count of 0 or below the
 * recorded length clears the side's rolls (releasing the once-rolled lock), an
 * unchanged-or-higher count keeps them.
 */
export async function purchaseInducements(
  input: PurchaseInducementsInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  if (row.status !== "ready") {
    throw Object.assign(new Error("purchase only when ready"), { status: 409 });
  }

  // Replace-cart: only THIS side's list is replaced; the rival's persisted
  // cart survives untouched. The empty default only stands if the tx throws
  // before the assignment (every throw propagates, so it is never returned).
  const current = parsePersistedInducements(row.inducements) ?? emptyPersistedInducements();
  let nextCart: PersistedInducements = emptyPersistedInducements();
  /** LM-33: the aligned per-side rolls for the SAME write (null when nothing
   * is recorded anywhere — written as `Prisma.JsonNull`). */
  let nextRolls: PersistedPrayerRolls | null = null;
  await deps.prisma.$transaction(async (tx) => {
    const teams = await tx.team.findMany({
      where: { id: { in: [input.homeTeamId, input.awayTeamId] } },
      select: {
        id: true,
        raceId: true,
        roster: true,
        coaching: true,
        treasury: true,
        startingTreasury: true,
        players: { select: { rosterPlayerId: true, valueBonus: true, alive: true, missNextMatch: true } },
      },
    });
    const byTeamId = new Map(teams.map((team) => [team.id, team]));
    const homeTeam = byTeamId.get(input.homeTeamId);
    const awayTeam = byTeamId.get(input.awayTeamId);
    if (!homeTeam || !awayTeam) throw Object.assign(new Error("not found"), { status: 404 });

    // Book order (p. 94): the HIGHER-value side spends its own treasury first;
    // the LOWER-value side then gets Δ value + the rival's confirmed spend + up
    // to 50.000 of its treasury. Everything is derived server-side from the
    // persisted rows and carts, never from client input (IND-2). Equal values →
    // nobody may spend treasury; a confirmed cart is locked.
    const plan = inducementPlanOf(withFunds(homeTeam), withFunds(awayTeam), {
      carts: current,
      done: { home: inducementsConfirmed(current, "home"), away: inducementsConfirmed(current, "away") },
      fielded: {
        home: fieldedJourneymenOf(row.journeymen, "home"),
        away: fieldedJourneymenOf(row.journeymen, "away"),
      },
    });
    const own = plan.funds[input.side];
    if (own.kind === "empate") {
      throw Object.assign(new Error("no inducement budget: equal team values"), { status: 409 });
    }
    if (inducementsConfirmed(current, input.side)) {
      throw Object.assign(new Error("inducements already confirmed"), { status: 409 });
    }
    if (own.kind === "menor" && plan.lowerMustWait) {
      throw Object.assign(new Error("the higher-value team has not confirmed yet"), { status: 409 });
    }

    const purchaser = input.side === "home" ? homeTeam : awayTeam;
    const validated = validateCart({
      items: input.items,
      raceId: purchaser.raceId,
      budget: own.potencial,
    });
    if (!validated.ok) {
      throw Object.assign(new Error(validated.error), { status: 400 });
    }

    // Replace-cart: only THIS side's list is replaced; the rival's persisted
    // cart and the confirmation flags survive untouched.
    nextCart = {
      ...current,
      [input.side]: validated.cart,
    } as PersistedInducements;

    // LM-33: align THIS side's recorded rolls to the REPLACED cart — a prayer
    // count of 0 or below the recorded length clears the side's rolls
    // (lock released); an unchanged-or-higher count keeps them.
    const currentRolls = parsePrayerRolls(row.prayerRolls) ?? { home: [], away: [] };
    const newPrayerCount =
      nextCart[input.side].find((line) => line.id === "prayers-to-nuffle")?.count ?? 0;
    const recorded = currentRolls[input.side];
    const alignedSide = newPrayerCount === 0 || newPrayerCount < recorded.length ? [] : recorded;
    const aligned: PersistedPrayerRolls =
      input.side === "home"
        ? { home: alignedSide, away: currentRolls.away }
        : { home: currentRolls.home, away: alignedSide };
    nextRolls = aligned.home.length === 0 && aligned.away.length === 0 ? null : aligned;

    const updated = await tx.liveMatch.updateMany({
      where: { id: row.id, seq: row.seq },
      data: {
        inducements: nextCart as unknown as Prisma.InputJsonValue,
        // LM-33: both roll arrays empty → the row stores JSON null (the DTO
        // then exposes `prayerRolls: null` — "nothing recorded").
        prayerRolls: nextRolls
          ? (nextRolls as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
        seq: row.seq + 1,
      },
    });
    if (updated.count === 0) throw Object.assign(new Error("seq conflict"), { status: 409 });
  });

  const view = toLiveViewState(
    { ...liveMatchRowToState(row), seq: row.seq + 1 },
    input.now,
    { viewerSide: input.side, inducements: nextCart, prayerRolls: nextRolls },
  );
  deps.hub.publish(input.fixtureId, { ...view, events: [] });
  return { seq: row.seq + 1, view };
}

export interface ConfirmInducementsInput {
  fixtureId: string;
  homeTeamId: string;
  awayTeamId: string;
  /** The confirming side — the ROUTE enforces the caller owns that team. */
  side: TeamSide;
  now: number;
}

/** The row as the inducement plan reads it: `treasury` = the spendable gold. */
function withFunds<T extends TeamValueRow & { treasury: number; startingTreasury?: number }>(team: T): T {
  return { ...team, treasury: matchTreasuryOf(team) };
}

/**
 * The side's «done choosing» for the ready-phase inducement purchase (p. 94
 * order). Locks that side's cart: the lower-value side's petty cash depends on
 * what the higher-value side confirmed, so a confirmed cart never changes. The
 * lower-value side cannot confirm before the higher-value one (409); with equal
 * values nobody waits. Writes only the `inducements` column (flags ride inside
 * it) + the seq bump under the optimistic guard, then publishes the new view.
 */
export async function confirmInducements(
  input: ConfirmInducementsInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  if (row.status !== "ready") {
    throw Object.assign(new Error("confirm only when ready"), { status: 409 });
  }

  const current = parsePersistedInducements(row.inducements) ?? emptyPersistedInducements();
  if (inducementsConfirmed(current, input.side)) {
    throw Object.assign(new Error("inducements already confirmed"), { status: 409 });
  }

  let next: PersistedInducements = current;
  await deps.prisma.$transaction(async (tx) => {
    const teams = await tx.team.findMany({
      where: { id: { in: [input.homeTeamId, input.awayTeamId] } },
      select: {
        id: true,
        raceId: true,
        roster: true,
        coaching: true,
        treasury: true,
        startingTreasury: true,
        players: { select: { rosterPlayerId: true, valueBonus: true, alive: true, missNextMatch: true } },
      },
    });
    const byTeamId = new Map(teams.map((team) => [team.id, team]));
    const homeTeam = byTeamId.get(input.homeTeamId);
    const awayTeam = byTeamId.get(input.awayTeamId);
    if (!homeTeam || !awayTeam) throw Object.assign(new Error("not found"), { status: 404 });

    const done = {
      home: inducementsConfirmed(current, "home"),
      away: inducementsConfirmed(current, "away"),
    };
    const plan = inducementPlanOf(withFunds(homeTeam), withFunds(awayTeam), {
      carts: current,
      done,
      fielded: {
        home: fieldedJourneymenOf(row.journeymen, "home"),
        away: fieldedJourneymenOf(row.journeymen, "away"),
      },
    });
    if (plan.higher !== null && plan.higher !== input.side && plan.lowerMustWait) {
      throw Object.assign(new Error("the higher-value team has not confirmed yet"), { status: 409 });
    }

    // p. 94: the confirmed cart is paid from the treasury in the SAME
    // transaction as the flag, so a failure rolls both back. The guard keeps a
    // treasury that changed since the read from going negative.
    const treasuryCost = inducementTreasuryCost(plan.funds[input.side]);
    if (treasuryCost > 0) {
      const teamId = input.side === "home" ? input.homeTeamId : input.awayTeamId;
      const paid = await tx.team.updateMany({
        where: { id: teamId, treasury: (input.side === "home" ? homeTeam : awayTeam).treasury },
        data: { treasury: { decrement: treasuryCost } },
      });
      if (paid.count === 0) {
        throw Object.assign(new Error("not enough treasury for these inducements"), { status: 409 });
      }
    }

    next = { ...current, done: { ...done, [input.side]: true } };
    const pot = plan.funds[input.side].potencial;
    if (pot > 0) {
      next.budget = { home: current.budget?.home ?? 0, away: current.budget?.away ?? 0, [input.side]: pot };
    }
    if (treasuryCost > 0) {
      next.paid = { home: current.paid?.home ?? 0, away: current.paid?.away ?? 0, [input.side]: treasuryCost };
    }
    const updated = await tx.liveMatch.updateMany({
      where: { id: row.id, seq: row.seq },
      data: { inducements: next as unknown as Prisma.InputJsonValue, seq: row.seq + 1 },
    });
    if (updated.count === 0) throw Object.assign(new Error("seq conflict"), { status: 409 });
  });

  const view = toLiveViewState(
    { ...liveMatchRowToState(row), seq: row.seq + 1 },
    input.now,
    { viewerSide: input.side, inducements: next },
  );
  deps.hub.publish(input.fixtureId, { ...view, events: [] });
  return { seq: row.seq + 1, view };
}

export interface RecordPrayerRollsInput {
  fixtureId: string;
  /** The recording side — the ROUTE enforces the caller owns that team (LM-2). */
  side: TeamSide;
  /** The side's FULL rolls array (extension-only replace-per-side, LM-33). */
  rolls: number[];
  now: number;
}

/**
 * LM-33: the ready-phase per-side prayer-roll capture. The route enforces the
 * caller owns the side; this store enforces the full LM-33 validation over the
 * side's rolls — (1) non-empty integer faces 1-16 (`Invalid prayer roll`),
 * (2) distinct (`Duplicate prayer roll`), (3) at most the side's purchased
 * `prayers-to-nuffle` count in the current cart (`Rolls exceed purchased
 * prayers`, count 0 included) and (4) a STRICT EXTENSION of the side's
 * recorded faces (`Prayer rolls already recorded` — the once-rolled lock,
 * S7-6 «una vez tirado los dados, ya no se puede volver a tirar»; released by
 * a purchaseInducements alignment clear). All 409 with no mutation and no seq
 * bump; the write is the same dedicated seq-guarded `updateMany` pattern as
 * `purchaseInducements`, touching ONLY that side's array + the seq bump.
 */
export async function recordPrayerRolls(
  input: RecordPrayerRollsInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  if (row.status !== "ready") {
    throw Object.assign(new Error("record only when ready"), { status: 409 });
  }

  // (1) non-empty integer faces 1-16 (an empty array is a no-op capture).
  if (
    input.rolls.length === 0 ||
    input.rolls.some((face) => !Number.isInteger(face) || face < 1 || face > 16)
  ) {
    throw Object.assign(new Error("Invalid prayer roll"), { status: 409 });
  }
  // (2) distinct faces (the rulebook re-rolls repeats — a duplicate never persists).
  if (new Set(input.rolls).size !== input.rolls.length) {
    throw Object.assign(new Error("Duplicate prayer roll"), { status: 409 });
  }
  // (3) at most the side's purchased prayers-to-nuffle count (count 0 → never).
  const cart = parsePersistedInducements(row.inducements) ?? emptyPersistedInducements();
  const purchased =
    cart[input.side].find((line) => line.id === "prayers-to-nuffle")?.count ?? 0;
  if (input.rolls.length > purchased) {
    throw Object.assign(new Error("Rolls exceed purchased prayers"), { status: 409 });
  }
  // (4) extension-only lock: with faces already recorded, the submission must
  // START with them as an exact prefix and be strictly longer — an identical
  // resubmission or any mutation/removal of a recorded face is rejected.
  const current = parsePrayerRolls(row.prayerRolls) ?? { home: [], away: [] };
  const prev = current[input.side];
  if (
    prev.length >= 1 &&
    !(input.rolls.length > prev.length && prev.every((face, i) => input.rolls[i] === face))
  ) {
    throw Object.assign(new Error("Prayer rolls already recorded"), { status: 409 });
  }

  const nextRolls: PersistedPrayerRolls =
    input.side === "home"
      ? { home: input.rolls, away: current.away }
      : { home: current.home, away: input.rolls };

  await deps.prisma.$transaction(async (tx) => {
    const updated = await tx.liveMatch.updateMany({
      where: { id: row.id, seq: row.seq },
      data: {
        prayerRolls: nextRolls as unknown as Prisma.InputJsonValue,
        seq: row.seq + 1,
      },
    });
    if (updated.count === 0) throw Object.assign(new Error("seq conflict"), { status: 409 });
  });

  const view = toLiveViewState(
    { ...liveMatchRowToState(row), seq: row.seq + 1 },
    input.now,
    { viewerSide: input.side, prayerRolls: nextRolls },
  );
  deps.hub.publish(input.fixtureId, { ...view, events: [] });
  return { seq: row.seq + 1, view };
}

export interface RecordPreMatchDieInput {
  fixtureId: string;
  /** The recording side — the ROUTE enforces the caller owns that team. */
  side: TeamSide;
  /** `fan` (1D3, version 2 only), `weather` or `kick` (1D6). */
  kind: PreMatchDieKind | "fan";
  die: number;
  now: number;
}

export interface ChooseKickerInput {
  fixtureId: string;
  /** The choosing side — must be the kick-toss winner. */
  side: TeamSide;
  /** The side that kicks (the other receives and plays turn 1). */
  kicking: TeamSide;
  now: number;
}

type PreMatchWriteResult = PreMatchResult;

/**
 * Applies one pure pre-match rule to the persisted `preMatch` column: ready-only
 * (409), the rule's own rejection as a 409 with its message, and a dedicated
 * seq-guarded `updateMany` that touches ONLY `preMatch` + the seq bump (like
 * `recordPrayerRolls`). The new view (dice included) is fanned out to the hub.
 */
async function writePreMatch(
  fixtureId: string,
  side: TeamSide,
  now: number,
  apply: (current: PreMatchState) => PreMatchWriteResult,
  deps: StoreDeps,
  { version2Only = false }: { version2Only?: boolean } = {},
): Promise<{ seq: number; tie: boolean; view: ReturnType<typeof toLiveViewState> }> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  if (row.status !== "ready") {
    throw Object.assign(new Error("record only when ready"), { status: 409 });
  }
  if (version2Only && row.flowVersion !== 2) {
    throw Object.assign(new Error("Not available for this match"), { status: 409 });
  }
  const result = apply(parsePreMatchState(row.preMatch) ?? emptyPreMatch());
  if (!result.ok) throw Object.assign(new Error(result.error), { status: 409 });

  await deps.prisma.$transaction(async (tx) => {
    const updated = await tx.liveMatch.updateMany({
      where: { id: row.id, seq: row.seq },
      data: { preMatch: result.next as unknown as Prisma.InputJsonValue, seq: row.seq + 1 },
    });
    if (updated.count === 0) throw Object.assign(new Error("seq conflict"), { status: 409 });
  });

  const view = toLiveViewState({ ...liveMatchRowToState(row), seq: row.seq + 1 }, now, {
    viewerSide: side,
    preMatch: result.next,
  });
  deps.hub.publish(fixtureId, { ...view, events: [] });
  return { seq: row.seq + 1, tie: result.tie, view };
}

/**
 * The ready-phase pre-match die: the caller records THEIR OWN fan 1D3, weather
 * 1D6 or kick-toss 1D6 (the book's manual mode). A recorded die never changes;
 * a kick-toss tie clears both kick dice so the toss is rolled again.
 */
export function recordPreMatchDie(input: RecordPreMatchDieInput, deps: StoreDeps) {
  const { kind, side, die } = input;
  return writePreMatch(
    input.fixtureId,
    side,
    input.now,
    (current) => (kind === "fan" ? recordFanDie(current, side, die) : recordDie(current, side, kind, die)),
    deps,
    { version2Only: kind === "fan" },
  );
}

/** The caller has checked their own line-up (version 2 matches only). */
export function checkPreMatchLineup(
  input: { fixtureId: string; side: TeamSide; now: number },
  deps: StoreDeps,
) {
  return writePreMatch(
    input.fixtureId,
    input.side,
    input.now,
    (current) => recordLineupCheck(current, input.side),
    deps,
    { version2Only: true },
  );
}

/** The kick-toss winner chooses which side kicks; the other receives. */
export function chooseKicker(input: ChooseKickerInput, deps: StoreDeps) {
  return writePreMatch(
    input.fixtureId,
    input.side,
    input.now,
    (current) => chooseKicking(current, input.side, input.kicking),
    deps,
  );
}

export interface ConcedeInput {
  liveMatchId: string;
  fixtureId: string;
  /** The caller's side — for propose the PROPOSER, for decline the responder. */
  side: TeamSide;
  now: number;
}

export interface AcceptConcedeInput extends ConcedeInput {
  homeTeamId: string;
  awayTeamId: string;
  /** RAU-40: the fixture's league — the accept-concede close check needs it. */
  leagueId: string;
}

/**
 * RAU-38 propose: persists `concedeProposedBy = side` under the optimistic seq
 * guard. A retried propose from the same side is an idempotent no-op returning
 * the current view; a double-propose by the other side or a non-live propose is
 * a state-machine rejection mapped to 409.
 */
export async function proposeConcedeLiveMatch(
  input: ConcedeInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  const current = liveMatchRowToState(row);
  let next: LiveMatchState;
  try {
    next = proposeConcede(current, input.side);
  } catch (error) {
    // Every pure transition rejection is a state-machine guard → 409.
    throw Object.assign(error as Error, { status: 409 });
  }
  if (next === current) {
    return { seq: current.seq, view: toLiveViewState(current, input.now) };
  }
  const nextSeq = await persistAndPublish(
    { liveMatchId: row.id, fixtureId: input.fixtureId, currentSeq: current.seq, next, now: input.now },
    deps,
  );
  return { seq: nextSeq, view: toLiveViewState({ ...next, seq: nextSeq }, input.now) };
}

/**
 * RAU-38 decline: the NON-proposer rejects a pending concession, clearing
 * `concedeProposedBy` so the match continues. A decline with no pending
 * proposal is an idempotent no-op; the proposer declining their own proposal
 * is a state-machine rejection → 409.
 */
export async function declineConcedeLiveMatch(
  input: ConcedeInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  const current = liveMatchRowToState(row);
  let next: LiveMatchState;
  try {
    next = declineConcede(current, input.side);
  } catch (error) {
    throw Object.assign(error as Error, { status: 409 });
  }
  if (next === current) {
    return { seq: current.seq, view: toLiveViewState(current, input.now) };
  }
  const nextSeq = await persistAndPublish(
    { liveMatchId: row.id, fixtureId: input.fixtureId, currentSeq: current.seq, next, now: input.now },
    deps,
  );
  return { seq: nextSeq, view: toLiveViewState({ ...next, seq: nextSeq }, input.now) };
}

/**
 * RAU-38 accept: the NON-proposer accepts a pending concession → the match
 * finishes and the ACCEPTOR's team wins. The victory is awarded in the SAME
 * transaction as the `concede` event rows (`closeFixture`): the fixture gets
 * the acceptor as `winnerId` plus the walkover-style 2-0 scores (forfeit
 * precedent) so it closes as played and a later result load 409s. A concession
 * 409). A concession is NOT a played match — no PE/MVP are computed here
 * (documented choice); the winnings snapshot IS persisted at finish like any
 * live end (RAU-44: `persistAndPublish` computes `{ home, away }` when the
 * row reaches `finished`), while the scoreboard in the live state stays
 * untouched. A retried accept (already finished) or an accept of one's own
 * proposal is a state-machine rejection → 409 (the optimistic seq guard
 * catches a concurrent double-accept too).
 */
export async function acceptConcedeLiveMatch(
  input: AcceptConcedeInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  const current = liveMatchRowToState(row);
  let next: LiveMatchState;
  try {
    next = acceptConcede(current, input.side, input.now);
  } catch (error) {
    throw Object.assign(error as Error, { status: 409 });
  }
  const isHome = input.side === "home";
  const winnerTeamId = isHome ? input.homeTeamId : input.awayTeamId;
  // Rulebook p. 101: 2-0, or X-0 when the winner had already scored more.
  const homeScore = isHome ? Math.max(2, current.homeScore) : 0;
  const awayScore = isHome ? 0 : Math.max(2, current.awayScore);
  const nextSeq = await persistAndPublish(
    {
      liveMatchId: row.id,
      fixtureId: input.fixtureId,
      currentSeq: current.seq,
      next,
      now: input.now,
      closeFixture: {
        winnerId: winnerTeamId,
        homeScore,
        awayScore,
        leagueId: input.leagueId,
      },
    },
    deps,
  );
  return { seq: nextSeq, view: toLiveViewState({ ...next, seq: nextSeq }, input.now) };
}

/** One acknowledgement state a rival can mark on an event card (design B). */
export type EventAckStatus = "pending" | "ok" | "nok";

/** The shared event DTO shape (route + store publish + client). */
export interface LiveEventDto {
  seq: number;
  kind: string;
  side: "home" | "away" | null;
  playerRosterId: string | null;
  half: number;
  turnNumber: number;
  payload: Record<string, unknown>;
  at: number;
  ackStatus: EventAckStatus;
  ackAt: number | null;
  ackedBy: string | null;
}

/** Maps a persisted LiveEvent row to the shared DTO (incl. ack state). */
export function liveEventRowToDto(row: LiveEvent): LiveEventDto {
  return {
    seq: row.seq,
    kind: row.kind,
    side: row.side,
    playerRosterId: row.playerRosterId,
    half: row.half,
    turnNumber: row.turnNumber,
    payload:
      typeof row.payload === "object" && row.payload !== null && !Array.isArray(row.payload)
        ? (row.payload as Record<string, unknown>)
        : {},
    at: new Date(row.createdAt).getTime(),
    ackStatus: (row.ackStatus === "ok" || row.ackStatus === "nok" ? row.ackStatus : "pending"),
    ackAt: row.ackAt ? new Date(row.ackAt).getTime() : null,
    ackedBy: row.ackedBy,
  };
}

export interface AckEventInput {
  liveMatchId: string;
  fixtureId: string;
  /** The event's seq on the LiveMatch row. */
  eventSeq: number;
  /** The caller's side — must be the RIVAL of the event's author. */
  side: TeamSide;
  /** The session user id that acknowledged. */
  userId: string;
  /** "ok" = seen & correct; "nok" = discrepancy marked for review. */
  status: "ok" | "nok";
  now: number;
}

/**
 * Design B (RAU-82): the RIVAL acknowledges an event card — informational only.
 * The event was ALREADY consumed the moment it was recorded (single-phase), so
 * the ack never blocks the match; an un-acked card auto-verifies in the UI
 * after `ACK_TIMEOUT_MS`. Only the coach on the OPPOSITE side of the event's
 * author may ack. Persists on the LiveEvent row and publishes an `ack` frame
 * (same event seq — the client upserts it) so the other coach sees the check
 * live without a reload.
 */
export async function acknowledgeEventLiveMatch(
  input: AckEventInput,
  deps: StoreDeps,
): Promise<{ view: ReturnType<typeof toLiveViewState>; event: LiveEventDto }> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  const event = await deps.prisma.liveEvent.findFirst({
    where: { liveMatchId: row.id, seq: input.eventSeq },
  });
  if (!event) throw Object.assign(new Error("event not found"), { status: 404 });
  // Design B kind gate (defense in depth, shared with the UI): only coach-
  // recorded events (td/completion/casualty/foul) carry an author the rival
  // verifies. A system/state card (turnStart, mvp, expensive_mistake, ...) has
  // no author → rejecting the ack here (409, no mutation) keeps the server from
  // ever persisting an ack the UI must not render.
  if (!isAckableKind(event.kind)) {
    throw Object.assign(new Error("This event kind cannot be acknowledged"), { status: 409 });
  }
  // D2 (payload-aware author): a casualty is authored by ITS CAUSER. The causer's
  // roster id rides in the event payload (`causerRosterId`); pass it so a
  // causer-less (self-inflicted dodge/crowd) casualty has NO author (LM-26: only
  // auto-verify) instead of a phantom flipped one. Non-casualty kinds ignore it.
  const payload =
    typeof event.payload === "object" && event.payload !== null && !Array.isArray(event.payload)
      ? (event.payload as Record<string, unknown>)
      : {};
  const payloadCauser =
    typeof payload.causerRosterId === "string" ? payload.causerRosterId : null;
  const authorSide = eventAuthorSide(event.kind, event.side, payloadCauser);
  if (authorSide === null || input.side === authorSide) {
    throw Object.assign(new Error("Only the rival may acknowledge this event"), { status: 409 });
  }
  const updated = await deps.prisma.liveEvent.update({
    where: { id: event.id },
    data: { ackStatus: input.status, ackAt: new Date(input.now), ackedBy: input.userId },
  });
  const dto = liveEventRowToDto(updated);
  const current = liveMatchRowToState(row);
  const view = toLiveViewState(current, input.now);
  // Publish the ack with the EVENT's seq (≤ the row seq). The frame carries the
  // full view at top level (so the client's `activeSide` guard passes) plus the
  // updated event; live subscribers upsert by seq → the card's check appears
  // instantly for both coaches. The SSE GET's rewind guard special-cases
  // `kind: "ack"` frames so they are not dropped as "stale" (they modify an
  // existing event, not the match state). The frame's seq is the EVENT seq
  // (overrides the view's row seq on purpose).
  deps.hub.publish(input.fixtureId, {
    kind: "ack",
    ...view,
    seq: dto.seq,
    event: dto,
  });
  return { view, event: dto };
}

export interface PauseResumeInput {
  liveMatchId: string;
  fixtureId: string;
  current: LiveMatchState;
  now: number;
}/**
 * Hub-driven internal pause (LM-7/D18): bumps the ACTIVE accumulator by the
 * in-flight segment `(now - clockStartedAt)`, then sets `paused=true` and
 * `clockStartedAt=null` (the active clock consumes no further time) under the
 * optimistic seq guard, then publishes. Repeating a pause when already paused is
 * a no-op acceptance (no seq bump, no mutation). Survives restarts (persisted).
 */
export async function pauseLiveMatch(input: PauseResumeInput, deps: StoreDeps): Promise<void> {
  if (input.current.paused) return;
  const bumped = bumpActiveAccumulator(input.current, input.now);
  const paused: LiveMatchState = {
    ...bumped,
    paused: true,
    clockStartedAt: null,
    events: [],
  };
  await persistAndPublish(
    {
      liveMatchId: input.liveMatchId,
      fixtureId: input.fixtureId,
      currentSeq: input.current.seq,
      next: paused,
      now: input.now,
    },
    deps,
  );
}

/**
 * Hub-driven resume (LM-7): clears the pause and restarts the running segment at
 * `now` (`paused=false`, `clockStartedAt=now`) so accumulation resumes from the
 * persisted accumulators (never zero). Repurposed unified-clock segment resume.
 */
export async function resumeLiveMatch(input: PauseResumeInput, deps: StoreDeps): Promise<void> {
  if (!input.current.paused) return;
  const resumed: LiveMatchState = {
    ...input.current,
    paused: false,
    clockStartedAt: input.now,
    events: [],
  };
  await persistAndPublish(
    {
      liveMatchId: input.liveMatchId,
      fixtureId: input.fixtureId,
      currentSeq: input.current.seq,
      next: resumed,
      now: input.now,
    },
    deps,
  );
}

/** Bumps the ACTIVE side's accumulator by the live in-flight segment elapsed (LM-5). */
function bumpActiveAccumulator(state: LiveMatchState, now: number): LiveMatchState {
  if (state.status !== "live" || state.clockStartedAt == null) return state;
  const inFlight = Math.max(now - state.clockStartedAt, 0);
  if (inFlight === 0) return state;
  return state.activeSide === "home"
    ? { ...state, homeTurnMs: state.homeTurnMs + inFlight }
    : { ...state, awayTurnMs: state.awayTurnMs + inFlight };
}

/** The persisted per-team winnings JSON (`{ home, away }`), or null when the
 * value is absent/malformed (defensive — mirrors the fixture GET parser). */
function parseWinningsJson(value: Prisma.JsonValue | null): { home: number; away: number } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.home !== "number" || typeof v.away !== "number") return null;
  return { home: v.home, away: v.away };
}

/** A loaded LiveMatch row with its persisted events (resolve derivation input). */

/**
 * One side of the close-time inducement snapshot (`scores.*.inducements`,
 * LM-30/S3): the side's |ΔTV| inducement budget (IND-2) plus the cart lines
 * with their ES display NAMES resolved from the catalog at close time (IND-4 —
 * the snapshot renders standalone, without the LiveMatch row or catalog id).
 */
export interface InducementSnapshotSide {
  budget: number;
  /** Cost of the cart. Absent on rows closed before it was recorded. */
  spent?: number;
  cards: { name: string; count: number }[];
}

/**
 * The per-side snapshot produced by `buildInducementSnapshot`: a side is
 * `null` when it carries NO cart (nothing purchased) or the persisted value is
 * absent/malformed — the close builders then omit that side's `inducements`
 * key entirely (legacy rows stay untouched).
 */
export interface InducementSnapshot {
  home: InducementSnapshotSide | null;
  away: InducementSnapshotSide | null;
}

/** The team-row surface the snapshot budget split needs (the loaders' select
 * shape: raceId + roster + coaching + the players' value bonuses). */
export interface InducementSnapshotTeam {
  raceId: string;
  roster: Prisma.JsonValue | null;
  coaching: Prisma.JsonValue | null;
  players: readonly { valueBonus: number }[];
}

/**
 * The shared close-time inducement snapshot (LM-30/S3) — the ONE helper the
 * three close builders (result POST, `resolveLiveMatch`, `runWizardClose`)
 * call so they persist the IDENTICAL `scores.home|away.inducements` shape
 * (parity by construction, IND-4/IND-2). Given the LiveMatch row's persisted
 * per-side cart (id+count) and the two team rows it produces, for each side
 * that actually carries a non-empty cart: `{ budget, cards: [{name, count}] }`
 * where `budget` is the pot the side confirmed with (`inducements.budget`), or
 * for older rows its |ΔTV| entitlement (0 when the TVs are equal —
 * defensive: a non-empty cart on a zero-budget side can only be foreign data,
 * the purchase command rejects it) and `cards` resolve each line's ES
 * `displayName` from the catalog at close time (unknown id → raw id fallback).
 * A side with no cart — or an absent/empty/malformed persisted value — yields
 * `null`, so the builders omit the key (legacy rows untouched).
 */
export function buildInducementSnapshot(
  row: { inducements: Prisma.JsonValue | null; journeymen?: Prisma.JsonValue | null },
  homeTeam: InducementSnapshotTeam,
  awayTeam: InducementSnapshotTeam,
): InducementSnapshot {
  const persisted = parsePersistedInducements(row.inducements);
  if (!persisted) return { home: null, away: null };

  // IND-2: the |ΔTV| budget belongs to the lower-TV side ONLY (equal → null
  // side / 0). Mirrors the purchase command's derivation over the SAME team
  // rows, so the snapshot budget equals the budget the purchase validated.
  const split = matchBudgetOf(homeTeam, awayTeam, {
    home: { fielded: fieldedJourneymenOf(row.journeymen, "home") },
    away: { fielded: fieldedJourneymenOf(row.journeymen, "away") },
  });

  const sideOf = (side: "home" | "away"): InducementSnapshotSide | null => {
    const items = persisted[side];
    if (items.length === 0) return null; // no cart on this side → omit
    return {
      // The pot recorded when the side confirmed (p. 94); rows written before
      // that fall back to the |ΔTV| entitlement.
      budget: persisted.budget?.[side] ?? (split.side === side ? split.budget : 0),
      spent: cartCost(items, (side === "home" ? homeTeam : awayTeam).raceId),
      cards: items.map((item) => ({
        name: getInducement(item.id)?.displayName ?? item.id,
        count: item.count,
      })),
    };
  };

  return { home: sideOf("home"), away: sideOf("away") };
}

/** The persisted event rows as the pure derivation's minimum surface. */
function resolveEventsOf(rows: readonly unknown[]): ResolveEventLike[] {
  return rows
    .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
    .map((e) => ({
      kind: typeof e.kind === "string" ? e.kind : "",
      side: e.side === "home" || e.side === "away" ? e.side : null,
      playerRosterId: typeof e.playerRosterId === "string" ? e.playerRosterId : null,
      payload:
        typeof e.payload === "object" && e.payload !== null && !Array.isArray(e.payload)
          ? (e.payload as Record<string, unknown>)
          : {},
    }));
}

/** A side's MJP-eligible ids: the roster ids PLUS the fielded Journeyman ids
 * (RAU-13: a Novato plays for the team that match, so they are MVP-eligible).
 * The journeymen come from the persisted `LiveMatch.journeymen` — only the ids
 * that actually fielded the match are accepted, never a foreign `journeyman-*`
 * pattern. */
function eligibleMvpIds(
  roster: Prisma.JsonValue | null,
  journeymen: readonly PersistedJourneyman[] | null | undefined,
): Set<string> {
  const ids = new Set(
    (Array.isArray(roster) ? (roster as unknown as PlayerEntry[]) : []).map((entry) => entry.id),
  );
  for (const journeyman of journeymen ?? []) ids.add(journeyman.id);
  return ids;
}

/** The rolled resolution the preview persists for the commit to reuse (RAU-49
 * fix): the chosen nominee rosterPlayerIds + the post-match FF totals + the
 * 1D6 FF rolls per side — ALL from the SAME server roll the modal previewed.
 * The per-side WIZARD flow only persists `mvp` (the reveal); `postFf`/`ffRoll`
 * then live in `resolutionState.fans` per side (the legacy direct flow fills
 * all three). */
export interface PendingResolution {
  mvp: { home: string; away: string };
  postFf?: { home: number; away: number };
  /** The 1D6 fan-factor roll per side (rulebook p. 103). */
  ffRoll?: { home: number; away: number };
}

/** The per-side post-match fan-factor roll surfaced in the resolution summary
 * ("Factor fan: ↑ / = / ↓" + the roll). */
export interface FanFactorRoll {
  roll: number;
  direction: FanFactorDirection;
}

/** Defensive parse of the persisted `pendingResolution` JSON: the MVP grantees
 * are REQUIRED (the reveal/legacy preview always carry them); `postFf`/`ffRoll`
 * are optional (the wizard flow keeps those in `resolutionState.fans`). A
 * malformed or legacy shape without the grantees returns null so the caller
 * falls back to a fresh roll. */
function parsePendingResolution(value: Prisma.JsonValue | null | undefined): PendingResolution | null {
  if (typeof value !== "object" || value === null) return null;
  const pending = value as Record<string, unknown>;
  const mvp = pending.mvp as Record<string, unknown> | undefined;
  if (!mvp || typeof mvp.home !== "string" || typeof mvp.away !== "string") {
    return null;
  }
  const postFf = pending.postFf as Record<string, unknown> | undefined;
  const ffRoll = pending.ffRoll as Record<string, unknown> | undefined;
  return {
    mvp: { home: mvp.home, away: mvp.away },
    ...(postFf && typeof postFf.home === "number" && typeof postFf.away === "number"
      ? { postFf: { home: postFf.home, away: postFf.away } }
      : {}),
    ...(ffRoll && typeof ffRoll.home === "number" && typeof ffRoll.away === "number"
      ? { ffRoll: { home: ffRoll.home, away: ffRoll.away } }
      : {}),
  };
}

export interface RollLiveMvpInput {
  fixtureId: string;
  homeTeamId: string;
  awayTeamId: string;
  now: number;
}

/**
 * RAU-51 nominate: a coach submits THEIR OWN side's six MJP nominations. The
 * persisted per-side `mvpNominations` JSON is replaced for that side (re-submit
 * allowed) under the optimistic `seq` guard, then the new view is published.
 * Guards: 404 no live row/team, 409 not-finished / already-resolved / seq
 * conflict, 400 when the six are not DISTINCT roster ids of that side's team or
 * a nominee is dead / suspended for the next match (RAU-12). The route enforces
 * the caller-side ownership (only the OWNER of that side's team may nominate).
 */
export async function nominateMvpLiveMatch(
  input: NominateMvpInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  if (row.status !== "finished") {
    throw Object.assign(new Error("match not finished"), { status: 409 });
  }
  if (hasMvpDraw(row.pendingResolution)) {
    throw Object.assign(new Error("mvp already drawn"), { status: 409 });
  }
  const current = liveMatchRowToState(row);

  await deps.prisma.$transaction(async (tx) => {
    // Same guard as `resolveLiveMatch`: a match already resolved (or in the
    // middle of it) must not accept a nomination.
    const existing = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
    if (existing) throw Object.assign(new Error("already resolved"), { status: 409 });

    await assertValidSideNomination(tx, input, row.journeymen);

    const nextNominations: MvpNominations = {
      ...parseMvpNominations(row.mvpNominations),
      [input.side]: input.players,
    };
    const updated = await tx.liveMatch.updateMany({
      where: { id: row.id, seq: row.seq },
      data: {
        mvpNominations: nextNominations as unknown as Prisma.InputJsonValue,
        seq: row.seq + 1,
      },
    });
    if (updated.count === 0) {
      throw Object.assign(new Error("seq conflict"), { status: 409 });
    }
  });

  const next = {
    ...current,
    seq: row.seq + 1,
    mvpNominations: {
      ...parseMvpNominations(row.mvpNominations),
      [input.side]: input.players,
    } as MvpNominations,
  };
  const view = toLiveViewState(next, input.now, { viewerSide: input.side });
  // Fan out the new nomination state (no timeline event — the delta events list
  // is empty; a connected rival's modal/conso adjusts from the view frame).
  deps.hub.publish(input.fixtureId, { ...view, events: [] });
  return { seq: next.seq, view };
}

export interface DrawLiveMvpResult {
  seq: number;
  view: ReturnType<typeof toLiveViewState>;
  draw: MvpDraw;
  /** Both grantees once the second side has drawn; null while one is pending. */
  mvp: { home: string; away: string } | null;
}

/**
 * Closing phase: stores ONE side's six nominations and draws its MVP with a
 * server 1D6 in the same write, so the draw is final. `pendingResolution.mvp`
 * only appears once BOTH sides have drawn; the report commit waits for it.
 */
export async function drawLiveMvp(
  input: NominateMvpInput,
  deps: StoreDeps,
): Promise<DrawLiveMvpResult> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  if (row.status !== "finished") {
    throw Object.assign(new Error("match not finished"), { status: 409 });
  }
  // One closing flow per match: the classic resolution wizard applies its steps
  // as it goes and shares these fields, so once begun it owns the close.
  if (resolutionBegun(parseResolutionState(row.resolutionState))) {
    throw Object.assign(new Error("classic resolution in progress"), { status: 409 });
  }
  const draws = parseMvpDraws(row.pendingResolution);
  if (draws[input.side]) {
    throw Object.assign(new Error("already drawn"), { status: 409 });
  }

  const nextNominations: MvpNominations = {
    ...parseMvpNominations(row.mvpNominations),
    [input.side]: input.players,
  };
  const roll6 = deps.rollD6 ?? rollD6;

  const { draw, mvp } = await deps.prisma.$transaction(async (tx) => {
    const existing = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
    if (existing) throw Object.assign(new Error("already resolved"), { status: 409 });
    await assertValidSideNomination(tx, input, row.journeymen);

    const roll = roll6();
    const draw: MvpDraw = { playerId: computeMvpGrantee(input.players, roll), roll };
    const nextDraws = { ...draws, [input.side]: draw };
    const mvp =
      nextDraws.home && nextDraws.away
        ? { home: nextDraws.home.playerId, away: nextDraws.away.playerId }
        : null;
    const mvpDraws = Object.fromEntries(
      Object.entries(nextDraws).filter(([, value]) => value !== null),
    );
    const updated = await tx.liveMatch.updateMany({
      where: { id: row.id, seq: row.seq },
      data: {
        mvpNominations: nextNominations as unknown as Prisma.InputJsonValue,
        pendingResolution: { mvpDraws, ...(mvp ? { mvp } : {}) } as unknown as Prisma.InputJsonValue,
        seq: row.seq + 1,
      },
    });
    if (updated.count === 0) throw Object.assign(new Error("seq conflict"), { status: 409 });
    return { draw, mvp };
  });

  const view = toLiveViewState(
    { ...liveMatchRowToState(row), seq: row.seq + 1, mvpNominations: nextNominations },
    input.now,
    { viewerSide: input.side },
  );
  deps.hub.publish(input.fixtureId, { ...view, events: [] });
  return { seq: row.seq + 1, view, draw, mvp };
}

/** The side's six must be distinct, fielded-or-roster and available (400). */
async function assertValidSideNomination(
  tx: StoreTx,
  input: NominateMvpInput,
  journeymen: Prisma.JsonValue | null,
): Promise<void> {
  const teams = await tx.team.findMany({
    where: { id: { in: [input.teamId] } },
    select: {
      id: true,
      raceId: true,
      roster: true,
      coaching: true,
      treasury: true,
      startingTreasury: true,
      players: { select: { rosterPlayerId: true, valueBonus: true, alive: true, missNextMatch: true } },
    },
  });
  const team = teams[0];
  if (!team) throw Object.assign(new Error("not found"), { status: 404 });

  const rosterIds = eligibleMvpIds(team.roster, parsePersistedJourneymen(journeymen)?.[input.side]);
  const availability = new Map(
    team.players.map((p) => [p.rosterPlayerId, { alive: p.alive, missNextMatch: p.missNextMatch }]),
  );
  const invalid = validateSingleMvpNomination(input.players, rosterIds, availability);
  if (invalid) throw Object.assign(new Error(invalid), { status: 400 });
}

/** RAU-51: the side a coach nominates for + their own side's team id. */
export interface NominateMvpInput {
  fixtureId: string;
  /** The OWNER-side team id (the route resolves it from the session). */
  teamId: string;
  side: TeamSide;
  players: string[];
  now: number;
}

/** The server-owned preview roll for the resolution modal (RAU-49): rolls the
 * MVP 1D6 + the post-match FF dice over the PERSISTED per-side nominations
 * (RAU-51 — the body no longer carries them) and PERSISTS the result as
 * `pendingResolution` on the LiveMatch row (in the SAME transaction) — the
 * `resolveMatch` command then reuses those EXACT rolls at commit, so what the
 * modal previewed is what gets reported (never a second independent roll).
 * Overwriting a previous preview on re-roll is fine; 400 on invalid persisted
 * nominations, 404 when the live row or a team is missing, 409 when the live
 * match is not finished, already resolved, or BOTH sides have not nominated
 * yet (RAU-51: the roll is gated on both sides' `mvpNominations`). */
export async function rollLiveMvp(
  input: RollLiveMvpInput,
  deps: StoreDeps,
): Promise<{
  mvp: { home: string; away: string };
  postFf: { home: number; away: number };
  ffRoll: { home: FanFactorRoll; away: FanFactorRoll };
}> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId: input.fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  if (row.status !== "finished") {
    throw Object.assign(new Error("match not finished"), { status: 409 });
  }
  if (hasMvpDraw(row.pendingResolution)) {
    throw Object.assign(new Error("mvp already drawn"), { status: 409 });
  }
  const nominations = parseMvpNominations(row.mvpNominations);
  if (!nominations.home || !nominations.away) {
    throw Object.assign(new Error("both sides must nominate first"), { status: 409 });
  }
  const homeNom = nominations.home;
  const awayNom = nominations.away;

  const roll6 = deps.rollD6 ?? rollD6;

  return deps.prisma.$transaction(async (tx) => {
    // Same guard as `resolveLiveMatch`: a match already resolved (or in the
    // middle of it) must not accept a preview roll.
    const existing = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
    if (existing) throw Object.assign(new Error("already resolved"), { status: 409 });

    const teams = await tx.team.findMany({
      where: { id: { in: [input.homeTeamId, input.awayTeamId] } },
      select: {
        id: true,
        raceId: true,
        roster: true,
        coaching: true,
        treasury: true,
        startingTreasury: true,
        players: { select: { rosterPlayerId: true, valueBonus: true, alive: true, missNextMatch: true } },
      },
    });
    const byTeamId = new Map(teams.map((team) => [team.id, team]));
    const homeTeam = byTeamId.get(input.homeTeamId);
    const awayTeam = byTeamId.get(input.awayTeamId);
    if (!homeTeam || !awayTeam) throw Object.assign(new Error("not found"), { status: 404 });

    const persistedJourneymen = parsePersistedJourneymen(row.journeymen);
    const rosterIdsOf = (team: { roster: Prisma.JsonValue | null }, side: "home" | "away") =>
      eligibleMvpIds(team.roster, persistedJourneymen?.[side]);
    const invalid = validateMvpNominations(
      homeNom,
      awayNom,
      rosterIdsOf(homeTeam, "home"),
      rosterIdsOf(awayTeam, "away"),
    );
    if (invalid) throw Object.assign(new Error(invalid), { status: 400 });

    const homeMvp = computeMvpGrantee(homeNom, roll6());
    const awayMvp = computeMvpGrantee(awayNom, roll6());

    // The preview mirrors the resolve's FF derivation (a concede walkover's
    // fixture scores win over the live state's own scoreboard).
    const fixture = await tx.fixture.findUnique({
      where: { id: input.fixtureId },
      select: { homeTeamId: true, awayTeamId: true, homeScore: true, awayScore: true, winnerId: true, leagueId: true },
    });
    const homeScore = fixture?.homeScore ?? row.homeScore;
    const awayScore = fixture?.awayScore ?? row.awayScore;
    const homeOutcome: MatchOutcome =
      homeScore > awayScore ? "win" : homeScore < awayScore ? "loss" : "draw";
    const awayOutcome: MatchOutcome =
      awayScore > homeScore ? "win" : awayScore < homeScore ? "loss" : "draw";

    // Rulebook p. 103 ("ACTUALIZAR HINCHAS"): the 1D6 compares against the
    // dedicated-fans ATTRIBUTE (coaching.dedicatedFans), not the attendance.
    // The pre-match 1D3 attendance is NOT part of this roll.
    const homeFf = rollPostMatchFanFactor({
      ff: dedicatedFansOf(homeTeam.coaching),
      result: homeOutcome,
      roll6: roll6(),
    });
    const awayFf = rollPostMatchFanFactor({
      ff: dedicatedFansOf(awayTeam.coaching),
      result: awayOutcome,
      roll6: roll6(),
    });
    const postHomeFf = homeFf.after;
    const postAwayFf = awayFf.after;

    // RAU-49 fix: persist the previewed resolution so `resolveMatch` reuses
    // THESE exact values at commit (the summary the user approved IS what gets
    // reported). Overwrite-on-reroll is fine. The write is guarded by the
    // `seq` read above: a draw (or any command) committed in between would
    // otherwise be overwritten. The preview itself does not move `seq`.
    const updated = await tx.liveMatch.updateMany({
      where: { id: row.id, seq: row.seq },
      data: {
        pendingResolution: {
          mvp: { home: homeMvp, away: awayMvp },
          postFf: { home: postHomeFf, away: postAwayFf },
          ffRoll: { home: homeFf.roll6, away: awayFf.roll6 },
        },
      },
    });
    if (updated.count === 0) throw Object.assign(new Error("seq conflict"), { status: 409 });

    return {
      mvp: { home: homeMvp, away: awayMvp },
      postFf: { home: postHomeFf, away: postAwayFf },
      ffRoll: {
        home: { roll: homeFf.roll6, direction: homeFf.direction },
        away: { roll: awayFf.roll6, direction: awayFf.direction },
      },
    };
  });
}

export interface ResolveLiveMatchInput {
  fixtureId: string;
  leagueId: string;
  homeTeamId: string;
  awayTeamId: string;
  /** The resolving user (fixture coach or league admin) — the MatchResult
   * `loadedBy` audit (result-route parity). */
  loadedBy: string;
  now: number;
}

/** The resolve command's response: the closure snapshot + rolled awards. */
export interface ResolveLiveOutcome {
  fixtureId: string;
  status: "played";
  homeScore: number;
  awayScore: number;
  winnerId: string | null;
  winnings: { home: number; away: number };
  postFf: { home: number; away: number };
  ffRoll: { home: FanFactorRoll; away: FanFactorRoll };
  mvp: { home: string; away: string };
  resultId: string;
}

/**
 * RAU-49: the end-of-match RESOLUTION — the closure of a finished live match.
 * In ONE transaction, mirroring the result route:
 *  - rolls the server-owned MJP 1D6 per team over the persisted per-side
 *    nominations (RAU-51) — or reuses the `rollMvp` preview;
 *  - derives the PE awards from the persisted live events (TD/completion/
 *    lasting-casualty) + the MVP +4, applied to the lazy Player rows;
 *  - applies the finish-time `LiveMatch.winnings` to the treasuries (never
 *    recomputed — RAU-44 persisted them deterministically at finish);
 *  - stores the post-match FF in the snapshot AND APPLIES it to the teams'
 *    `coaching.dedicatedFans` (rulebook p. 103 — the Hinchas attribute change
 *    is +1/-1/stay on the dedicated-fans characteristic) + petty cash;
 *  - appends the home+away `mvp` events + bumps the row seq (LM-mvp parity);
 *  - closes the fixture IDEMPOTENTLY (skipped when already closed — the concede
 *    walkover) and runs `maybeCloseLeague` — the resolve IS the closure, fixing
 *  - the never-closed normally-finished live match; the fixture played +
 *    MatchResult presence are the terminal guard.
  * Guards: 404 no live row/team, 409 not-finished / already-resolved /
  * already-played-with-result / BOTH sides have not nominated yet (RAU-51: the
  * resolve rolls from the persisted per-side `mvpNominations`), 400 invalid
  * persisted nominations. A conceded match (fixture closed by
  * `acceptConcedeLiveMatch`, no MatchResult yet) is ALLOWED: the fixture-close
  * part is skipped, the awards + report still write.
  *
  * WIZARD path (a `resolutionState` cursor exists): the close runs ONLY when
  * BOTH sides reached the "done" step — `runWizardClose` reuses the per-side
  * persisted rolls (never re-applies the fans/casualties the steps already
  * applied). LEGACY path (no cursor): the full old close as before.
  */
export async function resolveLiveMatch(
  input: ResolveLiveMatchInput,
  deps: StoreDeps,
): Promise<ResolveLiveOutcome> {
  const row = await deps.prisma.liveMatch.findFirst({
    where: { fixtureId: input.fixtureId },
    include: { events: { orderBy: { seq: "asc" } } },
  });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  if (row.status !== "finished") {
    throw Object.assign(new Error("match not finished"), { status: 409 });
  }
  assertNoClosingPhase(row);
  const wizardRaw = row.resolutionState;
  const wizard = parseResolutionState(wizardRaw);
  if (wizardRaw != null) {
    // WIZARD path: the match closes ONLY when BOTH sides reached "done".
    if (wizard.home.step !== "done" || wizard.away.step !== "done") {
      throw Object.assign(new Error("resolution incomplete"), { status: 409 });
    }
    const closed = await deps.prisma.$transaction(async (tx) => {
      await lockLiveRow(tx, row);
      return runWizardClose(tx, row as LiveMatch & { events: LiveEvent[] }, input, wizard, deps, row.seq);
    });
    return closed.outcome;
  }

  // ── LEGACY path (a pre-wizard row): the full old close — both sides must
  // have nominated; the dedicated-fans apply + the casualty writes + the
  // clear-then-set all happen HERE (nothing was applied per-side).
  const nominations = parseMvpNominations(row.mvpNominations);
  if (!nominations.home || !nominations.away) {
    throw Object.assign(new Error("both sides must nominate first"), { status: 409 });
  }
  const homeNom = nominations.home;
  const awayNom = nominations.away;
  const roll6 = deps.rollD6 ?? rollD6;

  return deps.prisma.$transaction(async (tx) => {
    const existing = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
    if (existing) throw Object.assign(new Error("already resolved"), { status: 409 });
    await lockLiveRow(tx, row);

    const fixture = await tx.fixture.findUnique({
      where: { id: input.fixtureId },
      select: { homeTeamId: true, awayTeamId: true, homeScore: true, awayScore: true, winnerId: true, leagueId: true },
    });
    if (!fixture) throw Object.assign(new Error("not found"), { status: 404 });

    const teams = await tx.team.findMany({
      where: { id: { in: [input.homeTeamId, input.awayTeamId] } },
      select: {
        id: true,
        raceId: true,
        roster: true,
        coaching: true,
        treasury: true,
        startingTreasury: true,
        players: { select: { rosterPlayerId: true, valueBonus: true, alive: true, missNextMatch: true } },
      },
    });
    const byTeamId = new Map(teams.map((team) => [team.id, team]));
    const homeTeam = byTeamId.get(input.homeTeamId);
    const awayTeam = byTeamId.get(input.awayTeamId);
    if (!homeTeam || !awayTeam) throw Object.assign(new Error("not found"), { status: 404 });

    const persistedJourneymen = parsePersistedJourneymen(row.journeymen);
    const rosterIdsOf = (team: { roster: Prisma.JsonValue | null }, side: "home" | "away") =>
      eligibleMvpIds(team.roster, persistedJourneymen?.[side]);
    const invalid = validateMvpNominations(
      homeNom,
      awayNom,
      rosterIdsOf(homeTeam, "home"),
      rosterIdsOf(awayTeam, "away"),
    );
    if (invalid) throw Object.assign(new Error(invalid), { status: 400 });

    // The scoreboard: the fixture's persisted scores when already closed (a
    // concede walkover), else the live state's own final scoreboard. The winner
    // derives from the scores (a draw → null), falling back to a persisted
    // winner id (defensive).
    const homeScore = fixture.homeScore ?? row.homeScore;
    const awayScore = fixture.awayScore ?? row.awayScore;
    const winnerId =
      deriveWinnerId(homeScore, awayScore, input.homeTeamId, input.awayTeamId) ??
      fixture.winnerId ??
      null;

    const homeOutcome: MatchOutcome =
      homeScore > awayScore ? "win" : homeScore < awayScore ? "loss" : "draw";
    const awayOutcome: MatchOutcome =
      awayScore > homeScore ? "win" : awayScore < homeScore ? "loss" : "draw";
    // RAU-49 fix: when `rollMvp` previewed the resolution, the commit reuses
    // THOSE EXACT rolls (MVP grantees + post-match FF) — the reported result
    // always equals what the modal's summary showed, never a second independent
    // roll. A direct/legacy resolve without a preview falls back to fresh
    // server-owned rolls exactly as before.
    const pending = parsePendingResolution(row.pendingResolution);
    const homeFfBefore = dedicatedFansOf(homeTeam.coaching);
    const awayFfBefore = dedicatedFansOf(awayTeam.coaching);
    let postHomeFf: number;
    let postAwayFf: number;
    let homeFfRoll6: number;
    let awayFfRoll6: number;
    let homeMvp: string;
    let awayMvp: string;
    if (pending?.postFf && pending?.ffRoll) {
      homeMvp = pending.mvp.home;
      awayMvp = pending.mvp.away;
      postHomeFf = pending.postFf.home;
      postAwayFf = pending.postFf.away;
      homeFfRoll6 = pending.ffRoll.home;
      awayFfRoll6 = pending.ffRoll.away;
    } else {
      // Rulebook p. 103 ("ACTUALIZAR HINCHAS"): the 1D6 compares against the
      // dedicated-fans ATTRIBUTE (not the attendance 1D3) and the verdict
      // UP/STAY/DOWN derives from the same roll.
      const homeFf = rollPostMatchFanFactor({ ff: homeFfBefore, result: homeOutcome, roll6: roll6() });
      const awayFf = rollPostMatchFanFactor({ ff: awayFfBefore, result: awayOutcome, roll6: roll6() });
      postHomeFf = homeFf.after;
      postAwayFf = awayFf.after;
      homeFfRoll6 = homeFf.roll6;
      awayFfRoll6 = awayFf.roll6;

      // MVP: server-owned 1D6 per team over the persisted per-side nominations.
      homeMvp = computeMvpGrantee(homeNom, roll6());
      awayMvp = computeMvpGrantee(awayNom, roll6());
    }
    const homeFfDirection: FanFactorDirection =
      postHomeFf > homeFfBefore ? "up" : postHomeFf < homeFfBefore ? "down" : "stay";
    const awayFfDirection: FanFactorDirection =
      postAwayFf > awayFfBefore ? "up" : postAwayFf < awayFfBefore ? "down" : "stay";

    // Winnings: the RAU-44 finish-time values — applied, never recomputed.
    const winnings = parseWinningsJson(row.winnings) ?? { home: 0, away: 0 };

    // PE: derived from the persisted events + the MJP grant (+4 upsert).
    const events = resolveEventsOf((row as { events?: unknown[] }).events ?? []);
    const prayers = matchActivePrayersFromRolls(parsePrayerRolls(row.prayerRolls));
    const homeAwards = addMvpPe(deriveLivePeAwards(events, prayers).home, homeMvp);
    const awayAwards = addMvpPe(deriveLivePeAwards(events, prayers).away, awayMvp);

    // Casualties: the server-derived bands persisted at confirm, never re-rolled.
    const casualties = casualtyVictimsFromEvents(events);

    // Petty cash: result-route parity (the lower-TV team's inducement budget).
    const pettyCash = computePettyCash(
      currentTeamValue(homeTeam, { fielded: fieldedJourneymenOf(row.journeymen, "home") }),
      currentTeamValue(awayTeam, { fielded: fieldedJourneymenOf(row.journeymen, "away") }),
    );

    // LM-30/S3: the close-time per-side inducement snapshot — resolved from the
    // persisted cart at close so the report renders standalone (shared helper =
    // parity with runWizardClose + the result POST).
    const inducements = buildInducementSnapshot(row, homeTeam, awayTeam);

    // D4: the snapshot carries scores, post-FF, winnings, casualties and PE —
    // the same shape the result route persists (MV-2 renders it).
    const scoreboard = {
      home: {
        score: homeScore,
        postFf: postHomeFf,
        winnings: winnings.home,
        casualties: casualties
          .filter((c) => c.team === "home")
          .map((c) => ({ team: c.team, rosterPlayerId: c.rosterPlayerId, outcome: { kind: c.band } })),
        pe: homeAwards,
        ...(inducements.home ? { inducements: inducements.home } : {}),
      },
      away: {
        score: awayScore,
        postFf: postAwayFf,
        winnings: winnings.away,
        casualties: casualties
          .filter((c) => c.team === "away")
          .map((c) => ({ team: c.team, rosterPlayerId: c.rosterPlayerId, outcome: { kind: c.band } })),
        pe: awayAwards,
        ...(inducements.away ? { inducements: inducements.away } : {}),
      },
      winnerId,
      mvp: { home: homeMvp, away: awayMvp },
    };

    // D20/LM-mvp parity: append the home+away grantee events and bump the row
    // seq so the feed shows the ★4 MVP rows and the constraint never collides.
    const agg = await tx.liveEvent.aggregate({
      where: { liveMatchId: row.id },
      _max: { seq: true },
    });
    const maxSeq = agg._max?.seq ?? 0;
    const homeSeq = maxSeq + 1;
    const awaySeq = maxSeq + 2;
    const atMs = row.finishedAt ? new Date(row.finishedAt).getTime() : input.now;
    await tx.liveEvent.createMany({
      data: [
        {
          liveMatchId: row.id,
          seq: homeSeq,
          kind: "mvp",
          side: "home",
          playerRosterId: homeMvp,
          half: row.half,
          turnNumber: row.turnNumber,
          payload: {},
          createdAt: new Date(atMs),
        },
        {
          liveMatchId: row.id,
          seq: awaySeq,
          kind: "mvp",
          side: "away",
          playerRosterId: awayMvp,
          half: row.half,
          turnNumber: row.turnNumber,
          payload: {},
          createdAt: new Date(atMs),
        },
      ],
    });
    await tx.liveMatch.updateMany({
      where: { id: row.id },
      data: { seq: Math.max(awaySeq, row.seq + 1) },
    });

    // Close the fixture IDEMPOTENTLY: skip when already closed (a concede
    // walkover already wrote scores + winner in the SAME tx as its events).
    if (fixture.homeScore == null && fixture.awayScore == null) {
      await tx.fixture.update({
        where: { id: input.fixtureId },
        data: { homeScore, awayScore, winnerId },
      });
    }
    // RAU-40: the resolve IS the closure — when this was the season's LAST
    // fixture the league closes atomically here (finished + champion).
    await maybeCloseLeague(tx, input.leagueId);

    const report = await tx.matchResult.create({
      data: {
        fixtureId: input.fixtureId,
        weather: null,
        scores: scoreboard as never,
        pettyCash,
        loadedBy: input.loadedBy,
      },
    });

    // Treasury: apply the persisted finish-time winnings (RAU-44), never
    // recomputed and never double-applied (the result route's winnings are
    // superseded by this resolution for a live match).
    await tx.team.updateMany({
      where: { id: input.homeTeamId },
      data: { treasury: { increment: winnings.home } },
    });
    await tx.team.updateMany({
      where: { id: input.awayTeamId },
      data: { treasury: { increment: winnings.away } },
    });

    // Rulebook p. 103: the post-match fan-factor roll APPLIES to the team's
    // dedicated-fans characteristic (`coaching.dedicatedFans`) — the value the
    // summary previewed is written back (additive JSON update; the pre-match
    // attendance 1D3 is unrelated to this change).
    const applyDedicatedFans = async (
      teamId: string,
      coaching: Prisma.JsonValue | null,
      dedicatedFans: number,
    ) => {
      const current = isCoachingStaff(coaching) ? coaching : DEFAULT_COACHING;
      await tx.team.updateMany({
        where: { id: teamId },
        data: dedicatedFansUpdate(current, dedicatedFans) as never,
      });
    };
    await applyDedicatedFans(input.homeTeamId, homeTeam.coaching, postHomeFf);
    await applyDedicatedFans(input.awayTeamId, awayTeam.coaching, postAwayFf);

    // PE awards to the lazy Player rows (same shape as the result route).
    for (const award of homeAwards) {
      await tx.player.updateMany({
        where: { teamId: input.homeTeamId, rosterPlayerId: award.rosterPlayerId },
        data: { pe: { increment: award.pe } },
      });
    }
    for (const award of awayAwards) {
      await tx.player.updateMany({
        where: { teamId: input.awayTeamId, rosterPlayerId: award.rosterPlayerId },
        data: { pe: { increment: award.pe } },
      });
    }

    // RAU-12 clear-then-set: this resolution IS an applied match — suspensions
    // from BEFORE it are served (cleared for every player of both teams) and
    // the new lasting victims are re-flagged so a player injured in THIS match
    // starts their suspension after it, not during.
    await tx.player.updateMany({
      where: { teamId: { in: [input.homeTeamId, input.awayTeamId] } },
      data: clearSuspensionUpdate(),
    });

    // Casualty injuries: append each victim's persisted band (skip unknown rows
    // and already-dead players — result-route semantics).
    await persistResolveCasualties(tx, input.homeTeamId, input.awayTeamId, casualties);

    return {
      fixtureId: input.fixtureId,
      status: "played" as const,
      homeScore,
      awayScore,
      winnerId,
      winnings,
      postFf: { home: postHomeFf, away: postAwayFf },
      ffRoll: {
        home: { roll: homeFfRoll6, direction: homeFfDirection },
        away: { roll: awayFfRoll6, direction: awayFfDirection },
      },
      mvp: { home: homeMvp, away: awayMvp },
      resultId: report.id,
    };
  });
}

/**
 * The WIZARD-path close (shared by the explicit `resolveMatch` AND the
 * auto-close that fires inside `resolutionJourneymenDone` when BOTH sides are
 * done). Reuses the reveal's MVP grantees + the persisted per-side fan rolls —
 * the coaches saw exactly what gets reported (defensive fresh rolls when a
 * malformed cursor is missing them). The fans/casualties/clear were ALREADY
 * applied per-side by the wizard steps, so the close only: writes the
 * MatchResult + scoreboard, closes the fixture (idempotent), runs
 * `maybeCloseLeague` (RAU-40), applies the treasury winnings + the PE awards
 * and appends the MVP events. All in the caller's transaction.
 */
async function runWizardClose(
  tx: StoreTx,
  row: LiveMatch & { events: LiveEvent[] },
  input: ResolveLiveMatchInput,
  wizard: ResolutionState,
  deps: StoreDeps,
  /** The row's seq as this transaction locked it. */
  lockedSeq: number,
): Promise<{ outcome: ResolveLiveOutcome; seq: number }> {
  const existing = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
  if (existing) throw Object.assign(new Error("already resolved"), { status: 409 });

  const fixture = await tx.fixture.findUnique({
    where: { id: input.fixtureId },
    select: { homeTeamId: true, awayTeamId: true, homeScore: true, awayScore: true, winnerId: true, leagueId: true },
  });
  if (!fixture) throw Object.assign(new Error("not found"), { status: 404 });

  const teams = await tx.team.findMany({
    where: { id: { in: [input.homeTeamId, input.awayTeamId] } },
    select: {
      id: true,
      raceId: true,
      roster: true,
      coaching: true,
      treasury: true,
      startingTreasury: true,
      players: { select: { rosterPlayerId: true, valueBonus: true, alive: true, missNextMatch: true } },
    },
  });
  const byTeamId = new Map(teams.map((team) => [team.id, team]));
  const homeTeam = byTeamId.get(input.homeTeamId);
  const awayTeam = byTeamId.get(input.awayTeamId);
  if (!homeTeam || !awayTeam) throw Object.assign(new Error("not found"), { status: 404 });

  const nominations = parseMvpNominations(row.mvpNominations);
  const homeNom = nominations.home ?? [];
  const awayNom = nominations.away ?? [];

  const homeScore = fixture.homeScore ?? row.homeScore;
  const awayScore = fixture.awayScore ?? row.awayScore;
  const winnerId =
    deriveWinnerId(homeScore, awayScore, input.homeTeamId, input.awayTeamId) ??
    fixture.winnerId ??
    null;
  const homeOutcome: MatchOutcome = homeScore > awayScore ? "win" : homeScore < awayScore ? "loss" : "draw";
  const awayOutcome: MatchOutcome = awayScore > homeScore ? "win" : awayScore < homeScore ? "loss" : "draw";

  const pending = parsePendingResolution(row.pendingResolution);
  const homeFfBefore = dedicatedFansOf(homeTeam.coaching);
  const awayFfBefore = dedicatedFansOf(awayTeam.coaching);
  const roll6 = deps.rollD6 ?? rollD6;

  // MVP: reuse the reveal's persisted grantees (defensive: fresh roll).
  let homeMvp: string;
  let awayMvp: string;
  if (pending) {
    homeMvp = pending.mvp.home;
    awayMvp = pending.mvp.away;
  } else if (homeNom.length && awayNom.length) {
    homeMvp = computeMvpGrantee(homeNom, roll6());
    awayMvp = computeMvpGrantee(awayNom, roll6());
  } else {
    throw Object.assign(new Error("both sides must nominate first"), { status: 409 });
  }

  // Fans: reuse the persisted per-side rolls (defensive: fresh).
  const homeFans = wizard.home.fans;
  const awayFans = wizard.away.fans;
  let postHomeFf: number;
  let postAwayFf: number;
  let homeFfRoll6: number;
  let awayFfRoll6: number;
  if (homeFans && awayFans) {
    postHomeFf = homeFans.after;
    postAwayFf = awayFans.after;
    homeFfRoll6 = homeFans.roll;
    awayFfRoll6 = awayFans.roll;
  } else {
    const homeFf = rollPostMatchFanFactor({ ff: homeFfBefore, result: homeOutcome, roll6: roll6() });
    const awayFf = rollPostMatchFanFactor({ ff: awayFfBefore, result: awayOutcome, roll6: roll6() });
    postHomeFf = homeFf.after;
    postAwayFf = awayFf.after;
    homeFfRoll6 = homeFf.roll6;
    awayFfRoll6 = awayFf.roll6;
  }
  const homeFfDirection: FanFactorDirection = postHomeFf > homeFfBefore ? "up" : postHomeFf < homeFfBefore ? "down" : "stay";
  const awayFfDirection: FanFactorDirection = postAwayFf > awayFfBefore ? "up" : postAwayFf < awayFfBefore ? "down" : "stay";

  const winnings = parseWinningsJson(row.winnings) ?? { home: 0, away: 0 };
  const events = resolveEventsOf((row as { events?: unknown[] }).events ?? []);
  const prayers = matchActivePrayersFromRolls(parsePrayerRolls(row.prayerRolls));
  const homeAwards = addMvpPe(deriveLivePeAwards(events, prayers).home, homeMvp);
  const awayAwards = addMvpPe(deriveLivePeAwards(events, prayers).away, awayMvp);
  const casualties = casualtyVictimsFromEvents(events);

  const pettyCash = computePettyCash(
    currentTeamValue(homeTeam, { fielded: fieldedJourneymenOf(row.journeymen, "home") }),
    currentTeamValue(awayTeam, { fielded: fieldedJourneymenOf(row.journeymen, "away") }),
  );

  // LM-30/S3: same close-time per-side snapshot as the legacy resolve + the
  // result POST (shared helper → identical shape on every close path).
  const inducements = buildInducementSnapshot(row, homeTeam, awayTeam);

  const scoreboard = {
    home: {
      score: homeScore,
      postFf: postHomeFf,
      winnings: winnings.home,
      casualties: casualties
        .filter((c) => c.team === "home")
        .map((c) => ({ team: c.team, rosterPlayerId: c.rosterPlayerId, outcome: { kind: c.band } })),
      pe: homeAwards,
      ...(inducements.home ? { inducements: inducements.home } : {}),
    },
    away: {
      score: awayScore,
      postFf: postAwayFf,
      winnings: winnings.away,
      casualties: casualties
        .filter((c) => c.team === "away")
        .map((c) => ({ team: c.team, rosterPlayerId: c.rosterPlayerId, outcome: { kind: c.band } })),
      pe: awayAwards,
      ...(inducements.away ? { inducements: inducements.away } : {}),
    },
    winnerId,
    mvp: { home: homeMvp, away: awayMvp },
  };

  const agg = await tx.liveEvent.aggregate({
    where: { liveMatchId: row.id },
    _max: { seq: true },
  });
  const maxSeq = agg._max?.seq ?? 0;
  const homeSeq = maxSeq + 1;
  const awaySeq = maxSeq + 2;
  const atMs = row.finishedAt ? new Date(row.finishedAt).getTime() : input.now;
  await tx.liveEvent.createMany({
    data: [
      {
        liveMatchId: row.id,
        seq: homeSeq,
        kind: "mvp",
        side: "home",
        playerRosterId: homeMvp,
        half: row.half,
        turnNumber: row.turnNumber,
        payload: {},
        createdAt: new Date(atMs),
      },
      {
        liveMatchId: row.id,
        seq: awaySeq,
        kind: "mvp",
        side: "away",
        playerRosterId: awayMvp,
        half: row.half,
        turnNumber: row.turnNumber,
        payload: {},
        createdAt: new Date(atMs),
      },
    ],
  });
  const closedSeq = Math.max(awaySeq, lockedSeq + 1);
  await tx.liveMatch.updateMany({ where: { id: row.id }, data: { seq: closedSeq } });

  if (fixture.homeScore == null && fixture.awayScore == null) {
    await tx.fixture.update({
      where: { id: input.fixtureId },
      data: { homeScore, awayScore, winnerId },
    });
  }
  // RAU-40: the close IS the closure — when this was the season's LAST fixture
  // the league closes atomically here (finished + champion).
  await maybeCloseLeague(tx, input.leagueId);

  const report = await tx.matchResult.create({
    data: {
      fixtureId: input.fixtureId,
      weather: null,
      scores: scoreboard as never,
      pettyCash,
      loadedBy: input.loadedBy,
    },
  });

  // PE awards (the per-side steps already applied the dedicated-fans change,
  // the casualty Player rows AND the finish-time winnings collected at step 1
  // — the wizard close never re-applies them).
  for (const award of homeAwards) {
    await tx.player.updateMany({
      where: { teamId: input.homeTeamId, rosterPlayerId: award.rosterPlayerId },
      data: { pe: { increment: award.pe } },
    });
  }
  for (const award of awayAwards) {
    await tx.player.updateMany({
      where: { teamId: input.awayTeamId, rosterPlayerId: award.rosterPlayerId },
      data: { pe: { increment: award.pe } },
    });
  }

  return {
    outcome: {
      fixtureId: input.fixtureId,
      status: "played" as const,
      homeScore,
      awayScore,
      winnerId,
      winnings,
      postFf: { home: postHomeFf, away: postAwayFf },
      ffRoll: {
        home: { roll: homeFfRoll6, direction: homeFfDirection },
        away: { roll: awayFfRoll6, direction: awayFfDirection },
      },
      mvp: { home: homeMvp, away: awayMvp },
      resultId: report.id,
    },
    seq: closedSeq,
  };
}

/**
 * Appends each casualty victim's persisted band to their Player row, marking a
 * `dead` victim not alive and flagging a lasting band as unavailable for the
 * NEXT match (RAU-12). Mirrors the result route's `persistCasualtyOutcomes`:
 * an unknown roster id — no backfilled Player row — is skipped, an already-dead
 * Player is skipped, and duplicate victims apply once. The caller CLEARS both
 * teams' pre-existing suspension flags BEFORE invoking this.
 */
async function persistResolveCasualties(
  tx: StoreTx,
  homeTeamId: string,
  awayTeamId: string,
  casualties: ReturnType<typeof casualtyVictimsFromEvents>,
): Promise<void> {
  const deduped = Array.from(
    new Map(casualties.map((c) => [`${c.team}:${c.rosterPlayerId}`, c])).values(),
  );
  if (deduped.length === 0) return;
  const existing = await tx.player.findMany({
    where: {
      OR: deduped.map((c) => ({
        teamId: c.team === "home" ? homeTeamId : awayTeamId,
        rosterPlayerId: c.rosterPlayerId,
      })),
    },
  });
  const rowByKey = new Map(existing.map((row) => [`${row.teamId}:${row.rosterPlayerId}`, row]));
  for (const c of deduped) {
    const teamId = c.team === "home" ? homeTeamId : awayTeamId;
    const row = rowByKey.get(`${teamId}:${c.rosterPlayerId}`);
    if (!row) continue; // unknown roster id — not backfilled → skip
    if (!row.alive) continue; // already dead → skip (no revive / re-append)
    const injuries = Array.isArray(row.injuries) ? row.injuries : [];
    await tx.player.updateMany({
      where: { teamId, rosterPlayerId: c.rosterPlayerId },
      data: {
        injuries: [...injuries, { kind: c.band, ...(c.attribute ? { attribute: c.attribute } : {}) }] as never,
        ...injurySuspensionUpdate(c.band, row.alive),
      },
    });
  }
}

/** The hire/let-go command input (RAU-14). */
export interface HireJourneymanInput {
  fixtureId: string;
  /** The OWNER-side team id (the route resolves it from the session, mirroring
   * `NominateMvpInput`). */
  teamId: string;
  side: TeamSide;
  /** The synthetic journeyman id (`journeyman-{teamId}-{n}`) being decided. */
  journeymanId: string;
  /** true = HIRE (pay the lineman cost from the treasury, add to the roster);
   * false = "Dejar ir" (remove the option; nothing else mutates). */
  hire: boolean;
  now: number;
}

/**
 * RAU-14: the post-resolve journeyman decision — HIRE a fielded Novato as a
 * permanent roster player (pays the race Lineman cost from the treasury,
 * `positionalKey` = the race Lineman, RAU-11 style) or LET GO (removes the
 * option; no mutation beyond the persisted list).
 *
 * RAU-13: a hire ALSO CREATEs the journeyman's `Player` row in the same
 * transaction, carrying the PE they earned during the match (read from the
 * persisted `MatchResult` snapshot — the single source of truth) and every
 * casualty band they suffered (`missNextMatch` for a lasting band, `alive:
 * false` on a dead one). A "Dejar ir" leaves a clean slate — no row, no PE.
 *
 * Guards: 404 no live row / team; 400 unknown journeyman (the match never
 * persisted journeymen or the JSON is malformed); 409 the journeyman is not in
 * the persisted list (already hired-or-gone) or the match is NOT resolved yet
 * (`MatchResult` must exist); 409 roster at the 16 cap; 409 the treasury
 * cannot cover the lineman cost (the hire is PAID in cash from the treasury —
 * RAU-52: the cost is subtracted from the treasury AFTER the match winnings
 * were collected). Double-hire is impossible: removing the id from the list
 * plus the optimistic `seq` guard on the row (a concurrent decision on the
 * SAME journeyman loses the guard → 409).
 *
 * Effect in ONE transaction: the journeyman is removed from
 * `LiveMatch.journeymen`; a hire ALSO appends a `PlayerEntry { id: createId(),
 * name: <the persisted journeyman name>, positionalKey: <race Lineman key>,
 * hired: true }` to the roster, decrements the treasury by the lineman cost,
 * and creates the matching Player row with the match's earned PE + injuries.
 * The `hired` flag stops the spendable balance from counting the entry's cost
 * a SECOND time (the treasury decrement is the single cash charge). Returns
 * the remaining journeymen + the updated team surface.
 */
export async function hireJourneymanLiveMatch(
  input: HireJourneymanInput,
  deps: StoreDeps,
): Promise<{
  journeymen: PersistedJourneymen;
  team: { id: string; roster: PlayerEntry[]; treasury: number };
}> {
  const row = await deps.prisma.liveMatch.findFirst({
    where: { fixtureId: input.fixtureId },
    include: { events: { orderBy: { seq: "asc" } } },
  });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });

  const current = parsePersistedJourneymen(row.journeymen);
  const sideList = current?.[input.side];
  // 400 unknown journeyman: the match never persisted journeymen (or the JSON
  // is malformed) — there is nothing to decide for this side.
  if (!current || !Array.isArray(sideList)) {
    throw Object.assign(new Error("unknown journeyman"), { status: 400 });
  }
  const entry = sideList.find((j) => j.id === input.journeymanId);
  // 409 already hired-or-gone: the id is no longer in the persisted list (the
  // pre-check is a fast path — the in-tx `seq` guard is the real concurrency
  // protection against a simultaneous decision on the same journeyman).
  if (!entry) {
    throw Object.assign(new Error("journeyman already hired or gone"), { status: 409 });
  }

  return deps.prisma.$transaction(async (tx) => {
    // WIZARD flow: the hire is step 5 of the per-side resolution — the side
    // must be AT the "journeymen" step (pre-close). LEGACY post-resolve flow
    // (pre-wizard rows): the match must be reported (`MatchResult` exists).
    // Either guard passes; anything else is 409.
    const existing = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
    const sideWizard = parseResolutionState(row.resolutionState)[input.side];
    const atJourneymenStep = sideWizard.step === "journeymen" && !sideWizard.journeymenDone;
    if (!existing && !atJourneymenStep) {
      throw Object.assign(new Error("journeymen step first"), { status: 409 });
    }

    const nextJourneymen: PersistedJourneymen = {
      ...current,
      [input.side]: sideList.filter((j) => j.id !== input.journeymanId),
    };

    if (!input.hire) {
      // "Dejar ir": just remove the option — no team mutation.
      const updated = await tx.liveMatch.updateMany({
        where: { id: row.id, seq: row.seq },
        data: {
          journeymen: nextJourneymen as unknown as Prisma.InputJsonValue,
          seq: row.seq + 1,
        },
      });
      if (updated.count === 0) throw Object.assign(new Error("seq conflict"), { status: 409 });
      return {
        journeymen: nextJourneymen,
        team: { id: input.teamId, roster: [], treasury: 0 },
      };
    }

    // HIRE: load the team + race, then the cap/balance guards.
    const teams = await tx.team.findMany({
      where: { id: { in: [input.teamId] } },
      select: {
        id: true,
        raceId: true,
        roster: true,
        coaching: true,
        treasury: true,
        startingTreasury: true,
        players: { select: { rosterPlayerId: true, valueBonus: true, alive: true, missNextMatch: true } },
      },
    });
    const team = teams[0];
    if (!team) throw Object.assign(new Error("not found"), { status: 404 });
    const race = getRaceById(team.raceId);
    const lineman = linemanPositionalOf(race);
    if (!race || !lineman) throw Object.assign(new Error("unknown race"), { status: 400 });

    const roster = Array.isArray(team.roster) ? (team.roster as unknown as PlayerEntry[]) : [];
    if (roster.length >= MAX_PLAYERS) {
      throw Object.assign(new Error("roster full"), { status: 409 });
    }
    // RAU-52: the hire is PAID in CASH from the treasury (after the match
    // winnings were collected at resolve) — the guard is the affordability of
    // the lineman cost against the treasury itself.
    if (lineman.cost > matchTreasuryOf(team)) {
      throw Object.assign(new Error("not enough treasury"), { status: 409 });
    }

    const nextRosterId = createId();
    const nextRoster: PlayerEntry[] = [
      ...roster,
      // RAU-52 single charge: the entry is flagged `hired: true` so the
      // spendable balance does NOT count this cost again — the treasury
      // decrement below is the ONLY charge for the hire.
      { id: nextRosterId, name: entry.name, positionalKey: lineman.key, hired: true },
    ];
    const updated = await tx.liveMatch.updateMany({
      where: { id: row.id, seq: row.seq },
      data: {
        journeymen: nextJourneymen as unknown as Prisma.InputJsonValue,
        seq: row.seq + 1,
      },
    });
    if (updated.count === 0) throw Object.assign(new Error("seq conflict"), { status: 409 });
    // RAU-52: the hire is PAID from the treasury ledger — the lineman cost is
    // subtracted AFTER the resolve already applied the match winnings. The
    // roster growth separately raises the team TV; the treasury decrement is
    // the cash payment.
    await tx.team.updateMany({
      where: { id: input.teamId },
      data: { roster: nextRoster as never, treasury: { decrement: lineman.cost } },
    });

    // RAU-13: the hire CARRIES the match into the journeyman's new `Player`
    // row — the PE they EARNED during the match (TD ★3 / completion ★1 /
    // lasting casualty ★2 plus the MJP +4 when granted) and every casualty band
    // they SUFFERED. WIZARD flow (hire at step 5, BEFORE the close wrote the
    // snapshot): derived from the LIVE EVENTS + the revealed MVP grantees —
    // the single source of truth at hire time. Legacy post-resolve flow: the
    // persisted `MatchResult` snapshot. A lasting band starts their RAU-12
    // suspension; a dead band sets `alive: false`. The row is keyed
    // `(teamId, rosterPlayerId)` with the NEW roster entry id —
    // `ensurePlayersForTeam` never touched the journeyman (they are not on the
    // roster until now), so this is the ONLY place the match's awards land for
    // a hired Novato.
    const events = resolveEventsOf((row as { events?: unknown[] }).events ?? []);
    const earned = atJourneymenStep
      ? journeymanMatchEarned(events, input.side, parseMvpGrantees(row.pendingResolution), input.journeymanId)
      : (() => {
          const scoreboard = (existing?.scores ?? {}) as Record<string, unknown>;
          return journeymanSnapshotEarned(
            scoreboard[input.side] as SnapshotSideLike | undefined,
            input.journeymanId,
          );
        })();
    const injuries = earned.injuries.map((kind) => ({ kind }));
    const alive = !injuries.some((injury) => injury.kind === "dead");
    await tx.player.create({
      data: {
        teamId: input.teamId,
        rosterPlayerId: nextRosterId,
        name: entry.name,
        positionalKey: lineman.key,
        pe: earned.pe,
        skills: [],
        injuries: injuries as never,
        alive,
        missNextMatch: alive && injuries.some((injury) => isLastingBand(injury.kind)),
        valueBonus: 0,
        improvements: [],
        attributeIncreases: {},
      },
    });

    return {
      journeymen: nextJourneymen,
      team: { id: input.teamId, roster: nextRoster, treasury: team.treasury - lineman.cost },
    };
  });
}

/**
 * ─────────────────────────────────────────────────────────────────────────────
 * The per-side RESOLUTION WIZARD commands (RAU-52 rework).
 *
 * Each coach advances THEIR OWN side independently through the persisted step
 * cursor (`LiveMatch.resolutionState[side].step`): winnings → fans → mvp →
 * mvp-done → casualties → journeymen → done. Every action persists the side's
 * progress server-side (the fixture GET resumes at the persisted step after a
 * close/refresh). Only the MVP REVEAL waits for BOTH sides; the rest is
 * independent. The match closes when BOTH sides reach "done" (see
 * `resolveLiveMatch` — the wizard path — and the auto-close in
 * `resolutionJourneymenDone`). Each command is idempotent: re-sending it after
 * the side already advanced past its effect returns the current view (never a
 * double mutation).
 * ─────────────────────────────────────────────────────────────────────────────
 */

/** The shared per-side wizard command input (the route resolves the caller's
 * OWN side's team id from the session, like `nominateMvp`). The optional close
 * context lets `resolutionJourneymenDone` AUTO-CLOSE the match the moment BOTH
 * sides reach "done" (the LAST command wins the close atomically). */
export interface ResolutionWizardInput {
  fixtureId: string;
  side: TeamSide;
  teamId: string;
  now: number;
  leagueId?: string;
  homeTeamId?: string;
  awayTeamId?: string;
  loadedBy?: string;
}

/** Locks the row for the rest of the transaction, but only if it is still the
 * one that was read: a draw (or any command that moves `seq`) committed since
 * then makes this a 409. The caller must leave `seq` above the locked value. */
async function lockLiveRow(tx: StoreTx, row: Pick<LiveMatch, "id" | "seq">): Promise<void> {
  const locked = await tx.liveMatch.updateMany({
    where: { id: row.id, seq: row.seq },
    data: { seq: { increment: 0 } },
  });
  if (locked.count === 0) throw Object.assign(new Error("seq conflict"), { status: 409 });
}

/** Loads the LiveMatch row or throws 404. */
async function loadResolutionRow(
  fixtureId: string,
  deps: StoreDeps,
): Promise<LiveMatch> {
  const row = await deps.prisma.liveMatch.findFirst({ where: { fixtureId } });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  assertNoClosingPhase(row);
  return row;
}

/** The mirror of the draw guard: once a side has drawn, the closing phase owns
 * the close and every classic resolution path is refused. */
function assertNoClosingPhase(row: Pick<LiveMatch, "pendingResolution">): void {
  if (hasMvpDraw(row.pendingResolution)) {
    throw Object.assign(new Error("closing phase in progress"), { status: 409 });
  }
}

/** Persists the next per-side cursor under the optimistic `seq` guard (0 rows →
 * concurrent double-action → 409). Optional extra `data` rides the SAME write
 * (e.g. the reveal's `pendingResolution`). */
async function persistResolutionCursor(
  input: {
    liveMatchId: string;
    seq: number;
    next: ResolutionState;
    data?: Record<string, unknown>;
  },
  tx: StoreTx,
): Promise<void> {
  const updated = await tx.liveMatch.updateMany({
    where: { id: input.liveMatchId, seq: input.seq },
    data: {
      resolutionState: input.next as unknown as Prisma.InputJsonValue,
      seq: input.seq + 1,
      ...(input.data ?? {}),
    },
  });
  if (updated.count === 0) throw Object.assign(new Error("seq conflict"), { status: 409 });
}

/** Step 1 advance: "Ganancias y mantenimiento" → "Tirada de fans". The
 * winnings/maintenance display is pure UI; this persists the cursor AND
 * COLLECTS the side's finish-time winnings into its treasury (per-side,
 * independent of the rival — so the step-5 hire can afford the lineman cost
 * with the match money already collected). Idempotent: once past the step,
 * the winnings are never applied again. */
export async function resolutionWinningsSeen(
  input: ResolutionWizardInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await loadResolutionRow(input.fixtureId, deps);
  if (row.status !== "finished") {
    throw Object.assign(new Error("match not finished"), { status: 409 });
  }
  const current = parseResolutionState(row.resolutionState);
  if (current[input.side].step !== "winnings") {
    // Idempotent: already past the winnings step.
    return { seq: row.seq, view: toLiveViewState(liveMatchRowToState(row), input.now, { viewerSide: input.side }) };
  }
  const winnings = parseWinningsJson(row.winnings)?.[input.side] ?? 0;
  const next: ResolutionState = {
    ...current,
    [input.side]: { ...current[input.side], step: "fans" },
  };
  await deps.prisma.$transaction(async (tx) => {
    const existing = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
    if (existing) throw Object.assign(new Error("already resolved"), { status: 409 });
    await persistResolutionCursor({ liveMatchId: row.id, seq: row.seq, next }, tx);
    // RAU-44: the finish-time winnings are collected HERE (per-side), so the
    // both-done close never re-applies them (the wizard path skips the
    // treasury increment).
    if (winnings > 0) {
      await tx.team.updateMany({
        where: { id: input.teamId },
        data: { treasury: { increment: winnings } },
      });
    }
  });
  const view = toLiveViewState(
    { ...liveMatchRowToState(row), seq: row.seq + 1, resolutionState: next },
    input.now,
    { viewerSide: input.side },
  );
  deps.hub.publish(input.fixtureId, { ...view, events: [] });
  return { seq: row.seq + 1, view };
}

/** Step 2: the SERVER-OWNED dedicated-fans roll (rulebook p. 103). Rolls the
 * 1D6 over the side's match outcome, PERSISTS the roll in the cursor and
 * APPLIES the new value to the team's `coaching.dedicatedFans` (the Hinchas
 * attribute change is per-side and immediate — the rest of the wizard is
 * independent of the rival). The step stays "fans" so the coach sees the roll
 * before continuing. Idempotent: once `fansDone`, returns the persisted roll. */
export async function resolutionFanRoll(
  input: ResolutionWizardInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState>; fans: ResolutionSideState["fans"] }> {
  const row = await loadResolutionRow(input.fixtureId, deps);
  if (row.status !== "finished") {
    throw Object.assign(new Error("match not finished"), { status: 409 });
  }
  const current = parseResolutionState(row.resolutionState);
  if (current[input.side].fansDone) {
    return {
      seq: row.seq,
      view: toLiveViewState(liveMatchRowToState(row), input.now, { viewerSide: input.side }),
      fans: current[input.side].fans,
    };
  }
  const roll6 = deps.rollD6 ?? rollD6;
  return deps.prisma.$transaction(async (tx) => {
    const existing = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
    if (existing) throw Object.assign(new Error("already resolved"), { status: 409 });

    const fixture = await tx.fixture.findUnique({
      where: { id: input.fixtureId },
      select: { homeTeamId: true, awayTeamId: true, homeScore: true, awayScore: true, winnerId: true, leagueId: true },
    });
    const teams = await tx.team.findMany({
      where: { id: { in: [input.teamId] } },
      select: {
        id: true,
        raceId: true,
        roster: true,
        coaching: true,
        treasury: true,
        startingTreasury: true,
        players: { select: { rosterPlayerId: true, valueBonus: true, alive: true, missNextMatch: true } },
      },
    });
    const team = teams[0];
    if (!team) throw Object.assign(new Error("not found"), { status: 404 });

    const homeScore = fixture?.homeScore ?? row.homeScore;
    const awayScore = fixture?.awayScore ?? row.awayScore;
    const outcome: MatchOutcome =
      input.side === "home"
        ? homeScore > awayScore
          ? "win"
          : homeScore < awayScore
            ? "loss"
            : "draw"
        : awayScore > homeScore
          ? "win"
          : awayScore < homeScore
            ? "loss"
            : "draw";

    const rolled = rollPostMatchFanFactor({
      ff: dedicatedFansOf(team.coaching),
      result: outcome,
      roll6: roll6(),
    });
    const fans: ResolutionSideState["fans"] = {
      roll: rolled.roll6,
      before: rolled.before,
      after: rolled.after,
      direction: rolled.direction,
    };

    // Rulebook p.103: the change applies to the team's dedicated-fans attribute
    // NOW (per-side, independent of the rival) — the close reuses this value.
    const coaching = isCoachingStaff(team.coaching) ? team.coaching : DEFAULT_COACHING;
    await tx.team.updateMany({
      where: { id: input.teamId },
      data: dedicatedFansUpdate(coaching, fans.after) as never,
    });

    const next: ResolutionState = {
      ...current,
      [input.side]: { ...current[input.side], step: "fans", fansDone: true, fans },
    };
    await persistResolutionCursor({ liveMatchId: row.id, seq: row.seq, next }, tx);
    return { fans };
  }).then(async ({ fans }) => {
    const view = toLiveViewState(
      { ...liveMatchRowToState(row), seq: row.seq + 1, resolutionState: parseResolutionState({ ...current, [input.side]: { ...current[input.side], step: "fans", fansDone: true, fans } }) },
      input.now,
      { viewerSide: input.side },
    );
    deps.hub.publish(input.fixtureId, { ...view, events: [] });
    return { seq: row.seq + 1, view, fans };
  });
}

/** Step advance between the display steps: winnings → fans and fans → mvp. The
 * MVP step requires the fan roll to have happened (`fansDone`). Idempotent. */
export async function resolutionAdvance(
  input: ResolutionWizardInput & { step: "fans" | "mvp" },
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await loadResolutionRow(input.fixtureId, deps);
  if (row.status !== "finished") {
    throw Object.assign(new Error("match not finished"), { status: 409 });
  }
  const current = parseResolutionState(row.resolutionState);
  const side = current[input.side];
  let nextStep: ResolutionSideState["step"];
  if (input.step === "fans") {
    if (side.step !== "winnings") {
      return { seq: row.seq, view: toLiveViewState(liveMatchRowToState(row), input.now, { viewerSide: input.side }) };
    }
    nextStep = "fans";
  } else {
    if (side.step === "mvp") {
      return { seq: row.seq, view: toLiveViewState(liveMatchRowToState(row), input.now, { viewerSide: input.side }) };
    }
    if (side.step !== "fans" || !side.fansDone) {
      throw Object.assign(new Error("fan roll first"), { status: 409 });
    }
    nextStep = "mvp";
  }
  const next: ResolutionState = { ...current, [input.side]: { ...side, step: nextStep } };
  await deps.prisma.$transaction(async (tx) => {
    const existing = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
    if (existing) throw Object.assign(new Error("already resolved"), { status: 409 });
    await persistResolutionCursor({ liveMatchId: row.id, seq: row.seq, next }, tx);
  });
  const view = toLiveViewState(
    { ...liveMatchRowToState(row), seq: row.seq + 1, resolutionState: next },
    input.now,
    { viewerSide: input.side },
  );
  deps.hub.publish(input.fixtureId, { ...view, events: [] });
  return { seq: row.seq + 1, view };
}

/** Step 3: the FINAL MVP confirm — locks the coach's own six nominations
 * irrevocably (step "mvp" → "mvp-done"). Requires the side to have SENT its
 * nominations first. There is NO un-confirm command (no going back). */
export async function resolutionMvpConfirm(
  input: ResolutionWizardInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await loadResolutionRow(input.fixtureId, deps);
  if (row.status !== "finished") {
    throw Object.assign(new Error("match not finished"), { status: 409 });
  }
  const current = parseResolutionState(row.resolutionState);
  const side = current[input.side];
  if (side.mvpConfirmed) {
    return { seq: row.seq, view: toLiveViewState(liveMatchRowToState(row), input.now, { viewerSide: input.side }) };
  }
  if (side.step !== "mvp") {
    throw Object.assign(new Error("confirm only at the mvp step"), { status: 409 });
  }
  const nominations = parseMvpNominations(row.mvpNominations);
  const ownNomination = nominations[input.side];
  if (!ownNomination || ownNomination.length === 0) {
    throw Object.assign(new Error("nominate first"), { status: 409 });
  }
  const next: ResolutionState = {
    ...current,
    [input.side]: { ...side, mvpConfirmed: true, step: "mvp-done" },
  };
  await deps.prisma.$transaction(async (tx) => {
    const existing = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
    if (existing) throw Object.assign(new Error("already resolved"), { status: 409 });
    await persistResolutionCursor({ liveMatchId: row.id, seq: row.seq, next }, tx);
  });
  const view = toLiveViewState(
    { ...liveMatchRowToState(row), seq: row.seq + 1, resolutionState: next },
    input.now,
    { viewerSide: input.side },
  );
  deps.hub.publish(input.fixtureId, { ...view, events: [] });
  return { seq: row.seq + 1, view };
}

/** Step 4 gate — the MVP REVEAL: waits for BOTH sides' confirms, then rolls the
 * server-owned 1D6 per team over the PERSISTED nominations, persists the
 * grantees as `pendingResolution.mvp` (the close reuses them) and advances
 * BOTH sides to the "casualties" step. Idempotent once revealed. */
export async function resolutionMvpReveal(
  input: ResolutionWizardInput,
  deps: StoreDeps,
): Promise<{
  seq: number;
  view: ReturnType<typeof toLiveViewState>;
  mvp: { home: string; away: string };
}> {
  const row = await loadResolutionRow(input.fixtureId, deps);
  if (row.status !== "finished") {
    throw Object.assign(new Error("match not finished"), { status: 409 });
  }
  const current = parseResolutionState(row.resolutionState);
  const nominations = parseMvpNominations(row.mvpNominations);
  if (!nominations.home || !nominations.away) {
    throw Object.assign(new Error("both sides must nominate first"), { status: 409 });
  }
  const homeNom = nominations.home;
  const awayNom = nominations.away;
  if (!current.home.mvpConfirmed || !current.away.mvpConfirmed) {
    throw Object.assign(new Error("both sides must confirm"), { status: 409 });
  }
  const existing = parseMvpGrantees(row.pendingResolution);
  if (existing.home && existing.away) {
    const mvp = { home: existing.home, away: existing.away };
    return { seq: row.seq, view: toLiveViewState(liveMatchRowToState(row), input.now, { viewerSide: input.side }), mvp };
  }
  const roll6 = deps.rollD6 ?? rollD6;
  return deps.prisma.$transaction(async (tx) => {
    const resolved = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
    if (resolved) throw Object.assign(new Error("already resolved"), { status: 409 });
    const mvp = {
      home: computeMvpGrantee(homeNom, roll6()),
      away: computeMvpGrantee(awayNom, roll6()),
    };
    const next: ResolutionState = {
      ...current,
      home: { ...current.home, mvpRolled: true, step: "casualties" },
      away: { ...current.away, mvpRolled: true, step: "casualties" },
    };
    // The grantees persist as pendingResolution.mvp (reused verbatim at the
    // close — what the reveal showed IS what gets reported).
    await tx.liveMatch.updateMany({
      where: { id: row.id },
      data: { pendingResolution: { mvp } as never },
    });
    await persistResolutionCursor({ liveMatchId: row.id, seq: row.seq, next }, tx);
    return { mvp };
  }).then(async ({ mvp }) => {
    const next: ResolutionState = {
      ...current,
      home: { ...current.home, mvpRolled: true, step: "casualties" },
      away: { ...current.away, mvpRolled: true, step: "casualties" },
    };
    const view = toLiveViewState(
      { ...liveMatchRowToState(row), seq: row.seq + 1, resolutionState: next },
      input.now,
      { viewerSide: input.side },
    );
    deps.hub.publish(input.fixtureId, { ...view, events: [] });
    return { seq: row.seq + 1, view, mvp };
  });
}

/** Applies ONE side's casualty outcomes to that team's Player rows (visible
 * roster-state update at step 4): clears the team's pre-match suspensions
 * (RAU-12 clear-then-set) then re-flags THIS match's lasting victims
 * (missNextMatch / alive) + appends their injury bands. Skips unknown rows and
 * already-dead players (result-route semantics). */
async function persistSideCasualtyOutcomes(
  tx: StoreTx,
  teamId: string,
  casualties: ReturnType<typeof casualtyVictimsFromEvents>,
): Promise<void> {
  const deduped = Array.from(new Map(casualties.map((c) => [c.rosterPlayerId, c])).values());
  if (deduped.length === 0) return;
  const existing = await tx.player.findMany({
    where: { OR: deduped.map((c) => ({ teamId, rosterPlayerId: c.rosterPlayerId })) },
  });
  const rowByKey = new Map(existing.map((row) => [`${row.teamId}:${row.rosterPlayerId}`, row]));
  for (const c of deduped) {
    const row = rowByKey.get(`${teamId}:${c.rosterPlayerId}`);
    if (!row) continue; // unknown roster id — not backfilled → skip
    if (!row.alive) continue; // already dead → skip (no revive / re-append)
    const injuries = Array.isArray(row.injuries) ? row.injuries : [];
    await tx.player.updateMany({
      where: { teamId, rosterPlayerId: c.rosterPlayerId },
      data: {
        injuries: [...injuries, { kind: c.band, ...(c.attribute ? { attribute: c.attribute } : {}) }] as never,
        ...injurySuspensionUpdate(c.band, row.alive),
      },
    });
  }
}

/** Step 4 advance: the casualties were SEEN — applies the side's casualty
 * outcomes visibly to its Player rows and moves to the journeymen step. */
export async function resolutionCasualtiesDone(
  input: ResolutionWizardInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await deps.prisma.liveMatch.findFirst({
    where: { fixtureId: input.fixtureId },
    include: { events: { orderBy: { seq: "asc" } } },
  });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  if (row.status !== "finished") {
    throw Object.assign(new Error("match not finished"), { status: 409 });
  }
  const current = parseResolutionState(row.resolutionState);
  const side = current[input.side];
  if (side.casualtiesDone) {
    return { seq: row.seq, view: toLiveViewState(liveMatchRowToState(row), input.now, { viewerSide: input.side }) };
  }
  if (side.step !== "casualties") {
    throw Object.assign(new Error("casualties step first"), { status: 409 });
  }
  await deps.prisma.$transaction(async (tx) => {
    const existing = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
    if (existing) throw Object.assign(new Error("already resolved"), { status: 409 });
    const events = resolveEventsOf((row as { events?: unknown[] }).events ?? []);
    const casualties = casualtyVictimsFromEvents(events).filter((c) => c.team === input.side);
    // RAU-12 clear-then-set for THIS team: the pre-match suspensions are served
    // by this resolution and the new lasting victims start theirs after it.
    await tx.player.updateMany({
      where: { teamId: input.teamId },
      data: clearSuspensionUpdate(),
    });
    await persistSideCasualtyOutcomes(tx, input.teamId, casualties);
    const next: ResolutionState = {
      ...current,
      [input.side]: { ...side, casualtiesDone: true, step: "journeymen" },
    };
    await persistResolutionCursor({ liveMatchId: row.id, seq: row.seq, next }, tx);
  });
  const next: ResolutionState = {
    ...current,
    [input.side]: { ...side, casualtiesDone: true, step: "journeymen" },
  };
  const view = toLiveViewState(
    { ...liveMatchRowToState(row), seq: row.seq + 1, resolutionState: next },
    input.now,
    { viewerSide: input.side },
  );
  deps.hub.publish(input.fixtureId, { ...view, events: [] });
  return { seq: row.seq + 1, view };
}

/** Step 5 (LAST): the journeymen step is COMPLETE once every fielded Novato
 * was decided (hired or let go — the hire/let-go commands remove entries from
 * `LiveMatch.journeymen`). Rejects "done" while undecided novatos remain.
 *
 * BOTH-SIDES CLOSE: when this completion makes BOTH sides "done", the final
 * close (`runWizardClose`) runs IN THE SAME TRANSACTION — the LAST coach to
 * finish the wizard closes the match atomically (MatchResult + maybeCloseLeague
 * + treasury winnings + PE awards + the MVP events), so there is never a
 * "both done but not reported" window and no extra click. The explicit
 * `resolveMatch` command stays as a belt-and-suspenders path. */
export async function resolutionJourneymenDone(
  input: ResolutionWizardInput,
  deps: StoreDeps,
): Promise<{ seq: number; view: ReturnType<typeof toLiveViewState> }> {
  const row = await deps.prisma.liveMatch.findFirst({
    where: { fixtureId: input.fixtureId },
    include: { events: { orderBy: { seq: "asc" } } },
  });
  if (!row) throw Object.assign(new Error("not found"), { status: 404 });
  if (row.status !== "finished") {
    throw Object.assign(new Error("match not finished"), { status: 409 });
  }
  const current = parseResolutionState(row.resolutionState);
  const side = current[input.side];
  if (side.step === "done") {
    return { seq: row.seq, view: toLiveViewState(liveMatchRowToState(row), input.now, { viewerSide: input.side }) };
  }
  if (side.step !== "journeymen") {
    throw Object.assign(new Error("journeymen step first"), { status: 409 });
  }
  const remaining = parsePersistedJourneymen(row.journeymen)?.[input.side] ?? [];
  if (remaining.length > 0) {
    throw Object.assign(new Error("decide the novatos first"), { status: 409 });
  }
  const next: ResolutionState = {
    ...current,
    [input.side]: { ...side, journeymenDone: true, step: "done" },
  };
  const bothDone = next.home.step === "done" && next.away.step === "done";
  // The LAST command to reach both-done runs the close in the SAME transaction
  // (requires the route-provided close context).
  const closeContext = input.leagueId && input.homeTeamId && input.awayTeamId && input.loadedBy;
  let finalSeq = row.seq + 1;
  await deps.prisma.$transaction(async (tx) => {
    const existing = await tx.matchResult.findUnique({ where: { fixtureId: input.fixtureId } });
    if (existing) throw Object.assign(new Error("already resolved"), { status: 409 });
    await persistResolutionCursor({ liveMatchId: row.id, seq: row.seq, next }, tx);
    if (bothDone && closeContext) {
      const closed = await runWizardClose(
        tx,
        row as LiveMatch & { events: LiveEvent[] },
        {
          fixtureId: input.fixtureId,
          leagueId: input.leagueId!,
          homeTeamId: input.homeTeamId!,
          awayTeamId: input.awayTeamId!,
          loadedBy: input.loadedBy!,
          now: input.now,
        },
        next,
        deps,
        row.seq + 1,
      );
      // The close bumped the row seq past the appended mvp events.
      finalSeq = closed.seq;
    }
  });
  const view = toLiveViewState(
    { ...liveMatchRowToState(row), seq: finalSeq, resolutionState: next },
    input.now,
    { viewerSide: input.side },
  );
  deps.hub.publish(input.fixtureId, { ...view, events: [] });
  return { seq: finalSeq, view };
}
