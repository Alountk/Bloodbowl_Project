/**
 * Spanish labels for the live event timeline (LM-10, MV-7) plus the band→display
 * and SPP derivations (LM-18/LM-19). Pure functions — event payloads stay
 * structured server-side; only the client maps kind+payload to a human label.
 * The minimum taxonomy: start, turn, touchdown, completion, casualty (with the
 * Design-A band bucket), foul, mvp, end of half, end of match, plus the kickoff
 * kinds expensive_mistake/fan_factor (LM-24). Unknown kinds pass through unchanged.
 * `turn` and `turnStart` labels are AUDIT labels (LM-16): the feed never renders
 * the `turn` row, and the `turnStart` card overrides this label with the
 * team-specific "Turno {team}" text (RAU-36/37).
 */

import { DEFAULT_LOCALE, t as translate } from "@/lib/i18n/dictionaries";
import {
  crowdSppException,
  foulSppException,
  type ActivePrayers,
} from "@/lib/rules/inducements";
import { resolveInjury } from "@/lib/rules/injuries";
import { sppSkillFlags } from "@/features/teams/data/skills";
import type { IconName } from "./icons";

/** The translator shape used by the label functions (es default fallback). */
export type TFunc = (key: string, params?: Record<string, string | number>) => string;

/** The es-default translator used when a caller passes no `t` (test/audit). */
const esT: TFunc = (key, params) => translate(DEFAULT_LOCALE, key, params);

export interface LiveEventLabelInput {
  kind: string;
  half: number;
  turnNumber: number;
  payload: Record<string, unknown>;
}

/**
 * Resolves a cause code to its display label. `t` carries the active locale;
 * unknown causes fall back to the Spanish map index (never throws). The
 * `match.cause.*` keys mirror the `CAUSE_LABELS` es map byte-for-byte.
 */
export function causeLabel(cause: string, fn: TFunc = esT): string {
  const key = `match.cause.${cause}`;
  const translated = fn(key);
  return translated === key ? CAUSE_LABELS[cause] ?? cause : translated;
}

/**
 * Resolves a kickoff expensive-mistake outcome code to its display label. `t`
 * carries the active locale; unknown outcomes fall back to the Spanish map
 * index (never throws). Mirrors `KICKOFF_OUTCOME_LABELS`.
 */
export function outcomeLabel(outcome: string, fn: TFunc = esT): string {
  const key = `match.outcome.${outcome}`;
  const translated = fn(key);
  return translated === key ? KICKOFF_OUTCOME_LABELS[outcome] ?? outcome : translated;
}

/**
 * The casualty causes mapped to their display labels (MVT-5): `blitz` →
 * "Blitz", `foul` → "Falta", `dodge` → "Esquivando — se cayó", `crowd` → "El
 * público", `block` → "Bloqueo". `penetration` was folded into `blitz` (RAU-41).
 * T27 (L87/L88) adds the two skill-row causes: `specialAction` — a casualty
 * caused by a SPECIAL ACTION (Motosierra, Apuñalar, Vomitar proyectiles,
 * Aliento de fuego, Bomba… — the open set is display detail, never an award
 * switch) — and `thrownLanding` — the Lanzar compañero landing/bounce hit.
 * Callers map an unknown cause through the index so it never throws (bare value
 * fallback).
 */
export const CAUSE_LABELS: Record<string, string> = {
  blitz: "Blitz",
  foul: "Falta",
  dodge: "Esquivando — se cayó",
  crowd: "El público",
  block: "Bloqueo",
  specialAction: "Acción especial",
  thrownLanding: "Aterrizó sobre el rival",
};

/**
 * Design-A per-kind inline SVG icon name (rulebook-light, no icon library,
 * MV-7): the kind maps to a Material-Design-Icons-style path in `./icons`.
 * The casualty sub-buckets are resolved by `casualtyIcon` (grave for a death,
 * helmet for a lasting Baja, hospital for a bruise Herida) at the render site;
 * unknown kinds fall back to the football glyph (never throws).
 */
