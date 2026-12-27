"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n";
import type { TFunc } from "./liveEventLabels";
import { isOwnerEquivalent } from "./access";
import {
  drawMvp,
  submitResult,
  type MatchDetail,
  type MatchTeamDetail,
  type MvpDraws,
  type ResultPayload,
} from "./api";
import type { LeagueAccess } from "./useLeagueName";
import { buildResultPrefill } from "./resultPrefill";
import { fanFactorOf, latestWeather } from "./actaPreMatch";
import {
  actaPrefill,
  buildActaPayload,
  emptyActaState,
  weatherOptionForKind,
  type ActaState,
} from "./acta/actaState";
import { ClosingMvp } from "./acta/ClosingMvp";
import { PhaseDialog } from "./phaseDialog";
import { validateActa } from "./acta/StepRevisar";
import { eligiblePlayers } from "./liveActionEntry";
import type { RosterPlayerRef } from "./MatchResolveModal";

/**
 * The closing phase of a finished live match («Después del partido»). It lives
 * in the match like the pre-match section: each coach opens their own part,
 * nominates six players and draws their MVP, and can go back in read-only until
 * the report is signed. Each drawn MVP shows in the match at once. When both
 * exist the report is signed by itself — whether or not a dialog is open — and
 * the automatic end-of-match rolls show here.
 *
 * The acta is DERIVED from the live capture (`buildResultPrefill` →
 * `actaPrefill`); nothing captured live is ever re-keyed. The attendance fan
 * factor comes from the recorded pre-match roll and the server rolls the rest;
 * it stays authoritative on `submitResult`.
 *
 * `canCloseActa` mirrors the MAW-1 guards client-side exactly as the legacy
 * surfaces do (MatchCard's `canLoadResult` actor/lifecycle clauses + the result
 * route's actor gate): result load only for participant/admin on an unplayed,
 * non-reported fixture with a FINISHED live match, `leagueFinished` hides
 * everything, and live-active hides the result load.
 */

/** The viewer facts the MAW-1 actor guard needs (session snapshot). */
export interface ActaClosureViewer {
  id?: string | null;
  role?: string | null;
}

/**
 * Pure: the MAW-1 visibility guards mirrored for the closure request (the
 * server re-validates every clause on POST /result):
 *
 *  - result load only for participant/admin — MatchCard `canLoadResult`'s
 *    `(isParticipant || isLeagueOwner)` with `isParticipant` = the two fixture
 *    captains and `isLeagueOwner` = `isOwnerEquivalent` (league owner or
 *    `leagues.manage` holder, exactly the result route's actor gate);
 *  - on an unplayed fixture (`scheduled`, or `pending` when never dated),
 *    never a reported one (route 409 "already has a result");
 *  - `leagueFinished` hides everything (RAU-40 / route 409);
 *  - live-active hides result load (MatchCard `!liveActive`) — the closure
 *    exists only for a FINISHED live match.
 */
export function canCloseActa(
  detail: Pick<MatchDetail, "fixture" | "result" | "live">,
  league: LeagueAccess,
  viewer: ActaClosureViewer,
): boolean {
  if (league.status === "finished") return false;
  if (detail.result != null) return false;
  // "pending" is an unplayed fixture without a date; live matches can be played
  // on one, and the server reports any fixture that has no result yet.
  if (detail.fixture.status !== "scheduled" && detail.fixture.status !== "pending") return false;
  if (detail.live == null || detail.live.status !== "finished") return false;
  const userId = viewer.id ?? null;
  const isParticipant =
    userId != null &&
    (detail.fixture.homeOwner?.id === userId || detail.fixture.awayOwner?.id === userId);
  const isAdmin = isOwnerEquivalent(
    { ownerId: league.ownerId ?? "" },
    userId ?? undefined,
    viewer.role,
  );
  return isParticipant || isAdmin;
}

/** One side's automatic end-of-match results, once the report is signed. */
export interface ClosingTeamReport {
  winnings: number | null;
  /** The post-match dedicated-fans 1D6, the value before it and the one it left. */
  fanRoll: number | null;
  fansBefore: number | null;
  fans: number | null;
  /** This team's injured players. */
  injuries: { playerId: string; kind: string }[];
}

