"use client";

import { useEffect, useReducer, useRef, useState } from "react";

import type { LiveCommand, LiveMatchEventDto } from "./api";
import {
  actaDemoReducer,
  demoState,
  preMatchComplete,
  type ActaDemoKickoff,
  type ActaDemoPreMatch,
  type ActaDemoState,
  type DemoScenario,
} from "./actaDemoReducer";
import { ActaKickoffGate } from "./actaKickoffGate";
import { ActaSheetHeader, bribesOf, casualtyTurnsOf, touchdownTurnsOf } from "./actaSheetHeader";
import {
  fanFactorOf,
  inducementsOf,
  latestWeather,
  preMatchWeather,
} from "./actaPreMatch";
import {
  ActaPreMatchSection,
  type PreMatchCommit,
  type PreMatchFinance,
  type PreMatchMistakeRoll,
} from "./actaPreMatchWizard";
import {
  activePrayersFromRolls,
  type MatchActivePrayers,
} from "@/lib/rules/inducements";
import { weatherFromRoll } from "@/lib/rules/weather";
import { turnSidesOf } from "./actaTurnSides";
import { ActaTurnTimeline } from "./actaTurnTimeline";
import { LiveEventCardsActa } from "./eventCardActa";
import { ActaClosingSection } from "./actaClosure";
import { demoClosingReport } from "./actaDemoClosing";
import { LiveActionDock } from "./liveActionDock";
import { withoutLiveDead } from "./liveActionEntry";
import { MIN, PRE_MATCH_FINANCE, PRE_MATCH_LINEUP, PRE_MATCH_MISTAKES, league, liveState, matchDetail, viewer } from "./actaFlow.fixtures";

/**
 * Visual twin of the V2 live-acta flow, shared by the Storybook "Flujo
 * interactivo" story and the `/demo/partido` demo route. It MIRRORS the
 * layout of `MatchViewV2`'s `ActiveMatchBody` / `FinishedMatchBody`
 * (artboard 08) — when those change, keep this composition in sync.
 * Components here are the real ones, so design modifications show up
 * instantly. Mock ES data.
 *
 * `onSubmit` is the REAL capture pathway: the dock's guided modals and the
 * timeline's injury-roll callout fire complete `LiveCommand`s into it (the
 * demo harness feeds its reducer; the static stories keep the default no-op).
 * The detail's `live` block MIRRORS the rendered state/events so the closure
 * guards (`canCloseActa`) and its derived acta see the demo match exactly as
 * `MatchViewV2` sees the served one. `detail.result` is NEVER synthesized —
 * its consumers use unsafe optional chains.
 */