export const EVENT_GLYPH: Record<string, IconName> = {
  start: "timer",
  td: "football",
  completion: "hand",
  interception: "hand",
  throwTeamMate: "shirt",
  landedSafe: "check",
  foul: "cleat",
  mvp: "trophy",
  endHalf: "timer",
  endMatch: "flag",
  concede: "flag-variant",
  expensive_mistake: "money-bag",
  fan_factor: "account-group",
  turnStart: "hand",
  people: "account-group",
  journeyman: "shirt",
  // DEMO-ONLY (S3 · T4): the production server never emits `kickoff` —
  // openspec MVT-6 forbids surfacing kickoff-table events in the production
  // feed. Entry kept so demo kickoff rows never fall back to bare football.
  kickoff: "dice",
};

/**
 * The casualty band → inline SVG icon trio (MVT-5/v7): a `dead` band renders
 * the grave, a `bruise` the hospital (Herida), and every other lasting band
 * (apaleado/grave/permanent) — plus unknown/missing — the helmet (Baja).
 */
export function casualtyIcon(payload: Record<string, unknown>): IconName {
  const band = typeof payload.band === "string" ? payload.band : null;
  if (band === "dead") return "grave";
  if (band === "bruise") return "hospital";
  return "helmet";
}

/**
 * LM-12/D1: reads the additive `bothDown` marker off a casualty payload. The
 * non-active coach's both-down record (the fallen blocker's card) carries
 * `bothDown: true`; a plain block defender record carries NO marker. Pure and
 * strict: only a literal `true` counts — absent, `false` or a stray/type
 * mismatch all read false (the server bound-checks the marker, D1).
 */
export function isBothDownCasualty(payload: Record<string, unknown>): boolean {
  return payload.bothDown === true;
}

/**
 * b5: the localized "(Ambos derribados)" marker copy for a both-down casualty.
 * Returns null for a casualty that is NOT both-down (the marker only renders on
 * the non-active coach's own block record — D1). Falls back to the Spanish copy
 * when the active locale lacks `match.event.bothDown` (slice c wires the EN key).
 */
export function bothDownMarkerLabel(payload: Record<string, unknown>, fn: TFunc = esT): string | null {
  if (!isBothDownCasualty(payload)) return null;
  const key = "match.event.bothDown";
  const translated = fn(key);
  return translated === key ? "Ambos derribados" : translated;
}

/**
 * The casualty band sub-line rendered under the label (v7): "¡Muerto!" for a
 * death, "Se pierde el próximo partido" for every lasting non-dead band, and
 * "Lesión molesta" for a bruise. Unknown/missing bands → null (no sub-line).
 */
export function bandSubLabel(payload: Record<string, unknown>, fn: TFunc = esT): string | null {
  const band = typeof payload.band === "string" ? payload.band : null;
  switch (band) {
    case "dead":
      return fn("match.band.dead");
    case "bruise":
      return fn("match.band.bruise");
    case "apaleado":
    case "grave":
    case "permanent":
      return fn("match.band.lasting");
    default:
      return null;
  }
}

/**
 * RAU-39: the rulebook Spanish label for an injury band (1D16 table), used by
 * the feed's roll sub-lines ("Tirada 1D16: 13 · Permanente"). Mirrors the
 * result-summary `casualtyKindLabel` mapping; unknown bands pass through.
 */
export function casualtyBandLabel(band: string, fn: TFunc = esT): string {
  switch (band) {
    case "bruise":
      return fn("match.casualty.bruise");
    case "apaleado":
      return fn("match.casualty.apaleado");
    case "grave":
      return fn("match.casualty.grave");
    case "permanent":
      return fn("match.casualty.permanent");
    case "dead":
      return fn("match.casualty.dead");
    default:
      return band;
  }
}

/**
 * RAU-39: the roll sub-line for the INJURY card — "Tirada 1D16: {roll16}" (the
 * band is already conveyed by the label + band sub-line). Missing/non-numeric
 * rolls → null (legacy payloads keep the bare card, never throw).
 */
export function casualtyRollLine(payload: Record<string, unknown>, fn: TFunc = esT): string | null {
  const roll16 = payload.roll16;
  if (typeof roll16 !== "number") return null;
  return fn("match.roll16", { roll: roll16 });
}

