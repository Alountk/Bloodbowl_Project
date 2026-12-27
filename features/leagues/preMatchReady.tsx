"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/lib/i18n";
import { preMatchComplete } from "@/lib/rules/preMatch";
import {
  cartCost,
  effectiveCost,
  getInducement,
  isEligible,
  listInducements,
  maxAllowed,
  type InducementBudget,
  type InducementCartItem,
  type PersistedInducements,
} from "@/lib/rules";
import { inducementsConfirmed, resolvePrayerRoll, type SideFunds } from "@/lib/rules/inducements";
import type { LiveCommand, LiveMatchView, LiveMatchViewState, MatchTeamDetail } from "./api";
import { PreMatchKickCard, PreMatchWeatherCard } from "./PreMatchDice";

/**
 * The ready-phase steps of a real match (inducements, weather and kick-off
 * dice), shared by the classic match view and V2.
 */
/** LM-34: the per-side recorded prayer faces (`LiveMatch.prayerRolls`). */
type PrayerRolls = { home: number[]; away: number[] };
/** LM-34: `prayerRolls` is `null` while nothing was ever recorded. */
export type PrayerRollsState = PrayerRolls | null;
/** Stable empty roll list — identity is compared by the block's optimistic
 *  mirror guard, so never allocate a fresh `[]` per render. */
const NO_ROLLS: readonly number[] = [];

/**
 * LM-34/S2d: reads the `prayerRolls` field off a live view (`null` = nothing
 * recorded yet, absent = not part of this payload). The field rides the SAME
 * live-view state path as `inducements` (fixture GET + SSE frames).
 */
export function prayerRollsOf(view: unknown): PrayerRollsState {
  if (view != null && typeof view === "object" && "prayerRolls" in view) {
    return (view as { prayerRolls?: PrayerRollsState }).prayerRolls ?? null;
  }
  return null;
}

/**
 * MVT-12: the LM-33 409 body is authoritative — map EXACTLY the four failure
 * classes to their own Spanish inline messages (one message each). Any other
 * server string surfaces verbatim, never swallowed.
 */
function prayerErrorMessage(
  serverError: string,
  t: (key: string) => string,
): string {
  switch (serverError) {
    case "Invalid prayer roll":
      return t("match.prayers.errorInvalid");
    case "Duplicate prayer roll":
      return t("match.prayers.errorDuplicate");
    case "Rolls exceed purchased prayers":
      return t("match.prayers.errorExceeds");
    case "Prayer rolls already recorded":
      return t("match.prayers.errorRecorded");
    default:
      return serverError;
  }
}

/**
 * MVT-12 reveal row — mirrors the demo's T28/T30 reveal wording
 * (actaPreMatchWizard, read-only reference): the blessing's VERBATIM name +
 * effect from the `PRAYERS_OF_NUFFLE` model rows via `resolvePrayerRoll`; the
 * id-bearing rows (10-13, the SPP engine exceptions) get the «+ SPP» chip
 * while every other row carries the honest table note («este motor no lo
 * aplica»). A junk face reveals NO invented name — the honest unmodeled note.
 */