export function ActaFlow({
  state,
  nowMin = 58,
  events: eventsOverride,
  onSubmit = () => undefined,
  onCommitPreMatch = () => undefined,
  preMatch = null,
  preMatchOpen = false,
  onPreMatchOpenChange = () => undefined,
  kickoff = null,
  onRollKickoff = () => undefined,
  onRollKickoffDuel = () => undefined,
  onRegisterKickoff = () => undefined,
  onSetKickoffDie = () => undefined,
  onSetKickoffDuelDie = () => undefined,
  onSkipKickoffDuel = () => undefined,
}: {
  state: ReturnType<typeof liveState> & {
    matchStarted?: boolean;
    mvpDraws?: ActaDemoState["mvpDraws"];
    closingReport?: ActaDemoState["closingReport"];
  };
  nowMin?: number;
  /** Demo hook: overrides the fixture's events (the interactive harness). */
  events?: readonly LiveMatchEventDto[];
  /** The real command pathway (dock + timeline capture). Default: no-op. */
  onSubmit?: (cmd: LiveCommand) => Promise<void> | void;
  /** The real Fase 1 · Pre-partido capture (S5). Default: no-op. */
  onCommitPreMatch?: (commit: PreMatchCommit) => void;
  /** Fase 1 capture marks (S5). Default: none. */
  preMatch?: ActaDemoPreMatch | null;
  /** Controlled «Antes del partido» wizard modal (demo reset opens it). */
  preMatchOpen?: boolean;
  onPreMatchOpenChange?: (open: boolean) => void;
  /** S3 · T4 kickoff gate dice (design C «Acta secuencial»). Default: none
   *  (static stories render the match past kickoff). */
  kickoff?: ActaDemoKickoff | null;
  onRollKickoff?: () => void;
  onRollKickoffDuel?: (side: "home" | "away") => void;
  onRegisterKickoff?: () => void;
  /** U12 · L32 — manual kickoff entry + the optional per-coach duel. */
  onSetKickoffDie?: (die: 1 | 2, value: number | null) => void;
  onSetKickoffDuelDie?: (side: "home" | "away", value: number | null) => void;
  onSkipKickoffDuel?: () => void;
}) {
  const fixture = matchDetail();
  const events = eventsOverride ?? fixture.live?.events ?? [];
  const detail = matchDetail({
    live: { ...state, events: [...events] },
  });
  const now = state.startedAt != null ? state.startedAt + nowMin * MIN : 0;
  const finished = state.status === "finished";
  // Each perspective closes as its own coach (the home coach also owns the
  // demo league, so they can pick for an absent rival).
  const closureViewer =
    state.viewerSide === "away"
      ? { ...viewer, id: detail.fixture.awayOwner?.id }
      : viewer;
  // S6: the in-game capture bar renders only when the match has really
  // started. Fixture presets (and old saved states without the flag) are
  // matches underway; a fresh pre-match hides the bar until every mark of
  // the «Antes del partido» sequence is captured on BOTH sides.
  const matchStarted =
    (state.matchStarted ?? true) || preMatchComplete(preMatch);
  // T9 · L39: the kickoff gate is OUT of the demo flow — the reducer
  // resolves the initial kick EXTERNALLY at the receiver confirm (the same
  // commit that starts the match flips `kickoff.registered`), so this pending
  // window can never open. The gate wiring below stays as reversible
  // infrastructure (S3 · T4, design C «Acta secuencial»).
  const kickoffPending = matchStarted && kickoff != null && !kickoff.registered;
  // S3 · T4 (demo-only, MVT-6): the registered kickoff rows render on their
  // own ACTA block (design C «Acta secuencial») via the real acta cards. The
  // shared display filter (lib/liveMatch `isDisplayEvent`) deliberately drops
  // unknown kinds from the turn timeline — a production-feed guard (D23) that
  // stays untouched; the production server never emits `kickoff` anyway.
  const kickoffRows = events.filter((event) => event.kind === "kickoff");
  const weatherNow = latestWeather(events, detail.result?.weather ?? null);
  const mistakeRolls = mistakeRollsOf(events);
  const weatherRolled = preMatchWeather(events);
  const homePool = withoutLiveDead(detail.homeTeam.players, "home", events);
  const awayPool = withoutLiveDead(detail.awayTeam.players, "away", events);
  // T28 (L92): the pre-match «Plegarias a Nuffle» rolls become the team's
  // active blessings — the SPP context every acta card consumes.
  const activePrayers: MatchActivePrayers = {
    home: activePrayersFromRolls(preMatch?.prayerRolls?.home ?? []),
    away: activePrayersFromRolls(preMatch?.prayerRolls?.away ?? []),
  };

  return (
    <div data-surface="match" className="w-full px-4 pb-32 sm:px-6">
      <div className="mx-auto w-full max-w-2xl">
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
        {matchStarted ? (
          <h2 className="mt-4 text-lg font-bold text-navy">Partido</h2>
        ) : null}
        {kickoff != null && kickoffPending ? (
          <ActaKickoffGate
            homeName={detail.homeTeam.name}
            awayName={detail.awayTeam.name}
            kicking={preMatch?.kicking ?? null}
            viewerSide={state.viewerSide ?? "home"}
            kickoff={kickoff}
            onRoll={onRollKickoff}
            onRollDuel={onRollKickoffDuel}
            onRegister={onRegisterKickoff}
            onSetDie={onSetKickoffDie}
            onSetDuelDie={onSetKickoffDuelDie}
            onSkipDuel={onSkipKickoffDuel}
          />
        ) : null}
        {matchStarted && !kickoffPending && kickoffRows.length > 0 ? (
          <div className="bg-background">
            <LiveEventCardsActa
              events={kickoffRows}
              startedAt={state.startedAt}
              homeTeam={detail.homeTeam}
              awayTeam={detail.awayTeam}
              now={now}
              activePrayers={activePrayers}
            />
          </div>
        ) : null}
        {finished ? (
          <ActaClosingSection
            detail={detail}
            league={league}
            viewer={closureViewer}
            report={state.closingReport ?? null}
            onRefresh={() => undefined}
            onSigned={() => undefined}
          />
        ) : null}
        {matchStarted && !kickoffPending && events.length > 0 ? (
          <div className="bg-background">
            <ActaTurnTimeline
              events={events}
              homeTeam={detail.homeTeam}
              awayTeam={detail.awayTeam}
              startedAt={state.startedAt}
              now={now}
              active={state}
              viewerSide={state.viewerSide}
              activePrayers={activePrayers}
              {...(finished ? {} : { onSubmit })}
            />
          </div>
        ) : null}
        {finished ? null : kickoffPending ? null : (
          <>
            {/* DEPRECATED (2026-11-13): the "Solicitar turno" request-turn row is
                GONE from the view — requesting the turn is pointless when both
                players share a table (face-to-face). The whole requestTurn flow
                behind it is marked @deprecated in code (api.ts action,
                rivalRequestsTurn nudge, MatchView/MatchViewV2 buttons,
                liveEventLabels case). */}
            <LiveActionDock
              variant="acta"
              matchStarted={matchStarted}
              viewerSide={state.viewerSide}
              activeSide={state.activeSide}
              status={state.status}
              roster={
                state.viewerSide === "away" ? awayPool : homePool
              }
              opponentRoster={
                state.viewerSide === "away" ? homePool : awayPool
              }
              rosterRaceId={
                state.viewerSide === "away"
                  ? detail.awayTeam.raceId
                  : detail.homeTeam.raceId
              }
              opponentRaceId={
                state.viewerSide === "away"
                  ? detail.homeTeam.raceId
                  : detail.awayTeam.raceId
              }
              onSubmit={async (cmd) => {
                await onSubmit(cmd);
              }}
            />
          </>
        )}
        {/* The chronology reads newest-first, so the pre-match — the first
            thing that happens — closes it at the very bottom. */}
        <ActaPreMatchSection
          homeName={detail.homeTeam.name}
          awayName={detail.awayTeam.name}
          homeBase={DEMO_FAN_BASES.home}
          awayBase={DEMO_FAN_BASES.away}
          viewerSide={state.viewerSide ?? "home"}
          finance={financeAfterMistakes(PRE_MATCH_FINANCE, mistakeRolls)}
          lineup={PRE_MATCH_LINEUP}
          mistakes={PRE_MATCH_MISTAKES}
          open={preMatchOpen}
          onOpenChange={onPreMatchOpenChange}
          snapshot={{
            fans: {
              home: fanFactorOf(events, "home"),
              away: fanFactorOf(events, "away"),
            },
            weather:
              weatherRolled != null
                ? {
                    roll: weatherRolled.roll,
                    value:
                      weatherRolled.value ??
                      weatherFromRoll(weatherRolled.roll).kind,
                  }
                : null,
            weatherDice: preMatch?.weatherDice ?? { home: null, away: null },
            inducements: state.inducements ?? { home: [], away: [] },
            inducementsDone: preMatch?.inducementsDone ?? {
              home: false,
              away: false,
            },
            kickDice: preMatch?.kickDice ?? { home: null, away: null },
            // A scenario (no live capture) is a match whose earlier steps — the
            // line-up check included — were already done.
            mistakeRolls,
            mistakesDone:
              preMatch == null ? { home: true, away: true } : preMatch.mistakesDone,
            playersChecked: preMatch == null ? { home: true, away: true } : preMatch.playersChecked,
            prayerRolls: preMatch?.prayerRolls,
            kicking: preMatch?.kicking ?? null,
          }}
          onCommit={onCommitPreMatch}
        />
        {/* Spacer so the fixed dock never covers the tail of the page. */}
        {!finished && !kickoffPending ? (
          <div aria-hidden className="h-20" />
        ) : null}
      </div>
    </div>
  );
}