/**
 * RAU-39: the sub-line for the DERIVED ACTION card on the CAUSER's side —
 * "{causer} hace una herida a {victim}" (the causer earns the SPP; the roll and
 * band belong to the INJURY card on the victim's side). Either name missing →
 * null (the bare cause label renders, never throws).
 */
export function casualtyActionLine(
  payload: Record<string, unknown>,
  causerName: string,
  victimName: string,
  fn: TFunc = esT,
): string | null {
  if (!causerName || !victimName) return null;
  return fn("match.casualty.doesInjury", { causer: causerName, victim: victimName });
}

/**
 * The kickoff expensive-mistake outcome → Spanish display label (LM-24):
 * "Crisis evitada" | "Incidente menor" | "Incidente grave" | "Catástrofe".
 * The card maps an outcome through the index so an unknown outcome never
 * throws (bare value fallback, forward-compatible).
 */
export const KICKOFF_OUTCOME_LABELS: Record<string, string> = {
  "crisis-evaded": "Crisis evitada",
  "minor-incident": "Incidente menor",
  "serious-incident": "Incidente grave",
  catastrophe: "Catástrofe",
};

/**
 * DEMO-ONLY (S3 · T4): the sequential kickoff rows' phase labels
 * (`kickoff` payload `phase: roll|event|duel|award`). The production server
 * never emits `kickoff` — openspec MVT-6 forbids surfacing kickoff-table
 * events in the production feed. A row carrying its `note` registro line
 * labels with that note instead (see `liveEventLabel`).
 */
export const KICKOFF_PHASE_LABELS: Record<string, string> = {
  roll: "Patada inicial · Tirada",
  event: "Patada inicial · Evento",
  duel: "Patada inicial · Duelo",
  award: "Patada inicial · Registro",
};

/**
 * T17 (S10.1 · S4 Combate): the five block-die faces as Spanish chip labels
 * (lib/rules/blocks `BlockDieFace` ids — UI copy over the engine's ids, never
 * a rules table). Unknown ids fall through; loops over this map never throw.
 */
export const BLOCK_FACE_LABELS: Record<string, string> = {
  attackerDown: "El atacante cae",
  bothDown: "Ambos caen",
  push: "Empujón",
  defenderStumbles: "El defensor tropieza",
  defenderDown: "El defensor cae",
};

/**
 * T17 (S10.2): the derribo-row suffix naming WHO fell — only the faces that
 * are NOT a plain defender knockdown need one («Derribo» alone already means
 * the defender went down). A push never builds a row.
 */
const KNOCKDOWN_FACE_SUFFIX: Record<string, string> = {
  attackerDown: "cae el atacante",
  bothDown: "ambos caen",
};

/**
 * T17 (S10.2): the composed label of the standalone «Derribo» row —
 * "Derribo" + WHO fell + the recorded armour line (2D6 vs the victim's AV,
 * compact «Ar 7 (9+) rota|aguanta» — the `roster.header.av` "AR"
 * abbreviation). Dictionary key first (the `causeLabel` pattern), then the
 * fixed Spanish fallback. Never throws: missing/malformed payload parts are
 * simply skipped.
 */
export function knockdownLabel(
  payload: Record<string, unknown>,
  fn: TFunc = esT,
): string {
  const key = "match.event.knockdown";
  const translated = fn(key);
  const head = translated === key ? "Derribo" : translated;
  const parts: string[] = [head];
  const face = typeof payload.face === "string" ? payload.face : null;
  const suffix = face != null ? KNOCKDOWN_FACE_SUFFIX[face] : null;
  if (suffix != null) parts.push(suffix);
  const roll = typeof payload.armourRoll === "number" ? payload.armourRoll : null;
  if (roll != null) {
    const av = typeof payload.victimAv === "number" ? payload.victimAv : null;
    const broken = payload.armourBroken;
    const outcome = broken === true ? "rota" : broken === false ? "aguanta" : null;
    const line = av != null ? `Ar ${roll} (${av}+)` : `Ar ${roll}`;
    parts.push(outcome != null ? `${line} ${outcome}` : line);
  }
  return parts.join(" · ");
}

/**
 * Formats a treasury value in the es-ES style: dot-thousands plus a literal
 * " M.O." (LM-24). Pure — callers decide whether a missing field renders the
 * line at all.
 */
