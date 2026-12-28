import { useI18n } from "@/lib/i18n";
import type { TFunc } from "./liveEventLabels";
import { weatherLabel } from "./matchSummary";
import { inducementLabel } from "@/lib/i18n/rulebook";
import { Fragment, useState, type ReactNode } from "react";

import { DieD6 } from "@/components/DieD6";
import { DieD16 } from "@/components/DieD16";
import { rollD3, rollD6, rollD16 } from "@/lib/random";
import {
  displayNameOf,
  fundsForSide,
  getInducement,
  getStarPlayer,
  INDUCEMENT_CATEGORIES,
  isEligible,
  listInducements,
  cartCost,
  effectiveCost,
  maxAllowed,
  resolvePrayerRoll,
  STAR_MAX_PER_MATCH,
  type InducementCartItem,
  type InducementEntry,
  type PersistedInducements,
  type RuleId,
  type SideFunds,
} from "@/lib/rules/inducements";
import { STAR_PLAYERS, type StarPlayer } from "@/lib/rules/starPlayers";
import { weatherFromRoll } from "@/lib/rules/weather";
import { getRaceById } from "@/features/teams/data/races";
import { MIN_PLAYERS } from "@/features/teams/roster";
import { journeymenValue, linemanPositionalOf } from "@/lib/journeymen";

import type { FanFactorLine } from "./actaPreMatch";
import { sideCompleteOf } from "./actaDemoReducer";
import { formatMo } from "./actaSheetHeader";

export interface PreMatchWeather {
  /** The 2D6 sum (one 1D6 per coach). */
  roll: number;
  /** The weather kind resolved from the roll (lib/rules/weather). */
  value: string;
}

export interface ActaPreMatchSnapshot {
  /** Confirmed fan lines per side (derived acta feed). */
  fans: { home: FanFactorLine | null; away: FanFactorLine | null };
  /** Resolved weather (both dice confirmed), else null. */
  weather: PreMatchWeather | null;
  /** Per-side confirmed weather dice (capture progress). */
  weatherDice: { home: number | null; away: number | null };
  /** Confirmed inducement carts per side. */
  inducements: PersistedInducements;
  /** Per-side inducement confirmation. */
  inducementsDone: { home: boolean; away: boolean };
  /** Per-side confirmed kick dice (the opposed 1D6). */
  kickDice: { home: number | null; away: number | null };
  /** T28 («Plegarias a Nuffle», L92): the per-side kept 1D16 prayer rolls
   *  (one per «Plegaria a Nuffle» bought). Optional — a pre-T28 snapshot
   *  carries none and renders exactly as before. */
  prayerRolls?: { home: number[]; away: number[] };
  /** Winner's decision: who kicks. */
  kicking: "home" | "away" | null;
  /** Per-side confirmation of the «Los Jugadores» line-up check (R0). Optional:
   *  a snapshot without it renders the sequence exactly as before. */
  playersChecked?: { home: boolean; away: boolean };
  /** Each side's resolved Expensive Mistake (derived from the acta events). */
  mistakeRolls?: { home: PreMatchMistakeRoll | null; away: PreMatchMistakeRoll | null };
  /** Per-side confirmation of the «Errores costosos» step (a side that does not
   *  roll confirms with no die). Optional like `playersChecked`. */
  mistakesDone?: { home: boolean; away: boolean };
}

/** One side's resolved Expensive Mistake: what the 1D6 gave and what it cost. */
export interface PreMatchMistakeRoll {
  roll: number;
  /** `crisis-evaded` | `minor-incident` | `serious-incident` | `catastrophe`. */
  outcome: string;
  amountLost: number;
  treasuryBefore: number;
  treasuryAfter: number;
}

export type PreMatchCommit =
  | { step: "players"; side: "home" | "away" }
  | { step: "expensiveMistake"; side: "home" | "away"; die: number | null }
  | { step: "fanRoll"; side: "home" | "away"; line: FanFactorLine }
  | { step: "weatherRoll"; side: "home" | "away"; die: number }
  | { step: "inducements"; side: "home" | "away"; items: InducementCartItem[] }
  | { step: "prayersRoll"; side: "home" | "away"; roll: number }
  | { step: "kickRoll"; side: "home" | "away"; die: number }
  | { step: "kickTie" }
  | { step: "kicking"; kicking: "home" | "away" };

/** One side's money facts for the §D inducement budget (S8 · U9). */
export interface PreMatchFinanceSide {
  /** Team value (VAE) in M.O. */
  value: number;
  /** Treasury in M.O.; null when the server withholds it (a rival's). */
  treasury: number | null;
  /** Roster race id — IND-5 eligibility resolves against it. */
  raceId: string;
}

export interface PreMatchFinance {
  home: PreMatchFinanceSide;
  away: PreMatchFinanceSide;
}

/** The line-up facts of one side for the «Los Jugadores» check (rulebook p. 94). */
export interface PreMatchLineupSide {
  /** Players able to play: alive and not out for this match. */
  available: number;
}

/** One side's Expensive Mistake facts (Tourplay-style: rolled at the match
 * start, only after the team has played and with at least 100.000 M.O.). */
export interface PreMatchMistakeSide {
  treasury: number;
  /** Why this side does not roll, or null when it rolls. */
  skip: "treasury" | "first-match" | null;
}

export interface PreMatchMistakes {
  home: PreMatchMistakeSide;
  away: PreMatchMistakeSide;
}

/** Per-side line-up. Optional on the wizard: absent = no line-up step. */
export interface PreMatchLineup {
  home: PreMatchLineupSide;
  away: PreMatchLineupSide;
}

export interface ActaPreMatchCaptureProps {
  /** Expensive Mistake facts per side; when given, «Errores costosos» runs at
   *  the match start (user decision D1: after a played match, never before). */
  mistakes?: PreMatchMistakes;
  /** The line-up per side; when given, «Los Jugadores» opens the sequence and
   *  completes the team with journeymen up to 11 (R0, rulebook p. 94). */
  lineup?: PreMatchLineup;
  homeName: string;
  awayName: string;
  /** Dedicated-fans attribute per side (the +N in the attendance roll). */
  homeBase: number;
  awayBase: number;
  /** Which coach is viewing: the capture shows ONLY this side. */
  viewerSide: "home" | "away";
  /** VAE + treasury + race per side (S8 §D money panel + IND-5 gates). */
  finance: PreMatchFinance;
  snapshot: ActaPreMatchSnapshot;
  onCommit: (commit: PreMatchCommit) => void;
  /** A real match: the server rejects star players, and kick dice while either
   *  cart is open. */
  serverRules?: boolean;
  /** Injectable dice (auto roll); defaults to the real dice in lib/random.
   *  T29 (L95): the «Plegarias a Nuffle» reveal step is the ONE MANUAL roll of
   *  this part (the coach throws the real 1D16) — no die button rides here.
   *  T30 (L98): `d16` feeds ONLY the optional «{t("pre.prayer.auto")}» button that
   *  FILLS the manual input before «Aceptar» (manual stays the main path). */
  dice?: { d3: () => number; d6: () => number; d16?: () => number };
}

/**
 * S6 · Modal wizard «Antes del partido» (design «Opción 5 · Editorial
 * Minimalista», Stitch screen b021a39ac4dc47dc9b856786bb5f58e6).
 *
 * Contract (user, 2026-11-13): the pre-match capture is a MODAL that shows
 * ONE step at a time («las steps no deberian verse de golpe, deberia ir por
 * pasos»); the automatic roll is a DICE BUTTON — clicking it rolls and
 * records the result directly («si le dan hara una tirada automatica y la
 * apuntara directamente, en vez de tener lo que tenemos ahora»), replacing
 * the Manual/Auto toggle; the die button is the ONLY entry for rolls — there
 * is no manual field (S7.2) — EXCEPT the T29 «Plegarias a Nuffle» reveal step
 * (L95): the prayer roll is the ONE manual entry of the sequence (the coach
 * throws the real dice, types the 1-16 result and «Aceptar» locks it; T30/L98
 * adds an optional «{t("pre.prayer.auto")}» that FILLS the input before «Aceptar» —
 * manual remains the main path);
 * after the LAST step the modal closes and
 * everything derives into
 * the acta («todo saldra como debiera (en la informacion de arriba y
 * abajo)»). Capture stays PER SIDE (S2c): the coach records only their own
 * rolls; the rival appears read-only, confirmed facts only.
 */

export interface ActaPreMatchWizardProps extends ActaPreMatchCaptureProps {
  /** Renders nothing while closed. */
  open: boolean;
  /** «Cerrar» — close without finishing. */
  onDismiss: () => void;
  /** «Finalizar» — the last step is done; the parent closes and derives. */
  onFinish: () => void;
}

type Side = "home" | "away";

/** The four rulebook steps — plus the T28 reveal step, inserted right after
 *  Incentivos ONLY when the coach bought «Plegarias a Nuffle» (>0). */
const STEPS = [
  { id: "fans", next: "pre.next.weather" },
  { id: "weather", next: "pre.next.inducements" },
  { id: "inducements", next: "pre.next.kicking" },
  { id: "kicking", next: "pre.next.finish" },
] as const;

/** R0 — the first step of every match: check the 11 available players. */
const PLAYERS_STEP = {
  id: "players",
  next: "pre.next.fans",
} as const;

/** Expensive Mistakes: rolled when the match starts (D1), before anything is bought. */
const MISTAKES_STEP = {
  id: "mistakes",
  next: "pre.next.fans",
} as const;

const PRAYERS_STEP = {
  id: "prayers",
  next: "pre.next.kicking",
} as const;