/** Scenario quick-jumps + the flow buttons, all over the reducer. */
const SCENARIOS: ReadonlyArray<{ key: DemoScenario; label: string }> = [
  { key: "inicio", label: "Inicio" },
  { key: "primer-tercio", label: "1T · turno 3" },
  { key: "segundo-tercio", label: "2T · turno 5" },
  { key: "finalizado", label: "Finalizado" },
];

/** Demo rosters' dedicated-fans attribute (the +N in the attendance roll). */
/** Each side's resolved Expensive Mistake, read from the acta events. */
function mistakeRollsOf(events: readonly LiveMatchEventDto[]): {
  home: PreMatchMistakeRoll | null;
  away: PreMatchMistakeRoll | null;
} {
  const pick = (side: "home" | "away"): PreMatchMistakeRoll | null => {
    const event = events.find((e) => e.kind === "expensive_mistake" && e.side === side);
    const p = event?.payload as Record<string, unknown> | undefined;
    if (!p || typeof p.roll !== "number" || typeof p.outcome !== "string") return null;
    return {
      roll: p.roll,
      outcome: p.outcome,
      amountLost: Number(p.amountLost ?? 0),
      treasuryBefore: Number(p.treasuryBefore ?? 0),
      treasuryAfter: Number(p.treasuryAfter ?? 0),
    };
  };
  return { home: pick("home"), away: pick("away") };
}

