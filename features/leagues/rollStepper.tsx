"use client";

import { t as translate, DEFAULT_LOCALE } from "@/lib/i18n/dictionaries";
import {
  resolveInjury,
  permanentAttribute,
  type InjuryOutcomeKind,
} from "@/lib/rules/injuries";
import { casualtyBandLabel, type TFunc } from "./liveEventLabels";

/**
 * The shared 1D16(+1D6) roll picker for the live action strip (b2/D3). A compact
 * controlled stepper of roll values (no selects): each chip shows ONLY its raw
 * number, while the derived band is exposed to assistive tech through the
 * `aria-label` built from `roll16OptionLabel` / `roll6OptionLabel` (RAU-42). The
 * 1D6 group appears only when the derived band is `permanent` (13-14). The band
 * is DERIVED client-side via the same `resolveInjury` mirror used by the old
 * controls for UX, but the SERVER stays authoritative — the client only ever
 * submits the raw roll values.
 *
 * Testids: `roll-stepper-16` / `roll-stepper-6` containers and `roll-option-{n}`
 * per raw value (scoped by their container — the 1D6 group reuses the same
 * roll-option pattern so its 1..6 never collide with the 1D16 group).
 */

/** The es-default translator (Spanish fallback when no `t` is passed). */
const esT: TFunc = (key, params) => translate(DEFAULT_LOCALE, key, params);

export const ROLL16_VALUES = Array.from({ length: 16 }, (_, i) => i + 1);
export const ROLL6_VALUES = Array.from({ length: 6 }, (_, i) => i + 1);

/** Each band's 1D16 range, derived from the rulebook mirror. */
const BAND_RANGES = [...new Set(ROLL16_VALUES.map((n) => resolveInjury(n).kind))].map((kind) => {
  const rolls = ROLL16_VALUES.filter((n) => resolveInjury(n).kind === kind);
  return { kind, range: `${rolls[0]}-${rolls[rolls.length - 1]}` };
});

/**
 * LM-27: the 1D16 severity chip styling per injury band — SAME `resolveInjury`
 * mapping that drives the label. `chip` fills the option background so each band
 * carries its severity color (the band is never hidden when selected); `text`
 * is the dark-on-fill text color that keeps every chip readable under WCAG AA on
 * the light panel. The coloured fills and dark text are the ONLY new colors
 * (MV-7's five-band ramp); Tailwind JIT needs each arbitrary value spelled out.
 *
 * Selected = band fill + a navy ring (the ring, not a navy fill, marks the
 * choice) so the severity band stays visible AND the selection is unambiguous.
 */
export const SEVERITY_CLASS: Record<InjuryOutcomeKind, { chip: string; text: string }> = {
  bruise: { chip: "border-bruise-border bg-bruise-fill", text: "text-bruise-text" },
  apaleado: { chip: "border-apaleado-border bg-apaleado-fill", text: "text-apaleado-text" },
  grave: { chip: "border-grave-border bg-grave-fill", text: "text-grave-text" },
  permanent: { chip: "border-permanent-border bg-permanent-fill", text: "text-permanent-text" },
  dead: { chip: "border-dead-border bg-dead-fill", text: "text-dead-text" },
};

/** The navy ring marking the selected 1D16 chip on top of its band fill. */
const SELECTED_RING = "ring-2 ring-navy";

/**
 * RAU-42: the 1D16 option ACCESSIBLE NAME — "{roll} → {band}" ("8 → Magullado"),
 * with the required-1D6 hint appended to the permanent band ("13 → Permanente
 * (tira 1D6)"). The chip renders only the raw number; this label is applied as
 * `aria-label` so screen readers still get the band. The option's VALUE stays
 * the raw roll; only the accessible name derives it.
 */
export function roll16OptionLabel(n: number, fn: TFunc = esT): string {
  const kind = resolveInjury(n).kind;
  return fn("match.controls.roll16Option", {
    roll: n,
    band: casualtyBandLabel(kind, fn),
  }) + (kind === "permanent" ? fn("match.controls.roll6Suffix") : "");
}

/** RAU-42: the 1D6 option ACCESSIBLE NAME — "{roll} → −{attr}" ("5 → −AG"). The
 * chip renders only the raw number; this label is applied as `aria-label`. The
 * option value stays the raw roll. */
export function roll6OptionLabel(n: number, fn: TFunc = esT): string {
  return fn("match.controls.roll6Option", { roll: n, attr: permanentAttribute(n).toUpperCase() });
}

export interface RollStepperProps {
  /** The currently selected 1D16 raw value ("" = none selected yet). */
  roll16: number | "";
  /** The selected 1D6 value ("" until required); only meaningful when permanent. */
  roll6: number | "";
  onRoll16: (n: number) => void;
  onRoll6: (n: number) => void;
  /** The active translator (the live app passes `useI18n().t`). */
  fn?: TFunc;
}

export function RollStepper({ roll16, roll6, onRoll16, onRoll6, fn }: RollStepperProps) {
  const resolve = fn ?? esT;
  const derivedKind = roll16 === "" ? null : resolveInjury(roll16).kind;
  const needsRoll6 = derivedKind === "permanent";

  return (
    <div className="flex flex-col gap-2">
      <div
        aria-label="1D16"
        data-testid="roll-stepper-16"
        className="flex flex-wrap gap-1.5"
      >
        {ROLL16_VALUES.map((n) => {
          const label = roll16OptionLabel(n, resolve);
          const kind = resolveInjury(n).kind;
          const severity = SEVERITY_CLASS[kind];
          const selected = roll16 === n;
          return (
            <button
              key={n}
              type="button"
              data-testid={`roll-option-${n}`}
              data-band={kind}
              aria-label={label}
              aria-pressed={selected}
              onClick={() => onRoll16(n)}
              className={`rounded border px-2 py-1 text-xs font-bold ${severity.text} ${severity.chip} ${
                selected ? SELECTED_RING : ""
              }`}
            >
              {n}
            </button>
          );
        })}
      </div>
      {/* The chips show raw numbers; the legend names each band without
          relying on the severity colour. */}
      <p data-testid="roll-legend-16" className="text-[11px] leading-snug text-slate">
        {BAND_RANGES.map(({ kind, range }) => `${range} ${casualtyBandLabel(kind, resolve)}`).join(" · ")}
      </p>
      {needsRoll6 ? (
        <div
          aria-label="1D6"
          data-testid="roll-stepper-6"
          className="flex flex-wrap gap-1.5"
        >
          {ROLL6_VALUES.map((n) => {
            const label = roll6OptionLabel(n, resolve);
            const selected = roll6 === n;
            return (
              <button
                key={n}
                type="button"
                data-testid={`roll-option-${n}`}
                aria-label={label}
                aria-pressed={selected}
                onClick={() => onRoll6(n)}
                className={`rounded border px-2 py-1 text-xs font-bold ${
                  selected
                    ? "border-red bg-red text-white"
                    : "border-border bg-panel text-navy hover:bg-background"
                }`}
              >
                {n}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
