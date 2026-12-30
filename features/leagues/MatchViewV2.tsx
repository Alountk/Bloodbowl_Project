"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { useI18n } from "@/lib/i18n";
import { can } from "@/lib/permissions";
import { PE_MVP } from "@/lib/rules";
import { matchActivePrayersFromRolls } from "@/lib/rules/inducements";
import {
  createShareLink,
  getMatchDetail,
  resetLiveMatch,
  type LiveCommand,
  type LiveMatchViewState,
  type MatchDetail,
} from "./api";
import { useLiveMatch } from "./useLiveMatch";
import { useLiveClock } from "./useLiveClock";
import { useLeague, type LeagueAccess } from "./useLeagueName";
import { ActaSheetHeader, bribesOf, casualtyTurnsOf, touchdownTurnsOf } from "./actaSheetHeader";
import { turnSidesOf } from "./actaTurnSides";
import { fanFactorOf, inducementsOf, latestWeather } from "./actaPreMatch";
import { ActaTurnTimeline } from "./actaTurnTimeline";
import { LiveActionDock } from "./liveActionDock";
import { withoutLiveDead } from "./liveActionEntry";
import { ActaClosingSection, type ActaClosureViewer } from "./actaClosure";
import { ResetLiveMatchModal } from "./ResetLiveMatchModal";
import { JourneymanLinemanChoice, type JourneymanChoice } from "./JourneymanLinemanChoice";
import { JourneymenNotice, usePreMatchReady } from "./preMatchReady";
import { ConcedeControls } from "./ConcedeControls";
import { JourneymenHireStep } from "./JourneymenHire";
import { ConcededClosing } from "./ConcededClosing";
import { PreMatchGuide } from "./matchFlow/PreMatchGuide";
import {
  buildMatchSummary,
  buildSummaryFeedRows,
  type MatchSummarySection,
  type SummaryFeedRow,
} from "./matchSummary";

interface MatchViewV2Props {
  leagueId: string;
  fixtureId: string;
}

/**
 * Live match V2 (ui-refresh seam 6, UIR-2): presentation-only rewrite of the
 * fixture surface. It reuses the legacy surface's OWN machinery —
 * `getMatchDetail` (single `GET /api/leagues/{id}/fixtures/{fid}`),
 * `useLeague`, `useLiveMatch` (SSE + `sendLiveCommand` commands), the Acta en
 * Vivo shell (`ActaSheetHeader`, MVA-1/MVA-2 + MVA-3 stepper half — supersedes
 * the old sticky chrome MVT-2/MVT-3), the Acta en Vivo turn timeline
 * (`ActaTurnTimeline`, MVA-3 timeline half + MVA-4 pending injury-roll callout
 * — supersedes the v4 event feed MVT-1/MVT-4 on this surface), the
 * shared `LiveActionDock` atom behind the Acta quick-capture variant (MVA-5,
 * artboard 08 dock; V1 keeps the legacy chip bar) and the
 * shared `ResetLiveMatchModal` — and mirrors the
 * legacy state dispatch (pending/ready consent → live acta → finished summary,
 * walkover, reported sections) with `ui-v2-match-*` markers. Slice F (T5,
 * MAW-10): the finished-live closure is the ONE `ActaClosure` surface (derived
 * acta → missing data only → `submitResult`). The exception is a conceded
 * match, which `ConcededClosing` reports through the legacy wizard.
 * No direct network
 * calls here: the endpoint lives only in `features/leagues/api.ts`, which
 * legacy itself imports (presentation-only).
 */

/** The empty pending live row (data-shape mirror of MatchView's private
 *  default — feeds the shared clock/dock until the first consent). */
function emptyPendingView(): LiveMatchViewState {
  return {
    seq: 0,
    status: "pending",
    half: 1,
    turnNumber: 1,
    activeSide: "home",
    homeConsented: false,
    awayConsented: false,
    viewerSide: null,
    startedAt: null,
    elapsed: 0,
    homeTurnMs: 0,
    awayTurnMs: 0,
    paused: false,
    homeScore: 0,
    awayScore: 0,
    finishedAt: null,
    concedeProposedBy: null,
    mvpNominations: { home: null, away: null },
    resolutionState: {
      home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
      away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
    },
  };
}

/** ES coins format (mirror of MatchView's formatCoins). */
function formatCoins(value: number): string {
  return value.toLocaleString("es-ES");
}

/** Clipboard copy (mirror of MatchView's helper): async API with a hidden-
 *  textarea fallback for contexts without `navigator.clipboard`. */
async function copyToClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const el = document.createElement("textarea");
  el.value = text;
  el.setAttribute("readonly", "");
  el.style.position = "fixed";
  el.style.opacity = "0";
  document.body.appendChild(el);
  try {
    el.select();
    const ok = document.execCommand("copy");
    if (!ok) throw new Error("copy command was rejected");
  } finally {
    document.body.removeChild(el);
  }
}

