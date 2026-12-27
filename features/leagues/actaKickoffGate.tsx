import { useI18n } from "@/lib/i18n";
import type { TFunc } from "./liveEventLabels";
import { useState } from "react";

import { DieD6 } from "@/components/DieD6";

import {
  KICKOFF_EVENTS,
  kickoffEventFor,
  type KickoffEvent,
} from "@/lib/rules/kickoffEvents";

import {
  kickoffDuelLine,
  kickoffRegisterLine,
  type ActaDemoKickoff,
} from "./actaDemoReducer";

/**
 * S3 · T4 — the kickoff gate, design C «Acta secuencial» (L29, Stitch screen
 * 18b6c19103be40ac84d6321392022231): the kickoff moment builds as sequential
 * ACTA rows — ① roll 2D6 → ② event (sum + name + verbatim effect) → ③
 * opposed duel (TÚ vs RIVAL, only on 6/7/11/12) → ④ registro — with the
 * 11-face table below and the ball-landing footnote. Shown INSTEAD of the
 * turn timeline + dock while `matchStarted && !kickoff.registered`; registering
 * stamps the rows into `state.events` and the match continues normally.
 *
 * Mobile-first (390), rulebook-light (#12225a navy / #d11938 red / #f8fafc
 * background, white square panels), inline SVG dice, Spanish. No back button,
 * no P2P/HASH/network chrome. DEMO-ONLY surface: the production server never
 * emits `kickoff` events (openspec MVT-6 forbids surfacing kickoff-table
 * events in the production feed).
 */

const BTN =
  "rounded-sm border border-navy/30 px-3 py-1.5 font-display text-xs font-bold uppercase tracking-wide text-navy hover:bg-fill-hover disabled:cursor-not-allowed disabled:opacity-40";
const PRIMARY =
  "rounded-sm bg-navy px-4 py-2 font-display text-xs font-bold uppercase tracking-wide text-white hover:bg-navy-hover disabled:cursor-not-allowed disabled:opacity-40";
const ROW =
  "border border-navy/15 bg-white px-4 py-3";
const ROW_LABEL =
  "font-display text-xs font-bold uppercase tracking-[0.16em] text-red";

export interface ActaKickoffGateProps {
  homeName: string;
  awayName: string;
  /** The KICKING side («Patea») — the other side receives. Null → undecided. */
  kicking: "home" | "away" | null;
  /** The viewing coach's side (the TÚ vs RIVAL duel buttons). */
  viewerSide: "home" | "away";
  /** The kickoff dice slice from the reducer. */
  kickoff: ActaDemoKickoff;
  /** Row ①: roll the kickoff 2D6 (two `rollD6()` in the reducer). */
  onRoll: () => void;
  /** Row ③: roll one side's opposed follow-up 1D6. */
  onRollDuel: (side: "home" | "away") => void;
  /** Row ④ / footer: stamp the rows into the acta and continue. */
  onRegister: () => void;
  /** U12 · L32: type a kickoff face by hand (1-6, or null to clear). */
  onSetDie: (die: 1 | 2, value: number | null) => void;
  /** U12 · L32: type a coach's opposed 1D6 by hand (1-6, or null). */
  onSetDuelDie: (side: "home" | "away", value: number | null) => void;
  /** U12 · L32: the table resolves the duel manually (skip the rolls). */
  onSkipDuel: () => void;
}

/** Editorial die card (the wizard's DieCard pattern): face + dice BUTTON.
 * T34 (L121): the face is the shared DieD6 (highlight default "none"); its
 * roll button carries the pinned «Tirar 1D6 · TÚ/RIVAL» names via rollLabel
 * and the trigger is withheld once recorded (U12's one-shot roll). */