function PrayerReveal({ roll }: { roll: number }) {
  const { t } = useI18n();
  const blessing = resolvePrayerRoll(roll);
  return (
    <div className="mt-2 border-l-2 border-red pl-3">
      {blessing != null ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-black uppercase tracking-[0.16em] text-red">
              {t("match.prayers.granted")}
            </p>
            {blessing.id != null ? (
              <span className="border border-red px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wide text-red">
                {t("match.prayers.spp")}
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-lg font-bold text-navy">{t(`rules.prayer.${roll}.name`)}</p>
          <p className="text-sm text-slate-800">{t(`rules.prayer.${roll}.effect`)}</p>
          {blessing.id == null ? (
            <p className="mt-1 text-xs text-slate-600">{t("match.prayers.tableNote")}</p>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-slate-800">{t("match.prayers.unmodeled", { roll })}</p>
      )}
    </div>
  );
}

/**
 * MVT-12/S2: the ready-phase «Plegarias a Nuffle» capture block. Renders ONLY
 * when the panel side's persisted cart bought `prayers-to-nuffle` (count > 0).
 * Manual 1D16 entry only (T29 parity — coaches roll physical dice, no
 * auto-roll): ONE integer input (faces 1-16) + «Aceptar» commits the FULL new
 * rolls array (recorded + the entered face, replace-per-side) through the live
 * `recordPrayerRolls` command (LM-33). The server 409 body is authoritative:
 * each failure class maps to its own inline Spanish message and the entered
 * value stays editable after an error (never pre-validated as the only gate).
 * Success reveals the granted blessing(s) through `resolvePrayerRoll` and the
 * block locks (inputs disabled, «Tirada registrada») once every purchased roll
 * is recorded. Rulebook-light tokens only; mobile-first at 390px.
 */
function PrayerRollsBlock({
  count,
  recorded,
  submitting,
  onRecord,
}: {
  /** The purchased `prayers-to-nuffle` count of the panel's side. */
  count: number;
  /** The side's recorded faces (`prayerRolls[side]`, LM-34). */
  recorded: readonly number[];
  submitting: boolean;
  /** Commits the FULL new rolls array (recorded + the entered face). */
  onRecord: (rolls: number[]) => Promise<{ ok: boolean; error?: string }>;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Optimistic mirror of the just-committed rolls (covers a 200 echo that omits
  // the LM-34 field). The BASE identity guard is what makes it pure: the
  // mirror is trusted only while the server's `recorded` array is still the
  // exact one it was built on — the moment the server delivers ANY explicit
  // value (echo, hub frame, purchaseInducements roll alignment) the identity
  // changes and the authoritative array wins, so a later clear always sticks.
  const [optimistic, setOptimistic] = useState<{
    rolls: readonly number[];
    base: readonly number[];
  } | null>(null);
  const shown = optimistic != null && optimistic.base === recorded ? optimistic.rolls : recorded;
  const remaining = Math.max(0, count - shown.length);
  const locked = remaining === 0;
  const disabled = locked || busy || submitting;

  const accept = async () => {
    if (disabled) return;
    const raw = draft.trim();
    const face = Number(raw);
    if (raw === "" || !Number.isFinite(face)) {
      // Empty/unparseable input cannot reach the server; every NUMERIC value is
      // sent and judged by the LM-33 validation (the server stays the gate).
      setLocalError(t("match.prayers.errorInvalid"));
      return;
    }
    const next = [...shown, face];
    setBusy(true);
    setLocalError(null);
    const res = await onRecord(next);
    setBusy(false);
    if (res.ok) {
      setDraft("");
      setOptimistic({ rolls: next, base: recorded });
      return;
    }
    if (res.error != null) setLocalError(prayerErrorMessage(res.error, t));
  };

  return (
    <div data-testid="prayer-rolls" className="mt-3 border-t border-border pt-3">
      <p className="text-sm font-black uppercase tracking-wide text-navy">
        {t("match.prayers.title")}
      </p>
      {locked ? (
        <p role="status" className="mt-1 text-xs font-bold text-red">
          {t("match.prayers.recorded")}
        </p>
      ) : (
        <p className="mt-1 text-xs font-semibold text-slate-600 tabular-nums">
          {t("match.prayers.remaining", { count: remaining })}
        </p>
      )}

      {shown.map((roll, index) => (
        <PrayerReveal key={`${index}-${roll}`} roll={roll} />
      ))}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label
          htmlFor="prayer-roll-input"
          className="text-xs font-semibold text-slate-600"
        >
          {t("match.prayers.inputLabel")}
        </label>
        <input
          id="prayer-roll-input"
          type="number"
          inputMode="numeric"
          min={1}
          max={16}
          step={1}
          className="w-20 rounded border border-navy px-2 py-1.5 text-sm text-navy"
          value={draft}
          disabled={disabled}
          onChange={(event) => {
            setDraft(event.target.value);
            setLocalError(null);
          }}
        />
        <button
          type="button"
          onClick={() => void accept()}
          disabled={disabled}
          className="rounded-md bg-navy px-4 py-2 text-sm font-black uppercase tracking-wide text-white hover:bg-navy-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          {t("match.prayers.accept")}
        </button>
      </div>
      {localError != null ? (
        <p role="alert" className="mt-2 text-xs font-semibold text-red">
          {localError}
        </p>
      ) : null}
    </div>
  );
}

/**
 * IND-1..3/LM-30/S2: the ready-phase inducement purchase step. Rendered ONLY
 * for the eligible coach (the lower-TV side — `budget.side === viewerSide`)
 * while the match is `ready` and the |ΔTV| budget is positive. Shows the
 * server-derived budget, the race-filtered common catalog (effective cost per
 * the team's race, rule-gated entries excluded), add/remove against
 * `maxPerMatch`, the Σ cost + remaining budget, and a confirm that fires the
 * live `purchaseInducements` command (replace-cart semantics: the command's
 * `{id,count}[]` REPLACES the persisted cart — an existing cart renders first
 * so the coach sees what a replace would overwrite). Pending/error/success
 * feedback is a11y-exposed via the disabled button + a `role=status` line.
 * Rulebook-light tokens only; copy is Spanish (match/league convention).
 */
function InducementPurchasePanel({
  budget,
  funds,
  locked,
  raceId,
  persisted,
  prayerRolls,
  submitting,
  error,
  onPurchase,
  onFinish,
  onRecordPrayerRolls,
}: {
  /** The server-derived eligible side + |ΔTV| budget (IND-2, fixture GET). */
  budget: Extract<InducementBudget, { side: "home" | "away" }>;
  /** The viewer's funds (p. 94): the lower side shows how its petty cash adds up. */
  funds: SideFunds;
  /** The side already confirmed its inducements: the cart is read-only. */
  locked: boolean;
  /** The eligible team's race — effective costs + eligibility resolve on it. */
  raceId: string;
  /** The persisted cart of the eligible side ([] = nothing bought yet). */
  persisted: readonly InducementCartItem[];
  /** LM-34 live-view `prayerRolls` — same state path as `inducements` (S2d). */
  prayerRolls: PrayerRollsState;
  submitting: boolean;
  error: string | null;
  /** Fires the replace-cart purchase command for the eligible side. */
  onPurchase: (items: InducementCartItem[]) => void;
  /** «Terminar mis incentivos»: confirms the side and locks its cart. */
  onFinish: () => void;
  /** Commits the FULL new rolls array through `recordPrayerRolls` (LM-33). */
  onRecordPrayerRolls: (rolls: number[]) => Promise<{ ok: boolean; error?: string }>;
}) {
  const { t } = useI18n();
  // The coach's UNSAVED selection. Starts empty each time the step renders
  // (the persisted cart stays visible below until a confirm replaces it).
  const [draft, setDraft] = useState<InducementCartItem[]>([]);
  const [localError, setLocalError] = useState<string | null>(null);

  const offered = listInducements().filter((e) => isEligible(e, raceId));
  const cost = cartCost(draft, raceId);
  const overBudget = cost > budget.budget;
  const canSubmit = !submitting && !locked && draft.length > 0 && !overBudget;

  const add = (id: string) => {
    setLocalError(null);
    setDraft((current) => {
      const entry = getInducement(id);
      const line = current.find((c) => c.id === id);
      const now = line?.count ?? 0;
      if (entry == null) return current;
      if (now >= maxAllowed(entry, raceId)) {
        setLocalError(t("match.inducements.maxReached", { name: t(`rules.inducement.${entry.id}`) }));
        return current;
      }
      if (line) return current.map((c) => (c.id === id ? { ...c, count: c.count + 1 } : c));
      return [...current, { id, count: 1 }];
    });
  };
  const remove = (id: string) => {
    setLocalError(null);
    setDraft((current) =>
      current
        .map((c) => (c.id === id ? { ...c, count: c.count - 1 } : c))
        .filter((c) => c.count > 0),
    );
  };

  const shownError = error ?? localError;

  // MVT-12: the «Plegarias a Nuffle» capture block — ONLY when this side's
  // persisted cart actually bought prayers (count > 0).
  const prayerCount =
    persisted.find((c) => c.id === "prayers-to-nuffle")?.count ?? 0;

  return (
    <div data-testid="inducement-purchase" className="border-t border-red bg-background px-4 py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-sm font-black uppercase tracking-wide text-navy">
          {t("match.inducements.title")}
        </h3>
        <p className="text-xs font-bold text-slate-600 tabular-nums">
          {t("match.inducements.budget", { budget: budget.budget.toLocaleString("es-ES") })}
        </p>
      </div>

      {funds.kind === "menor" ? (
        <p className="mt-1 text-xs text-slate-600 tabular-nums">
          {t("match.inducements.breakdown", {
            delta: funds.delta.toLocaleString("es-ES"),
            rival: funds.rivalSpend.toLocaleString("es-ES"),
            treasury: funds.treasuryUsed.toLocaleString("es-ES"),
          })}
        </p>
      ) : null}

      {offered.length === 0 ? (
        <p className="mt-2 text-sm text-slate-600">{t("match.inducements.noneForRace")}</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-1">
          {offered.map((entry) => {
            const line = draft.find((c) => c.id === entry.id);
            const count = line?.count ?? 0;
            const atMax = count >= maxAllowed(entry, raceId);
            return (
              <li key={entry.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="font-semibold text-slate-800">{t(`rules.inducement.${entry.id}`)}</span>
                  <span className="ml-2 text-xs text-slate-500 tabular-nums">
                    {effectiveCost(entry, raceId).toLocaleString("es-ES")} M.O.
                  </span>
                  {count > 0 ? (
                    <span className="ml-2 text-xs font-bold text-red tabular-nums">
                      {t("match.inducements.quantity", { count, name: t(`rules.inducement.${entry.id}`) })}
                    </span>
                  ) : null}
                </span>
                <span className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={t("match.inducements.remove", { name: t(`rules.inducement.${entry.id}`) })}
                    onClick={() => remove(entry.id)}
                    disabled={count === 0 || submitting || locked}
                    className="flex h-6 w-6 items-center justify-center rounded border border-navy text-navy hover:bg-background disabled:opacity-30"
                  >
                    −
                  </button>
                  <button
                    type="button"
                    aria-label={t("match.inducements.add", { name: t(`rules.inducement.${entry.id}`) })}
                    onClick={() => add(entry.id)}
                    disabled={atMax || submitting || locked}
                    className="flex h-6 w-6 items-center justify-center rounded border border-navy bg-navy text-white hover:bg-navy-hover disabled:opacity-30"
                  >
                    +
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {persisted.length > 0 ? (
        <p className="mt-2 border-t border-border pt-2 text-xs font-semibold text-slate-600">
          {t("match.inducements.cart")}:{" "}
          {persisted
            .map((line) => {
              const entry = getInducement(line.id);
              return entry
                ? t("match.inducements.quantity", { count: line.count, name: t(`rules.inducement.${entry.id}`) })
                : line.id;
            })
            .join(" · ")}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
        <div className="text-xs text-slate-600">
          {draft.length === 0 ? (
            <p>{t("match.inducements.empty")}</p>
          ) : (
            <p className="tabular-nums">
              {t("match.inducements.spent", { budget: cost.toLocaleString("es-ES") })} ·{" "}
              {overBudget ? (
                <span role="alert" className="font-bold text-red">
                  {t("match.inducements.overBudget")}
                </span>
              ) : (
                t("match.inducements.remaining", {
                  budget: (budget.budget - cost).toLocaleString("es-ES"),
                })
              )}
            </p>
          )}
        </div>
        {locked ? null : (
          <span className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onPurchase(draft)}
              disabled={!canSubmit}
              aria-disabled={submitting ? true : undefined}
              className="rounded-md bg-navy px-4 py-2 text-sm font-black uppercase tracking-wide text-white hover:bg-navy-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              {submitting
                ? t("match.inducements.purchasing")
                : persisted.length > 0
                  ? t("match.inducements.replace")
                  : t("match.inducements.confirm")}
            </button>
            <button
              type="button"
              onClick={onFinish}
              disabled={submitting}
              className="rounded-md border border-navy px-4 py-2 text-sm font-black uppercase tracking-wide text-navy hover:bg-background disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t("match.inducements.finish")}
            </button>
          </span>
        )}
      </div>

      {locked ? (
        <p role="status" className="mt-2 text-xs font-semibold text-navy">
          {t("match.inducements.finished")}
        </p>
      ) : null}
      {submitting ? (
        <p role="status" className="mt-2 text-xs font-semibold text-slate-600">
          {t("match.inducements.purchasing")}
        </p>
      ) : null}
      {shownError ? (
        <p role="alert" className="mt-2 text-xs font-semibold text-red">
          {shownError}
        </p>
      ) : null}
      {prayerCount > 0 ? (
        <PrayerRollsBlock
          count={prayerCount}
          recorded={prayerRolls?.[budget.side] ?? NO_ROLLS}
          submitting={submitting}
          onRecord={onRecordPrayerRolls}
        />
      ) : null}
    </div>
  );
}

/** RAU-13: the per-side notice shown while a match is being set up / played
 * when a team fields Journeymen: "Faltan X jugadores — se añaden X novatos".
 * Rendered once per affected side, directly under the match header. */
export function JourneymenNotice({
  homeTeam,
  awayTeam,
}: {
  homeTeam: MatchTeamDetail;
  awayTeam: MatchTeamDetail;
}) {
  const { t } = useI18n();
  const countOf = (team: MatchTeamDetail) => {
    const journeymen = team.players.filter((p) => p.journeyman);
    const extra = journeymen.filter((p) => p.extraJourneyman).length;
    return { missing: journeymen.length - extra, extra };
  };
  const home = countOf(homeTeam);
  const away = countOf(awayTeam);
  if (home.missing + home.extra + away.missing + away.extra === 0) return null;
  return (
    <div
      data-testid="journeymen-notice"
      className="border-b border-red bg-background px-4 py-2 text-center text-sm font-bold text-red"
    >
      {home.missing > 0 ? <p>{t("match.journeymenNotice", { count: home.missing })}</p> : null}
      {home.extra > 0 ? <p>{t("match.journeymenExtraNotice", { count: home.extra })}</p> : null}
      {away.missing > 0 ? <p>{t("match.journeymenNotice", { count: away.missing })}</p> : null}
      {away.extra > 0 ? <p>{t("match.journeymenExtraNotice", { count: away.extra })}</p> : null}
    </div>
  );
}

/** Everything between both coaches consenting and `begin`. The server
 *  re-derives and enforces every gate; this is display only. */
export function usePreMatchReady({
  state,
  live,
  homeTeam,
  awayTeam,
  submitting,
  error,
  onCommand,
  onRecordPrayerRolls,
  onRefetch,
}: {
  /** The SSE-fresh state (falls back to the fixture GET before it converges). */
  state: LiveMatchViewState;
  /** The fixture GET's live row, the only carrier of the per-viewer funds. */
  live: LiveMatchView | LiveMatchViewState | null | undefined;
  homeTeam: MatchTeamDetail;
  awayTeam: MatchTeamDetail;
  submitting: boolean;
  error: string | null;
  onCommand: (cmd: LiveCommand) => Promise<void>;
  onRecordPrayerRolls: (side: "home" | "away", rolls: number[]) => Promise<{ ok: boolean; error?: string }>;
  /** Refetches the fixture GET. */
  onRefetch?: () => void;
}): { blockedReason: string | null; steps: ReactNode } {
  const { t } = useI18n();
  // LM-30/S2 (#270): one-shot refetch when the match reaches `ready`. The
  // budget is FIXTURE-GET data and the LiveMatch row is created on FIRST
  // consent, so a coach who opened the scheduled fixture (the normal flow) has
  // `live: null` and no budget — while the hub frame that flips the page to
  // ready carries status only, never `inducementBudget`. Without this second
  // GET the purchase step can never render. Skipped when the mount already
  // returned the budget, so a plain page load still costs one request.
  const readyNotified = useRef(false);
  useEffect(() => {
    if (state.status !== "ready" || readyNotified.current) return;
    readyNotified.current = true;
    if (live != null && "inducementBudget" in live && live.inducementBudget != null) return;
    onRefetch?.();
  }, [state.status, live, onRefetch]);

  // Ready-phase purchase step, in the book's order (p. 94): the HIGHER-value
  // side buys first with its own treasury; the LOWER-value side then buys with
  // Δ + the rival's confirmed spend + up to 50.000 of its own treasury, and
  // waits (message, no step) until the higher side confirms. The plan is
  // FIXTURE-GET data (`live.inducementPlan`, served per viewer — a coach only
  // gets their OWN funds); the carts and the per-side `done` flags are read from
  // the SSE-fresh state when present (they ride the purchase/confirm POST view
  // and snapshot), falling back to the fixture GET's. The server re-derives and
  // enforces everything, so this gate is display-only (never a forgery surface).
  const inducementPlan =
    live != null && "inducementPlan" in live ? live.inducementPlan ?? null : null;
  const currentCart: PersistedInducements | null =
    state.inducements ??
    (live != null && "inducements" in live ? live.inducements ?? null : null) ??
    null;
  const ownFunds: SideFunds | null = inducementPlan?.funds ?? null;
  const purchaseStepEligible =
    state.status === "ready" &&
    state.viewerSide != null &&
    ownFunds != null &&
    ownFunds.kind !== "empate";
  const higherSide = inducementPlan?.higher ?? null;
  // The viewer is the lower side and the higher side has not confirmed yet.
  const lowerWaiting =
    purchaseStepEligible &&
    higherSide != null &&
    higherSide !== state.viewerSide &&
    !inducementsConfirmed(currentCart, higherSide);
  const eligibleRaceId =
    state.viewerSide === "away"
      ? awayTeam.raceId
      : state.viewerSide === "home"
        ? homeTeam.raceId
        : null;
  const eligibleSidePersisted: InducementCartItem[] =
    currentCart != null && state.viewerSide != null ? currentCart[state.viewerSide] ?? [] : [];
  // The match only begins once the inducement step is over (p. 94): with
  // different values both sides must have confirmed (the server enforces it).
  const inducementStepOpen =
    state.status === "ready" &&
    higherSide != null &&
    !(inducementsConfirmed(currentCart, "home") && inducementsConfirmed(currentCart, "away"));
  // The weather and kick-off dice, merged like the cart above.
  const currentPreMatch =
    state.preMatch ?? (live != null && "preMatch" in live ? live.preMatch ?? null : null) ?? null;
  const beginBlockedReason = inducementStepOpen
    ? t("match.inducements.beginBlocked")
    : preMatchComplete(currentPreMatch)
      ? null
      : t("match.preMatch.beginBlocked");
  const rollPreMatch = (kind: "weather" | "kick") => (die: number) =>
    void onCommand({ type: "preMatchDie", side: state.viewerSide as "home" | "away", kind, die });
  const ownInducementsLocked =
    state.viewerSide != null && inducementsConfirmed(currentCart, state.viewerSide);
  // The petty cash grows with the rival's confirmed spend, which only the
  // fixture GET carries: refetch it once when the higher side confirms.
  const higherConfirmed = higherSide != null && inducementsConfirmed(currentCart, higherSide);
  const refetchedForHigher = useRef(false);
  useEffect(() => {
    if (!lowerWaiting && higherConfirmed && higherSide !== state.viewerSide && !refetchedForHigher.current) {
      if (ownFunds?.kind === "menor" && ownFunds.rivalSpend === 0) {
        refetchedForHigher.current = true;
        onRefetch?.();
      }
    }
  }, [lowerWaiting, higherConfirmed, higherSide, state.viewerSide, ownFunds, onRefetch]);
  const currentPrayerRolls = prayerRollsOf(state) ?? (live != null ? prayerRollsOf(live) : null) ?? null;
  const names = { home: homeTeam.name, away: awayTeam.name };

  return {
    blockedReason: beginBlockedReason,
    steps: (
    <>
    {state.status === "ready" ? (
      <PreMatchWeatherCard
        preMatch={currentPreMatch}
        names={names}
        viewerSide={state.viewerSide ?? null}
        onRoll={rollPreMatch("weather")}
        submitting={submitting}
      />
    ) : null}
    {lowerWaiting ? (
      <p
        role="status"
        data-testid="inducement-waiting"
        className="border-t border-red bg-background px-4 py-3 text-sm font-semibold text-navy"
      >
        {t("match.inducements.waitHigher")}
      </p>
    ) : purchaseStepEligible && ownFunds != null && state.viewerSide != null && eligibleRaceId != null ? (
      <InducementPurchasePanel
        budget={{ side: state.viewerSide, budget: ownFunds.potencial }}
        funds={ownFunds}
        locked={ownInducementsLocked}
        raceId={eligibleRaceId}
        persisted={eligibleSidePersisted}
        prayerRolls={currentPrayerRolls}
        submitting={submitting}
        error={error}
        onPurchase={(items) =>
          void onCommand({
            type: "purchaseInducements",
            side: state.viewerSide as "home" | "away",
            items,
          })
        }
        onFinish={() =>
          void onCommand({ type: "confirmInducements", side: state.viewerSide as "home" | "away" })
        }
        onRecordPrayerRolls={(rolls) =>
          onRecordPrayerRolls(state.viewerSide as "home" | "away", rolls)
        }
      />
    ) : null}
    {state.status === "ready" && !inducementStepOpen ? (
      <PreMatchKickCard
        preMatch={currentPreMatch}
        names={names}
        viewerSide={state.viewerSide ?? null}
        onRoll={rollPreMatch("kick")}
        onChoose={(kicking) =>
          void onCommand({ type: "chooseKicker", side: state.viewerSide as "home" | "away", kicking })
        }
        submitting={submitting}
      />
    ) : null}
    </>
    ),
  };
}