/** The two-team matchup header shown in the consent panel (data parity). */
function MatchupLine({ names }: { names: { home: string; away: string } }) {
  return (
    <p className="text-sm font-black uppercase tracking-wide text-navy">
      {names.home} <span className="text-red">·</span> {names.away}
    </p>
  );
}

/** Two-phase consent / ready / begin panel (data parity with the legacy
 *  LiveConsentPanel; V2-owned markup, commands through `sendLiveCommand`). */
function ConsentPanel({
  state,
  names,
  scheduled,
  onConsent,
  onRetract,
  onBegin,
  blockedReason,
  submitting,
}: {
  state: LiveMatchViewState;
  names: { home: string; away: string };
  scheduled: boolean;
  onConsent: (side: "home" | "away") => void;
  onRetract: (side: "home" | "away") => void;
  onBegin: () => void;
  /** Why begin is not possible yet (pre-match steps pending). */
  blockedReason: string | null;
  submitting: boolean;
}) {
  const { t } = useI18n();
  const side = state.viewerSide ?? null;
  const pending = state.status === "pending";
  const ready = state.status === "ready";

  if (pending && side === null) {
    return (
      <div className="border border-border bg-panel px-4 py-6 text-center">
        <MatchupLine names={names} />
        <p className="mt-3 text-sm font-semibold text-slate-600">{t("match.consent.waiting")}</p>
      </div>
    );
  }

  if (pending && side !== null) {
    const meConsented = side === "home" ? state.homeConsented : state.awayConsented;
    return (
      <div className="border border-border bg-panel px-4 py-6 text-center">
        <MatchupLine names={names} />
        <p className="mt-3 text-xs font-bold uppercase tracking-wide text-navy">
          {scheduled ? t("match.consent.scheduled") : t("match.consent.unscheduled")}
        </p>
        {(meConsented || (side === "home" ? state.awayConsented : state.homeConsented)) && (
          <p className="mt-2 text-sm text-slate-700">
            {t(meConsented ? "match.consent.sideWants" : "match.consent.rivalWants", {
              team: names[side],
              rival: side === "home" ? names.away : names.home,
            })}
          </p>
        )}
        <div className="mt-4 flex flex-wrap justify-center gap-3">
          {meConsented ? (
            <button
              type="button"
              onClick={() => onRetract(side)}
              disabled={submitting}
              className="rounded-md border border-navy px-4 py-2 text-sm font-semibold text-navy hover:bg-background"
            >
              {t("match.consent.retract")}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onConsent(side)}
              disabled={submitting}
              className="rounded-md bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy-hover"
            >
              {t("match.consent.start")}
            </button>
          )}
        </div>
        <p className="mt-3 text-xs text-slate-500">
          {meConsented ? t("match.consent.ready") : t("match.consent.bothConfirm")}
        </p>
      </div>
    );
  }

  if (ready && side !== null) {
    return (
      <div className="border border-border bg-panel px-4 py-6 text-center">
        <MatchupLine names={names} />
        <p className="mt-3 text-xs font-bold uppercase tracking-wide text-navy">{t("match.consent.readyToStart")}</p>
        <p className="mt-2 text-sm text-slate-700">{t("match.consent.bothConfirmed")}</p>
        <div className="mt-4 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={onBegin}
            disabled={submitting || blockedReason != null}
            className="rounded-md bg-navy px-4 py-2 text-sm font-semibold text-white hover:bg-navy-hover disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t("match.consent.begin")}
          </button>
          <button
            type="button"
            onClick={() => onRetract(side)}
            disabled={submitting}
            className="rounded-md border border-navy px-4 py-2 text-sm font-semibold text-navy hover:bg-background"
          >
            {t("match.consent.retract")}
          </button>
        </div>
        {blockedReason ? <p className="mt-3 text-xs text-slate-500">{blockedReason}</p> : null}
      </div>
    );
  }

  if (ready && side === null) {
    return (
      <div className="border border-border bg-panel px-4 py-6 text-center">
        <MatchupLine names={names} />
        <p className="mt-3 text-sm font-bold text-navy">{t("match.consent.readyToStartBoth")}</p>
        <p className="mt-2 text-xs text-slate-500">{t("match.consent.bothConfirmed")}</p>
      </div>
    );
  }

  return null;
}