export interface ClosingReport {
  home: ClosingTeamReport;
  away: ClosingTeamReport;
}

/** The report as the saved result records it. */
export function closingReportOf(result: MatchDetail["result"]): ClosingReport | null {
  if (!result) return null;
  // A tied team does not roll for its fans, so there is no die to report.
  const tied = result.scores.home.score === result.scores.away.score;
  const sideOf = (side: "home" | "away"): ClosingTeamReport => {
    const scores = result.scores[side];
    return {
      winnings: scores.winnings ?? null,
      fanRoll: tied ? null : (scores.fanRoll ?? null),
      fansBefore: scores.fansBefore ?? null,
      fans: scores.postFf ?? null,
      injuries: (scores.casualties ?? []).map((casualty) => ({
        playerId: casualty.rosterPlayerId,
        kind: casualty.outcome.kind,
      })),
    };
  };
  return { home: sideOf("home"), away: sideOf("away") };
}

export interface ActaClosingSectionProps {
  detail: MatchDetail;
  league: LeagueAccess;
  viewer: ActaClosureViewer;
  /** Re-reads the match: after a draw, and while the report is unsigned. */
  onRefresh: () => void | Promise<void>;
  /** Refreshes the match after this screen signed the report. */
  onSigned: () => void | Promise<void>;
  /** The signed report; derived from the saved result when omitted. */
  report?: ClosingReport | null;
}

type Side = "home" | "away";

const SIDES = ["home", "away"] as const;

/** The roster refs for one team: id/name (+ dorsal/positional for pickers). */
function rosterRefsOf(team: MatchTeamDetail): RosterPlayerRef[] {
  return team.players.map((player, index) => ({
    id: player.rosterPlayerId,
    name: player.name,
    dorsal: index + 1,
    positionalKey: player.positionalKey,
    ...(player.journeyman ? { journeyman: true } : {}),
  }));
}

/** How often an unsigned closing phase re-reads the match. */
const DRAW_POLL_MS = 5000;

const NO_DRAWS: MvpDraws = { home: null, away: null };