export function formatTreasury(value: number, fn: TFunc = esT): string {
  return `${new Intl.NumberFormat("es-ES").format(value)}${fn("match.treasuryUnit")}`;
}

/**
 * T18 (folder-tab acta rows, design/acta-folder-tabs/01): the CATEGORY tab of
 * an acta row/card — the short labels the folder design puts on the top-left
 * tab (L60 user words: «en la solapa pondriamos Casualty / Ambos derribados /
 * etc»). Rules (L60/L61/L63):
 *  - the tab names WHAT HAPPENED («Pase», «TD») — NEVER the SPP award (SPP is
 *    a consequence and lives on the bottom-right tab);
 *  - ONLY the casualty category takes the red tab (`injury`);
 *  - the combat chain shortens to its category («Derribo» / «Ambos
 *    derribados») — the composed «Derribo · Ar …» label stays the row's text.
 * Null for kinds with no combat/scored category — the caller falls back to its
 * own label (never throws).
 */
export function eventCategoryTab(
  event: LiveEventLabelInput,
  fn: TFunc = esT,
): { label: string; injury?: boolean } | null {
  switch (event.kind) {
    case "casualty":
      return { label: "Casualty", injury: true };
    case "td":
      return { label: "TD" };
    case "completion":
      return { label: fn("acta.tab.pass") };
    case "knockdown": {
      const face = typeof event.payload.face === "string" ? event.payload.face : null;
      return { label: fn(face === "bothDown" ? "acta.tab.bothDown" : "acta.tab.knockdown") };
    }
    default:
      return null;
  }
}

/**
 * T19 (mirror-chat who-line, design/acta-folder-tabs/04): the SHORT team name
 * for the who-line («Khalid · Águilas» from «Águilas de Khemri») — a trailing
 * «de/del/de la/…» qualifier is dropped (the demo's team names are «X de Y»).
 * Qualifier-less names pass through whole (never throws, never empties).
 */
export function teamShortName(name: string): string {
  const short = name
    .replace(/\s+(?:de(?:l| la| los| las)?|of(?: the)?)\s.*$/i, "")
    .trim();
  return short.length > 0 ? short : name;
}

/**
 * T19: the mirror-chat who-line copy «Player · Team» (artboard 04: «Khalid ·
 * Águilas» / «Grishnak · Colmillos») — rendered above the row description,
 * colored per side at the render site (home navy / away red).
 */
export function whoLineLabel(playerName: string, teamName: string): string {
  return `${playerName} · ${teamShortName(teamName)}`;
}

/** A casualty band mapped to its Design-A display bucket (LM-18). */
export interface BandDisplay {
  label: string;
  stars: number;
}

/**
 * Maps the 5 injury bands to the 2 Design-A display buckets (LM-18): a `bruise`
 * renders "Herida" (★0); every lasting band (`apaleado|grave|permanent|dead`)
 * renders "Baja" (★2). Unknown bands pass through with zero stars (never
 * throws, forward-compatible with new bands).
 */
export function bandToDisplay(band: string, fn: TFunc = esT): BandDisplay {
  switch (band) {
    case "bruise":
      return { label: fn("match.event.casualty.bruise"), stars: 0 };
    case "apaleado":
    case "grave":
    case "permanent":
    case "dead":
      return { label: fn("match.event.casualty.lasting"), stars: 2 };
    default:
      return { label: band, stars: 0 };
  }
}

/**
 * RAU-13: the journeyman join line for the timeline card — "{name} se une como
 * novato" (one novato) or "{name} se unen como novatos" (several), where
 * {name} is the per-side names list joined. A payload without a non-empty
 * `names` array → null (defensive — the card then falls back to the kind label).
 */
export function journeymanJoinLabel(
  payload: Record<string, unknown>,
  fn: TFunc = esT,
): string | null {
  const names = payload.names;
  if (!Array.isArray(names) || names.length === 0 || typeof names[0] !== "string") return null;
  const name = names.join(", ");
  const key = names.length === 1 ? "match.event.journeymanJoin" : "match.event.journeymanJoinMany";
  return fn(key, { name });
}