function GateDie({
  label,
  value,
  dieLabel,
  recorded,
  onRoll,
}: {
  label: string;
  value: number | null;
  dieLabel: string;
  recorded: boolean;
  onRoll: () => void;
}) {
  const { t } = useI18n();
  const [rollSeq, setRollSeq] = useState(0);
  const rolled = rollSeq > 0;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="w-full font-display text-xs font-bold uppercase tracking-wide text-navy">
        {label}
      </p>
      {/* Controlled wiring (T34): the RNG/state stay with the gate and feed
          `value`; no trigger after the recorded throw (the die locks). */}
      <DieD6
        value={value}
        size={40}
        label={t("pre.die6", { label })}
        rollLabel={dieLabel}
        onRoll={
          recorded
            ? undefined
            : () => {
                setRollSeq((seq) => seq + 1);
                onRoll();
              }
        }
      />
      <span
        key={`status-${rollSeq}`}
        role="status"
        className={`font-display text-xs font-bold uppercase tracking-wide ${
          recorded ? "text-red" : "text-ink/60"
        }${rolled ? " dice-reveal" : ""}`}
      >
        {recorded ? t("pre.recorded") : t("pre.pending")}
      </span>
    </div>
  );
}

/** The per-event tie rule, verbatim in substance (6/7 highest, 11/12 lowest). */
function tieRuleText(event: KickoffEvent, t: TFunc): string {
  return event.sum === 6 || event.sum === 7
    ? t("kickoff.tieHigh")
    : t("kickoff.tieLow");
}

/**
 * U12 · L32 — manual entry: "" clears (null), 1-6 sets, anything else is
 * silently ignored (the controlled input keeps its last valid face).
 */
function parseDieInput(raw: string): number | null | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 1 && n <= 6 ? n : undefined;
}