/** A single snapshot-derived summary feed row (MVT-4 data, V2 testids). */
function SummaryRowView({ row, names }: { row: SummaryFeedRow; names: { home: string; away: string } }) {
  const { t } = useI18n();
  switch (row.type) {
    case "reported":
      return (
        <li
          data-testid="ui-v2-match-summary-reported"
          className="flex items-center gap-2 bg-green-50 px-3 py-2 text-[12px] font-bold text-green-700"
        >
          <span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded-full bg-green-600/15 text-green-700">
            ✓
          </span>
          <span className="flex-1">{t("match.reported")}</span>
          <span className="tabular-nums">{row.date}</span>
        </li>
      );
    case "winnings":
    case "fans":
      return (
        <li data-testid="ui-v2-match-summary-row" className="flex items-center gap-3 bg-panel px-3 py-1.5 text-[12px]">
          <span aria-hidden="true" className="shrink-0 text-center">
            {row.type === "winnings" ? "💰" : "👥"}
          </span>
          <span className="flex-1 font-bold uppercase tracking-wide text-slate-500">
            {row.type === "winnings" ? t("match.winnings") : t("match.fans")}
          </span>
          <span className="flex flex-col items-end gap-0.5 text-right tabular-nums">
            <span className="leading-tight">
              {row.type === "winnings" ? `${names.home}: ${formatCoins(row.home)}` : `+${row.home}`}
            </span>
            <span className="leading-tight">
              {row.type === "winnings" ? `${names.away}: ${formatCoins(row.away)}` : `+${row.away}`}
            </span>
          </span>
        </li>
      );
    case "incentives":
      return (
        <li data-testid="ui-v2-match-summary-row" className="flex items-center gap-3 bg-panel px-3 py-1.5 text-[12px]">
          <span aria-hidden="true" className="shrink-0 text-center">💰</span>
          <span className="flex-1">
            <span className="block font-bold uppercase tracking-wide text-slate-500">{t("match.incentives")}</span>
            <span className="block text-[11px] font-semibold text-slate-600 tabular-nums">
              {names[row.team]}:{" "}
              {row.spent != null
                ? t("match.incentives.spentOfBudget", {
                    spent: formatCoins(row.spent),
                    budget: formatCoins(row.budget),
                  })
                : formatCoins(row.budget)}
            </span>
          </span>
          {row.cards.length > 0 ? (
            <span className="flex flex-wrap items-center justify-end gap-1">
              {row.cards.map((card) => (
                <span
                  key={card.name}
                  className="rounded-sm border border-navy/30 bg-navy/10 px-1.5 py-px text-[10px] font-bold text-navy"
                >
                  {card.name} ×{card.count}
                </span>
              ))}
            </span>
          ) : null}
        </li>
      );
    default:
      return null;
  }
}