/* ─── T28/T30 · «Plegarias a Nuffle» reveal copy ─────────────────────────
 *
 * The reveal shows the blessing's VERBATIM name + effect (both live in the
 * model rows of `PRAYERS_OF_NUFFLE`, transcribed from the scanned rulebook
 * page 151 — T30, L98: FULL detail visible for every blessing). The engine
 * rows (10-13, the `id`-bearing ones) get the «+ SPP» chip; every other row
 * carries the honest note «{t("pre.prayer.tableEffect")}». A roll
 * outside 1-16 (junk data only — the input clamps) reveals NO name: an
 * honest manual fallback, never invented.
 */

/** One roll's short label — the blessing's verbatim name, or an honest note
 *  for junk values (never invented). */
function prayerLabel(roll: number, t: TFunc): string {
  return resolvePrayerRoll(roll) != null
    ? t(`rules.prayer.${roll}.name`)
    : t("pre.prayerUnknown", { roll });
}

/** T29 · the persisted rolls seed the MANUAL slots in order (hydration keeps
 *  accepted rolls LOCKED); the slots beyond stay empty = editable. */
function seededPrayerSlots(persisted?: {
  home: number[];
  away: number[];
}): { home: (number | null)[]; away: (number | null)[] } {
  return {
    home: [...(persisted?.home ?? [])],
    away: [...(persisted?.away ?? [])],
  };
}

const BTN =
  "rounded-sm border border-navy/30 px-3 py-1.5 font-display text-xs font-bold uppercase tracking-wide text-navy hover:bg-fill-hover disabled:cursor-not-allowed disabled:opacity-40";
const PRIMARY =
  "rounded-sm bg-navy px-4 py-2 font-display text-xs font-bold uppercase tracking-wide text-white hover:bg-navy-hover disabled:cursor-not-allowed disabled:opacity-40";
/** Official BB2025 weather table; the resolved row is marked. Names come from
 *  `weatherFromRoll`, so the table cannot drift from the applied weather. */
const WEATHER_ROWS: { min: number; max: number; effect: string }[] = [
  { min: 2, max: 2, effect: "pre.weather.effect.2" },
  { min: 3, max: 3, effect: "pre.weather.effect.3" },
  { min: 4, max: 10, effect: "pre.weather.effect.4" },
  { min: 11, max: 11, effect: "pre.weather.effect.11" },
  { min: 12, max: 12, effect: "pre.weather.effect.12" },
];