/** One die FIELD (U12 · L32): the face glyph + a manual 1-6 entry. */
function ManualDie({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: number | null;
  disabled: boolean;
  onChange: (raw: string) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <span
        aria-hidden
        className="flex h-10 w-10 items-center justify-center border border-navy/30 bg-white font-display text-lg font-bold text-navy nocturno:rounded-xl"
      >
        {value ?? "–"}
      </span>
      <input
        type="number"
        min={1}
        max={6}
        inputMode="numeric"
        aria-label={label}
        className="w-16 border border-navy/30 bg-white px-2 py-1.5 text-center font-display text-sm font-bold text-navy disabled:opacity-40 nocturno:rounded-xl"
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

export function ActaKickoffGate({
  homeName,
  awayName,
  kicking,
  viewerSide,
  kickoff,
  onRoll,
  onRollDuel,
  onRegister,
  onSetDie,
  onSetDuelDie,
  onSkipDuel,
}: ActaKickoffGateProps) {
  const { t } = useI18n();
  const rolled = kickoff.d1 != null && kickoff.d2 != null;
  const event = rolled ? kickoffEventFor(kickoff.d1!, kickoff.d2!) : null;
  const sum = rolled ? kickoff.d1! + kickoff.d2! : null;
  const names = { home: homeName, away: awayName };
  const nameOf = (side: "home" | "away") => (side === "home" ? homeName : awayName);
  const rivalSide: "home" | "away" = viewerSide === "home" ? "away" : "home";
  // U12 · L32 — manual/automatic 2D6 + the optional per-coach duel.
  const kickoffLocked = kickoff.registered || kickoff.source === "auto";
  const canRollKickoff =
    !kickoff.registered &&
    kickoff.source !== "auto" &&
    kickoff.d1 == null &&
    kickoff.d2 == null;
  const bothDuelDiceNull =
    (kickoff.followUp?.home ?? null) == null &&
    (kickoff.followUp?.away ?? null) == null;
  const commitDie = (die: 1 | 2, raw: string): void => {
    const parsed = parseDieInput(raw);
    if (parsed !== undefined) onSetDie(die, parsed);
  };
  const commitDuelDie = (side: "home" | "away", raw: string): void => {
    const parsed = parseDieInput(raw);
    if (parsed !== undefined) onSetDuelDie(side, parsed);
  };

  return (
    <section
      aria-label={t("kickoff.title")}
      data-testid="acta-kickoff-gate"
      className="mt-4 border border-navy/20 bg-white p-4 nocturno:rounded-2xl nocturno:border-border nocturno:p-5"
    >
      {/* Header — «{t("kickoff.heading")}» + Patea/Recibe chips. */}
      <div className="border-l-2 border-red pl-3">
        <h3 className="font-display text-lg font-bold uppercase tracking-wide text-navy">
          {t("kickoff.heading")}
        </h3>
        {kicking != null ? (
          <div className="mt-2 flex flex-wrap gap-2">
            <span className="rounded-sm bg-navy px-2 py-1 font-display text-xs font-bold uppercase tracking-wide text-white">
              {t("kickoff.kicks")} · {nameOf(kicking)}
            </span>
            <span className="rounded-sm border border-red px-2 py-1 font-display text-xs font-bold uppercase tracking-wide text-red">
              {t("kickoff.receives")} · {nameOf(kicking === "home" ? "away" : "home")}
            </span>
          </div>
        ) : null}
        <p className="mt-2 text-xs text-ink">{t("rules.kickoff.intro")}</p>
      </div>

      {/* Row ① — the 2D6 roll: TWO die fields, automatic OR manual (U12 · L32). */}
      <div className={`${ROW} mt-3`}>
        <p className={ROW_LABEL}>{t("kickoff.rowRoll")}</p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <ManualDie
            label={t("kickoff.die1")}
            value={kickoff.d1}
            disabled={kickoffLocked}
            onChange={(raw) => commitDie(1, raw)}
          />
          <ManualDie
            label={t("kickoff.die2")}
            value={kickoff.d2}
            disabled={kickoffLocked}
            onChange={(raw) => commitDie(2, raw)}
          />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={BTN}
            disabled={!canRollKickoff}
            onClick={() => {
              // Real browsers never click a disabled button; the guard keeps
              // the reducer idle under synthetic events too.
              if (!canRollKickoff) return;
              onRoll();
            }}
          >
            {t("kickoff.roll2d6")}
          </button>
          <span
            role="status"
            className={`font-display text-xs font-bold uppercase tracking-wide ${
              kickoff.registered ? "text-red" : "text-ink/60"
            }`}
          >
            {kickoff.registered
              ? t("pre.recorded")
              : rolled
                ? t("kickoff.rollRecorded")
                : t("pre.pending")}
          </span>
        </div>
        <p className="mt-2 text-xs text-ink">
          {t("kickoff.rollHelp")}
        </p>
      </div>

      {rolled && event != null ? (
        <>
          {/* Row ② — the rolled event (sum + name + verbatim effect). */}
          <div className={`${ROW} mt-3`}>
            <p className={ROW_LABEL}>{t("kickoff.rowEvent")}</p>
            <p className="mt-2 font-display text-xl font-bold text-red">
              {`2D6 = ${sum}`}
            </p>
            <p className="mt-1 font-display text-lg font-bold text-navy">
              {t(`rules.kickoff.${event.id}.name`)}
            </p>
            <p className="mt-2 text-sm text-ink">{t(`rules.kickoff.${event.id}.effect`)}</p>
            {event.resolution === "manual" ? (
              <p className="mt-2 inline-block border border-red/40 px-2 py-1 text-xs font-semibold text-red">
                {t("kickoff.manual")}
              </p>
            ) : null}
            {event.resolution === "weather" ? (
              <p className="mt-2 inline-block border border-red/40 px-2 py-1 text-xs font-semibold text-red">
                {t("kickoff.newWeather")}
              </p>
            ) : null}
          </div>

          {/* Row ③ — the opposed duel (only on 6/7/11/12): OPTIONAL, and
              each coach throws (or types) their OWN 1D6 (U12 · L32). */}
          {event.resolution === "opposed" ? (
            <div className={`${ROW} mt-3`}>
              <p className={ROW_LABEL}>{t("kickoff.rowDuel")}</p>
              <p className="mt-2 text-xs text-ink">
                {t("kickoff.duelHelp")}
              </p>
              {kickoff.duelManual ? (
                <p className="mt-2 inline-block border border-red/40 px-2 py-1 text-xs font-semibold text-red">
                  {t("kickoff.duelTable")}
                </p>
              ) : (
                <>
                  <div className="mt-2">
                    <GateDie
                      label={`${t("kickoff.you")} · ${nameOf(viewerSide)}`}
                      value={kickoff.followUp?.[viewerSide] ?? null}
                      dieLabel={t("kickoff.rollYou")}
                      recorded={kickoff.followUp?.[viewerSide] != null}
                      onRoll={() => onRollDuel(viewerSide)}
                    />
                    <ManualDie
                      label={t("kickoff.dieYou")}
                      value={kickoff.followUp?.[viewerSide] ?? null}
                      disabled={kickoff.registered}
                      onChange={(raw) => commitDuelDie(viewerSide, raw)}
                    />
                  </div>
                  <div className="mt-3">
                    <GateDie
                      label={`${t("kickoff.rival")} · ${nameOf(rivalSide)}`}
                      value={kickoff.followUp?.[rivalSide] ?? null}
                      dieLabel={t("kickoff.rollRival")}
                      recorded={kickoff.followUp?.[rivalSide] != null}
                      onRoll={() => onRollDuel(rivalSide)}
                    />
                    <ManualDie
                      label={t("kickoff.dieRival")}
                      value={kickoff.followUp?.[rivalSide] ?? null}
                      disabled={kickoff.registered}
                      onChange={(raw) => commitDuelDie(rivalSide, raw)}
                    />
                  </div>
                  {bothDuelDiceNull ? (
                    <button
                      type="button"
                      className={`${BTN} mt-3`}
                      onClick={onSkipDuel}
                    >
                      {t("kickoff.duelDone")}
                    </button>
                  ) : null}
                </>
              )}
              <p className="mt-3 text-xs text-ink">{tieRuleText(event, t)}</p>
              <p className="mt-2 text-sm font-semibold text-navy">
                {kickoffDuelLine(event, kickoff.followUp, names, t)}
              </p>
            </div>
          ) : null}

          {/* Row ④ — the registro line. */}
          <div className={`${ROW} mt-3`}>
            <p className={ROW_LABEL}>{t("kickoff.rowRecord")}</p>
            <p className="mt-2 font-display text-sm font-bold text-navy">
              {kickoffRegisterLine(event, kickoff.followUp, names, t)}
            </p>
          </div>
        </>
      ) : null}

      {/* The 11-event table as chips — the rolled sum is highlighted. */}
      <div className="mt-4">
        <p className="font-display text-xs font-bold uppercase tracking-[0.16em] text-navy">
          {t("kickoff.table")}
        </p>
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {KICKOFF_EVENTS.map((face) => {
            const active = face.sum === sum;
            return (
              <li
                key={face.id}
                data-testid="kickoff-face-chip"
                data-sum={face.sum}
                className={`rounded-sm px-2 py-1 text-[11px] font-semibold ${
                  active
                    ? "bg-red text-white"
                    : "border border-navy/20 text-navy"
                }`}
              >
                {`${face.sum} · ${t(`rules.kickoff.${face.id}.name`)}`}
              </li>
            );
          })}
        </ul>
      </div>

      {/* Footnote — the ball lands AFTER the event; free reception if out. */}
      <div className="mt-4 border-t border-navy/10 pt-3">
        <p className="text-sm font-semibold text-navy">
          {t("kickoff.landing")}
        </p>
        <p className="mt-2 text-xs text-ink">{t("rules.kickoff.landing")}</p>
        <p className="mt-2 text-xs text-ink">{t("rules.kickoff.freeReception")}</p>
      </div>

      {/* Footer CTA — disabled until the 2D6 roll. */}
      <button
        type="button"
        className={`${PRIMARY} mt-4 w-full px-4 py-3 text-sm`}
        disabled={!rolled || kickoff.registered}
        onClick={() => {
          // Real browsers never click a disabled button; the guard keeps the
          // demo reducer idle under synthetic events too.
          if (!rolled || kickoff.registered) return;
          onRegister();
        }}
      >
        {t("kickoff.register")}
      </button>
    </section>
  );
}