/** The reported-result sections (legacy PlayedSections data, V2 testids). */
function PlayedSections({ sections }: { sections: MatchSummarySection[] }) {
  const { t } = useI18n();
  const score = sections.find((s): s is Extract<MatchSummarySection, { type: "score" }> => s.type === "score");
  const teams = sections.find((s): s is Extract<MatchSummarySection, { type: "teams" }> => s.type === "teams");
  const fans = sections.find((s): s is Extract<MatchSummarySection, { type: "fans" }> => s.type === "fans");
  const winnings = sections.find((s): s is Extract<MatchSummarySection, { type: "winnings" }> => s.type === "winnings");
  const casualties = sections.find((s): s is Extract<MatchSummarySection, { type: "casualties" }> => s.type === "casualties");
  const weather = sections.find((s): s is Extract<MatchSummarySection, { type: "weather" }> => s.type === "weather");
  const pe = sections.find((s): s is Extract<MatchSummarySection, { type: "pe" }> => s.type === "pe");
  const mvp = sections.find((s): s is Extract<MatchSummarySection, { type: "mvp" }> => s.type === "mvp");

  return (
    <div data-testid="ui-v2-match-played" className="bg-panel border border-border">
      {score ? (
        <div className="px-4 py-4 text-center">
          <p className="font-display text-3xl font-semibold leading-none text-navy">
            {score.home} <span className="text-endzone">–</span> {score.away}
          </p>
          <p className="mt-1 text-sm font-semibold text-red">{score.winnerName}</p>
        </div>
      ) : null}

      {teams ? (
        <div className="flex flex-wrap gap-3 px-4 pb-4 sm:flex-nowrap">
          <div className="flex-1 border border-border bg-background p-3">
            <p className="text-sm font-bold text-navy">{teams.home.name}</p>
            <p className="text-xs text-slate-500">
              {teams.home.raceName ?? "—"} · {teams.home.coachName ?? "—"}
            </p>
          </div>
          <div className="flex-1 border border-border bg-background p-3">
            <p className="text-sm font-bold text-navy">{teams.away.name}</p>
            <p className="text-xs text-slate-500">
              {teams.away.raceName ?? "—"} · {teams.away.coachName ?? "—"}
            </p>
          </div>
        </div>
      ) : null}

      <ul className="px-4 pb-4">
        {fans ? (
          <li className="flex items-baseline justify-between gap-3 border-b border-border py-2 px-3 last:border-b-0">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{t("match.fansSection")}</span>
            <span className="text-right text-sm text-slate-800">{fans.home} · {fans.away}</span>
          </li>
        ) : null}
        {winnings ? (
          <li className="flex items-baseline justify-between gap-3 border-b border-border py-2 px-3 last:border-b-0">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{t("match.winnings")}</span>
            <span className="text-right text-sm text-slate-800">{winnings.home} · {winnings.away}</span>
          </li>
        ) : null}
        {weather ? (
          <li className="flex items-baseline justify-between gap-3 border-b border-border py-2 px-3 last:border-b-0">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{t("match.weatherSection")}</span>
            <span className="text-right text-sm text-slate-800">{weather.label}</span>
          </li>
        ) : null}
        {casualties && casualties.items.length > 0 ? (
          <li className="flex items-baseline justify-between gap-3 border-b border-border py-2 px-3 last:border-b-0">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{t("match.casualtiesSection")}</span>
            <span className="text-right text-sm text-slate-800">
              {casualties.items.map((c) => `${c.playerName ?? "—"}: ${c.label}`).join(" · ")}
            </span>
          </li>
        ) : null}
      </ul>

      {pe && pe.home.concat(pe.away).length > 0 ? (
        <div className="border-t border-border px-4 py-3">
          <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">{t("match.peSection")}</h3>
          <ul className="grid grid-cols-2 gap-x-6 gap-y-1">
            {pe.home.map((row, i) => (
              <li key={`home:${row.playerName}:${i}`} className="flex justify-between text-sm">
                <span>{row.playerName}</span>
                <span className="text-slate-600">{row.pe} PE</span>
              </li>
            ))}
            {pe.away.map((row, i) => (
              <li key={`away:${row.playerName}:${i}`} className="flex justify-between text-sm">
                <span>{row.playerName}</span>
                <span className="text-slate-600">{row.pe} PE</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {mvp ? (
        <div className="border-t-2 border-red bg-navy px-4 py-3 text-white">
          <p className="text-[11px] font-bold uppercase tracking-wide text-border-subtle">{t("match.playerOfMatch")}</p>
          <div className="mt-1 flex flex-wrap justify-between gap-2">
            <p className="text-sm font-bold">
              {mvp.home ? `${mvp.home.playerName} · +${PE_MVP} PE` : "—"}
            </p>
            <p className="text-sm font-bold">
              {mvp.away ? `${mvp.away.playerName} · +${PE_MVP} PE` : "—"}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The active (consent/ready/live) state — mirrors the legacy LiveActiveMatch:
 * opens the SSE channel, derives the merged state and renders the consent
 * panel or the live acta chrome. Mounted ONLY for a startable/live fixture so
 * the channel opens exactly when legacy opens it.
 */
function ActiveMatchBody({
  detail,
  leagueId,
  fixtureId,
  viewerSide,
  scheduled,
  league,
  onRefresh,
}: {
  detail: MatchDetail;
  leagueId: string;
  fixtureId: string;
  viewerSide: "home" | "away" | null;
  scheduled: boolean;
  league: LeagueAccess;
  onRefresh: () => Promise<MatchDetail | null>;
}) {
  const { t } = useI18n();
  const { live: hookLive, sendCommand } = useLiveMatch({ leagueId, fixtureId });
  const state = useMemo<LiveMatchViewState>(
    () => ({
      ...(hookLive != null && "activeSide" in hookLive ? hookLive : detail.live ?? { ...emptyPendingView(), viewerSide }),
      viewerSide,
    }),
    [hookLive, detail.live, viewerSide],
  );
  // MVT-12/S3: THE production derivation (LM-34) — the per-side blessings feed
  // the timeline's `eventSpp` markers (`ActaTurnTimeline` resolves the earner
  // side per event, exactly as the demo timeline does).
  const activePrayers = matchActivePrayersFromRolls(state.prayerRolls);
  const clock = useLiveClock(state);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const busyRef = useRef(false);

  // RAU-44: one-shot refetch when the SSE state reaches finished so the
  // persisted summary takes over (same contract as legacy).
  const finishedNotified = useRef(false);
  useEffect(() => {
    if (state.status === "finished" && !finishedNotified.current) {
      finishedNotified.current = true;
      onRefresh();
    }
  }, [state.status, onRefresh]);

  const [journeymanChoice, setJourneymanChoice] = useState<JourneymanChoice>({});

  const act = async (cmd: LiveCommand) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(null);
    setSubmitting(true);
    try {
      await sendCommand(cmd);
    } catch (e) {
      // Any refused take means the same to the coach: the turn is not theirs to take.
      if (cmd.type === "takeTurn" && (e as { status?: number }).status === 409) {
        setError(t("match.noTurnToTake"));
      } else {
        setError(e instanceof Error ? e.message : t("match.executeError"));
      }
    } finally {
      busyRef.current = false;
      setSubmitting(false);
    }
  };

  const recordPrayerRolls = async (side: "home" | "away", rolls: number[]) => {
    if (busyRef.current) return { ok: false };
    busyRef.current = true;
    setError(null);
    setSubmitting(true);
    try {
      await sendCommand({ type: "recordPrayerRolls", side, rolls });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : t("match.executeError") };
    } finally {
      busyRef.current = false;
      setSubmitting(false);
    }
  };

  const preMatch = usePreMatchReady({
    state,
    live: detail.live,
    homeTeam: detail.homeTeam,
    awayTeam: detail.awayTeam,
    submitting,
    error,
    onCommand: act,
    onRecordPrayerRolls: recordPrayerRolls,
    onRefetch: () => void onRefresh(),
  });

  // Version 2: the guided pre-match reads the fixture GET (funds, rosters), so
  // refetch it whenever the live channel is ahead of it (the rival acted).
  const guided = detail.flowVersion === 2;
  const behind = guided && (hookLive?.seq ?? 0) > (detail.live?.seq ?? 0);
  const liveSeq = hookLive?.seq;
  useEffect(() => {
    if (!behind) return;
    // A failed read retries with backoff: no further live frame may come
    // while the rival waits on this coach.
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (delay: number) => {
      const match = await onRefresh();
      if (match === null && !cancelled) {
        timer = setTimeout(() => void read(Math.min(delay * 2, 15_000)), delay);
      }
    };
    void read(1_000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [behind, liveSeq, onRefresh]);

  const events = hookLive != null && hookLive.events.length > 0 ? hookLive.events : detail.live?.events ?? [];
  const now = state.startedAt != null ? state.startedAt + clock.elapsed : 0;
  const names = { home: detail.homeTeam.name, away: detail.awayTeam.name };
  const weatherNow = latestWeather(events, detail.result?.weather ?? null);
  const pendingOrReady = state.status === "pending" || state.status === "ready";

  return (
    <>
      {/* MVA-1/MVA-2 + MVA-3 stepper half: the Acta en Vivo shell (artboard 08). */}
      <ActaSheetHeader
        leagueName={league.name}
        round={detail.fixture.round}
        status={state.status}
        half={state.half}
        turnNumber={state.turnNumber}
        home={{
          name: detail.homeTeam.name,
          score: state.homeScore,
          rerolls: league.teamRerolls?.[detail.homeTeam.id] ?? null,
          bribes: bribesOf(detail, "home"),
          fanFactor: fanFactorOf(events, "home"),
          inducements: inducementsOf(detail, "home"),
        }}
        away={{
          name: detail.awayTeam.name,
          score: state.awayScore,
          rerolls: league.teamRerolls?.[detail.awayTeam.id] ?? null,
          bribes: bribesOf(detail, "away"),
          fanFactor: fanFactorOf(events, "away"),
          inducements: inducementsOf(detail, "away"),
        }}
        weather={weatherNow.value}
        weatherRoll={weatherNow.roll}
        casualtyTurns={casualtyTurnsOf(events, state.half)}
        touchdownTurns={touchdownTurnsOf(events, state.half)}
        turnSides={turnSidesOf(events, state.half, state)}
      />
      {pendingOrReady ? (
        <div data-testid="ui-v2-match-consent">
          <JourneymenNotice homeTeam={detail.homeTeam} awayTeam={detail.awayTeam} />
          {state.viewerSide != null ? (
            <JourneymanLinemanChoice
              team={state.viewerSide === "home" ? detail.homeTeam : detail.awayTeam}
              side={state.viewerSide}
              value={journeymanChoice[state.viewerSide]}
              onChange={(side, key) => setJourneymanChoice((c) => ({ ...c, [side]: key }))}
              disabled={submitting}
            />
          ) : null}
          <ConsentPanel
            state={state}
            names={names}
            scheduled={scheduled}
            onConsent={(side) => void act({ type: "consent", side })}
            onRetract={(side) => void act({ type: "retractConsent", side })}
            onBegin={() =>
              void act({
                type: "begin",
                ...(Object.keys(journeymanChoice).length > 0 ? { journeymen: journeymanChoice } : {}),
              })
            }
            blockedReason={preMatch.blockedReason}
            submitting={submitting}
          />
          {guided && state.viewerSide != null ? (
            <PreMatchGuide
              detail={detail}
              viewerSide={state.viewerSide}
              send={sendCommand}
              refresh={onRefresh}
              onError={setError}
            />
          ) : (
            preMatch.steps
          )}
          {error ? (
            <p role="alert" className="px-4 py-3 text-sm text-red-600">
              {error}
            </p>
          ) : null}
        </div>
      ) : (
        <>
          {state.status === "live" && state.viewerSide != null ? (
            // The legacy controls are styled for a navy bar.
            <div className="flex justify-end bg-navy px-3 py-2">
              <ConcedeControls
                viewerSide={state.viewerSide}
                proposedBy={state.concedeProposedBy}
                submitting={submitting}
                onPropose={() => void act({ type: "concede" })}
                onRespond={(accept) => void act({ type: "concedeRespond", accept })}
              />
            </div>
          ) : null}
          {events.length > 0 ? (
            <div data-testid="ui-v2-match-acta" className="bg-background">
              {/* MVA-3 timeline half + MVA-4: per-turn cards over the feed. */}
              <ActaTurnTimeline
                recorderIsCauser
                events={events}
                homeTeam={detail.homeTeam}
                awayTeam={detail.awayTeam}
                startedAt={state.startedAt}
                now={now}
                active={state}
                viewerSide={state.viewerSide}
                onSubmit={act}
                activePrayers={activePrayers}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
            <div className="min-w-0">
              {error ? (
                <p role="alert" className="mt-1 text-sm text-red-600">
                  {error}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-3">
              {/* DEPRECATED (2026-11-13): face-to-face play makes the remote turn
                  request pointless — the requestTurn flow is deprecated (kept for
                  compatibility). LM-13/D14: the non-active coach may request the turn. */}
              {state.viewerSide !== null && state.viewerSide !== state.activeSide ? (
                <button
                  type="button"
                  // Version 2: the waiting coach takes the turn, no request.
                  onClick={() => void act({ type: guided ? "takeTurn" : "requestTurn" })}
                  disabled={state.status !== "live" || submitting}
                  className="rounded-md border border-navy px-4 py-2 text-sm font-semibold text-navy hover:bg-background"
                >
                  {t(guided ? "match.takeTurn" : "match.requestTurn")}
                </button>
              ) : null}
            </div>
          </div>
          {/* MVA-5 (T9 Slice C): the Acta en Vivo quick-capture dock (artboard
              08) over the shared command machinery — V1 keeps the legacy bar. */}
          <div data-testid="ui-v2-match-dock">
            <LiveActionDock
              variant="acta"
              viewerSide={state.viewerSide}
              activeSide={state.activeSide}
              status={state.status}
              roster={withoutLiveDead(
                state.viewerSide === "away" ? detail.awayTeam.players : detail.homeTeam.players,
                state.viewerSide === "away" ? "away" : "home",
                events,
              )}
              opponentRoster={withoutLiveDead(
                state.viewerSide === "away" ? detail.homeTeam.players : detail.awayTeam.players,
                state.viewerSide === "away" ? "home" : "away",
                events,
              )}
              rosterRaceId={state.viewerSide === "away" ? detail.awayTeam.raceId : detail.homeTeam.raceId}
              opponentRaceId={state.viewerSide === "away" ? detail.homeTeam.raceId : detail.awayTeam.raceId}
              onSubmit={act}
            />
          </div>
          {/* Spacer so the fixed dock never covers the tail of the feed. */}
          <div aria-hidden className="h-20" />
        </>
      )}
    </>
  );
}

function isConceded(live: NonNullable<MatchDetail["live"]>): boolean {
  return live.events.some((event) => event.kind === "concede");
}

/** The finished state — summary rows + the ONE Acta closure surface (MAW-10). */
function FinishedMatchBody({
  detail,
  league,
  viewerSide,
  viewer,
  onRefresh,
  concededHere,
}: {
  detail: MatchDetail;
  league: LeagueAccess;
  viewerSide: "home" | "away" | null;
  /** The session snapshot the MAW-1 actor guard mirrors (display only). */
  viewer: ActaClosureViewer;
  onRefresh: () => Promise<void>;
  /** The match ended while this screen was up. */
  concededHere: boolean;
}) {
  const live = detail.live;
  // The parent only mounts this zone with a live row, so the fallback shape
  // never renders (kept as a defensive guard).
  if (live == null) return null;
  // MVT-12/S3: the same LM-34 derivation over the persisted `prayerRolls`.
  const activePrayers = matchActivePrayersFromRolls(live.prayerRolls);
  const names = { home: detail.homeTeam.name, away: detail.awayTeam.name };
  // Once signed, the closing section reports the winnings and the fans.
  const rows = buildSummaryFeedRows(detail).filter(
    (row) => detail.result == null || (row.type !== "winnings" && row.type !== "fans"),
  );
  const weatherNow = latestWeather(live.events, detail.result?.weather ?? null);
  const unreportedConcession = detail.result == null && isConceded(live);

  return (
    <>
      {/* MVA-1/MVA-2 + MVA-3 stepper half: the Acta en Vivo shell (artboard 08). */}
      <ActaSheetHeader
        leagueName={league.name}
        round={detail.fixture.round}
        status={live.status}
        half={live.half}
        turnNumber={live.turnNumber}
        home={{
          name: detail.homeTeam.name,
          score: detail.result?.scores.home.score ?? live.homeScore,
          rerolls: league.teamRerolls?.[detail.homeTeam.id] ?? null,
          bribes: bribesOf(detail, "home"),
          fanFactor: fanFactorOf(live.events, "home"),
          inducements: inducementsOf(detail, "home"),
        }}
        away={{
          name: detail.awayTeam.name,
          score: detail.result?.scores.away.score ?? live.awayScore,
          rerolls: league.teamRerolls?.[detail.awayTeam.id] ?? null,
          bribes: bribesOf(detail, "away"),
          fanFactor: fanFactorOf(live.events, "away"),
          inducements: inducementsOf(detail, "away"),
        }}
        weather={weatherNow.value}
        weatherRoll={weatherNow.roll}
        casualtyTurns={casualtyTurnsOf(live.events, live.half)}
        touchdownTurns={touchdownTurnsOf(live.events, live.half)}
        turnSides={turnSidesOf(live.events, live.half, live)}
      />
      {/* The closing phase tops the match: the chronology reads newest-first. */}
      <div className="bg-background px-3.5 pb-1">
        {unreportedConcession ? (
          <ConcededClosing detail={detail} defaultOpen={concededHere} onRefresh={onRefresh} />
        ) : (
          <ActaClosingSection
            detail={detail}
            league={league}
            viewer={viewer}
            onRefresh={onRefresh}
            onSigned={onRefresh}
          />
        )}
        {/* Once the report exists, each coach decides on their own journeymen. */}
        {detail.result != null && viewerSide != null ? (
          <JourneymenHireStep
            leagueId={detail.fixture.leagueId}
            fixtureId={detail.fixture.id}
            side={viewerSide}
            team={viewerSide === "home" ? detail.homeTeam : detail.awayTeam}
            journeymen={live.journeymen?.[viewerSide] ?? []}
            onUpdated={onRefresh}
          />
        ) : null}
      </div>
      {rows.length > 0 ? (
        <ul data-testid="ui-v2-match-summary" className="flex flex-col gap-0.5 bg-background py-1">
          {rows.map((row, i) => (
            <SummaryRowView key={`${row.type}-${i}`} row={row} names={names} />
          ))}
        </ul>
      ) : null}
      <div className="bg-background">
        {/* MVA-3 timeline half + MVA-4: per-turn cards over the feed (the
            roll action stays live-only, so no command pathway here). */}
        <ActaTurnTimeline
          recorderIsCauser
          events={live.events}
          homeTeam={detail.homeTeam}
          awayTeam={detail.awayTeam}
          startedAt={live.startedAt}
          now={live.startedAt != null ? live.startedAt + live.elapsed : 0}
          active={live}
          viewerSide={viewerSide}
          activePrayers={activePrayers}
        />
      </div>
    </>
  );
}

/** The root surface: resolves the detail + league access once and passes the
 *  league facts (S5 name → the shell's status line, team rerolls → the
 *  subheader blocks) down to the zones that render the Acta en Vivo shell. */
export function MatchViewV2({ leagueId, fixtureId }: MatchViewV2Props) {
  const { t } = useI18n();
  const { data: session } = useSession();
  const [detail, setDetail] = useState<MatchDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [shareState, setShareState] = useState<"idle" | "copying" | "copied" | "error">("idle");
  const [resetOpen, setResetOpen] = useState(false);
  const league = useLeague(leagueId);
  // Whether this screen saw the match before it ended: a conceded match then
  // opens its closing by itself, as the old screen does.
  const [sawUnfinished, setSawUnfinished] = useState(false);
  if (!sawUnfinished && detail?.live != null && detail.live.status !== "finished") setSawUnfinished(true);

  const latestRefresh = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++latestRefresh.current;
    try {
      const match = await getMatchDetail(leagueId, fixtureId);
      // A slower, older answer must not overwrite a newer one.
      if (request !== latestRefresh.current) return match;
      setDetail(match);
      setError(null);
      setNotFound(false);
      return match;
    } catch (e: unknown) {
      const status = (e as { status?: number }).status;
      if (status === 404) {
        setNotFound(true);
      } else {
        setError(e instanceof Error ? e.message : t("match.loadError"));
      }
      return null;
    }
  }, [leagueId, fixtureId, t]);
  const reload = useCallback(async () => {
    await refresh();
  }, [refresh]);

  useEffect(() => {
    // Cancelled-flag guard: a stale response must not regress the state
    // (same contract as the legacy `useMatchDetail`).
    let cancelled = false;
    getMatchDetail(leagueId, fixtureId)
      .then((match) => {
        if (cancelled) return;
        setDetail(match);
        setError(null);
        setNotFound(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        const status = (e as { status?: number }).status;
        if (status === 404) {
          setNotFound(true);
        } else {
          setError(e instanceof Error ? e.message : t("match.loadError"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [leagueId, fixtureId, t]);

  if (notFound) {
    return (
      <div data-testid="ui-v2-match-not-found" className="border border-border bg-panel p-8 text-center">
        <p className="text-sm text-slate-600">{t("match.notFound")}</p>
        <Link
          href="/leagues"
          className="mt-4 inline-block bg-navy px-4 py-2 text-sm font-bold text-white hover:bg-navy-hover"
        >
          {t("leagues.backToLeagues")}
        </Link>
      </div>
    );
  }

  if (!loading && !detail) {
    return (
      <div data-testid="ui-v2-match-error" className="border border-border bg-panel p-8 text-center">
        <p className="text-sm text-slate-600">{error ?? t("match.loadError")}</p>
      </div>
    );
  }

  if (!detail) {
    return (
      <div
        data-testid="ui-v2-match-loading"
        className="flex min-h-[200px] items-center justify-center bg-panel p-8"
      >
        <p className="text-sm text-slate-500" role="status">
          {t("match.loading")}
        </p>
      </div>
    );
  }

  // D19: viewer side from the session against the two team owners (legacy
  // derivation — the DTO carries it otherwise).
  const viewerSide: "home" | "away" | null =
    session?.user?.id == null
      ? null
      : detail.homeTeam.user?.id === session.user.id
        ? "home"
        : detail.awayTeam.user?.id === session.user.id
          ? "away"
          : null;
  const sessionUser = session?.user;
  // Slice F (T5): the MAW-1 actor/lifecycle guards for the closure request
  // (the closing section's `canCloseActa` mirrors MatchCard's `canLoadResult` —
  // display only, the server re-validates every clause on POST /result).
  const viewer: ActaClosureViewer = {
    id: sessionUser?.id ?? null,
    role: sessionUser?.role ?? null,
  };
  const canShare =
    sessionUser?.id != null &&
    (viewerSide != null || league.ownerId === sessionUser.id || can(sessionUser.role, "live.manage"));
  const canResetLive =
    sessionUser?.id != null &&
    detail.live != null &&
    detail.live.status !== "finished" &&
    league.status !== "finished" &&
    (league.ownerId === sessionUser.id || can(sessionUser.role, "live.manage"));

  const onShare = async () => {
    setShareState("copying");
    try {
      const { token } = await createShareLink(leagueId, fixtureId);
      await copyToClipboard(`${window.location.origin}/watch/${encodeURIComponent(token)}`);
      setShareState("copied");
    } catch {
      setShareState("error");
    }
  };

  const onReset = async () => {
    await resetLiveMatch(leagueId, fixtureId);
    await refresh();
  };

  const summary = buildMatchSummary(detail, t);

  let body: ReactNode;
  if (detail.live) {
    if (detail.live.status === "finished") {
      body = (
        <FinishedMatchBody
          detail={detail}
          viewerSide={viewerSide}
          viewer={viewer}
          league={league}
          onRefresh={reload}
          concededHere={sawUnfinished}
        />
      );
    } else {
      body = (
        <ActiveMatchBody
          detail={detail}
          leagueId={leagueId}
          fixtureId={fixtureId}
          viewerSide={viewerSide}
          scheduled={detail.fixture.status === "scheduled"}
          league={league}
          onRefresh={refresh}
        />
      );
    }
  } else if (summary.walkover) {
    body = (
      <div data-testid="ui-v2-match-walkover" className="border border-border bg-panel px-4 py-4 text-center">
        <p className="font-display text-3xl font-semibold leading-none text-navy">
          {detail.fixture.homeScore} <span className="text-endzone">–</span> {detail.fixture.awayScore}
        </p>
        <p className="mt-2 text-sm font-semibold text-red">{t("match.walkover")}</p>
      </div>
    );
  } else if (detail.fixture.status === "scheduled" || detail.fixture.status === "pending") {
    body = (
      <ActiveMatchBody
        detail={detail}
        leagueId={leagueId}
        fixtureId={fixtureId}
        viewerSide={viewerSide}
        scheduled={detail.fixture.status === "scheduled"}
        league={league}
        onRefresh={refresh}
      />
    );
  } else {
    body = <PlayedSections sections={summary.sections} />;
  }

  return (
    <section data-surface="match" aria-label={t("match.pageAria", { round: detail.fixture.round })}>
      {canShare || canResetLive ? (
        <div className="flex flex-wrap items-center justify-end gap-2 border-b border-border bg-panel px-3 py-1.5">
          {shareState === "error" ? (
            <p role="alert" className="mr-auto text-[11px] font-semibold text-red">
              {t("match.shareError")}
            </p>
          ) : null}
          {canShare ? (
            <button
              type="button"
              data-testid="ui-v2-match-share"
              onClick={() => void onShare()}
              disabled={shareState === "copying"}
              className="rounded-sm border border-navy px-2.5 py-1 text-[11px] font-semibold text-navy hover:bg-navy hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-navy disabled:cursor-not-allowed disabled:opacity-50"
            >
              {shareState === "copied" ? t("match.shareCopied") : t("match.share")}
            </button>
          ) : null}
          {canResetLive ? (
            <button
              type="button"
              data-testid="ui-v2-match-reset"
              onClick={() => setResetOpen(true)}
              className="rounded-sm border border-red px-2.5 py-1 text-[11px] font-semibold text-red hover:bg-red hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-red"
            >
              {t("reset.action")}
            </button>
          ) : null}
        </div>
      ) : null}
      {body}
      <ResetLiveMatchModal
        open={resetOpen}
        onConfirm={onReset}
        onClose={() => setResetOpen(false)}
      />
    </section>
  );
}
