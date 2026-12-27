"use client";

import { useI18n } from "@/lib/i18n";
import { getInducement, inducementByDisplayName } from "@/lib/rules/inducements";
import { weatherLabel, type SummaryTFunc } from "./matchSummary";
import type { TurnSide } from "./actaTurnSides";
import type { LiveMatchEventDto, MatchDetail } from "./api";

/**
 * Acta en Vivo shell (MVA-1/MVA-2 + the MVA-3 turn-stepper half, T7 Slice A):
 * the TOP sections of `design/match-report-redesign/08-acta-en-vivo.html`,
 * data-bound on the V2 match surface:
 *   1. sticky top bar — running score line ("{home} {hs} - {as} {away}"
 *      condensed `font-display` shape) + menu button placeholder;
 *   2. subheader — live dot + "{league} • Jornada {n}" status line (S5: the
 *      league name comes from `league.name`, NEVER hardcoded), "Oficial" chip,
 *      per-team RR/bribes/score blocks, weather + referee line;
 *   3. horizontal T1-T8 turn stepper — done (✓), casualty-marked, active (+
 *      "TURNO N EN JUEGO" badge) and upcoming states. S3: when the caller
 *      passes the derived `turnSides` map, the pills tint by the OWNING
 *      team's color (home navy · away red · both/unknown slate — the side
 *      palette `actaTurnSides` derives); the casualty marker keeps its red
 *      semantics and absent/unknown sides keep the legacy state styling.
 *
 * Tokens: existing rulebook-light tokens only (AGENTS.md rule 5) — the
 * artboard's `surface-*`/`on-primary`/`error-container` palette maps onto
 * `fill-hover`/`white`/`red` opacity variants. Icons: inline Material Symbols
 * paths copied from the artboard (no icon fonts, no dependencies). The turn
 * cards, injury-roll callout and capture dock are Slices B/C — not here.
 *
 * Copy note: design-specific labels ("Oficial", "TURNO N EN JUEGO", "RR:",
 * "Soborno:", "Árbitro:", "1ª Mitad") live as Spanish literals per the
 * match-section convention (AGENTS.md rule 6); dictionary-driven strings reuse
 * the existing `match.*` keys.
 */

/** BB2025: a half is 8 team-turn rounds (T1-T8 in the stepper). */
const TURNS_PER_HALF = 8;

/** One team's line in the subheader blocks + top-bar score. */
export interface ActaTeamLine {
  name: string;
  score: number;
  /** Purchased team rerolls (`coaching.rerolls`); `null` = not resolvable. */
  rerolls: number | null;
  /** Bribes ("Sobornos") recorded for the match (inducement cart/snapshot). */
  bribes: number;
  /** Pre-match fan factor roll (kickoff `fan_factor` event): base + dice = total. */
  fanFactor?: { base: number; dice: number; total: number } | null;
  /** Inducements recorded for the match (live cart, else result snapshot). */
  inducements?: readonly { name: string; count: number }[];
}

export interface ActaSheetHeaderProps {
  /** `league.name` from data (S5) — undefined renders just the round. */
  leagueName?: string;
  round: number;
  status: "pending" | "ready" | "live" | "finished";
  half: number;
  turnNumber: number;
  home: ActaTeamLine;
  away: ActaTeamLine;
  /** BB2025 weather kind (result snapshot) or null before it is rolled. */
  weather: string | null;
  /** The d6 that produced the current weather (kickoff `weather` event). */
  weatherRoll?: number | null;
  /** Turn numbers (current half) carrying a casualty event. */
  casualtyTurns: readonly number[];
  /** Turn numbers (current half) carrying a touchdown event. */
  touchdownTurns?: readonly number[];
  /**
   * S3 tint source: the derived owning side per turn (index = turn - 1,
   * `turnSidesOf` in `actaTurnSides`). Absent → legacy state styling.
   */
  turnSides?: readonly TurnSide[];
}

export type ActaTurnState = "done" | "casualty" | "active" | "upcoming";

/**
 * The stepper state for one turn (MVA-3 stepper half): `active` only while the
 * match is live, `done` up to the reached turn once finished, `casualty`
 * supersedes `done` for rounds whose feed carries a casualty, the rest stay
 * `upcoming` (never invented as done).
 */