/** The finance the inducement step works with: the treasury after the mistake. */
function financeAfterMistakes(
  finance: PreMatchFinance,
  rolls: { home: PreMatchMistakeRoll | null; away: PreMatchMistakeRoll | null },
): PreMatchFinance {
  const adjust = (side: "home" | "away") => ({
    ...finance[side],
    treasury: rolls[side]?.treasuryAfter ?? finance[side].treasury,
  });
  return { home: adjust("home"), away: adjust("away") };
}

const DEMO_FAN_BASES = { home: 4, away: 3 } as const;

/**
 * localStorage persistence: one versioned blob, `bb-demo-partido` v5 (the v4
 * save contract is intentionally invalidated — T9 took the kickoff OUT of the
 * flow per L39: a v4 save stuck at the kickoff gate would re-open it).
 */
const STORAGE_KEY = "bb-demo-partido";
const STORAGE_VERSION = 5;

/**
 * Interactive DUAL-VIEW demo sandbox driven by the pure `actaDemoReducer`
 * (no network): two rival coach perspectives over ONE shared match state,
 * switched manually ("Ver como:") or auto-followed turn by turn ("Seguir al
 * turno activo"). The REAL `LiveActionDock`/timeline capture lands in the
 * reducer via `submitCommand`; the state persists to localStorage (v5) so an
 * iteration survives a reload, and "Restablecer" replays from the pre-match
 * sequence.
 * Deterministic by design: no `Date.now()`, no `Math.random()` — the fetch
 * shim and localStorage are runtime concerns only.
 */
