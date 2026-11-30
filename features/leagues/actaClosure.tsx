"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n";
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
import { fanFactorOf, inducementsOf, latestWeather } from "./actaPreMatch";
import {
  actaPrefill,
  buildActaPayload,
  emptyActaState,
  weatherOptionForKind,
  type ActaState,
} from "./acta/actaState";
import { ClosingMvp } from "./acta/ClosingMvp";
import { PhaseDialog } from "./phaseDialog";
import { StepRevisar, validateActa } from "./acta/StepRevisar";
import { eligiblePlayers } from "./liveActionEntry";
import type { RosterPlayerRef } from "./MatchResolveModal";

/**
 * T5 Slice F (MAW-10 · Single Closure Surface) — the unified match closure that
 * runs from the Acta en Vivo sheet on V2, replacing the
 * `MatchResolveModal`/`MatchActaWizard` duplication ON THAT SURFACE (V1 keeps
 * both legacy modals byte-identical).
 *
 * The acta is DERIVED from the live capture through the Slice E pipeline
 * (`buildResultPrefill` → `actaPrefill`). The only thing a coach does here is
 * nominate six players for the MVP draw (`ClosingMvp`). Everything else is
 * automatic: the attendance fan factor comes from the recorded pre-match roll,
 * the server rolls the pending casualty dice and the fan 1D6, and the report is
 * saved as soon as both teams have drawn. Events captured live are NEVER
 * re-keyed: they only appear in the read-only review (`StepRevisar`).
 * Submission goes through the acta/result path (`buildActaPayload` →
 * `submitResult`); the server stays authoritative.
 *
 * `canCloseActa` mirrors the MAW-1 guards client-side exactly as the legacy
 * surfaces do (MatchCard's `canLoadResult` actor/lifecycle clauses + the result
 * route's actor gate): result load only for participant/admin on a scheduled,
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
 *  - on a scheduled fixture (`fixture.status === "scheduled"`), never a
 *    reported one (route 409 "already has a result");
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
  if (detail.fixture.status !== "scheduled") return false;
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

export interface ActaClosureProps {
  detail: MatchDetail;
  league: LeagueAccess;
  viewer: ActaClosureViewer;
  /** Collapses the surface back to the sheet (the acta stays derived). */
  onClose: () => void;
  /** Refreshes the match detail after a successful submission. */
  onSubmitted: () => void | Promise<void>;
  /** Re-reads the match: after a draw, and while the other one is missing. */
  onRefresh?: () => void | Promise<void>;
}

/** The roster refs for one team: id/name (+ dorsal/positional for pickers). */
function rosterRefsOf(team: MatchTeamDetail, eligibleOnly: boolean): RosterPlayerRef[] {
  const eligible = new Set(eligiblePlayers(team.players).map((p) => p.rosterPlayerId));
  const refs: RosterPlayerRef[] = [];
  team.players.forEach((player, index) => {
    if (eligibleOnly && !eligible.has(player.rosterPlayerId)) return;
    refs.push({
      id: player.rosterPlayerId,
      name: player.name,
      dorsal: index + 1,
      positionalKey: player.positionalKey,
      ...(player.journeyman ? { journeyman: true } : {}),
    });
  });
  return refs;
}

/** How often the closure re-reads the match while a draw is missing. */
const DRAW_POLL_MS = 5000;

const NO_DRAWS: MvpDraws = { home: null, away: null };