export function turnStateOf(
  turn: number,
  status: ActaSheetHeaderProps["status"],
  turnNumber: number,
  casualtyTurns: readonly number[],
): ActaTurnState {
  const casualty = casualtyTurns.includes(turn);
  if (status === "live") {
    if (turn === turnNumber) return "active";
    if (turn < turnNumber) return casualty ? "casualty" : "done";
    return "upcoming";
  }
  if (status === "finished") {
    if (turn <= turnNumber) return casualty ? "casualty" : "done";
    return "upcoming";
  }
  return "upcoming";
}

/** Unique, ascending turn numbers of the current half carrying a casualty. */
export function casualtyTurnsOf(
  events: readonly LiveMatchEventDto[],
  half: number,
): number[] {
  return turnsWith("casualty", events, half);
}

/** Unique, ascending turn numbers of the current half carrying a touchdown. */
export function touchdownTurnsOf(
  events: readonly LiveMatchEventDto[],
  half: number,
): number[] {
  return turnsWith("td", events, half);
}

function turnsWith(
  kind: LiveMatchEventDto["kind"],
  events: readonly LiveMatchEventDto[],
  half: number,
): number[] {
  return [
    ...new Set(
      events
        .filter((event) => event.kind === kind && event.half === half)
        .map((event) => event.turnNumber),
    ),
  ].sort((a, b) => a - b);
}

/**
 * Bribes ("Sobornos") for one side: the live inducement cart while the match
 * runs, the persisted result snapshot once reported, else 0 (never invented).
 */
export function bribesOf(
  detail: Pick<MatchDetail, "live" | "result">,
  side: "home" | "away",
): number {
  const cartItem = detail.live?.inducements?.[side]?.find((item) => item.id === "bribes");
  if (cartItem != null) return cartItem.count;
  const displayName = getInducement("bribes")?.displayName ?? "Sobornos";
  const card = detail.result?.scores[side].inducements?.cards.find(
    (entry) => entry.name === displayName || entry.name === "bribes",
  );
  return card?.count ?? 0;
}