export function ActaDemoHarness({
  label = "Demo · datos simulados",
}: {
  /** Banner text; the Storybook story keeps its own phase label. */
  label?: string;
}) {
  const [state, dispatch] = useReducer(actaDemoReducer, demoState("inicio"));
  const [preMatchOpen, setPreMatchOpen] = useState(false);
  const detail = matchDetail();

  // Pristine first-render state: the persistence effect below never rewrites
  // storage with it, so a saved match is always read before any write (Strict
  // Mode's setup→cleanup→setup effect re-run included) and a genuine no-op
  // action (reducer returns the same state object) is never saved.
  const initialStateRef = useRef(state);

  // Latest viewer side for the closure shim (installed once on mount).
  const viewerSideRef = useRef(state.viewerSide);
  useEffect(() => {
    viewerSideRef.current = state.viewerSide;
  }, [state.viewerSide]);
  // The shim's die follows the event counter, so the demo stays deterministic.
  const nextSeqRef = useRef(state.nextSeq);
  useEffect(() => {
    nextSeqRef.current = state.nextSeq;
  }, [state.nextSeq]);

  // 1) Hydrate a saved demo match — client-only (SSR never reads storage).
  // Version mismatch, parse failure or a foreign shape silently keeps the
  // initial state. MUST run before the persistence effect below.
  useEffect(() => {
    try {
      const parsed = JSON.parse(
        window.localStorage.getItem(STORAGE_KEY) ?? "null",
      ) as { v?: unknown; state?: unknown } | null;
      const saved = parsed?.state as Partial<ActaDemoState> | null | undefined;
      if (
        parsed?.v === STORAGE_VERSION &&
        saved != null &&
        Array.isArray(saved.events) &&
        typeof saved.status === "string"
      ) {
        dispatch({ type: "hydrate", saved: saved as ActaDemoState });
      }
    } catch {
      // Corrupt or unavailable storage: keep the initial state.
    }
  }, []);

  // 2) Persist every state change as `{ v: 5, state }` (the pristine initial
  // state is never written — see `initialStateRef`).
  useEffect(() => {
    if (state === initialStateRef.current) return;
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ v: STORAGE_VERSION, state }),
      );
    } catch {
      // Storage full/unavailable: the demo keeps working in memory.
    }
  }, [state]);

  // 3) DEMO-ONLY save shim: the real closure form's `submitResult` POSTs
  // /api/leagues/{leagueId}/fixtures/{fixtureId}/result. For the DEMO fixture
  // that request resolves here with a 200 `{ status: "played" }` (ActaClosure
  // only awaits the outcome — `readJson` needs `ok` + parseable JSON) and
  // never hits the network. The interception is also the seam that records
  // the single acta submitter (`submitClosure`, V2 has no handshake) so the
  // chrome can hide the closure — mirroring MatchViewV2 hiding it once
  // `detail.result` exists. Every other request passes through untouched; the
  // original fetch is restored on unmount.
  useEffect(() => {
    const demoFixture = matchDetail().fixture;
    const demoBase = `/api/leagues/${encodeURIComponent(demoFixture.leagueId)}/fixtures/${encodeURIComponent(demoFixture.id)}`;
    const demoUrl = `${demoBase}/result`;
    const original = window.fetch;
    window.fetch = (input, init): Promise<Response> => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const requestMethod =
        typeof input === "string" ? undefined : "method" in input ? input.method : undefined;
      const method = (init?.method ?? requestMethod ?? "GET").toUpperCase();
      if (method === "POST" && url === `${demoBase}/live`) {
        const command = JSON.parse(String(init?.body ?? "{}")) as {
          type?: string;
          side: "home" | "away";
          players: string[];
        };
        if (command.type === "drawMvp") {
          const roll = ((nextSeqRef.current + (command.side === "home" ? 0 : 3)) % 6) + 1;
          const draw = { playerId: command.players[roll - 1], roll };
          dispatch({
            type: "recordMvpDraw",
            side: command.side,
            draw,
            players: command.players,
          });
          return Promise.resolve(Response.json({ draw, mvp: null }, { status: 200 }));
        }
      }
      if (method === "POST" && url === demoUrl) {
        dispatch({
          type: "submitClosure",
          side: viewerSideRef.current ?? "home",
          report: demoClosingReport(JSON.parse(String(init?.body)), DEMO_FAN_BASES),
        });
        return Promise.resolve(
          Response.json({ status: "played" }, { status: 200 }),
        );
      }
      return original.call(window, input, init);
    };
    return () => {
      window.fetch = original;
    };
  }, [dispatch]);

  const buttonClass =
    "rounded-md border border-navy px-3 py-1.5 text-sm font-semibold text-navy hover:bg-background";

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 bg-white px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-navy">
          {label}
        </p>

        {/* Dual-view perspective: the two REAL rival coaches over one state. */}
        <div
          role="group"
          aria-label="Ver como:"
          className="flex items-center gap-2"
        >
          <span className="text-xs font-semibold uppercase tracking-wide text-slate">
            Ver como:
          </span>
          <div className="inline-flex overflow-hidden rounded-md border border-navy">
            <button
              type="button"
              aria-pressed={state.viewerSide === "home"}
              onClick={() =>
                dispatch({ type: "switchPerspective", side: "home" })
              }
              className={`px-3 py-1.5 text-sm font-semibold ${
                state.viewerSide === "home"
                  ? "bg-navy text-white"
                  : "text-navy hover:bg-background"
              }`}
            >
              {detail.homeTeam.name}
            </button>
            <button
              type="button"
              aria-pressed={state.viewerSide === "away"}
              onClick={() =>
                dispatch({ type: "switchPerspective", side: "away" })
              }
              className={`px-3 py-1.5 text-sm font-semibold ${
                state.viewerSide === "away"
                  ? "bg-navy text-white"
                  : "text-navy hover:bg-background"
              }`}
            >
              {detail.awayTeam.name}
            </button>
          </div>
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              dispatch({ type: "reset", scenario: "inicio" });
              setPreMatchOpen(true);
            }}
          >
            Restablecer
          </button>
        </div>

        {/* Single-submitter banner (acta V2: no two-sided handshake) — parent
            gating mirroring MatchViewV2, which drops its closure banner once
            `detail.result` exists (the demo never synthesizes a result). */}
        {state.submittedBy != null ? (
          <p
            role="status"
            className="rounded-md border border-red px-3 py-1.5 text-xs font-semibold text-red"
          >
            Resultado reportado por{" "}
            {state.submittedBy === "home"
              ? detail.homeTeam.name
              : detail.awayTeam.name}
          </p>
        ) : null}
      </div>
      <ActaFlow
        preMatchOpen={preMatchOpen}
        onPreMatchOpenChange={setPreMatchOpen}
        state={state}
        events={state.events}
        nowMin={state.status === "finished" ? 92 : 58}
        onSubmit={(cmd) => dispatch({ type: "submitCommand", command: cmd })}
        onCommitPreMatch={(commit) =>
          dispatch({ type: "commitPreMatch", commit })
        }
        preMatch={state.preMatch}
        kickoff={state.kickoff}
        onRollKickoff={() => dispatch({ type: "rollKickoff" })}
        onRollKickoffDuel={(side) =>
          dispatch({ type: "rollKickoffDuel", side })
        }
        onRegisterKickoff={() => dispatch({ type: "registerKickoff" })}
        onSetKickoffDie={(die, value) =>
          dispatch({ type: "setKickoffDie", die, value })
        }
        onSetKickoffDuelDie={(side, value) =>
          dispatch({ type: "setKickoffDuelDie", side, value })
        }
        onSkipKickoffDuel={() => dispatch({ type: "skipKickoffDuel" })}
      />
    </div>
  );
}