/**
 * LM-13 (Slice E): the acta-vocabulary scored-action labels — the SAME Spanish
 * wording as the acta wizard's `acta.accion.*` options ("Intercepción",
 * "Lanzar compañero", "Aterrizar sano") so the live feed and the derived acta
 * share one vocabulary. The `match.event.*` key wins when the dictionary carries
 * it (it does not yet — the i18n dictionaries are outside this slice's edit
 * surfaces); the Spanish map is the es fallback (the `causeLabel` pattern).
 */
export const SCORED_ACTION_LABELS: Record<string, string> = {
  interception: "Intercepción",
  throwTeamMate: "Lanzar compañero",
  landedSafe: "Aterrizar sano",
};

/** The SPP star total for an event (LM-19): TD ★3, Completion ★1, MVP ★4, a
 * CAUSED casualty ★2, and any other kind ★0. The LM-13 scored actions follow
 * the bb2025-rules PE table (`lib/rules/pe.ts`): interception ★2,
 * throw-team-mate ★1, landed-safe ★1.
 *
 * T24 (L78 + the user's verbatim correction «magullado da 2 spp porque es una
 * herida!», table «external-assets/Puntos de SPP.md»): a casualty pays ★2 to
 * the causer when a VALID BLOCK action (Block/Blitz) knocked the victim down
 * and the 1D16 injury roll resolved — ANY result, Magullado included. The
 * threshold is the ROLL, never the band. ZERO (user table): Both-Down/pifias
 * (payload.bothDown), auto-lesiones (selfInflicted), Faltas, crowd pushes,
 * failed dodges — and a knockdown whose armour held (no roll, no band) pays
 * nothing. Recovery (Apotecario/Regeneración) never removes the award: the
 * band is final at roll time.
 *
 * T20 (L70) legacy branch (rows WITHOUT a recorded cause): the shipped band
 * derivation stays — `band` wins when present, else the 1D16 roll derives it
 * (`resolveInjury`, the SAME rulebook table the row text uses). T24 case-4
 * «keep it working»: those rows' causer context rides the chain's «Derribo»
 * row (pinned by lib/liveFeed.test.ts + MatchView.test.tsx, outside this
 * slice's edit surfaces).
 *
 * T25 (PR #415 follow-up, «Plegarias a Nuffle»): the CONFIRMED prayer
 * exceptions ride ON TOP of the T24 baseline via the second argument — the
 * EARNING team's active blessing set (the causer's side on a casualty row,
 * the acting side otherwise; the caller resolves the side). 13 «¡Con faltas y
 * a lo loco!» pays +2 for a foul-caused Injury (the earn rule consults the
 * `foulSppException` seam), 10 «Pase perfecto» pays 2 instead of 1 for a
 * completed pass, 11 «Recepciones deslumbrantes» pays the pass-catch +1 on
 * the same completion row, 12 «Apoyo del público» pays +2 for a crowd-push
 * Injury (via `crowdSppException`). Absent/empty set = T24 exactly: the
 * default ZERO rows (foul/crowd/dodge/both-down/self-inflicted/no-roll) all
 * stay pinned — each exception is per-prayer, never a global switch.
 *
 * T27 (L87/L88 — the user's verbatim skill/team map): the per-player skill
 * flags ride the casualty payload as `causerSkills` (the causer's roster
 * record refs — resolved through the features/teams/data/skills catalog) and
 * the per-team «Brutos Peleones» flag as `brawlinBrutes`. THREE skill rows pay
 * the ★2 casualty award on TOP of the T24 zero map: `specialAction` casualties
 * pay with «Innovador Violento», `thrownLanding` knockdowns pay with «Vuelo
 * Letal» (Right-Stuff only — folded into the flag) and escape-fall (`dodge`)
 * casualties pay with «Llave de Brazo» — each DEFAULT stays ★0 without its
 * skill. «Brutos Peleones» MODIFIES the amounts instead: a CAUSED casualty
 * pays ★3 instead of ★2 and a TD ★2 instead of ★3 (nothing else moves). L87
 * closes the skill seam for Faltas: «para las faltas no hay una habilidad,
 * solo plegarias» — the three skills never unlock foul/crowd rows. */