/** Spanish thousands-dot gold formatting (100_000 → "100.000"). */
export function formatMo(amount: number): string {
  return amount.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** One inducement line (T3): «{displayName} ×{count} — {price} M.O. (máx.
 * {max})». The catalog resolves price/max by display name (the header
 * receives snapshot names, not ids); an unresolvable name degrades to the
 * plain «name ×count» line — never invent a price. */
function inducementLineLabel(item: { name: string; count: number }, t: SummaryTFunc): string {
  const entry = inducementByDisplayName(item.name) ?? getInducement(item.name);
  if (entry == null) return `${item.name} ×${item.count}`;
  const name = t(`rules.inducement.${entry.id}`);
  return t("acta.header.inducementLine", { name, count: item.count, price: formatMo(entry.price), max: entry.max });
}

/** Material Symbols path (960 grid) copied from artboard 08 — inline SVG only. */
const ICON_PATHS = {
  emblem:
    "M480-480ZM362-202 202-362q-3 38-1.5 79t7.5 73q23 7 69.5 9t84.5-1Zm96-16q59-13 106-37t82-59q34-34 58-80.5T742-500L500-742q-57 14-103 38.5T316-644q-35 35-59.5 81.5T218-458l240 240Zm-62-122-56-56 224-224 56 56-224 224Zm362-256q4-39 2.5-81t-8.5-73q-23-8-69.5-10t-84.5 2l160 162ZM310-120q-57 0-104-8.5T148-148q-11-12-19.5-60T120-314q0-119 36-220.5T258-702q66-66 169-102t223-36q58 0 104.5 8.5T812-812q11 12 19.5 60t8.5 108q0 117-36 218.5T702-258q-65 65-168 101.5T310-120Z",
  menu: "M120-240v-80h720v80H120Zm0-200v-80h720v80H120Zm0-200v-80h720v80H120Z",
  sun: "M440-800v-120h80v120h-80Zm0 760v-120h80v120h-80Zm360-400v-80h120v80H800Zm-760 0v-80h120v80H40Zm708-252-56-56 70-72 58 58-72 70ZM198-140l-58-58 72-70 56 56-70 72Zm564 0-70-72 56-56 72 70-58 58ZM212-692l-72-70 58-58 70 72-56 56Zm268 452q-100 0-170-70t-70-170q0-100 70-170t170-70q100 0 170 70t70 170q0 100-70 170t-170 70Zm0-80q67 0 113.5-46.5T640-480q0-67-46.5-113.5T480-640q-67 0-113.5 46.5T320-480q0 67 46.5 113.5T480-320Zm0-160Z",
  // American football helmet facing right: shell with ear hole, plus face mask.
  helmet:
    "M80-440c0-240 180-400 420-400 210 0 350 130 370 340H580c-40 0-70 30-70 70v60c0 30 20 50 50 60l-60 150H290c0-100-40-130-100-150-70-24-110-70-110-130Zm260 60a70 70 0 1 0 0-140 70 70 0 0 0 0 140ZM590-440h330v70H590ZM610-290h310v70H610ZM850-370h70v80h-70Z",
  // American football with its laces.
  ball:
    "M130-130c-40-160-20-390 150-550s390-190 550-150c40 160 20 390-150 550S290-90 130-130Zm230-190 40 40 60-60 40 40 40-40-40-40 40-40 40 40 40-40-40-40 60-60-40-40-60 60-40-40-40 40 40 40-40 40-40-40-40 40 40 40-60 60Z",
  check: "M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z",
} as const;

function ActaIcon({ name, className = "" }: { name: keyof typeof ICON_PATHS; className?: string }) {
  return (
    <svg
      viewBox="0 -960 960 960"
      aria-hidden="true"
      focusable="false"
      data-icon={name}
      className={className}
    >
      <path d={ICON_PATHS[name]} fill="currentColor" />
    </svg>
  );
}

function TeamBlock({ team, tone }: { team: ActaTeamLine; tone: "navy" | "red" }) {
  const { t } = useI18n();
  return (
    <div
      className={`flex items-center justify-between rounded-sm border-l-2 bg-fill-hover p-2 nocturno:min-h-[104px] nocturno:items-start nocturno:rounded-2xl nocturno:border nocturno:border-border nocturno:bg-panel nocturno:p-3 ${
        tone === "navy" ? "border-l-navy" : "border-l-red"
      }`}
    >
      <div className="min-w-0">
        <span className="block truncate text-[10px] font-bold uppercase text-slate nocturno:mb-1 nocturno:whitespace-normal nocturno:text-[13px] nocturno:leading-tight nocturno:normal-case nocturno:text-ink">{team.name}</span>
        <span className="text-[10px] font-medium text-slate-strong nocturno:text-[11px] nocturno:text-slate">
          RR: {team.rerolls ?? "—"} • {t("acta.header.bribe")}: {team.bribes}
        </span>
        {team.inducements != null && team.inducements.length > 0 ? (
          <span className="block truncate text-[10px] text-slate-strong nocturno:text-[11px] nocturno:text-slate">
            {t("acta.header.inducements")}: {team.inducements.map((item) => inducementLineLabel(item, t as SummaryTFunc)).join(", ")}
          </span>
        ) : null}
        {team.fanFactor != null ? (
          <span className="block text-[10px] text-slate-strong nocturno:text-[11px] nocturno:text-slate">
            {t("acta.header.fans")}: {team.fanFactor.base} + 🎲{team.fanFactor.dice} = <b>{team.fanFactor.total}</b>
          </span>
        ) : null}
      </div>
      <span className={`font-display text-2xl leading-none nocturno:pl-2 nocturno:text-[44px] ${tone === "navy" ? "text-navy" : "text-red"}`}>
        {team.score}
      </span>
    </div>
  );
}

function TurnChip({
  turn,
  state,
  side,
  touchdown = false,
}: {
  turn: number;
  state: ActaTurnState;
  /** A touchdown was scored on this turn (marked on played turns only). */
  touchdown?: boolean;
  /** Derived owning side (S3 tint source); undefined → legacy state styling. */
  side?: TurnSide;
}) {
  const { t } = useI18n();
  const base = "flex h-8 shrink-0 items-center justify-center rounded-sm text-[10px] font-bold nocturno:h-9 nocturno:rounded-lg";
  if (state === "done" || state === "casualty") {
    const casualty = state === "casualty";
    // S3: the check carries the OWNING side's color — home navy · away red ·
    // both/unknown slate; no derived side → the legacy navy check. Casualty
    // turns keep the red check and tile regardless of the side.
    const checkTint =
      casualty || side === "away" ? "text-red" : side === null ? "text-slate" : "text-navy";
    const label = [t("acta.header.turn", { turn }), casualty && t("acta.header.casualtyMark"), touchdown && "touchdown"]
      .filter(Boolean)
      .join(" · ");
    return (
      <li
        data-turn={turn}
        data-state={state}
        aria-label={label}
        className={`${base} relative w-8 border ${
          casualty ? "border-red/40 bg-red/10 text-red" : "border-border bg-fill-hover text-slate"
        }`}
      >
        <ActaIcon name="check" className={`size-3.5 ${checkTint}`} />
        {casualty ? (
          <span
            aria-hidden
            data-testid="turn-mark-casualty"
            className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-panel bg-red text-white"
          >
            <ActaIcon name="helmet" className="size-3" />
          </span>
        ) : null}
        {touchdown ? (
          <span
            aria-hidden
            data-testid="turn-mark-td"
            className="absolute -bottom-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-panel bg-navy text-white nocturno:bg-endzone nocturno:text-background"
          >
            <ActaIcon name="ball" className="size-3" />
          </span>
        ) : null}
      </li>
    );
  }
  if (state === "active") {
    // S3: the active pill backgrounds (and rings) by the owning side's color.
    const tint =
      side === "away"
        ? "bg-red ring-red/20"
        : side === null
          ? "bg-slate ring-slate/20"
          : "bg-navy ring-navy/20";
    return (
      <li
        data-turn={turn}
        data-state={state}
        aria-label={t("acta.header.turn", { turn })}
        className={`${base} w-9 flex-col ${tint} text-white ring-2`}
      >
        <span>T{turn}</span>
        <span aria-hidden className="mt-0.5 h-1 w-1 rounded-full bg-white" />
      </li>
    );
  }
  return (
    <li
      data-turn={turn}
      data-state={state}
      aria-label={t("acta.header.turn", { turn })}
      className={`${base} w-8 border border-border bg-background text-slate opacity-60`}
    >
      <span>T{turn}</span>
    </li>
  );
}

export function ActaSheetHeader({
  leagueName,
  round,
  status,
  half,
  turnNumber,
  home,
  away,
  weather,
  weatherRoll = null,
  casualtyTurns,
  touchdownTurns = [],
  turnSides,
}: ActaSheetHeaderProps) {
  const { t } = useI18n();
  const live = status === "live";
  const statusLine = leagueName
    ? `${leagueName} • ${t("match.jornada", { round })}`
    : t("match.jornada", { round });
  const halfLabel = t(half === 2 ? "acta.header.secondHalf" : "acta.header.firstHalf");
  const weatherText = weather ? weatherLabel(weather, t as SummaryTFunc) : t("acta.header.standard");
  const weatherRollPrefix = weatherRoll != null ? `tirada ${weatherRoll} → ` : "";
  return (
    <>
      {/* 1. Sticky top bar (artboard: fixed app bar) — score line + menu. */}
      <header
        data-testid="ui-v2-match-header"
        className="sticky top-0 z-40 flex items-center justify-between gap-2 bg-navy px-4 py-2 text-white shadow-sm nocturno:border-b nocturno:border-border nocturno:bg-background/95 nocturno:py-3 nocturno:text-ink nocturno:shadow-none nocturno:backdrop-blur"
      >
        <span className="flex min-w-0 items-center gap-2">
          <ActaIcon name="emblem" className="h-5 w-5 shrink-0" />
          <h1 className="min-w-0 line-clamp-2 leading-tight font-display text-lg uppercase tracking-wider nocturno:text-base nocturno:tracking-wide">
            {home.name} {home.score} - {away.score} {away.name}
          </h1>
        </span>
        <button
          type="button"
          aria-label={t("acta.header.openMenu")}
          className="shrink-0 rounded p-1 text-white transition-colors hover:bg-navy-hover nocturno:rounded-xl nocturno:p-2.5 nocturno:text-ink nocturno:hover:bg-fill-hover"
        >
          <ActaIcon name="menu" className="size-5" />
        </button>
      </header>

      {/* 2. Subheader — status line + team blocks + weather/referee line. */}
      <section data-testid="ui-v2-match-status" className="border-b border-border bg-panel px-4 py-2 nocturno:border-0 nocturno:bg-transparent nocturno:px-1 nocturno:pt-4">
        <div className="flex items-center justify-between pb-1 text-slate">
          <span className="flex items-center gap-1.5">
            <span className="relative flex h-2 w-2" data-live={live}>
              {live ? (
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red opacity-75 motion-reduce:animate-none" />
              ) : null}
              <span className={`relative inline-flex h-2 w-2 rounded-full ${live ? "bg-red" : "bg-slate"}`} />
            </span>
            <span className="text-[11px] font-bold uppercase tracking-wider text-ink">{statusLine}</span>
          </span>
          <span className="rounded bg-fill-hover px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-strong nocturno:rounded-full nocturno:px-2.5 nocturno:text-[11px]">
            {t("acta.header.official")}
          </span>
        </div>
        <div
          data-testid="ui-v2-match-score"
          className="mt-1 grid grid-cols-2 gap-2 border-t border-border pt-1.5 nocturno:mt-3 nocturno:gap-3 nocturno:border-0 nocturno:pt-0"
        >
          <TeamBlock team={home} tone="navy" />
          <TeamBlock team={away} tone="red" />
        </div>
        <div className="mt-1.5 text-[10px] text-slate-strong nocturno:mt-3 nocturno:text-[11px] nocturno:text-slate">
          {t("acta.header.pettyCash")}
        </div>
        <div className="mt-2 flex items-center justify-between border-t border-border pt-1.5 text-[11px] text-slate nocturno:mt-3 nocturno:rounded-2xl nocturno:border nocturno:bg-panel nocturno:px-3 nocturno:py-2.5 nocturno:text-xs">
          <span className="flex items-center gap-1">
            <ActaIcon name="sun" className="size-3.5" />
            <span>
              {halfLabel} • {t("acta.header.weather")}:{" "}
              <strong className="font-medium text-ink">
                {weatherRollPrefix}
                {weatherText}
              </strong>
            </span>
          </span>
          <span className="font-medium text-ink">{t("acta.header.referee")}: —</span>
        </div>
      </section>

      {/* 3. Horizontal turn stepper (MVA-3 half) — T1-T8, scrollable. */}
      <section
        data-testid="ui-v2-match-stepper"
        className="border-b border-border bg-panel px-4 py-2 shadow-sm nocturno:mt-3 nocturno:rounded-2xl nocturno:border nocturno:px-3 nocturno:py-3 nocturno:shadow-none"
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="font-display text-[15px] uppercase tracking-wide text-ink nocturno:text-lg">{halfLabel}</span>
          {live ? (
            <span className="acta-motion-pulse-badge flex items-center gap-1 rounded bg-navy px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white nocturno:rounded-full nocturno:px-2.5 nocturno:py-1">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red motion-reduce:animate-none" />
              {t("acta.header.turnLive", { turn: turnNumber })}
            </span>
          ) : null}
        </div>
        <ol className="no-scrollbar flex items-center gap-1.5 overflow-x-auto py-1.5 pr-1.5">
          {Array.from({ length: TURNS_PER_HALF }, (_, index) => index + 1).map((turn) => (
            <TurnChip
              key={turn}
              turn={turn}
              state={turnStateOf(turn, status, turnNumber, casualtyTurns)}
              side={turnSides?.[turn - 1]}
              touchdown={touchdownTurns.includes(turn)}
            />
          ))}
        </ol>
      </section>
    </>
  );
}