function WeatherTable({ sum }: { sum: number | null }) {
  const { t } = useI18n();
  return (
    <table
      aria-label={t("pre.weatherTable")}
      className="mt-3 w-full border-collapse text-left text-xs text-ink"
    >
      <thead>
        <tr className="border-b border-navy/20 font-display uppercase tracking-wide text-navy">
          <th className="py-1 pr-2 font-bold">2D6</th>
          <th className="py-1 pr-2 font-bold">{t("pre.weather")}</th>
          <th className="py-1 text-right font-bold">{t("pre.modifier")}</th>
        </tr>
      </thead>
      <tbody>
        {WEATHER_ROWS.map(({ min, max, effect }) => {
          const active = sum != null && sum >= min && sum <= max;
          return (
            <tr
              key={min}
              aria-current={active ? "true" : undefined}
              className={
                active ? "border-b border-navy/10 bg-red text-white" : "border-b border-navy/10"
              }
            >
              <td className="py-1 pr-2 font-display font-bold">
                {min === max ? min : `${min} – ${max}`}
              </td>
              <td className="py-1 pr-2">{weatherLabel(weatherFromRoll(min).kind, t)}</td>
              <td className="py-1 text-right">{t(effect)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Editorial die card: face + dice BUTTON (roll records directly) with the
 * roll animation — LOCKED once recorded: a finished roll never re-rolls (the
 * only re-roll path is the kick tie's «{t("pre.reroll")}»).
 *
 * T34 (L121) + T35 (L124): the die FACE visual is the shared controlled
 * DieD6 (PR #423), highlight at its default "none"; its own roll button
 * carries the pinned site name via rollLabel («Tirar 1D3», «Tirar 1D6» —
 * byte-identical). The Los Hinchas 1D3 site migrates too (T35): it IS a real
 * D6 — «en este caso es un dado de 6 pero 1y2 el resultado es 1, 3 y 4 el
 * resultado es 2, 5 y 6 el resultado es tres» (L124) — and the caller's roll
 * pipeline (lib/random rollD3) groups the raw face into the 1-3 result, so
 * the cube lands on face 1, 2 or 3. The component just DISPLAYS the value;
 * the roll/grouping computation stays with the caller. */
function DieCard({
  teamLabel,
  value,
  dieLabel,
  recorded,
  locked = false,
  onRoll,
  totalLine,
  rivalLine,
}: {
  teamLabel: string;
  value: number | null;
  dieLabel: string;
  recorded: boolean;
  /** Not rollable yet. */
  locked?: boolean;
  onRoll: () => void;
  totalLine: ReactNode;
  rivalLine: ReactNode;
}) {
  const { t } = useI18n();
  const [rollSeq, setRollSeq] = useState(0);
  const rolled = rollSeq > 0;
  return (
    <div className="mt-3 border border-navy/15 bg-white px-4 py-3">
      <p className="font-display text-xs font-bold uppercase tracking-[0.16em] text-navy">
        {teamLabel}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {/* Controlled wiring (T34): the RNG/state stay here and feed the die
         * `value`; the roll trigger is withheld once recorded so the S7 lock
         * («una vez tirado los dados, ya no se puede volver a tirar») holds
         * — no dead re-roll button is offered. */}
        <DieD6
          value={value}
          size={40}
          rollLabel={dieLabel}
          onRoll={
            recorded || locked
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
          className={`${
            recorded
              ? "font-display text-xs font-bold uppercase tracking-wide text-red"
              : "font-display text-xs font-bold uppercase tracking-wide text-ink/60"
          }${rolled ? " dice-reveal" : ""}`}
        >
          {recorded ? t("pre.recorded") : t("pre.pending")}
        </span>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <p className="text-sm text-navy">{totalLine}</p>
      </div>
      {rivalLine}
    </div>
  );
}

/** T29/T30 · the MANUAL prayer card (L95/L98): the coach throws the real
 * 1D16 and enters its result in the 1-16 numeric control — the optional
 * «{t("pre.prayer.auto")}» button (T30, L98) sits BEFORE «Aceptar» and only FILLS
 * the input with a real 1D16 (injected rng); the coach can still edit it and
 * manual remains the main path. «Aceptar» commits and LOCKS the roll — the
 * input disappears into the revealed blessing («{t("pre.prayer.granted")}» with
 * the VERBATIM name + full effect + the «+ SPP» chip on the engine rows, or
 * the honest «Efecto en mesa» note) and there is no path back to editing it.
 * The rulebook repeat rule is enforced at «Aceptar» time: a result already
 * ACCEPTED by this team warns «Resultado repetido…» and nothing commits;
 * equal values on unaccepted inputs are just edits. */
function PrayerManualCard({
  label,
  value,
  taken,
  d16,
  onAccept,
}: {
  label: string;
  value: number | null;
  taken: number[];
  /** Real 1D16 (lib/random, test-injectable) for «{t("pre.prayer.auto")}». */
  d16: () => number;
  onAccept: (roll: number) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const accepted = value != null;
  const blessing = value != null ? resolvePrayerRoll(value) : null;
  const accept = () => {
    const roll = Number(draft);
    if (draft.trim() === "" || !Number.isInteger(roll) || roll < 1 || roll > 16) {
      setNotice(t("pre.prayer.range"));
      return;
    }
    if (taken.includes(roll)) {
      setNotice(t("pre.prayer.repeat"));
      return;
    }
    setNotice(null);
    onAccept(roll);
  };
  return (
    <div
      role="group"
      aria-label={label}
      className="mt-3 border border-navy/15 bg-white px-4 py-3"
    >
      <p className="font-display text-xs font-bold uppercase tracking-[0.16em] text-navy">
        {label}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {accepted ? (
          /* T34 (L121) + T36 (L126): the recorded 1D16 face is the shared
           * DieD16 — and since T29's manual step MOUNTS it right when the
           * roll is accepted, it carries `animateOnMount` so «que saliera el
           * dado y hiciera la animacion» (ANY accept path — «Tirar
           * automático» or manual «Aceptar» — plays the roll). Size stays at
           * the 120 default (3× the old 40): at 390px the size-tracked scene
           * box (200px) + gap + status chip fit the card on one line. */
          <DieD16
            value={value}
            animateOnMount
            label={t("pre.die16", { label })}
          />
        ) : (
          <>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={16}
              step={1}
              aria-label={t("pre.prayer.input", { label })}
              className="w-20 rounded-sm border border-navy/30 px-2 py-1.5 text-sm text-navy"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setNotice(null);
              }}
            />
            <button
              type="button"
              className={BTN}
              onClick={() => {
                // T31 (L101/L102): the automatic roll COMMITS ITSELF — but a
                // repeat is never silently re-taken: INFORM the coach («esa
                // ya la tiene») and let them throw again.
                const roll = d16();
                if (taken.includes(roll)) {
                  setNotice(t("pre.prayer.repeat"));
                  return;
                }
                setNotice(null);
                onAccept(roll);
              }}
            >
              {t("pre.prayer.auto")}
            </button>
            <button type="button" className={BTN} onClick={accept}>
              {t("pre.accept")}
            </button>
          </>
        )}
        <span
          role="status"
          className={`font-display text-xs font-bold uppercase tracking-wide ${
            accepted ? "text-red" : "text-ink/60"
          }`}
        >
          {accepted ? t("pre.recorded") : t("pre.pending")}
        </span>
      </div>
      {notice != null ? (
        <p role="alert" className="mt-2 text-sm text-red">
          {notice}
        </p>
      ) : null}
      {accepted ? (
        <div key={`reveal-${value}`} className="mt-2 border-l-2 border-red pl-3">
          {blessing != null ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-display text-xs font-bold uppercase tracking-[0.16em] text-red">
                  {t("pre.prayer.granted")}
                </p>
                {blessing.id != null ? (
                  <span className="border border-red px-1.5 py-0.5 font-display text-[10px] font-bold uppercase tracking-wide text-red">
                    + SPP
                  </span>
                ) : null}
              </div>
              <p className="mt-1 font-display text-lg font-bold text-navy">
                {t(`rules.prayer.${value}.name`)}
              </p>
              <p className="text-sm text-ink">{t(`rules.prayer.${value}.effect`)}</p>
              {blessing.id == null ? (
                <p className="mt-1 text-xs text-ink/70">
                  {t("pre.prayer.tableEffect")}
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-ink">
              🎲 {value} — {t("pre.prayer.unmodelled")}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** S8 · IND-1/IND-5 ES special-rule labels, transcribed from the digest's
 * catalog parentheticals (docs/research/blood-bowl-2025-match.md:526-537,
 * «solo para equipos con la regla especial …») — never invented here. */
const RULE_LABELS: Partial<Record<RuleId, string>> = {
  "bribery-and-corruption": "pre.rule.bribery-and-corruption",
  "low-cost-linemen": "pre.rule.low-cost-linemen",
  "favoured-of-nurgle": "pre.rule.favoured-of-nurgle",
  "masters-of-undeath": "pre.rule.masters-of-undeath",
};

/** The «No elegible» reason line: «requiere {regla oficial}» when the digest
 * names the gate, else a plain team-scoped fallback (no invented names). */
function eligibilityReason(entry: InducementEntry, t: TFunc): string {
  const label = entry.eligibility ? RULE_LABELS[entry.eligibility] : undefined;
  return label != null
    ? t("pre.notEligibleRule", { rule: t(label) })
    : t("pre.notEligibleTeam");
}

/** Design A′ section bar: `NN · TITLE` navy header + right chip. */
function SectionHeader({
  num,
  title,
  chip,
}: {
  num: string;
  title: string;
  chip: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2 bg-navy px-3 py-2 text-white">
      <p className="font-display text-xs font-bold uppercase tracking-wide">
        {num} · {title}
      </p>
      <span className="bg-white/15 px-2 py-0.5 font-display text-[10px] font-bold uppercase tracking-wide">
        {chip}
      </span>
    </div>
  );
}

/** S8 · the §D money panel (design A′): disponible/gastado/restante + the
 * petty-cash desglose for the lower-VAE side («Presupuesto de Caja Menor»). */
function MoneyPanel({
  funds,
  spent,
  rivalPending,
}: {
  funds: SideFunds;
  spent: number;
  /** The rival has NOT confirmed their inducement spend yet. */
  rivalPending: boolean;
}) {
  const { t } = useI18n();
  return (
    <div
      role="group"
      aria-label={t("pre.money.group")}
      className="border border-navy/15 bg-white px-4 py-3"
    >
      <p className="font-display text-xs font-bold uppercase tracking-[0.16em] text-navy">
        {t("pre.money.total")}
      </p>
      <p className="font-display text-2xl font-bold text-navy">
        {formatMo(funds.potencial)} {t("acta.gold")}
      </p>
      <p className="text-xs text-ink/70">
        {funds.kind === "menor"
          ? t("pre.money.petty")
          : funds.kind === "mayor"
            ? t("pre.money.treasury")
            : t("pre.money.equal")}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <p className="border border-red/40 px-3 py-1.5 font-display text-sm font-bold text-red">
          {t("pre.money.spent")} {formatMo(spent)} {t("acta.gold")}
        </p>
        <p className="border border-success/40 px-3 py-1.5 font-display text-sm font-bold text-success-strong">
          {t("pre.money.left")} {formatMo(funds.restante)} {t("acta.gold")}
        </p>
      </div>
      {funds.kind === "menor" ? (
        <div className="mt-2 border-t border-navy/10 pt-2 text-xs text-ink">
          <p>{t("pre.money.delta")}: +{formatMo(funds.delta)}</p>
          <p>
            + {t("pre.money.rivalSpend")}: +{formatMo(funds.rivalSpend)}
            {rivalPending ? ` · ${t("pre.pendingLower")}` : ""}
          </p>
          <p>
            = {t("pre.money.pettyCash")}: {formatMo(funds.delta + funds.rivalSpend)}
          </p>
          <p>
            + {t("pre.money.topUp")}: +{formatMo(funds.treasuryUsed)} ({t("pre.money.cap")})
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** S8 · a Season-3 Star Player card (L25: stats + skills visible BEFORE the
 * hire) — «Fichar»/«Quitar» over the shared 0-2 per-match cap. */
function StarPlayerCard({
  star,
  inCart,
  disabled,
  onAdd,
  onRemove,
}: {
  star: StarPlayer;
  inCart: boolean;
  disabled: boolean;
  onAdd: () => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      role="group"
      aria-label={star.displayName}
      className="border border-navy/15 bg-white px-4 py-3"
    >
      <div className="flex items-start justify-between gap-3">
        <p className="font-display text-sm font-bold text-navy">
          {star.displayName}
          {inCart ? (
            <span className="font-display font-bold text-red"> ×1</span>
          ) : null}
        </p>
        <span className="font-display text-sm font-bold text-navy">
          {formatMo(star.costGp)} {t("acta.gold")}
        </span>
      </div>
      <p className="mt-0.5 text-xs text-ink/70">{t(`rules.star.${star.id}.position`)}</p>
      <table
        aria-label={t("pre.star.stats", { name: star.displayName })}
        className="mt-2 w-full border-collapse text-left text-xs text-ink"
      >
        <thead>
          <tr className="border-b border-navy/20 font-display uppercase tracking-wide text-navy">
            <th scope="col" className="py-1 pr-2 font-bold">MA</th>
            <th scope="col" className="py-1 pr-2 font-bold">ST</th>
            <th scope="col" className="py-1 pr-2 font-bold">AG</th>
            <th scope="col" className="py-1 pr-2 font-bold">PA</th>
            <th scope="col" className="py-1 font-bold">AV</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="py-1 pr-2">{star.stats.ma}</td>
            <td className="py-1 pr-2">{star.stats.st}</td>
            <td className="py-1 pr-2">{star.stats.ag}</td>
            <td className="py-1 pr-2">{star.stats.pa}</td>
            <td className="py-1">{star.stats.av}</td>
          </tr>
        </tbody>
      </table>
      <div className="mt-2 flex flex-wrap gap-1">
        {star.skills.map((skill) => (
          <span
            key={skill}
            className="rounded-sm border border-navy/30 px-2 py-0.5 text-xs text-navy"
          >
            {skill}
          </span>
        ))}
      </div>
      <div className="mt-2 border-l-2 border-red pl-2">
        <p className="font-display text-xs font-bold uppercase tracking-wide text-red">
          {star.special.name}
        </p>
        <p className="text-xs italic text-ink">{t(`rules.star.${star.id}.special`)}</p>
      </div>
      <p className="mt-2 text-xs text-ink">
        {t("pre.star.playsFor")}: {star.playsFor.join(" · ")}
      </p>
      <button
        type="button"
        aria-label={t("pre.star.hire", { name: star.displayName })}
        className={`${PRIMARY} mt-2 w-full`}
        disabled={disabled}
        onClick={onAdd}
      >
        {t("pre.star.hire", { name: star.displayName })}
      </button>
      {inCart ? (
        <button
          type="button"
          aria-label={t("pre.remove", { name: star.displayName })}
          className={`${BTN} mt-2 w-full`}
          onClick={onRemove}
        >
          {t("pre.remove", { name: star.displayName })}
        </button>
      ) : null}
    </div>
  );
}


/** R0 · «Los Jugadores»: the coach's own line-up check. Short of 11 available
 * players, the missing ones are fielded as journeymen (rulebook p. 94): a
 * Lineman with Loner (4+), free for the match, counted in the team value. */
function LineupCheck({
  teamLabel,
  available,
  raceId,
}: {
  teamLabel: string;
  available: number;
  raceId: string;
}) {
  const { t } = useI18n();
  const missing = Math.max(0, MIN_PLAYERS - available);
  const lineman = linemanPositionalOf(getRaceById(raceId));
  const added = journeymenValue(raceId, missing);
  return (
    <div className="mt-3 border border-navy/20 px-4 py-3" aria-label={t("pre.lineup.aria")}>
      <p className="font-display text-sm font-bold uppercase tracking-wide text-navy">
        {t("pre.lineup.yours")} · {teamLabel}
      </p>
      <p className="mt-1 text-sm text-ink">
        {t("pre.lineup.available", { available: Math.min(available, MIN_PLAYERS), total: MIN_PLAYERS })}
      </p>
      {missing > 0 ? (
        <p role="status" className="mt-2 text-sm font-semibold text-red">
          {t(missing === 1 ? "pre.lineup.one" : "pre.lineup.many", { missing })}
          {lineman ? ` (${lineman.name}, ${t("pre.lineup.loner")})` : ""}. {t("pre.lineup.counts")}
          {added > 0 ? ` (+${formatMo(added)} ${t("acta.gold")})` : ` (0 ${t("acta.gold")})`}.
        </p>
      ) : (
        <p className="mt-2 text-sm text-navy">{t("pre.lineup.full")}</p>
      )}
    </div>
  );
}

export function ActaPreMatchWizard({
  homeName,
  awayName,
  homeBase,
  awayBase,
  viewerSide,
  finance,
  lineup,
  mistakes,
  snapshot,
  onCommit,
  serverRules = false,
  dice = { d3: rollD3, d6: rollD6 },
  open,
  onDismiss,
  onFinish,
}: ActaPreMatchWizardProps) {
  const { t } = useI18n();
  const rivalSide: Side = viewerSide === "home" ? "away" : "home";
  // Step 4 (the toss) is done for MY side once my die is in and no shared
  // tie re-roll is pending — who receives is decided AFTER the wizard (S7.9).
  const myKickDie = snapshot.kickDice[viewerSide];
  const tiePending =
    myKickDie != null &&
    snapshot.kickDice[rivalSide] != null &&
    myKickDie === snapshot.kickDice[rivalSide];
  const [cart, setCart] = useState<PersistedInducements>(() => ({
    home: snapshot.inducements.home.map((item) => ({ ...item })),
    away: snapshot.inducements.away.map((item) => ({ ...item })),
  }));
  // T28: the reveal step exists ONLY when this coach bought prayers (>0).
  const prayerCount =
    cart[viewerSide].find((item) => item.id === "prayers-to-nuffle")?.count ??
    0;
  const coreSteps =
    prayerCount > 0
      ? [
          STEPS[0],
          STEPS[1],
          { ...STEPS[2], next: "pre.next.prayers" },
          PRAYERS_STEP,
          STEPS[3],
        ]
      : [...STEPS];
  const steps = [
    ...(lineup
      ? [mistakes ? { ...PLAYERS_STEP, next: "pre.next.mistakes" } : PLAYERS_STEP]
      : []),
    ...(mistakes ? [MISTAKES_STEP] : []),
    ...coreSteps,
  ];
  // T29 (L95): the MANUAL 1D16 results — ONE slot per prayer bought, kept per
  // side. A non-null slot is ACCEPTED (locked — persisted through the
  // «prayersRoll» commit); an empty slot still holds its editable input. The
  // slots seed from the persisted rolls on mount/open (hydration renders
  // accepted rolls LOCKED there too); the count is defensive (foreign saves
  // may carry more rolls than the current cart).
  const [prayerResults, setPrayerResults] = useState<{
    home: (number | null)[];
    away: (number | null)[];
  }>(() => seededPrayerSlots(snapshot.prayerRolls));
  const acceptedRolls = prayerResults[viewerSide].filter(
    (roll): roll is number => roll != null,
  );
  const prayerSlots = Math.max(prayerCount, acceptedRolls.length);
  const prayersDone = acceptedRolls.length >= prayerSlots;
  const stepDone = [
    ...(lineup ? [snapshot.playersChecked?.[viewerSide] === true] : []),
    ...(mistakes ? [snapshot.mistakesDone?.[viewerSide] === true] : []),
    snapshot.fans[viewerSide] != null,
    snapshot.weather != null,
    snapshot.inducementsDone[viewerSide],
    ...(prayerCount > 0 ? [prayersDone] : []),
    myKickDie != null && !tiePending,
  ];
  const pendingIndex = stepDone.findIndex((done) => !done);
  const firstPending = pendingIndex === -1 ? steps.length - 1 : pendingIndex;

  const [lastOpen, setLastOpen] = useState(open);
  const [stepIndex, setStepIndex] = useState(firstPending);
  const [fanRecorded, setFanRecorded] = useState<number | null>(null);
  const [mistakeRecorded, setMistakeRecorded] = useState<number | null>(null);
  const [weatherRecorded, setWeatherRecorded] = useState<number | null>(null);
  const [kickRecorded, setKickRecorded] = useState<number | null>(null);

  const nameOf = (side: Side) => (side === "home" ? homeName : awayName);
  const baseOf = (side: Side) => (side === "home" ? homeBase : awayBase);

  // Reopen at the first step still pending for my side (render-phase state
  // adjustment: runs once per open transition, never mid-flow).
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setStepIndex(firstPending);
      setFanRecorded(null);
      setWeatherRecorded(null);
      setKickRecorded(null);
      setPrayerResults(seededPrayerSlots(snapshot.prayerRolls));
      setCart({
        home: snapshot.inducements.home.map((item) => ({ ...item })),
        away: snapshot.inducements.away.map((item) => ({ ...item })),
      });
    }
  }

  const shownFan = fanRecorded ?? snapshot.fans[viewerSide]?.dice ?? null;
  const shownWeather = weatherRecorded ?? snapshot.weatherDice[viewerSide];
  const rivalWeatherDie = snapshot.weatherDice[rivalSide];
  const weatherSum =
    shownWeather != null && rivalWeatherDie != null
      ? shownWeather + rivalWeatherDie
      : null;
  const shownKick = kickRecorded ?? snapshot.kickDice[viewerSide];
  const kickBoth =
    snapshot.kickDice.home != null && snapshot.kickDice.away != null;
  const kickTie =
    kickBoth && snapshot.kickDice.home === snapshot.kickDice.away;
  const kickWinner: Side | null =
    kickBoth && !kickTie
      ? snapshot.kickDice.home! > snapshot.kickDice.away!
        ? "home"
        : "away"
      : null;

  // S8 · §D money (U9): the rival's treasury spend counts ONLY once their
  // cart is confirmed; mine is the live wizard cart. fundsForSide receives
  // plain {value, treasury} — raceId stays UI-side (IND-5 gates).
  const sideRaceId = finance[viewerSide].raceId;
  const rivalSpend = snapshot.inducementsDone[rivalSide]
    ? cartCost(snapshot.inducements[rivalSide], finance[rivalSide].raceId)
    : 0;
  const spent = cartCost(cart[viewerSide], sideRaceId);
  const funds = fundsForSide({
    own: {
      value: finance[viewerSide].value,
      treasury: finance[viewerSide].treasury ?? 0,
    },
    rival: {
      value: finance[rivalSide].value,
      treasury: finance[rivalSide].treasury ?? 0,
    },
    rivalSpend,
    ownSpend: spent,
  });
  /** Committed cart cost per side (the mayor-VE chip's «Gastado»). */
  const committedOf = (side: Side): number =>
    side === viewerSide
      ? cartCost(cart[side], sideRaceId)
      : snapshot.inducementsDone[side]
        ? cartCost(snapshot.inducements[side], finance[side].raceId)
        : 0;
  const mayorSide: Side | null =
    finance.home.value === finance.away.value
      ? null
      : finance.home.value > finance.away.value
        ? "home"
        : "away";
  const totalStars = cart[viewerSide].reduce(
    (total, item) => (getStarPlayer(item.id) ? total + item.count : total),
    0,
  );

  const bumpCart = (id: string, delta: number) => {
    const star = getStarPlayer(id);
    const entry = getInducement(id);
    const max = star || !entry ? 1 : maxAllowed(entry, sideRaceId);
    setCart((prev) => {
      const items: InducementCartItem[] = prev[viewerSide].map((item) => ({
        ...item,
      }));
      const index = items.findIndex((item) => item.id === id);
      const current = index >= 0 ? items[index].count : 0;
      const next = Math.max(0, Math.min(max, current + delta));
      if (index >= 0) {
        if (next === 0) items.splice(index, 1);
        else items[index].count = next;
      } else if (next > 0) {
        items.push({ id, count: next });
      }
      if (delta > 0) {
        // S8/U9 · §D: the pot is HARD — never commit beyond potencial.
        if (cartCost(items, sideRaceId) > funds.potencial) return prev;
        // IND-1: «0-2 Jugadores Estrella» per match (max 1 each, above).
        if (star) {
          const totalStars = items.reduce(
            (total, item) =>
              getStarPlayer(item.id) ? total + item.count : total,
            0,
          );
          if (totalStars > STAR_MAX_PER_MATCH) return prev;
        }
      }
      return { ...prev, [viewerSide]: items };
    });
  };

  // S7 rules: a roll is entered ONCE (the die locks), and the forward button
  // only unlocks when this step's marks are in — the kick step needs my die
  // and a resolved toss; who receives is decided AFTER the wizard (S7.9).
  // T28/T29: the reveal step needs every bought prayer's accepted roll.
  const recordedFan = fanRecorded != null || snapshot.fans[viewerSide] != null;
  const recordedWeather =
    weatherRecorded != null || snapshot.weatherDice[viewerSide] != null;
  const recordedKick =
    kickRecorded != null || snapshot.kickDice[viewerSide] != null;
  const step = steps[stepIndex];
  // Rulebook p. 94: the higher value team buys first — its treasury spend
  // raises the lower team's budget — so the lower team waits for it.
  const waitingForHigherValue =
    mayorSide != null &&
    mayorSide !== viewerSide &&
    !snapshot.inducementsDone[mayorSide];
  const kickLocked =
    serverRules &&
    mayorSide != null &&
    !(snapshot.inducementsDone.home && snapshot.inducementsDone.away);
  const myMistake = mistakes?.[viewerSide];
  const mistakeRoll = snapshot.mistakeRolls?.[viewerSide] ?? null;
  const canAdvance =
    step.id === PLAYERS_STEP.id
      ? true
      : step.id === MISTAKES_STEP.id
        ? myMistake?.skip != null || mistakeRoll != null || mistakeRecorded != null
      : step.id === "fans"
      ? recordedFan
      : step.id === "weather"
        ? recordedWeather
        : step.id === "inducements"
          ? !waitingForHigherValue
          : step.id === PRAYERS_STEP.id
            ? prayersDone
            : recordedKick && !kickTie;

  const advance = () => {
    if (!canAdvance) return;
    if (step.id === PLAYERS_STEP.id) {
      onCommit({ step: "players", side: viewerSide });
    }
    if (step.id === MISTAKES_STEP.id && myMistake?.skip != null) {
      onCommit({ step: "expensiveMistake", side: viewerSide, die: null });
    }
    if (step.id === "inducements") {
      onCommit({
        step: "inducements",
        side: viewerSide,
        items: cart[viewerSide].map((item) => ({ ...item })),
      });
    }
    if (stepIndex === steps.length - 1) {
      onFinish();
      return;
    }
    setStepIndex((index) => Math.min(steps.length - 1, index + 1));
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 bg-ink/50">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("pre.title")}
        className="flex h-full w-full flex-col bg-panel"
      >
        <header className="flex items-start justify-between gap-4 border-b border-navy/15 px-5 py-4">
          <div>
            <p className="font-display text-xs font-bold uppercase tracking-[0.18em] text-red">
              {t("pre.sequence")}
            </p>
            <h2 className="font-display text-2xl font-bold text-navy">
              {t("pre.title")}</h2>
          </div>
          <button type="button" className={BTN} onClick={onDismiss}>
            {t("pre.close")}
          </button>
        </header>

        <ol
          aria-label={t("pre.sequenceAria")}
          className="flex divide-x divide-navy/15 border-b border-navy/15"
        >
          {steps.map((entry, index) => (
            <li
              key={entry.id}
              aria-current={index === stepIndex ? "step" : undefined}
              className={`flex-1 px-3 py-2 font-display text-xs font-bold uppercase tracking-wide ${
                index === stepIndex
                  ? "text-red"
                  : stepDone[index]
                    ? "text-navy"
                    : "text-ink/50"
              }`}
            >
              {stepDone[index] ? "✓ " : ""}
              {index + 1} · {t(`pre.step.${entry.id}`)}
            </li>
          ))}
        </ol>

        <section
          role="group"
          aria-label={t("pre.stepAria", { step: stepIndex + 1, name: t(`pre.step.${step.id}`) })}
          className="flex-1 overflow-y-auto px-5 py-4"
        >
          <div className="border-l-2 border-red pl-3">
            <p className="font-display text-xs font-bold uppercase tracking-[0.16em] text-red">
              {t("pre.stepOf", { step: stepIndex + 1, total: steps.length })}
            </p>
            <h3 className="font-display text-lg font-bold text-navy">
              {t(`pre.step.${step.id}`)}
            </h3>
            <p className="text-sm text-ink">{t(`pre.desc.${step.id}`)}</p>
          </div>

          {step.id === PLAYERS_STEP.id && lineup ? (
            <LineupCheck
              teamLabel={nameOf(viewerSide)}
              available={lineup[viewerSide].available}
              raceId={finance[viewerSide].raceId}
            />
          ) : null}

          {step.id === MISTAKES_STEP.id && myMistake ? (
            myMistake.skip != null ? (
              <p role="status" className="mt-3 border border-navy/20 px-4 py-3 text-sm text-navy">
                {myMistake.skip === "first-match"
                  ? t("pre.mistake.first")
                  : t("pre.mistake.below", { amount: formatMo(myMistake.treasury) })}
              </p>
            ) : (
              <DieCard
                teamLabel={t("pre.yourRoll", { team: nameOf(viewerSide) })}
                value={mistakeRecorded ?? mistakeRoll?.roll ?? null}
                dieLabel={t("pre.roll1d6")}
                recorded={mistakeRecorded != null || mistakeRoll != null}
                onRoll={() => {
                  const value = dice.d6();
                  setMistakeRecorded(value);
                  onCommit({ step: "expensiveMistake", side: viewerSide, die: value });
                }}
                totalLine={
                  mistakeRoll
                    ? `${t(`acta.kickoffOutcome.${mistakeRoll.outcome}`)} · ${
                        mistakeRoll.amountLost > 0
                          ? `−${formatMo(mistakeRoll.amountLost)} ${t("acta.gold")}`
                          : t("pre.mistake.noLoss")
                      } · ${t("pre.treasuryChange", { before: formatMo(mistakeRoll.treasuryBefore), after: formatMo(mistakeRoll.treasuryAfter) })}`
                    : t("pre.treasury", { amount: formatMo(myMistake.treasury) })
                }
                rivalLine={null}
              />
            )
          ) : null}

          {step.id === "fans" ? (
            <DieCard
              teamLabel={t("pre.yourRoll", { team: nameOf(viewerSide) })}
              value={shownFan}
              dieLabel={t("pre.roll1d3")}
              recorded={recordedFan}
              onRoll={() => {
                const value = dice.d3();
                setFanRecorded(value);
                onCommit({
                  step: "fanRoll",
                  side: viewerSide,
                  line: {
                    base: baseOf(viewerSide),
                    dice: value,
                    total: baseOf(viewerSide) + value,
                  },
                });
              }}
              totalLine={`${baseOf(viewerSide)} + ${shownFan ?? "?"} = ${
                shownFan != null ? baseOf(viewerSide) + shownFan : "?"
              }`}
              rivalLine={
                snapshot.fans[rivalSide] != null ? (
                  <p className="mt-2 text-sm text-ink">
                    {t("pre.rivalFans")} · {nameOf(rivalSide)}:{" "}
                    {snapshot.fans[rivalSide]!.total} · {t("pre.confirmed")}
                  </p>
                ) : null
              }
            />
          ) : null}

          {step.id === "weather" ? (
            <>
              <DieCard
                teamLabel={t("pre.yourRoll", { team: nameOf(viewerSide) })}
                value={shownWeather}
                dieLabel={t("pre.roll1d6")}
                recorded={recordedWeather}
                onRoll={() => {
                  const value = dice.d6();
                  setWeatherRecorded(value);
                  onCommit({ step: "weatherRoll", side: viewerSide, die: value });
                }}
                totalLine={
                  weatherSum != null
                    ? `2D6 = ${weatherSum} · ${weatherLabel(weatherFromRoll(weatherSum).kind, t)}`
                    : t("pre.weather.waiting")
                }
                rivalLine={
                  rivalWeatherDie != null ? (
                    <p className="mt-2 text-sm text-ink">
                      {t("pre.rivalRoll")} · {nameOf(rivalSide)}: {rivalWeatherDie} · {t("pre.confirmed")}
                    </p>
                  ) : null
                }
              />
              {weatherSum != null ? (
                <div className="mt-3 border border-red bg-red px-4 py-3 text-white">
                  <p className="font-display text-xs font-bold uppercase tracking-[0.16em]">
                    {t("pre.weather.resolution")}
                  </p>
                  <p className="font-display text-xl font-bold">
                    2D6 = {weatherSum} · {weatherLabel(weatherFromRoll(weatherSum).kind, t)}
                  </p>
                </div>
              ) : null}
              <WeatherTable sum={weatherSum} />
            </>
          ) : null}

          {step.id === "inducements" ? (
            <>
              <div
                role="group"
                aria-label={`${t("pre.step.inducements")} ${nameOf(viewerSide)}`}
                className="mt-3"
              >
                {/* S8 · §D money panel (design A′): disponible/gastado/
                    restante + petty-cash desglose — replaces the old one-liner. */}
                <MoneyPanel
                  funds={funds}
                  spent={spent}
                  rivalPending={!snapshot.inducementsDone[rivalSide]}
                />
                {waitingForHigherValue ? (
                  <p className="mt-2 text-xs font-bold text-red">
                    {t("pre.waitingInducements", { team: nameOf(rivalSide) })}
                  </p>
                ) : null}
                {funds.kind === "menor" ? (
                  <p className="mt-2 text-xs text-ink">
                    {t("pre.useOrLose")}
                  </p>
                ) : funds.kind === "empate" ? (
                  <p className="mt-2 text-xs text-ink">
                    {t("pre.equalTv")}
                  </p>
                ) : null}
                {/* Team chips: LOCAL/VISITANTE + {t("pre.yourTeam")} + VE comparison. */}
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {(["home", "away"] as const).map((side) => (
                    <div
                      key={side}
                      className="border border-navy/15 bg-white px-3 py-2"
                    >
                      <p className="flex flex-wrap items-center gap-1">
                        <span className="bg-navy px-1.5 py-0.5 font-display text-[10px] font-bold uppercase tracking-wide text-white">
                          {t(side === "home" ? "pre.home" : "pre.away")}
                        </span>
                        {side === viewerSide ? (
                          <span className="bg-red px-1.5 py-0.5 font-display text-[10px] font-bold uppercase tracking-wide text-white">
                            {t("pre.yourTeam")}
                          </span>
                        ) : null}
                        <span className="font-display text-sm font-bold text-navy">
                          {nameOf(side)}
                        </span>
                      </p>
                      <p className="mt-1 text-xs text-ink">
                        {t("pre.tv")} {formatMo(finance[side].value)}
                        {mayorSide === side
                          ? ` (${t("pre.higherTv")})`
                          : mayorSide != null
                            ? ` (${t("pre.lowerTv")})`
                            : ""}
                      </p>
                      {mayorSide === side && finance[side].treasury != null ? (
                        <p className="mt-1 text-xs text-ink/70">
                          {t("pre.treasury", { amount: formatMo(finance[side].treasury) })} · {t("pre.money.spent")} {formatMo(committedOf(side))} {t("acta.gold")} · {t("pre.money.available")}{" "}
                          {formatMo(
                            Math.max(
                              0,
                              finance[side].treasury - committedOf(side),
                            ),
                          )}{" "}
                          {t("acta.gold")}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
                {cart[viewerSide].length > 0 ? (
                  <p className="mt-3 text-sm text-ink">
                    {t("pre.cart", {
                      count: cart[viewerSide].reduce((total, item) => total + item.count, 0),
                      items: cart[viewerSide]
                        .map((item) => `${inducementLabel(displayNameOf(item.id), t)} ×${item.count}`)
                        .join(" · "),
                      total: formatMo(spent),
                    })}
                  </p>
                ) : null}
                {/* Design A′: 01-04 by section, then 05 · Star Players and
                    06 · Plantilla (mercenaries ONLY — L25 taxonomy). */}
                {INDUCEMENT_CATEGORIES.map((category) =>
                  category.id === "plantilla" ? (
                    <Fragment key={category.id}>
                      {serverRules ? null : (
                      <div
                        role="group"
                        aria-label={t("pre.star.section")}
                        className="mt-4"
                      >
                        <SectionHeader
                          num="05"
                          title={t("pre.star.title")}
                          chip={t("pre.star.max")}
                        />
                        <p className="px-3 py-1 text-xs text-ink/70">
                          {t("pre.star.note")}
                        </p>
                        {STAR_PLAYERS.map((star) => {
                          const inCart = cart[viewerSide].some(
                            (item) => item.id === star.id && item.count > 0,
                          );
                          return (
                            <StarPlayerCard
                              key={star.id}
                              star={star}
                              inCart={inCart}
                              disabled={
                                inCart ||
                                totalStars >= STAR_MAX_PER_MATCH ||
                                star.costGp > funds.restante
                              }
                              onAdd={() => bumpCart(star.id, 1)}
                              onRemove={() => bumpCart(star.id, -1)}
                            />
                          );
                        })}
                        <p className="px-3 py-2 text-xs text-ink/70">
                          {t("pre.star.official")}
                        </p>
                      </div>
                      )}
                      {/* The reserved dynamic-cost entry: NOT purchasable. */}
                      <div
                        role="group"
                        aria-label={`${category.num} · ${t(`rules.category.${category.id}`)}`}
                        className="mt-4"
                      >
                        <SectionHeader
                          num={category.num}
                          title={t(`rules.category.${category.id}`)}
                          chip={category.optionsLabel ? t(`rules.category.${category.id}.options`) : t("pre.permitted")}
                        />
                        <div className="flex flex-wrap items-center gap-3 border border-navy/15 bg-white px-4 py-2 opacity-50">
                          <span className="flex-1 text-sm text-ink">
                            {t("pre.merc.name")}
                          </span>
                          <span className="text-xs text-ink/60">
                            {t("pre.permitted")}
                          </span>
                          <span className="bg-red px-2 py-0.5 font-display text-[10px] font-bold uppercase tracking-wide text-white">
                            {t("pre.merc.wip")}
                          </span>
                          <span className="w-full text-xs text-ink/70">
                            {t("pre.merc.price")}
                          </span>
                        </div>
                      </div>
                    </Fragment>
                  ) : (
                    <div
                      key={category.id}
                      role="group"
                      aria-label={`${category.num} · ${t(`rules.category.${category.id}`)}`}
                      className="mt-4"
                    >
                      <SectionHeader
                        num={category.num}
                        title={t(`rules.category.${category.id}`)}
                        chip={
                          (category.optionsLabel && t(`rules.category.${category.id}.options`)) ??
                          t("pre.options", { count: listInducements().filter(
                              (entry) => entry.category === category.id,
                            ).length })
                        }
                      />
                      <div className="border border-navy/15 bg-white">
                        {listInducements()
                          .filter((entry) => entry.category === category.id)
                          .map((entry) => {
                            const count =
                              cart[viewerSide].find(
                                (item) => item.id === entry.id,
                              )?.count ?? 0;
                            const eligible = isEligible(entry, sideRaceId);
                            const price = effectiveCost(entry, sideRaceId);
                            const max = maxAllowed(entry, sideRaceId);
                            return (
                              <div
                                key={entry.id}
                                className={`flex flex-wrap items-center gap-3 border-b border-navy/10 px-4 py-2 last:border-b-0${
                                  eligible ? "" : " opacity-50"
                                }`}
                              >
                                <span className="flex-1 text-sm text-ink">
                                  {t(`rules.inducement.${entry.id}`)}
                                  {count > 0 ? (
                                    <span className="font-display font-bold text-red">
                                      {" "}
                                      ×{count}
                                    </span>
                                  ) : null}
                                </span>
                                <span className="font-display text-sm font-bold text-navy">
                                  {formatMo(price)} {t("acta.gold")}
                                </span>
                                <span className="text-xs text-ink/60">
                                  {t("pre.max", { max })}
                                </span>
                                {!eligible ? (
                                  <span className="bg-red px-2 py-0.5 font-display text-[10px] font-bold uppercase tracking-wide text-white">
                                    {t("pre.notEligible")}
                                  </span>
                                ) : null}
                                <button
                                  type="button"
                                  aria-label={t("pre.add", { name: t(`rules.inducement.${entry.id}`) })}
                                  className={BTN}
                                  disabled={
                                    count >= max ||
                                    price > funds.restante ||
                                    !eligible
                                  }
                                  onClick={() => bumpCart(entry.id, 1)}
                                >
                                  +
                                </button>
                                <button
                                  type="button"
                                  aria-label={t("pre.remove", { name: t(`rules.inducement.${entry.id}`) })}
                                  className={BTN}
                                  disabled={count <= 0}
                                  onClick={() => bumpCart(entry.id, -1)}
                                >
                                  −
                                </button>
                                {!eligible ? (
                                  <span className="w-full text-xs text-red">
                                    {eligibilityReason(entry, t)}
                                  </span>
                                ) : null}
                              </div>
                            );
                          })}
                      </div>
                    </div>
                  ),
                )}
              </div>
              {snapshot.inducementsDone[rivalSide] ? (
                <p className="mt-2 text-sm text-ink">
                  {t("pre.rivalInducements")} · {nameOf(rivalSide)}:{" "}
                  {snapshot.inducements[rivalSide].length === 0
                    ? t("pre.none")
                    : snapshot.inducements[rivalSide]
                        .map(
                          (item) =>
                            `${inducementLabel(displayNameOf(item.id), t)} ×${item.count}`,
                        )
                        .join(", ")}{" "}
                  · {t("pre.confirmed")}
                </p>
              ) : null}
            </>
          ) : null}

          {step.id === PRAYERS_STEP.id ? (
            <div
              role="group"
              aria-label={`${t("pre.step.prayers")} ${nameOf(viewerSide)}`}
              className="mt-3"
            >
              {Array.from({ length: prayerSlots }, (_, index) => (
                <PrayerManualCard
                  key={index}
                  label={t("pre.prayer.slot", { n: index + 1, total: prayerSlots, team: nameOf(viewerSide) })}
                  value={prayerResults[viewerSide][index] ?? null}
                  taken={acceptedRolls}
                  d16={dice.d16 ?? rollD16}
                  onAccept={(roll) => {
                    // T29: «Aceptar» commits and LOCKS the slot — the card
                    // already screened validation + duplicates and the
                    // reducer re-checks them as defense in depth.
                    setPrayerResults((prev) => {
                      const rolls = [...prev[viewerSide]];
                      rolls[index] = roll;
                      return { ...prev, [viewerSide]: rolls };
                    });
                    onCommit({
                      step: "prayersRoll",
                      side: viewerSide,
                      roll,
                    });
                  }}
                />
              ))}
            </div>
          ) : null}

          {step.id === "kicking" ? (
            <DieCard
              teamLabel={t("pre.yourRoll", { team: nameOf(viewerSide) })}
              value={shownKick}
              dieLabel={t("pre.roll1d6")}
              recorded={recordedKick}
              locked={kickLocked}
              onRoll={() => {
                const value = dice.d6();
                setKickRecorded(value);
                onCommit({ step: "kickRoll", side: viewerSide, die: value });
              }}
              totalLine={
                kickLocked
                  ? t("pre.waitingInducements", { team: nameOf(rivalSide) })
                  : kickTie
                  ? t("pre.tie", { die: snapshot.kickDice.home! })
                  : kickWinner != null
                    ? t("pre.wins", { team: nameOf(kickWinner) })
                    : t("pre.rollOffPending")
              }
              rivalLine={
                snapshot.kickDice[rivalSide] != null ? (
                  <p className="mt-2 text-sm text-ink">
                    {t("pre.rivalRoll")} · {nameOf(rivalSide)}:{" "}
                    {snapshot.kickDice[rivalSide]} · {t("pre.confirmed")}
                </p>
                ) : null
              }
            />
          ) : null}

          {step.id === "kicking" && kickTie ? (
            <button
              type="button"
              className={`${BTN} mt-3`}
              onClick={() => {
                setKickRecorded(null);
                onCommit({ step: "kickTie" });
              }}
            >
              {t("pre.reroll")}
            </button>
          ) : null}

          {step.id === "kicking" && snapshot.kicking != null ? (
            <p className="mt-3 text-sm font-semibold text-navy">
              {t("pre.tossDone")}
            </p>
          ) : null}
        </section>

        {lineup ? null : (
          <p className="border-t border-navy/10 px-5 py-2 text-xs text-ink">
            {t("pre.noJourneymen")}
          </p>
        )}

        {/* S7: forward-only — once a step is behind you, there is no way back. */}
        <footer className="flex items-center justify-between gap-3 border-t border-navy/15 px-5 py-4">
          <p className="flex-1 text-center text-xs text-ink">
            {step.id === "inducements"
              ? t("pre.footerMoney", { step: stepIndex + 1, total: steps.length, spent: formatMo(spent), left: formatMo(funds.restante) })
              : t("pre.stepOf", { step: stepIndex + 1, total: steps.length })}
          </p>
          <button
            type="button"
            className={PRIMARY}
            disabled={!canAdvance}
            onClick={advance}
          >
            {t(step.next)}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** «Lo que ha sucedido» — the derived report of every CONFIRMED fact (S2c). */
export function ActaPreMatchReport({
  homeName,
  awayName,
  snapshot,
}: {
  homeName: string;
  awayName: string;
  snapshot: ActaPreMatchSnapshot;
}) {
  const { t } = useI18n();
  const nameOf = (side: Side) => (side === "home" ? homeName : awayName);
  const lines: ReactNode[] = [];
  if (snapshot.weather != null) {
    lines.push(
      <p key="weather" className="text-sm text-navy nocturno:rounded-xl nocturno:border nocturno:border-border nocturno:bg-fill-hover nocturno:px-3 nocturno:py-2.5 nocturno:text-ink">
        {t("pre.weather")}: 2D6 = {snapshot.weather.roll} ·{" "}
        {weatherLabel(weatherFromRoll(snapshot.weather.roll).kind, t)}
      </p>,
    );
  }
  for (const side of ["home", "away"] as const) {
    const mistake = snapshot.mistakeRolls?.[side];
    if (mistake != null) {
      lines.push(
        <p key={`mistake-${side}`} className="text-sm text-navy nocturno:rounded-xl nocturno:border nocturno:border-border nocturno:bg-fill-hover nocturno:px-3 nocturno:py-2.5 nocturno:text-ink">
          {t("pre.report.mistake")} — {nameOf(side)}: 🎲{mistake.roll} ·{" "}
          {t(`acta.kickoffOutcome.${mistake.outcome}`)}
          {mistake.amountLost > 0
            ? ` · ${t("pre.treasuryChange", { before: formatMo(mistake.treasuryBefore), after: formatMo(mistake.treasuryAfter) })}`
            : ""}
        </p>,
      );
    }
  }
  for (const side of ["home", "away"] as const) {
    const fan = snapshot.fans[side];
    if (fan != null) {
      lines.push(
        <p key={`fan-${side}`} className="text-sm text-navy nocturno:rounded-xl nocturno:border nocturno:border-border nocturno:bg-fill-hover nocturno:px-3 nocturno:py-2.5 nocturno:text-ink">
          {t("pre.fans")} — {nameOf(side)}: {fan.base} + 🎲{fan.dice} = {fan.total}
        </p>,
      );
    }
  }
  for (const side of ["home", "away"] as const) {
    if (!snapshot.inducementsDone[side]) continue;
    const items = snapshot.inducements[side];
    const joined =
      items.length === 0
        ? t("pre.none")
        : items
            .map((item) => `${inducementLabel(displayNameOf(item.id), t)} ×${item.count}`)
            .join(", ");
    lines.push(
      <p key={`ind-${side}`} className="text-sm text-navy nocturno:rounded-xl nocturno:border nocturno:border-border nocturno:bg-fill-hover nocturno:px-3 nocturno:py-2.5 nocturno:text-ink">
        {t("pre.step.inducements")} — {nameOf(side)}: {joined}
      </p>,
    );
  }
  // T28: the granted blessings (only when a side rolled — never a phantom
  // line without prayers).
  for (const side of ["home", "away"] as const) {
    const rolls = snapshot.prayerRolls?.[side] ?? [];
    if (rolls.length === 0) continue;
    lines.push(
      <p key={`prayers-${side}`} className="text-sm text-navy nocturno:rounded-xl nocturno:border nocturno:border-border nocturno:bg-fill-hover nocturno:px-3 nocturno:py-2.5 nocturno:text-ink">
        {t("pre.prayers")} — {nameOf(side)}: {rolls.map((roll) => prayerLabel(roll, t)).join(", ")}
      </p>,
    );
  }
  const kickBoth =
    snapshot.kickDice.home != null && snapshot.kickDice.away != null;
  const kickTie =
    kickBoth && snapshot.kickDice.home === snapshot.kickDice.away;
  const kickWinner: Side | null =
    kickBoth && !kickTie
      ? snapshot.kickDice.home! > snapshot.kickDice.away!
        ? "home"
        : "away"
      : null;
  if (kickTie) {
    lines.push(
      <p key="kick" className="text-sm text-navy nocturno:rounded-xl nocturno:border nocturno:border-border nocturno:bg-fill-hover nocturno:px-3 nocturno:py-2.5 nocturno:text-ink">
        {t("pre.report.tie", { die: snapshot.kickDice.home! })}
      </p>,
    );
  } else if (kickWinner != null) {
    lines.push(
      <p key="kick" className="text-sm text-navy nocturno:rounded-xl nocturno:border nocturno:border-border nocturno:bg-fill-hover nocturno:px-3 nocturno:py-2.5 nocturno:text-ink">
        {t("pre.report.won", { home: snapshot.kickDice.home!, away: snapshot.kickDice.away!, team: nameOf(kickWinner) })}
      </p>,
    );
  }
  if (snapshot.kicking != null) {
    lines.push(
      <p key="kicking" className="text-sm text-navy nocturno:rounded-xl nocturno:border nocturno:border-border nocturno:bg-fill-hover nocturno:px-3 nocturno:py-2.5 nocturno:text-ink">
        {t("pre.receives", { team: nameOf(snapshot.kicking === "home" ? "away" : "home") })}
      </p>,
    );
  }
  return (
    <div
      role="region"
      aria-label={t("pre.report.title")}
      className="mt-4 border-t border-navy/15 pt-3 nocturno:flex nocturno:flex-col nocturno:gap-2 nocturno:border-border nocturno:pt-4"
    >
      <h3 className="font-semibold text-navy nocturno:font-display nocturno:text-lg nocturno:font-normal nocturno:uppercase nocturno:tracking-wide nocturno:text-ink">{t("pre.report.title")}</h3>
      {lines.length === 0 ? (
        <p className="text-sm text-navy">{t("pre.report.empty")}</p>
      ) : (
        lines
      )}
    </div>
  );
}

/**
 * S7.5 — the FINAL grouped display («Tourplay»-style): once BOTH coaches
 * finished their sequence, every pre-match roll is bundled in ONE compact
 * block that groups the four phases with both teams side by side («mostraremos
 * por pantalla todas las tiradas englobadas como hace tourplay»).
 */
export function ActaPreMatchSummary({
  homeName,
  awayName,
  snapshot,
}: {
  homeName: string;
  awayName: string;
  snapshot: ActaPreMatchSnapshot;
}) {
  const { t } = useI18n();
  const nameOf = (side: Side) => (side === "home" ? homeName : awayName);
  const fanCell = (side: Side) => {
    const fan = snapshot.fans[side];
    return fan == null ? "—" : `${fan.base} + 🎲${fan.dice} = ${fan.total}`;
  };
  const cartLines = (side: Side) => {
    const items = snapshot.inducements[side];
    if (items.length === 0) return [t("pre.none")];
    return items.map((item) => {
      // Star lines render by name with their fixed price (S8/U9).
      const price =
        getStarPlayer(item.id)?.costGp ?? getInducement(item.id)?.price;
      return price == null
        ? `${inducementLabel(displayNameOf(item.id), t)} ×${item.count}`
        : `${inducementLabel(displayNameOf(item.id), t)} ×${item.count} — ${formatMo(price)} ${t("acta.gold")}`;
    });
  };
  const kickBoth =
    snapshot.kickDice.home != null && snapshot.kickDice.away != null;
  const kickTie =
    kickBoth && snapshot.kickDice.home === snapshot.kickDice.away;
  const kickWinner: Side | null =
    kickBoth && !kickTie
      ? snapshot.kickDice.home! > snapshot.kickDice.away!
        ? "home"
        : "away"
      : null;
  // T28: the «Plegarias» phase row renders ONLY when some side rolled —
  // without prayers the grouped display stays byte-identical.
  const prayerCells = (side: Side) => {
    const rolls = snapshot.prayerRolls?.[side] ?? [];
    return rolls.length === 0 ? ["—"] : rolls.map((roll) => prayerLabel(roll, t));
  };
  const anyPrayers = (["home", "away"] as const).some(
    (side) => (snapshot.prayerRolls?.[side] ?? []).length > 0,
  );
  return (
    <div
      role="region"
      aria-label={t("pre.report.title")}
      className="mt-4 border-t border-navy/15 pt-3 nocturno:flex nocturno:flex-col nocturno:gap-2 nocturno:border-border nocturno:pt-4"
    >
      <h3 className="font-semibold text-navy nocturno:font-display nocturno:text-lg nocturno:font-normal nocturno:uppercase nocturno:tracking-wide nocturno:text-ink">{t("pre.report.title")}</h3>
      <table
        aria-label={t("pre.summary")}
        className="mt-2 w-full border-collapse text-left text-xs text-ink"
      >
        <thead>
          <tr className="border-b border-navy/20 nocturno:border-border nocturno:text-slate font-display uppercase tracking-wide text-navy">
            <th className="py-1 nocturno:py-2 pr-2 font-bold">{t("pre.phase")}</th>
            <th className="py-1 nocturno:py-2 pr-2 font-bold">{homeName}</th>
            <th className="py-1 nocturno:py-2 font-bold">{awayName}</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-b border-navy/10 nocturno:border-border">
            <th
              scope="row"
              className="py-1 pr-2 nocturno:py-2 font-display font-bold text-navy"
            >
              {t("pre.fans")}
            </th>
            <td className="py-1 nocturno:py-2 pr-2">{fanCell("home")}</td>
            <td className="py-1 nocturno:py-2">{fanCell("away")}</td>
          </tr>
          <tr className="border-b border-navy/10 nocturno:border-border">
            <th
              scope="row"
              className="py-1 pr-2 nocturno:py-2 font-display font-bold text-navy"
            >
              {t("pre.weather")}
            </th>
            <td className="py-1 nocturno:py-2" colSpan={2}>
              {snapshot.weather == null
                ? "—"
                : `2D6 = ${snapshot.weather.roll} · ${
                    weatherLabel(weatherFromRoll(snapshot.weather.roll).kind, t)
                  }`}
            </td>
          </tr>
          <tr className="border-b border-navy/10 nocturno:border-border">
            <th
              scope="row"
              className="py-1 pr-2 nocturno:py-2 font-display font-bold text-navy"
            >
              {t("pre.step.inducements")}
            </th>
            <td className="py-1 nocturno:py-2 pr-2">
              {cartLines("home").map((line) => (
                <p key={line}>{line}</p>
              ))}
            </td>
            <td className="py-1 nocturno:py-2">
              {cartLines("away").map((line) => (
                <p key={line}>{line}</p>
              ))}
            </td>
          </tr>
          {anyPrayers ? (
            <tr className="border-b border-navy/10 nocturno:border-border">
              <th
                scope="row"
                className="py-1 pr-2 nocturno:py-2 font-display font-bold text-navy"
              >
                {t("pre.prayers")}
              </th>
              <td className="py-1 nocturno:py-2 pr-2">
                {prayerCells("home").map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </td>
              <td className="py-1 nocturno:py-2">
                {prayerCells("away").map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </td>
            </tr>
          ) : null}
          <tr className="border-b border-navy/10 nocturno:border-border">
            <td className="py-1 text-xs text-ink/70" colSpan={3}>
              {t("acta.header.pettyCash")}.
            </td>
          </tr>
          <tr>
            <th
              scope="row"
              className="py-1 pr-2 nocturno:py-2 font-display font-bold text-navy"
            >
              {t("pre.rollOff")}
            </th>
            <td className="py-1 nocturno:py-2 pr-2">🎲{snapshot.kickDice.home ?? "—"}</td>
            <td className="py-1 nocturno:py-2">🎲{snapshot.kickDice.away ?? "—"}</td>
          </tr>
        </tbody>
      </table>
      <p className="mt-2 text-sm font-semibold text-navy">
        {t("pre.summaryToss", {
          home: snapshot.kickDice.home ?? "?",
          away: snapshot.kickDice.away ?? "?",
          outcome: kickTie
            ? t("pre.tossTie")
            : kickWinner != null
              ? t("pre.tossWinner", { team: nameOf(kickWinner) })
              : t("pre.pendingLower"),
        })}
      </p>
      {snapshot.kicking != null ? (
        <p className="text-sm font-semibold text-navy">
          {t("pre.receives", { team: nameOf(snapshot.kicking === "home" ? "away" : "home") })}
        </p>
      ) : null}
    </div>
  );
}

/**
 * S7.9 — the POST-sequence receiver decision: only the toss WINNER gets it,
 * rendered as RADIO inputs styled like the wizard's buttons (real inputs,
 * button look — «input checkbox con diseño como si fuera un botón», in
 * radio flavor because the choice is single). «Aceptar» records who KICKS:
 * the rival of the selected receiver.
 */
export function ActaReceiverPicker({
  homeName,
  awayName,
  onCommit,
}: {
  homeName: string;
  awayName: string;
  onCommit: ActaPreMatchCaptureProps["onCommit"];
}) {
  const { t } = useI18n();
  const [receiver, setReceiver] = useState<Side | null>(null);
  const nameOf = (side: Side) => (side === "home" ? homeName : awayName);
  return (
    <div
      role="group"
      aria-label={t("pre.whoReceives")}
      className="mt-3 border border-red/40 px-4 py-4 nocturno:rounded-2xl nocturno:bg-error-fill"
    >
      <p className="font-display text-sm font-bold uppercase tracking-[0.16em] text-red">
        {t("pre.whoReceives")}
      </p>
      <p className="mt-1 text-xs text-ink">
        {t("pre.youWon")}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {(["home", "away"] as const).map((side) => (
          <label
            key={side}
            className={`cursor-pointer rounded-sm border px-3 py-1.5 font-display text-xs font-bold uppercase tracking-wide has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-red ${
              receiver === side
                ? "border-navy bg-navy text-white hover:bg-navy"
                : "border-navy/30 text-navy hover:bg-fill-hover"
            }`}
          >
            <input
              type="radio"
              name="bb-receiver"
              className="sr-only"
              checked={receiver === side}
              onChange={() => setReceiver(side)}
            />
            {t("pre.receivesOption", { team: nameOf(side) })}
          </label>
        ))}
      </div>
      <button
        type="button"
        className={`${PRIMARY} mt-3`}
        disabled={receiver == null}
        onClick={() => {
          if (receiver == null) return;
          onCommit({
            step: "kicking",
            kicking: receiver === "home" ? "away" : "home",
          });
        }}
      >
        {t("pre.accept")}
            </button>
    </div>
  );
}

/**
 * The acta's opening section — THREE states derived from the capture itself
 * (S7.3–S7.5, no new state flags; `sideCompleteOf` is the only gate):
 * - `!mine` — the current report + «Completar/Editar» trigger (wizard modal).
 * - `mine && !theirs` (S7.4) — «{t("pre.waiting")}»; my finished
 *   sequence is CLOSED (S7.3: no edit trigger).
 * - `mine && theirs` (S7.5) — the final grouped display; no edit trigger.
 *   Plus S7.9: while the toss winner has not picked who receives, the winner
 *   gets the receiver picker and the loser a waiting line (the pick gates
 *   the MATCH via `preMatchComplete`).
 */
export interface ActaPreMatchSectionProps extends ActaPreMatchCaptureProps {
  /** Controlled modal state; uncontrolled (closed) when omitted. */
  open?: boolean;
  /** Called whenever the modal wants to open/close (controlled mode). */
  onOpenChange?: (open: boolean) => void;
}

export function ActaPreMatchSection(props: ActaPreMatchSectionProps) {
  const { t } = useI18n();
  const [internalOpen, setInternalOpen] = useState(false);
  const controlled = props.open !== undefined;
  const open = props.open ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (!controlled) setInternalOpen(next);
    props.onOpenChange?.(next);
  };
  const { snapshot, viewerSide } = props;
  const rivalSide: Side = viewerSide === "home" ? "away" : "home";
  const nameOf = (side: Side) =>
    side === "home" ? props.homeName : props.awayName;
  const mine = sideCompleteOf(snapshot, viewerSide);
  const theirs = sideCompleteOf(snapshot, rivalSide);
  const kickBoth =
    snapshot.kickDice.home != null && snapshot.kickDice.away != null;
  const kickTie =
    kickBoth && snapshot.kickDice.home === snapshot.kickDice.away;
  const kickWinner: Side | null =
    kickBoth && !kickTie
      ? snapshot.kickDice.home! > snapshot.kickDice.away!
        ? "home"
        : "away"
      : null;
  const hasCapture =
    snapshot.fans[viewerSide] != null ||
    snapshot.weatherDice[viewerSide] != null ||
    snapshot.inducementsDone[viewerSide] ||
    snapshot.kickDice[viewerSide] != null ||
    snapshot.kicking != null;
  return (
    <section
      aria-label={t("pre.title")}
      className="mt-4 border border-navy/20 bg-white p-4 nocturno:rounded-2xl nocturno:border-border nocturno:bg-panel nocturno:p-5"
    >
      <h2 className="text-lg font-bold text-navy nocturno:font-display nocturno:text-[22px] nocturno:font-normal nocturno:uppercase nocturno:tracking-wide nocturno:text-ink">{t("pre.title")}</h2>
      {!mine ? (
        <>
          <p className="text-sm text-navy nocturno:text-slate">
            {t("pre.yourPart")}
          </p>
          <button
            type="button"
            className="mt-2 rounded-sm bg-navy px-4 py-2 nocturno:mt-3 nocturno:min-h-11 nocturno:rounded-xl nocturno:px-5 font-display text-xs font-bold uppercase tracking-wide text-white hover:bg-navy-hover"
            onClick={() => setOpen(true)}
          >
            {hasCapture
              ? t("pre.edit")
              : t("pre.complete")}
          </button>
          <ActaPreMatchReport
            homeName={props.homeName}
            awayName={props.awayName}
            snapshot={snapshot}
          />
        </>
      ) : !theirs ? (
        /* S7.4 — my sequence is finished and closed (S7.3): wait for the rival. */
        <div role="status" className="mt-3 border border-navy/20 px-4 py-6 nocturno:rounded-2xl nocturno:border-border nocturno:bg-background">
          <p className="font-display text-xl font-bold uppercase tracking-[0.16em] text-red">
            {t("pre.waiting")}
          </p>
          <p className="mt-3 text-sm text-ink">{t("pre.opponent", { team: nameOf(rivalSide) })}</p>
          <p className="mt-1 text-sm text-ink">
            {t("pre.theirsIncomplete")}
          </p>
        </div>
      ) : (
        /* S7.5 — both finished: every roll bundled Tourplay-style. */
        <>
          {/* S7.9 — after the sequence, the toss WINNER picks who receives. */}
          {kickWinner != null && snapshot.kicking == null ? (
            kickWinner === viewerSide ? (
              <ActaReceiverPicker
                homeName={props.homeName}
                awayName={props.awayName}
                onCommit={props.onCommit}
              />
            ) : (
              <p
                role="status"
                className="mt-3 border border-navy/20 px-4 py-3 text-sm text-navy nocturno:rounded-xl nocturno:border-border nocturno:bg-background"
              >
                {t("pre.waitingReceiver", { team: nameOf(kickWinner) })}
              </p>
            )
          ) : null}
          <ActaPreMatchSummary
            homeName={props.homeName}
            awayName={props.awayName}
            snapshot={snapshot}
          />
        </>
      )}
      {/* The wizard modal renders nothing while closed. It stays mounted in
          every state so the coach can still press «Finalizar» after the last
          die completes their side (the trigger is already gone by then). It
          can only OPEN via the trigger above — so a finished sequence can
          never be edited (S7.3). */}
      {/* Keyed by side: the step cursor and the uncommitted dice and cart
          belong to ONE coach, and the sides can differ in step count
          («Plegarias»). Only the demo ever switches sides in place. */}
      <ActaPreMatchWizard
        key={viewerSide}
        {...props}
        open={open}
        onDismiss={() => setOpen(false)}
        onFinish={() => setOpen(false)}
      />
    </section>
  );
}