export function eventSpp(
  event: Pick<LiveEventLabelInput, "kind" | "payload">,
  activePrayers: ActivePrayers = [],
): number {
  switch (event.kind) {
    case "td":
      // T27 «Brutos Peleones» (L88): a Touchdown pays ★2 instead of ★3.
      return event.payload.brawlinBrutes === true ? 2 : 3;
    case "completion": {
      // T25 rows 10/11: the completed-pass award (★1) becomes 2 with «Pase
      // perfecto», and the catch adds its own +1 with «Recepciones
      // deslumbrantes» — additive (thrower 2 + catcher 1 = 3 with both).
      let spp = 1;
      if (activePrayers.includes("perfect-pass")) spp += 1;
      if (activePrayers.includes("dazzling-catches")) spp += 1;
      return spp;
    }
    case "interception":
      return 2;
    case "throwTeamMate":
    case "landedSafe":
      return 1;
    case "casualty":
      return casualtySpp(event.payload, activePrayers, false);
    case "mvp":
      return 4;
    default:
      return 0;
  }
}

/** The stored skill refs carried on a casualty payload (`causerSkills` — the
 *  causer's roster record), defensively filtered (never throws). */
function causerSkillRefs(payload: Record<string, unknown>): string[] {
  const raw = payload.causerSkills;
  return Array.isArray(raw) ? raw.filter((ref): ref is string => typeof ref === "string") : [];
}

/** «Brutos Peleones» (T27, L88): a CAUSED casualty pays ★3 instead of ★2 —
 *  the flag modifies the ★2 casualty award only; zero rows stay zero. */
function brawlinCasualtyAward(base: number, brawlinBrutes: boolean): number {
  return base === 2 && brawlinBrutes ? 3 : base;
}

/** The casualty-award rows (T24 + T25 + T27), shared by the settled award
 *  (`eventSpp`) and the pending rows' provisional causal
 *  (`provisionalCasualtySpp`). `provisional` assumes the injury roll WILL
 *  resolve: a causal row provisions the award it will settle (★3 under
 *  «Brutos Peleones») and every zero row still provisions NOTHING — an unmet
 *  seam or flag never flashes a tab. */
function casualtySpp(
  payload: Record<string, unknown>,
  activePrayers: ActivePrayers,
  provisional: boolean,
): number {
  // ZERO rows (user table — see the doc comment above).
  if (payload.bothDown === true || payload.selfInflicted === true) return 0;
  const cause = typeof payload.cause === "string" ? payload.cause : null;
  const roll16 = typeof payload.roll16 === "number" ? payload.roll16 : null;
  const band = typeof payload.band === "string" ? payload.band : null;
  const flags = sppSkillFlags(causerSkillRefs(payload));
  const bb = payload.brawlinBrutes === true;
  const pay = () => brawlinCasualtyAward(2, bb);
  // A resolved injury roll (roll16 or its derived band) pays — ANY result.
  const injuryResolved = roll16 != null || band != null || provisional;
  if (cause === "block" || cause === "blitz") {
    return injuryResolved ? pay() : 0;
  }
  // T25 row 13: the foul=0 default consults the `foulSppException` seam —
  // only «¡Con faltas y a lo loco!» unlocks it (L87: NO skill ever does),
  // and only for a caused Injury (same resolved-roll threshold).
  if (cause === "foul") {
    return injuryResolved && foulSppException(activePrayers) ? pay() : 0;
  }
  // T25 row 12: the crowd=0 default consults the `crowdSppException`
  // seam — «si un rival resulta Lesionado», the pusher earns 2.
  if (cause === "crowd") {
    return injuryResolved && crowdSppException(activePrayers) ? pay() : 0;
  }
  // T27 (c) «Llave de Brazo»: the escape-fall (dodge/jump/leap out of the
  // defensive zone — the demo's «Esquivando — se cayó» record) pays its SPP
  // to the causer; the failed-dodge default stays ★0 without the skill.
  if (cause === "dodge") {
    return injuryResolved && flags["Llave de Brazo"] ? pay() : 0;
  }
  // T27 (a) «Innovador Violento»: a SPECIAL-ACTION-caused casualty pays its
  // SPP to that player (the open action set — Motosierra, Apuñalar, Vomitar
  // proyectiles, Aliento de fuego, Bomba… — is display detail only); the
  // default stays ★0 without the skill.
  if (cause === "specialAction") {
    return injuryResolved && flags["Innovador Violento"] ? pay() : 0;
  }
  // T27 (b) «Vuelo Letal» (Right-Stuff only — folded into the flag): the
  // thrown-landing knockdown counts the thrown player as the causer when the
  // rival is hurt; the default stays ★0 without the skill.
  if (cause === "thrownLanding") {
    return injuryResolved && flags["Vuelo Letal"] ? pay() : 0;
  }
  // Legacy rows without a recorded cause keep the shipped band derivation.
  if (!provisional) {
    if (band) return brawlinCasualtyAward(bandToDisplay(band).stars, bb);
    return roll16 != null
      ? brawlinCasualtyAward(bandToDisplay(resolveInjury(roll16).kind).stars, bb)
      : 0;
  }
  // The provisional flat causal for an unrecorded/future cause (artboard T5).
  return pay();
}