/** Thousands grouping ("65.000"). */
function formatGold(amount: number): string {
  return amount.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** «Factor fan: sube (3 → 4) · 1D6: 5»; older reports only know the value. */
function fanFactorLine({ fansBefore, fans, fanRoll }: ClosingTeamReport, t: TFunc): string {
  const change =
    fansBefore == null
      ? `${fans}`
      : fans === fansBefore
        ? t("acta.closing.fansSame", { fans: fans as number })
        : t((fans as number) > fansBefore ? "acta.closing.fansUp" : "acta.closing.fansDown", { before: fansBefore, after: fans as number });
  return `${t("acta.closing.fanFactor", { change })}${fanRoll == null ? "" : ` · 1D6: ${fanRoll}`}`;
}

/** The acta derived from the live capture plus the recorded fan factor. */
function deriveActa(detail: MatchDetail): ActaState {
  if (!detail.live) return emptyActaState();
  const events = detail.live.events;
  const derived = actaPrefill(
    buildResultPrefill(detail.live),
    weatherOptionForKind(latestWeather(events, null).value),
  );
  return {
    ...derived,
    home: { ...derived.home, ff: fanFactorOf(events, "home")?.total },
    away: { ...derived.away, ff: fanFactorOf(events, "away")?.total },
  };
}

export function ActaClosingSection({
  detail,
  league,
  viewer,
  onRefresh,
  onSigned,
  report: reportOverride,
}: ActaClosingSectionProps) {
  const { t } = useI18n();
  const report = reportOverride ?? closingReportOf(detail.result);
  const allowed = report == null && canCloseActa(detail, league, viewer);
  const names = { home: detail.homeTeam.name, away: detail.awayTeam.name };
  const rosters = useMemo(
    () => ({ home: rosterRefsOf(detail.homeTeam), away: rosterRefsOf(detail.awayTeam) }),
    [detail.homeTeam, detail.awayTeam],
  );
  const playerName = (side: Side, id: string) =>
    rosters[side].find((player) => player.id === id)?.name ?? id;
  // Nominees follow the server rule: alive and available, journeymen included.
  const nominable = (side: Side) => {
    const team = side === "home" ? detail.homeTeam : detail.awayTeam;
    const eligible = new Set(eligiblePlayers(team.players).map((p) => p.rosterPlayerId));
    return rosters[side].filter((player) => eligible.has(player.id));
  };

  // A draw made here shows at once; the next read of the match confirms it.
  const [localDraws, setLocalDraws] = useState<Partial<MvpDraws>>({});
  const served = detail.live?.mvpDraws ?? NO_DRAWS;
  const saved = detail.result?.scores.mvp;
  const drawOf = (side: Side) => served[side] ?? localDraws[side] ?? null;
  const draws: MvpDraws = { home: drawOf("home"), away: drawOf("away") };
  const mvpOf = (side: Side) => draws[side]?.playerId ?? saved?.[side] ?? null;

  const userId = viewer.id ?? null;
  const ownSide: Side | null =
    userId == null
      ? null
      : detail.fixture.homeOwner?.id === userId
        ? "home"
        : detail.fixture.awayOwner?.id === userId
          ? "away"
          : null;
  // A coach of this match only ever gets their own side; a league admin who
  // does not play it may adjust both (the live route admits the league owner).
  const adjusting = ownSide == null && userId != null && userId === league.ownerId;
  const mySides: readonly Side[] = ownSide ? [ownSide] : adjusting ? SIDES : [];

  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Record<Side, string[]>>({ home: [], away: [] });

  const refreshRef = useRef(onRefresh);
  useEffect(() => {
    refreshRef.current = onRefresh;
  });
  const isSigned = report != null;
  useEffect(() => {
    if (isSigned) return;
    const timer = window.setInterval(() => void refreshRef.current(), DRAW_POLL_MS);
    return () => window.clearInterval(timer);
  }, [isSigned]);

  const drawSide = async (side: Side, players: string[]) => {
    try {
      const { draw } = await drawMvp(detail.fixture.leagueId, detail.fixture.id, side, players);
      setLocalDraws((prev) => ({ ...prev, [side]: draw }));
    } finally {
      await onRefresh();
    }
  };

  // Signing: the drawn players are the acta's MVPs; nothing else can set them.
  // `validateActa` also checks the captured touchdowns add up to the score.
  const [derived] = useState(() => deriveActa(detail));
  const acta: ActaState = {
    ...derived,
    home: { ...derived.home, mvpGrantee: draws.home?.playerId ?? "" },
    away: { ...derived.away, mvpGrantee: draws.away?.playerId ?? "" },
  };
  const bothDrawn = Boolean(draws.home && draws.away);
  const validation = validateActa(acta, names.home, names.away);
  const ready = allowed && bothDrawn && validation.ok;
  const [signFailed, setSignFailed] = useState(false);

  const sign = async () => {
    setSignFailed(false);
    try {
      const payload: ResultPayload = buildActaPayload(acta);
      await submitResult(detail.fixture.leagueId, detail.fixture.id, payload);
      await onSigned();
    } catch {
      setSignFailed(true);
      // The rival's screen may have signed first: the refresh settles it.
      await onRefresh();
    }
  };

  // Signs by itself, once; a failure leaves the manual retry.
  const signRef = useRef(sign);
  useEffect(() => {
    signRef.current = sign;
  });
  const autoSignedRef = useRef(false);
  useEffect(() => {
    if (!ready || autoSignedRef.current) return;
    autoSignedRef.current = true;
    queueMicrotask(() => void signRef.current());
  }, [ready]);

  const pendingMine = mySides.some((side) => !draws[side]);
  const entryLabel = adjusting
    ? t("acta.closing.adjust")
    : pendingMine
      ? t("acta.closing.complete")
      : t("acta.closing.view");

  return (
    <section
      aria-label={t("acta.closing.after")}
      data-testid="acta-closing"
      className="mt-4 border border-navy/20 bg-white p-4 nocturno:rounded-2xl nocturno:border-border nocturno:bg-panel nocturno:p-5"
    >
      <h2 className="text-lg font-bold text-navy nocturno:font-display nocturno:text-[22px] nocturno:font-normal nocturno:uppercase nocturno:tracking-wide nocturno:text-ink">{t("acta.closing.after")}</h2>
      {report ? (
        <p role="status" className="text-sm font-bold text-navy">
          {t("acta.closing.signed")}
        </p>
      ) : null}

      <ul className="mt-2 space-y-2 nocturno:mt-3">
        {SIDES.map((side) => {
          const mvp = mvpOf(side);
          const die = draws[side]?.roll;
          const team = report?.[side];
          return (
            <li key={side} className="border border-border px-3 py-2 text-sm text-ink nocturno:rounded-xl nocturno:bg-background nocturno:px-3.5 nocturno:py-3">
              <p>
                <b>{names[side]}</b>:{" "}
                {mvp ? (
                  <>
                    MVP {playerName(side, mvp)}
                    {die == null ? "" : ` · 1D6: ${die}`}
                  </>
                ) : (
                  <span className="text-slate">{t("acta.closing.mvpPending")}</span>
                )}
              </p>
              {team ? (
                <ul className="mt-1 text-xs text-slate-700">
                  {team.winnings == null ? null : (
                    <li>
                      {t("acta.closing.winnings")} {formatGold(team.winnings)} {t("acta.gold")}
                    </li>
                  )}
                  {team.fans == null ? null : <li>{fanFactorLine(team, t)}</li>}
                  {team.injuries.map((injury, index) => (
                    <li key={`${injury.playerId}-${index}`}>
                      {playerName(side, injury.playerId)}: {t(`acta.band.${injury.kind}`)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>

      {report ? null : bothDrawn && !validation.ok ? (
        <div role="alert" className="mt-2 text-sm font-semibold text-red">
          {validation.errors.map((error) => (
            <p key={`${error.key}-${error.params?.team ?? ""}`}>{t(error.key, error.params)}</p>
          ))}
        </div>
      ) : signFailed ? (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm font-semibold text-red">
            {t("acta.saveError")}
          </p>
          <button
            type="button"
            onClick={() => void sign()}
            className="min-h-11 rounded-sm bg-red px-4 py-2 text-sm font-bold text-white hover:bg-red-hover nocturno:rounded-xl"
          >
            {t("acta.closing.retry")}
          </button>
        </div>
      ) : (
        <p role="status" className="mt-2 text-xs text-slate-600">
          {bothDrawn
            ? t("acta.closing.signing")
            : t("acta.closing.autoSign")}
        </p>
      )}

      {allowed && mySides.length > 0 ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-3 min-h-11 rounded-sm bg-navy px-4 py-2 font-display text-xs font-bold uppercase tracking-wide text-white hover:bg-navy-hover nocturno:rounded-xl nocturno:px-5"
        >
          {entryLabel}
        </button>
      ) : null}

      {open && allowed ? (
        <PhaseDialog label={t("acta.closing.title")} onClose={() => setOpen(false)}>
          <div data-testid="acta-closure" className="space-y-3 px-3.5 py-4">
            <header className="flex items-start justify-between gap-3">
              <h2 className="font-display text-xl font-bold text-navy">{t("acta.closing.title")}</h2>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="min-h-11 rounded-sm border border-border px-4 py-2 text-sm font-semibold text-navy hover:bg-panel nocturno:rounded-xl nocturno:hover:bg-fill-hover"
              >
                {t("acta.close")}
              </button>
            </header>
            {mySides.map((side) => (
              <ClosingMvp
                key={side}
                side={side}
                teamName={names[side]}
                raceId={(side === "home" ? detail.homeTeam : detail.awayTeam).raceId}
                roster={draws[side] ? rosters[side] : nominable(side)}
                draw={draws[side]}
                nominees={
                  detail.live?.mvpNominations?.[side] ??
                  (picked[side].length === 6 ? picked[side] : null)
                }
                picked={picked[side]}
                onPickedChange={(players) => setPicked((prev) => ({ ...prev, [side]: players }))}
                onDraw={(players) => drawSide(side, players)}
              />
            ))}
            {mySides.every((side) => draws[side]) && !bothDrawn ? (
              <p role="status" className="text-sm text-navy">
                {t("acta.closing.waiting")}
              </p>
            ) : null}
          </div>
        </PhaseDialog>
      ) : null}
    </section>
  );
}