export function ActaClosure({
  detail,
  league,
  viewer,
  onClose,
  onSubmitted,
  onRefresh,
}: ActaClosureProps) {
  const { t } = useI18n();
  // MAW-10 "Guards preserved": a fixture that is not playable by the current
  // viewer is denied exactly as the MAW-1 guards require — no form, no submit.
  const allowed = canCloseActa(detail, league, viewer);

  const [submitError, setSubmitError] = useState<string | null>(null);

  // The DERIVED acta (Slice E pipeline), seeded once at mount, plus the
  // recorded pre-match fan factor. Nothing in it is editable.
  const [state] = useState<ActaState>(() => {
    if (!detail.live) return emptyActaState();
    const derived = actaPrefill(
      buildResultPrefill(detail.live),
      weatherOptionForKind(latestWeather(detail.live.events, null).value),
    );
    const events = detail.live.events;
    return {
      ...derived,
      home: { ...derived.home, ff: fanFactorOf(events, "home")?.total },
      away: { ...derived.away, ff: fanFactorOf(events, "away")?.total },
    };
  });

  const homeName = detail.homeTeam.name;
  const awayName = detail.awayTeam.name;
  const homeRoster = useMemo(() => rosterRefsOf(detail.homeTeam, false), [detail.homeTeam]);
  const awayRoster = useMemo(() => rosterRefsOf(detail.awayTeam, false), [detail.awayTeam]);
  // Nominees follow the server rule: alive and available, journeymen included.
  const homeMvpRoster = useMemo(() => rosterRefsOf(detail.homeTeam, true), [detail.homeTeam]);
  const awayMvpRoster = useMemo(() => rosterRefsOf(detail.awayTeam, true), [detail.awayTeam]);

  // A draw made here shows at once; the next read of the match confirms it.
  const [localDraws, setLocalDraws] = useState<Partial<MvpDraws>>({});
  const served = detail.live?.mvpDraws ?? NO_DRAWS;
  const draws: MvpDraws = {
    home: served.home ?? localDraws.home ?? null,
    away: served.away ?? localDraws.away ?? null,
  };
  const waitingForDraws = allowed && (!draws.home || !draws.away);

  const refreshRef = useRef(onRefresh);
  useEffect(() => {
    refreshRef.current = onRefresh;
  });
  useEffect(() => {
    if (!waitingForDraws) return;
    const timer = window.setInterval(() => void refreshRef.current?.(), DRAW_POLL_MS);
    return () => window.clearInterval(timer);
  }, [waitingForDraws]);

  const userId = viewer.id ?? null;
  const ownSide =
    userId == null
      ? null
      : detail.fixture.homeOwner?.id === userId
        ? "home"
        : detail.fixture.awayOwner?.id === userId
          ? "away"
          : null;
  // The live route admits only the two coaches and the league owner.
  const accessTo = (side: "home" | "away") =>
    side === ownSide ? "own" : userId != null && userId === league.ownerId ? "absent" : "none";

  const drawSide = async (side: "home" | "away", players: string[]) => {
    try {
      const { draw } = await drawMvp(detail.fixture.leagueId, detail.fixture.id, side, players);
      setLocalDraws((prev) => ({ ...prev, [side]: draw }));
    } finally {
      await onRefresh?.();
    }
  };

  // The drawn players are the acta's MVPs; nothing else can set them.
  const acta: ActaState = {
    ...state,
    home: { ...state.home, mvpGrantee: draws.home?.playerId ?? "" },
    away: { ...state.away, mvpGrantee: draws.away?.playerId ?? "" },
  };

  // The report waits for both draws; `validateActa` also checks that the
  // captured touchdowns add up to the score.
  const validation = validateActa(acta, homeName, awayName);
  const ready = allowed && Boolean(draws.home && draws.away) && validation.ok;

  const submitActa = async () => {
    setSubmitError(null);
    try {
      const payload: ResultPayload = buildActaPayload(acta);
      await submitResult(detail.fixture.leagueId, detail.fixture.id, payload);
      await onSubmitted();
    } catch {
      setSubmitError(t("acta.saveError"));
      // The rival's screen may have saved it first: the refresh settles it.
      await onRefresh?.();
    }
  };

  // Saves by itself, once; a failure leaves the manual retry.
  const submitRef = useRef(submitActa);
  useEffect(() => {
    submitRef.current = submitActa;
  });
  const autoSavedRef = useRef(false);
  useEffect(() => {
    if (!ready || autoSavedRef.current) return;
    autoSavedRef.current = true;
    queueMicrotask(() => void submitRef.current());
  }, [ready]);

  return (
    <PhaseDialog label="Cierre del partido" onClose={onClose}>
      <section
        data-testid="acta-closure"
        aria-label="Cierre del acta"
        className="space-y-4 bg-background px-3.5 py-4"
      >
        {!allowed ? (
          <div
            data-testid="acta-closure-denied"
            role="alert"
            className="border border-red bg-panel px-4 py-4"
          >
            <p className="font-display text-sm font-bold text-red">Cierre no disponible</p>
            <p className="mt-1 text-sm text-slate-700">
              Solo los entrenadores participantes o el administrador de la liga
              pueden cerrar el acta de este partido.
            </p>
          </div>
        ) : (
          <>
            <header className="border border-border bg-panel px-4 py-3">
              <h2 className="font-display text-sm font-bold text-navy">Cierre del acta</h2>
              <p className="mt-1 text-xs text-slate-600">
                El acta se deriva de la captura en vivo. Cada entrenador elige 6 jugadores
                para el MVP; las tiradas pendientes y la afición son automáticas.
              </p>
              <p className="mt-2 text-[10px] font-bold uppercase tracking-[0.06em] text-slate">
                Marcador final · derivado del directo
              </p>
              <p className="font-display text-2xl font-semibold leading-none text-navy">
                {homeName} {state.home.score} <span className="text-endzone">–</span>{" "}
                {state.away.score} {awayName}
              </p>
            </header>

            <section aria-label={t("acta.step.mvp")} className="border border-border bg-panel p-3">
              <h3 className="font-display text-sm font-bold text-navy">{t("acta.step.mvp")}</h3>
              <div className="mt-2 space-y-3">
                {(ownSide === "away" ? (["away", "home"] as const) : (["home", "away"] as const)).map(
                  (side) => (
                    <ClosingMvp
                      key={side}
                      side={side}
                      teamName={side === "home" ? homeName : awayName}
                      roster={side === "home" ? homeMvpRoster : awayMvpRoster}
                      draw={draws[side]}
                      access={accessTo(side)}
                      onDraw={(players) => drawSide(side, players)}
                    />
                  ),
                )}
              </div>
            </section>

            <section className="border border-border bg-panel p-3">
              <StepRevisar
                state={acta}
                homeName={homeName}
                awayName={awayName}
                homeRoster={homeRoster}
                awayRoster={awayRoster}
                inducementCards={{
                  home: inducementsOf(detail, "home"),
                  away: inducementsOf(detail, "away"),
                }}
              />
            </section>

            <footer className="flex flex-wrap items-center justify-between gap-3 border border-border bg-panel px-4 py-3">
              <button
                type="button"
                onClick={onClose}
                className="rounded-sm border border-border px-4 py-2 text-sm font-semibold text-navy hover:bg-background"
              >
                {t("acta.close")}
              </button>
              <div className="flex flex-col items-end gap-1">
                {submitError ? (
                  <>
                    <p role="alert" className="text-sm font-semibold text-red">
                      {submitError}
                    </p>
                    <button
                      type="button"
                      onClick={() => void submitActa()}
                      className="rounded-sm bg-red px-4 py-2 text-sm font-bold text-white hover:bg-red-hover"
                    >
                      Reintentar
                    </button>
                  </>
                ) : (
                  <p role="status" className="text-[11px] font-semibold text-navy">
                    {ready
                      ? t("match.resolve.saving")
                      : "El acta se guarda sola cuando los dos equipos tengan MVP."}
                  </p>
                )}
              </div>
            </footer>
          </>
        )}
      </section>
    </PhaseDialog>
  );
}