/** The PENDING rows' provisional causal (artboard-T5 flat award shown until
 *  the injury roll settles): the same rows as `eventSpp` with the roll assumed
 *  resolved, so the marker never flashes an award the roll will zero. */
export function provisionalCasualtySpp(
  event: LiveEventLabelInput,
  activePrayers: ActivePrayers = [],
): number {
  return casualtySpp(event.payload, activePrayers, true);
}

/** A label for a single live event; casualty payloads reuse the rulebook band. */
export function liveEventLabel(event: LiveEventLabelInput, fn: TFunc = esT): string {
  switch (event.kind) {
    case "start":
      return fn("match.event.start");
    case "turn":
      return fn("match.event.turn");
    case "turnStart":
      return fn("match.event.turnStart");
    // DEPRECATED (2026-11-13): the requestTurn flow is deprecated (face-to-face
    // play makes the remote turn request pointless).
    case "requestTurn":
      return fn("match.event.requestTurn");
    case "td":
      return fn("match.event.td");
    case "completion":
      return fn("match.event.completion");
    case "interception":
    case "throwTeamMate":
    case "landedSafe": {
      // LM-13 (Slice E): dictionary key first, Spanish `SCORED_ACTION_LABELS`
      // fallback (mirrors `causeLabel`; see that map's doc comment).
      const key = `match.event.${event.kind}`;
      const translated = fn(key);
      return translated === key ? SCORED_ACTION_LABELS[event.kind] ?? event.kind : translated;
    }
    case "mvp":
      return fn("match.event.mvp");
    case "casualty": {
      // LM-18: the Design-A bucket label — a bruise renders "Herida", every
      // lasting band (apaleado|grave|permanent|dead) renders "Baja".
      const band = typeof event.payload.band === "string" ? event.payload.band : null;
      return band ? bandToDisplay(band, fn).label : fn("match.event.casualty.lasting");
    }
    case "foul":
      return fn("match.event.foul");
    case "knockdown":
      // T17 (S10.2): the standalone derribo row — composed from the payload
      // (face + armour vs AV); see `knockdownLabel`.
      return knockdownLabel(event.payload, fn);
    case "expensive_mistake":
      return fn("match.event.expensiveMistake");
    case "fan_factor":
      return fn("match.event.fanFactor");
    case "weather":
      return fn("match.event.weather");
    case "timeOut":
      return fn("match.event.timeOut");
    case "endHalf":
      return fn("match.event.endHalf");
    case "endMatch":
      return fn("match.event.endMatch");
    case "concede":
      return fn("match.event.concede");
    case "journeyman":
      return fn("match.event.journeyman");
    case "kickoff": {
      // DEMO-ONLY (S3 · T4, MVT-6): never emitted in the production feed.
      // Dictionary key first (mirrors `causeLabel`), then the recorded
      // registro note, then the phase label, then the bare face name.
      const key = "match.event.kickoff";
      const translated = fn(key);
      if (translated !== key) return translated;
      const note =
        typeof event.payload.note === "string" ? event.payload.note : null;
      if (note != null && note !== "") return note;
      const phase =
        typeof event.payload.phase === "string" ? event.payload.phase : null;
      return KICKOFF_PHASE_LABELS[phase ?? ""] ?? "Patada inicial";
    }
    default:
      return event.kind;
  }
}
