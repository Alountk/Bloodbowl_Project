/**
 * BB2025 COMMON inducement catalog + rules (IND-1/IND-2/IND-3/IND-5) — a pure,
 * client-safe module mirroring `lib/rules/winnings.ts` (no DB imports, no side
 * effects). It is the SINGLE source of truth for:
 *
 *  - the 16-entry common-inducement catalog (prices/limits from the IND-1
 *    table — never duplicated anywhere else);
 *  - the `raceId → special-rule[]` vocabulary (IND-5) that gates eligibility
 *    and cost overrides;
 *  - effective cost, eligibility, the lower-TV budget split (IND-2) and cart
 *    validation (IND-3).
 *
 * S8/U9 (L25): the `star-player-*` namespace now resolves through the
 * verified Season-3 roster in `@/lib/rules/starPlayers` (stats + skills are
 * shown BEFORE purchase — see STAR_PLAYERS) and §D's «Caja menor» money is
 * computed by `fundsForSide`. Deferred (follow-ups): the full rulebook star
 * roster and «Juega por» eligibility enforcement; the per-race `wizard` type
 * variants and the definitive `no-apothecary` race set (IND-5 verification
 * debt — see NO_APOTHECARY_RACES); the mercenaries dynamic purchase.
 */

import { getRaceById } from "@/features/teams/data/races";
import { STAR_PLAYERS, type StarPlayer } from "@/lib/rules/starPlayers";
import { computeCoachingCost, computeRosterCostFromPlayers } from "@/features/teams/roster";
import {
  DEFAULT_COACHING,
  isCoachingStaff,
  type PlayerEntry,
} from "@/features/teams/types";

/** A special rule id from the BB2025 inducement vocabulary (IND-5).
 * `apothecary-eligible` is implicit ("eligible unless the race carries
 * no-apothecary" — see NO_APOTHECARY_RACES); `wizard-type` is the reserved
 * marker for the DEFERRED per-race wizard variants (the base 150k wizard is
 * purchasable by every race today). */
export type RuleId =
  | "bribery-and-corruption"
  | "low-cost-linemen"
  | "favoured-of-nurgle"
  | "masters-of-undeath"
  | "halfling-chef"
  | "apothecary-eligible"
  | "wizard-type";

/** Stable kebab-case catalog ids (IND-1). `mercenaries` is RESERVED: the entry
 * exists so lookup/list are complete, but it is never purchasable (dynamic
 * cost — follow-up). Star players reserve the `star-player-*` namespace. */
export type InducementId =
  | "prayers-to-nuffle"
  | "temporary-cheerleaders"
  | "assistant-coaches"
  | "team-mascot"
  | "weather-mage"
  | "bloodweiser-kegs"
  | "bribes"
  | "extra-training"
  | "wandering-apothecary"
  | "mortuary-assistant"
  | "plague-doctor"
  | "fierce-innocents"
  | "halfling-master-chef"
  | "wizard"
  | "biased-referee"
  | "mercenaries";

/** One purchasable (or reserved) inducement entry (IND-1). */
export interface InducementEntry {
  id: InducementId;
  /** Spanish display name (IND-4 resolves snapshots from here at close time). */
  displayName: string;
  /** The acta-facing standard price in M.O. (T3): always the standard base
   * cost — never a rule override (see effectiveCost). */
  price: number;
  /** The acta-facing standard purchase cap (T3): always the standard limit —
   * never a per-race override (see maxAllowed). */
  max: number;
  /** Standard base cost in gold. */
  costGp: number;
  /** Purchase limit per match. */
  maxPerMatch: number;
  /** The §S8 section taxonomy the purchase UI groups by (design A′: 01-04
   * common + 06 Plantilla; Star Players render from `@/lib/rules/starPlayers`
   * as their own section 05 and carry the reserved `"stars"` value). */
  category: InducementCategoryId;
  /** Rule gate; absent = any race may buy the entry. */
  eligibility?: RuleId;
  /** Per-rule price overrides keyed by special-rule id (IND-1/IND-5). */
  costOverrides?: Partial<Record<RuleId, number>>;
  /** TRUE for mercenaries ONLY: the price is dynamic (base player cost + 30k
   * surcharge + optional 50k skill) and the entry is EXCLUDED from purchase
   * (reserved id, follow-up). */
  dynamicCost?: boolean;
}

/** One cart line: a catalog id + how many of it. */
export interface InducementCartItem {
  id: string;
  count: number;
}

/** The persisted/DTO per-side cart shape (`LiveMatch.inducements`, LM-30). */
export interface PersistedInducements {
  home: InducementCartItem[];
  away: InducementCartItem[];
  /** Per-side «done choosing» flags. Absent on rows written before the book's
   *  purchase order existed (read as not confirmed). A confirmed cart is
   *  locked: the lower-value side's petty cash depends on it (p. 94). */
  done?: { home: boolean; away: boolean };
  /** What each side's confirmed cart took from its treasury (p. 94). Written
   *  only when positive; absent = nothing was paid. Lets a read re-derive the
   *  pre-purchase treasury the funds were computed from. */
  paid?: { home: number; away: number };
  /** The pot each side could spend when it confirmed (p. 94: the higher side's
   *  treasury; the lower side's Δ value + rival spend + treasury top-up). Written
   *  only when positive; the close-time snapshot reads it, so the acta shows the
   *  budget the cart was bought with. Absent on older rows. */
  budget?: { home: number; away: number };
}

/** The persisted/DTO per-side prayer-roll shape (`LiveMatch.prayerRolls`,
 * LM-33/LM-34): the recorded 1D16 faces, one per bought prayer. */
export interface PersistedPrayerRolls {
  home: number[];
  away: number[];
}

/** The purchase-UI section a catalog entry belongs to (S8 · design A′).
 * `stars` is carried by `starPlayerEntry` lines only — section 05 renders
 * straight from STAR_PLAYERS, so it is NOT part of INDUCEMENT_CATEGORIES. */
export type InducementCategoryId =
  | "aficion"
  | "arbitro"
  | "salud"
  | "magia"
  | "plantilla"
  | "stars";

/** One numbered section of the inducement step (design A′, mobile): the
 * common catalog splits into 01-04 + 06 (mercenaries ONLY); 05 · Star Players
 * is rendered from STAR_PLAYERS. */
export interface InducementCategory {
  id: InducementCategoryId;
  num: string;
  title: string;
  /** Fixed header chip (design) when the entry count is not the right label. */
  optionsLabel?: string;
}

/** The ordered sections for the common catalog (S8 · L25 taxonomy). */
export const INDUCEMENT_CATEGORIES: readonly InducementCategory[] = [
  { id: "aficion", num: "01", title: "Afición y banquillo" },
  { id: "arbitro", num: "02", title: "Árbitro y suerte" },
  { id: "salud", num: "03", title: "Salud del plantil" },
  { id: "magia", num: "04", title: "Magia y preparación" },
  {
    id: "plantilla",
    num: "06",
    title: "Plantilla — Mercenarios",
    optionsLabel: "0-3 permitidos",
  },
];

/** id → section (declared ONCE per id; Record enforces full coverage). */
const CATEGORIES: Record<InducementId, InducementCategoryId> = {
  "prayers-to-nuffle": "arbitro",
  "temporary-cheerleaders": "aficion",
  "assistant-coaches": "aficion",
  "team-mascot": "aficion",
  "weather-mage": "magia",
  "bloodweiser-kegs": "aficion",
  bribes: "arbitro",
  "extra-training": "magia",
  "wandering-apothecary": "salud",
  "mortuary-assistant": "salud",
  "plague-doctor": "salud",
  "fierce-innocents": "magia",
  "halfling-master-chef": "aficion",
  wizard: "magia",
  "biased-referee": "arbitro",
  mercenaries: "plantilla",
};

/** Catalog input: the IND-1 rules values written ONCE per literal; the
 * acta-facing `price`/`max` display fields (T3) derive from them so the
 * standard values never exist twice in a literal. */
type CatalogEntryInput = Omit<InducementEntry, "price" | "max" | "category">;

/** Fills the T3 display fields: `price` = standard base cost, `max` =
 * standard purchase cap (the INCENTIVOS COMUNES digest values, PDF p.150 /
 * printed p.142 — same numbers costGp/maxPerMatch already pin) and the §S8
 * section id. */
function withDisplayFields(entry: CatalogEntryInput): InducementEntry {
  return {
    ...entry,
    price: entry.costGp,
    max: entry.maxPerMatch,
    category: CATEGORIES[entry.id],
  };
}

const CATALOG: CatalogEntryInput[] = [
  { id: "prayers-to-nuffle", displayName: "Plegarias a Nuffle", costGp: 10_000, maxPerMatch: 3 },
  { id: "temporary-cheerleaders", displayName: "Animadoras temporales", costGp: 5_000, maxPerMatch: 5 },
  { id: "assistant-coaches", displayName: "Ayudantes de Entrenador", costGp: 20_000, maxPerMatch: 5 },
  { id: "team-mascot", displayName: "Mascota del Equipo", costGp: 25_000, maxPerMatch: 1 },
  { id: "weather-mage", displayName: "Mago del Clima", costGp: 25_000, maxPerMatch: 1 },
  { id: "bloodweiser-kegs", displayName: "Barriles de Bloodweiser", costGp: 50_000, maxPerMatch: 2 },
  {
    id: "bribes",
    displayName: "Sobornos",
    costGp: 100_000,
    maxPerMatch: 3,
    costOverrides: { "bribery-and-corruption": 50_000 },
  },
  { id: "extra-training", displayName: "Entrenamiento Adicional", costGp: 100_000, maxPerMatch: 8 },
  {
    id: "wandering-apothecary",
    displayName: "Apotecario Ambulante",
    costGp: 100_000,
    maxPerMatch: 2,
    eligibility: "apothecary-eligible",
  },
  {
    id: "mortuary-assistant",
    displayName: "Asistente de Morgue",
    costGp: 100_000,
    maxPerMatch: 1,
    eligibility: "masters-of-undeath",
  },
  {
    id: "plague-doctor",
    displayName: "Médico de la Peste",
    costGp: 100_000,
    maxPerMatch: 1,
    eligibility: "favoured-of-nurgle",
  },
  {
    id: "fierce-innocents",
    displayName: "Novatos Embravecidos",
    costGp: 150_000,
    maxPerMatch: 1,
    eligibility: "low-cost-linemen",
  },
  {
    id: "halfling-master-chef",
    displayName: "Chef Master Halfling",
    costGp: 300_000,
    maxPerMatch: 1,
    costOverrides: { "halfling-chef": 100_000 },
  },
  {
    id: "wizard",
    displayName: "Mago",
    costGp: 150_000,
    maxPerMatch: 1,
    // IND-5 verification debt: the per-race wizard TYPE variants are deferred.
    // Today the base 150k wizard is purchasable by every race; the reserved
    // `wizard-type` rule id marks where the per-race variants will gate.
  },
  {
    id: "biased-referee",
    displayName: "Árbitro Sobornado",
    costGp: 120_000,
    maxPerMatch: 1,
    costOverrides: { "bribery-and-corruption": 80_000 },
  },
  {
    id: "mercenaries",
    displayName: "Mercenarios",
    // The 30k surcharge on top of the hired player's base cost. RESERVED: the
    // dynamic price breaks the costOverrides model, so mercenaries are never
    // purchasable in this catalog (follow-up change).
    costGp: 30_000,
    maxPerMatch: 3,
    dynamicCost: true,
  },
];

/** The catalog — all 16 common-inducement entries of the IND-1 table. Prices
 * and limits are pinned to that table; do not invent new values here. */
export const COMMON_INDUCEMENTS: readonly InducementEntry[] = CATALOG.map(withDisplayFields);

/** The `raceId → special-rule[]` map (IND-5) — the single source of truth the
 * IND-1 eligibility + costOverrides resolve against. The roster catalog does
 * NOT model inducement rules; this map owns the vocabulary. */
export const RACE_SPECIAL_RULES: Readonly<Record<string, readonly RuleId[]>> = {
  goblin: ["bribery-and-corruption"],
  snotling: ["bribery-and-corruption", "low-cost-linemen"],
  "underworld-denizens": ["bribery-and-corruption"],
  halfling: ["halfling-chef"],
  ogre: ["low-cost-linemen"],
  nurgle: ["favoured-of-nurgle"],
  "shambling-undead": ["masters-of-undeath"],
  "necromantic-horror": ["masters-of-undeath"],
};

/** Races whose roster cannot include an apothecary → the WANDERING apothecary
 * inducement is ineligible for them (IND-5: "eligible unless no-apothecary").
 * IND-5 VERIFICATION DEBT: the definitive BB2025 set is PENDING rules
 * confirmation — empty today (every race eligible), MUST be finalised before
 * the purchase UI ships. */
export const NO_APOTHECARY_RACES: ReadonlySet<string> = new Set<string>();

/** The special rules a race carries (IND-5); an unknown/rule-less race yields
 * an empty list. Implicit rules (apothecary-eligible / wizard-type) are NOT in
 * the map — see isEligible. */
export function raceRules(raceId: string): readonly RuleId[] {
  return RACE_SPECIAL_RULES[raceId] ?? [];
}

/** Looks an entry up by id; undefined for an id absent from the catalog. The
 * reserved `mercenaries` entry IS returned (it exists in the catalog) — use
 * `validateCart` to enforce the purchasable-only rule. */
export function getInducement(id: string): InducementEntry | undefined {
  return COMMON_INDUCEMENTS.find((entry) => entry.id === id);
}

/** Looks an entry up by its Spanish display name (the acta header renders
 * name-based snapshot lines, not ids); undefined when no entry carries the
 * name. Display-only resolution — never feed it to purchase validation. */
export function inducementByDisplayName(displayName: string): InducementEntry | undefined {
  return COMMON_INDUCEMENTS.find((entry) => entry.displayName === displayName);
}

/** The PURCHASABLE catalog (excludes the reserved dynamic-cost mercenaries) —
 * what the purchase UI offers and the store validates against. */
export function listInducements(): readonly InducementEntry[] {
  return COMMON_INDUCEMENTS.filter((entry) => !entry.dynamicCost);
}

/** The entry's effective cost for a race: the per-rule override when the race
 * carries that rule, else the base cost (IND-1 costOverrides). */
export function effectiveCost(entry: InducementEntry, raceId: string): number {
  if (entry.costOverrides) {
    const rules = raceRules(raceId);
    for (const [ruleId, cost] of Object.entries(entry.costOverrides) as [RuleId, number][]) {
      if (rules.includes(ruleId)) return cost;
    }
  }
  return entry.costGp;
}

/** Whether the race may buy the entry. Rule-gated entries require the race to
 * carry the rule (IND-5); `apothecary-eligible` is the implicit "eligible
 * unless the race carries no-apothecary" rule (NO_APOTHECARY_RACES, pending). */
export function isEligible(entry: InducementEntry, raceId: string): boolean {
  if (!entry.eligibility) return true;
  if (entry.eligibility === "apothecary-eligible") {
    return !NO_APOTHECARY_RACES.has(raceId);
  }
  return raceRules(raceId).includes(entry.eligibility);
}

/** Reserved per-race purchase-limit overrides (e.g. a future B&C-style higher
 * bribe cap). EMPTY today — the catalog's `maxPerMatch` is authoritative
 * (IND-1); the map reserves the seam for a follow-up that adds per-race caps. */
const RACE_MAX_OVERRIDES: Readonly<Record<string, Partial<Record<InducementId, number>>>> = {};

/** The max copies of an entry a race may buy (IND-1 maxPerMatch, unless a
 * per-race override exists — none do in the initial catalog). */
export function maxAllowed(entry: InducementEntry, raceId: string): number {
  return RACE_MAX_OVERRIDES[raceId]?.[entry.id] ?? entry.maxPerMatch;
}

/** The inducement budget split (IND-2): the |ΔTV| budget belongs to the
 * lower-TV side ONLY; equal TVs give both sides 0. */
export function budgetForSide(homeTv: number, awayTv: number):
  | { side: "home"; budget: number }
  | { side: "away"; budget: number }
  | { side: null; budget: 0 } {
  if (homeTv === awayTv) return { side: null, budget: 0 };
  if (homeTv > awayTv) return { side: "away", budget: homeTv - awayTv };
  return { side: "home", budget: awayTv - homeTv };
}

/** Global cap for the Star Players section (IND-1 «0-2 Jugadores Estrella»). */
export const STAR_MAX_PER_MATCH = 2;

/** Looks a Season-3 star up by its reserved cart id (undefined when absent). */
export function getStarPlayer(id: string): StarPlayer | undefined {
  return STAR_PLAYERS.find((star) => star.id === id);
}

/** The IND-1-shaped entry for a star line: fixed price, per-star cap 1 (a
 * roster star is unique — the GLOBAL 0-2 cap lives in STAR_MAX_PER_MATCH and
 * is enforced by the purchase UI (demo path). The SERVER cart validator keeps
 * rejecting star ids until «Juega por» eligibility ships — see validateCart. */
export function starPlayerEntry(star: StarPlayer): InducementEntry {
  return {
    // Star ids live in the reserved `star-player-*` namespace, outside the
    // common InducementId union — they resolve through getStarPlayer.
    id: star.id as InducementId,
    displayName: star.displayName,
    price: star.costGp,
    max: 1,
    costGp: star.costGp,
    maxPerMatch: 1,
    category: "stars",
  };
}

/** One side's §D pre-match money (S8 · U9): how much that coach may spend
 * on inducements and how the number is composed, per rule (digest md:506-511):
 *  - mayor VAE → the pot is its own treasury (it spends treasury FIRST);
 *  - menor VAE → cash = ΔVE + what the rival spent from treasury, PLUS up to
 *    50 000 M.O. from its own treasury;
 *  - VAE igual → nobody may spend treasury → pot 0.
 * `spent` is the side's own committed cart; `restante` = potencial − spent,
 * floored at 0 (the pot is use-it-or-lose-it — «lo que no gaste se pierde»). */
export type SideFunds =
  | { kind: "mayor"; potencial: number; spent: number; restante: number }
  | {
      kind: "menor";
      delta: number;
      rivalSpend: number;
      treasuryUsed: number;
      potencial: number;
      spent: number;
      restante: number;
    }
  | { kind: "empate"; potencial: 0; spent: number; restante: 0 };

/** §D's own-treasury top-up cap for the lower-VAE side (md:510). */
export const MINORITY_TREASURY_CAP = 50_000;

export function fundsForSide(input: {
  own: { value: number; treasury: number };
  rival: { value: number; treasury: number };
  /** The rival's committed inducement spend from treasury (mayor side). */
  rivalSpend: number;
  /** This side's committed cart (standard prices). */
  ownSpend: number;
}): SideFunds {
  const spent = Math.max(0, input.ownSpend);
  if (input.own.value === input.rival.value) {
    return { kind: "empate", potencial: 0, spent, restante: 0 };
  }
  if (input.own.value > input.rival.value) {
    const potencial = Math.max(0, input.own.treasury);
    return {
      kind: "mayor",
      potencial,
      spent,
      restante: Math.max(0, potencial - spent),
    };
  }
  const delta = input.rival.value - input.own.value;
  const rivalSpend = Math.max(0, input.rivalSpend);
  const treasuryUsed = Math.min(
    MINORITY_TREASURY_CAP,
    Math.max(0, input.own.treasury),
  );
  const potencial = delta + rivalSpend + treasuryUsed;
  return {
    kind: "menor",
    delta,
    rivalSpend,
    treasuryUsed,
    potencial,
    spent,
    restante: Math.max(0, potencial - spent),
  };
}

/** The Σ STANDARD price of a cart (no race overrides): the demo wizard's
 * display/enforcement total — stars count at their fixed price, unknown and
 * reserved dynamic-cost ids count 0 (mirrors cartCost's defensiveness). */
export function standardCartCost(items: readonly InducementCartItem[]): number {
  return items.reduce((total, item) => {
    const star = getStarPlayer(item.id);
    if (star) return total + star.costGp * item.count;
    const entry = getInducement(item.id);
    return total + (entry && !entry.dynamicCost ? entry.costGp * item.count : 0);
  }, 0);
}

/** Display-name resolution for acta/report lines: inducement OR star, else
 * the raw id (defensive — snapshots may carry legacy ids). */
export function displayNameOf(id: string): string {
  return (
    getStarPlayer(id)?.displayName ?? getInducement(id)?.displayName ?? id
  );
}

/** Validates a purchase cart (IND-3): every id exists and is purchasable, no
 * count exceeds maxPerMatch, rule-gated ids are race-eligible and the Σ
 * effective cost fits the budget. Replace-cart semantics — `ok:true` echoes the
 * normalized cart lines (an EMPTY list is valid: it clears the side's cart). */
export function validateCart(input: {
  items: readonly InducementCartItem[];
  raceId: string;
  budget: number;
}): { ok: true; cart: InducementCartItem[] } | { ok: false; error: string } {
  const entries = new Map<string, InducementCartItem>();
  for (const item of input.items) {
    const existing = entries.get(item.id);
    if (existing) {
      entries.set(item.id, { id: item.id, count: existing.count + item.count });
    } else {
      entries.set(item.id, item);
    }
  }

  let total = 0;
  for (const item of entries.values()) {
    // Server-side scope (IND-3): stars stay REJECTED here until the «Juega
    // por» eligibility rule ships — the demo wizard enforces its own caps
    // client-side (standardCartCost + STAR_MAX_PER_MATCH).
    const entry = getInducement(item.id);
    if (!entry) return { ok: false, error: `unknown inducement: ${item.id}` };
    if (entry.dynamicCost) {
      return { ok: false, error: `${item.id} is not purchasable (dynamic cost)` };
    }
    if (!Number.isInteger(item.count) || item.count < 1) {
      return { ok: false, error: `invalid count for ${item.id}` };
    }
    if (item.count > entry.maxPerMatch) {
      return { ok: false, error: `${item.id} exceeds the max ${entry.maxPerMatch} per match` };
    }
    if (!isEligible(entry, input.raceId)) {
      return { ok: false, error: `${item.id} is not eligible for race ${input.raceId}` };
    }
    total += effectiveCost(entry, input.raceId) * item.count;
  }
  if (total > input.budget) {
    return { ok: false, error: `cart costs ${total} over the ${input.budget} budget` };
  }
  return { ok: true, cart: Array.from(entries.values()) };
}

/** Defensively parses a persisted `LiveMatch.inducements` JSON value (LM-30):
 * malformed/foreign shapes collapse to null (never crash); a well-formed value
 * always yields both sides' arrays (empty when a side never purchased). */
export function parsePersistedInducements(value: unknown): PersistedInducements | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const side = (candidate: unknown): InducementCartItem[] | null => {
    if (!Array.isArray(candidate)) return null;
    const items: InducementCartItem[] = [];
    for (const item of candidate) {
      if (typeof item !== "object" || item === null) return null;
      const line = item as Record<string, unknown>;
      if (typeof line.id !== "string" || typeof line.count !== "number") return null;
      items.push({ id: line.id, count: line.count });
    }
    return items;
  };
  const home = side(raw.home);
  const away = side(raw.away);
  if (home === null || away === null) return null;
  const parsed: PersistedInducements = { home, away };
  const done = raw.done as Record<string, unknown> | null | undefined;
  if (done && typeof done === "object" && !Array.isArray(done)) {
    parsed.done = { home: done.home === true, away: done.away === true };
  }
  const paid = raw.paid as Record<string, unknown> | null | undefined;
  if (paid && typeof paid === "object" && !Array.isArray(paid)) {
    const amount = (value: unknown) => (typeof value === "number" && value > 0 ? value : 0);
    parsed.paid = { home: amount(paid.home), away: amount(paid.away) };
  }
  const budget = raw.budget as Record<string, unknown> | null | undefined;
  if (budget && typeof budget === "object" && !Array.isArray(budget)) {
    const amount = (value: unknown) => (typeof value === "number" && value > 0 ? value : 0);
    parsed.budget = { home: amount(budget.home), away: amount(budget.away) };
  }
  return parsed;
}

/** Whether a side confirmed its inducement purchase (absent = not yet). */
export function inducementsConfirmed(
  persisted: PersistedInducements | null | undefined,
  side: "home" | "away",
): boolean {
  return persisted?.done?.[side] === true;
}

/** The default (empty) persisted shape — no cart on either side. */
export function emptyPersistedInducements(): PersistedInducements {
  return { home: [], away: [] };
}

/** Defensively parses a persisted `LiveMatch.prayerRolls` JSON value (LM-34):
 * malformed/foreign shapes collapse to null (never crash); a well-formed value
 * keeps ONLY integer 1-16 faces per side (garbage faces are dropped — the
 * record command never persists them). */
export function parsePrayerRolls(value: unknown): PersistedPrayerRolls | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const side = (candidate: unknown): number[] | null => {
    if (!Array.isArray(candidate)) return null;
    return candidate.filter(
      (face): face is number =>
        typeof face === "number" && Number.isInteger(face) && face >= 1 && face <= 16,
    );
  };
  const home = side(raw.home);
  const away = side(raw.away);
  if (home === null || away === null) return null;
  return { home, away };
}

/** The Σ effective cost of a cart for a race (IND-3): every line's effective
 * cost × count. Unknown/reserved (dynamic-cost) ids are skipped defensively —
 * the catalog never offers them and the purchase command rejects them; this is
 * a display-side total over purchasable entries only; star lines price at
 * their fixed Season-3 cost (no race override). */
export function cartCost(items: readonly InducementCartItem[], raceId: string): number {
  return items.reduce((total, item) => {
    const star = getStarPlayer(item.id);
    if (star) return total + star.costGp * item.count;
    const entry = getInducement(item.id);
    return total + (entry && !entry.dynamicCost ? effectiveCost(entry, raceId) * item.count : 0);
  }, 0);
}

/**
 * The raw team-row surface the server TV derivation reads (IND-2): the race,
 * the roster JSON, the coaching JSON and the players' value bonuses. Shared by
 * the purchase command (`lib/liveStore.ts`) and the fixture-GET budget
 * derivation (`inducementBudgetOf`) so both derive the SAME team values.
 */
export interface InducementTeamRow {
  raceId: string;
  roster: unknown;
  coaching: unknown;
  players: readonly { valueBonus: number }[];
}

/**
 * The |ΔTV| purchase-budget split for a pair of teams (IND-2): which side is
 * the LOWER-TV side (the only one that may buy) and what budget it receives.
 * Exposed on the ready-phase view so the purchase UI can gate/show the step
 * without trusting client-supplied TV (the command re-derives and enforces it).
 */
export type InducementBudget =
  | { side: "home"; budget: number }
  | { side: "away"; budget: number }
  | { side: null; budget: 0 };

/**
 * Server-derived eligible-side + budget for the ready-phase purchase step.
 * Mirrors the store's `raceTvParts` + `computeTeamTv` + `budgetForSide`
 * derivation over the PERSISTED team rows (never client input, IND-2): roster
 * base cost via the race positionals, coaching-staff cost, and the tracked
 * skill value bonuses. Unknown/missing race data yields zero parts.
 */
export function inducementBudgetOf(
  home: InducementTeamRow,
  away: InducementTeamRow,
): InducementBudget {
  const tvOf = (team: InducementTeamRow): number => {
    const race = getRaceById(team.raceId);
    const roster = Array.isArray(team.roster) ? (team.roster as unknown as PlayerEntry[]) : [];
    const valueBonus = (team.players ?? []).reduce((total, p) => total + (p.valueBonus ?? 0), 0);
    if (!race) return valueBonus;
    const coaching = isCoachingStaff(team.coaching) ? team.coaching : DEFAULT_COACHING;
    return (
      computeRosterCostFromPlayers(race, roster) +
      computeCoachingCost(race, coaching) +
      valueBonus
    );
  };
  return budgetForSide(tvOf(home), tvOf(away));
}

/* ─── T25/T30 · «Plegarias a Nuffle» (Prayers of Nuffle) ──────────────────
 *
 * The FULL 1D16 Prayers-of-Nuffle table (T30, user rule L98: «model ALL 16 …
 * EVERY prayer shows its effect»). Authority: the scanned rulebook page 151
 * (OCR at 300/600 dpi of the «Reglamento 3a Temporada» photo PDF); the
 * Spanish names are VERBATIM and the effect text is the rulebook's own
 * wording (rows 1-2 completed from the scan — the T25-era partials ended at
 * «…desde la casilla de la…» and «Ahora que lo dices…»). The
 * `prayers-to-nuffle` inducement (10 000 GP, 0-3 per team) is bought
 * PRE-MATCH and each prayer bought rolls ONE 1D16 that determines WHICH
 * blessing is active (no repeats); every effect lasts the whole match and is
 * never applied to Star Players.
 *
 * ENGINE SCOPE (honest, unchanged since T25): ONLY rows 10-13 carry an
 * engine id — they are the SPP-modifying blessings the motor applies (the
 * `eventSpp` / `foulSppException` / `crowdSppException` seams, behavior
 * byte-identical to T25). Rows 1-9/14-16 carry their effect TEXT only: the
 * tabletop applies them, this motor does not («Efecto en mesa») — never
 * invented as engine behavior.
 */

/** The four SPP engine blessing ids (rulebook table rows 10-13) — the only
 *  rows the match motor applies. */
export type PrayerId =
  | "perfect-pass"
  | "dazzling-catches"
  | "crowd-support"
  | "foul-and-frenzy";

/** One blessing row: the granting 1D16 result + its rulebook Spanish name +
 *  its verbatim rulebook effect. `id` marks the SPP ENGINE rows (10-13);
 *  every other row carries effect text only (no engine effect). */
export interface PrayerBlessing {
  /** The 1D16 effect roll that grants the blessing (one roll per prayer bought). */
  roll: number;
  /** Spanish display name — VERBATIM from the rulebook's Prayers of Nuffle
   * table (the quoted authority; never translated or reworded). */
  label: string;
  /** The rulebook's effect text for the row (page-151 wording) — shown in
   *  full by the reveal UI. */
  effect: string;
  /** SPP engine id — PRESENT ONLY on rows 10-13 (the blessings the motor
   *  applies). Rows 1-9/14-16 carry effect text only (T30, L98). */
  id?: PrayerId;
}

/** The modeled Prayers-of-Nuffle rows (T25 + T30) — full table, D16 order. */
export const PRAYERS_OF_NUFFLE: readonly PrayerBlessing[] = [
  {
    roll: 1,
    label: "Trampilla traicionera",
    effect:
      "Cada vez que un Jugador, sea del equipo que sea, entra por cualquier motivo en una casilla que contiene una trampilla, tira 1D6. Con un 1, la trampilla se abre y el jugador cae por ella. Haz una tirada de Lesiones contra ese jugador como si hubiera sido empujado fuera del campo. Si el jugador era el portador del balón, éste rebota desde la casilla de la trampilla.",
  },
  {
    roll: 2,
    label: "Amigo del árbitro",
    effect:
      "Cuando Protestes al árbitro, trata cualquier resultado de 5 o 6 como un resultado de «Ahora que lo dices...».",
  },
  {
    roll: 3,
    label: "Puñal",
    effect:
      "Elige al azar un jugador de tu equipo que esté jugando este partido. Hasta el final del partido, dicho jugador obtiene el rasgo Apuñalar.",
  },
  {
    roll: 4,
    label: "Músculos de hierro",
    effect:
      "Elige un jugador de tu equipo que esté jugando este partido. Hasta el final del partido, dicho jugador aumenta en 1 su atributo AR, hasta un máximo de 11+.",
  },
  {
    roll: 5,
    label: "Nudilleras",
    effect:
      "Elige un jugador de tu equipo que esté jugando este partido. Hasta el final del partido, dicho jugador obtiene la habilidad Golpe mortífero.",
  },
  {
    roll: 6,
    label: "Malas costumbres",
    effect:
      "Elige al azar a 1D3 jugadores rivales que estén jugando este partido. Hasta el final del partido, esos jugadores obtienen el rasgo Solitario (2+).",
  },
  {
    roll: 7,
    label: "Tacos engrasados",
    effect:
      "Elige al azar a un Jugador rival que esté jugando este partido. Hasta el final del partido, el atributo MV de ese jugador se reduce en 1 (hasta un mínimo de 1).",
  },
  {
    roll: 8,
    label: "Bendición de Nuffle",
    effect:
      "Elige al azar a un jugador de tu equipo que esté jugando este partido. Hasta el final del partido, dicho jugador obtiene la habilidad Profesional.",
  },
  {
    roll: 9,
    label: "Topos bajo el campo",
    effect:
      "Los jugadores rivales aplican un modificador de -1 a sus intentos de forzar la marcha.",
  },
  {
    roll: 10,
    id: "perfect-pass",
    label: "Pase perfecto",
    effect:
      "Cualquier jugador de tu equipo que logre realizar un Pase completo ganará 2 PE en lugar de 1.",
  },
  {
    roll: 11,
    id: "dazzling-catches",
    label: "Recepciones deslumbrantes",
    effect:
      "Cualquier jugador de tu equipo que atrape con éxito el balón como resultado de una acción de Pase obtiene 1 PE.",
  },
  {
    roll: 12,
    id: "crowd-support",
    label: "Apoyo del público",
    effect:
      "Si un Jugador rival resulta Lesionado al ser empujado fuera del campo, el jugador que lo ha empujado gana 2 PE.",
  },
  {
    roll: 13,
    id: "foul-and-frenzy",
    label: "¡Con faltas y a lo loco!",
    effect:
      "Cualquier jugador de tu equipo que provoque una Lesión como resultado de una acción de Falta gana 2 PE.",
  },
  {
    roll: 14,
    label: "Pedrada",
    effect:
      "Una vez por partido, al inicio de cualquiera de tus turnos (antes de empezar a activar jugadores), puedes elegir al azar a un jugador rival que esté en el campo y tirar 1D6. Con 4+, un hincha enfurecido le lanza una piedra, y ese Jugador rival es inmediatamente Derribado.",
  },
  {
    roll: 15,
    label: "Escrutinio arbitral",
    effect:
      "Cualquier jugador rival que realice una acción de Falta será automáticamente Expulsado si rompe la armadura, aunque no saque un doble natural.",
  },
  {
    roll: 16,
    label: "Entrenamiento intensivo",
    effect:
      "Elige al azar a un jugador de tu equipo que esté jugando este partido. Hasta el final del partido, dicho jugador obtiene una habilidad Primaria a tu elección.",
  },
];

/** The prayer-effect resolver keyed by the D16 result — EVERY modeled face
 * (1-16, T30: the table is fully transcribed) returns its row. Null is
 * reserved for out-of-range garbage (never throws, never invents a row). */
export function resolvePrayerRoll(roll: number): PrayerBlessing | null {
  return PRAYERS_OF_NUFFLE.find((blessing) => blessing.roll === roll) ?? null;
}

/** The match's active-prayer set — a LIST, additive: each bought prayer's
 * 1D16 roll ADDS its blessing (up to three may be active at once per team). */
export type ActivePrayers = readonly PrayerId[];

/** The per-side active-prayer sets of one match (T25). */
export interface MatchActivePrayers {
  home: ActivePrayers;
  away: ActivePrayers;
}

/** Builds a team's active set from its bought prayers' effect rolls: every
 * roll resolves through `resolvePrayerRoll` and an ENGINE row (id on 10-13)
 * ADDS its blessing; rows carrying effect text only (1-9/14-16) add nothing —
 * the motor does not apply them (T30, L98); repeats add once (one roll per
 * prayer bought — «sin repetidos»). Returned in table order for stable
 * rendering. */
export function activePrayersFromRolls(rolls: readonly number[]): ActivePrayers {
  const active = new Set<PrayerId>();
  for (const roll of rolls) {
    const blessing = resolvePrayerRoll(roll);
    if (blessing?.id != null) active.add(blessing.id);
  }
  return PRAYERS_OF_NUFFLE.map((blessing) => blessing.id).filter(
    (id): id is PrayerId => id != null && active.has(id),
  );
}

/** THE single production derivation of a match's active prayers from the
 * persisted rolls (LM-34): each side's faces run through `activePrayersFromRolls`
 * (id-bearing rows 10-13 only, deduped, table order). Every production
 * consumer uses THIS helper — never an inline re-derivation. Nothing recorded
 * (null/undefined) derives empty sets on both sides. */
export function matchActivePrayersFromRolls(
  rolls: PersistedPrayerRolls | null | undefined,
): MatchActivePrayers {
  return {
    home: activePrayersFromRolls(rolls?.home ?? []),
    away: activePrayersFromRolls(rolls?.away ?? []),
  };
}

/** THE foul-SPP exception seam (T25): the SPP earn rule consults this
 * predicate before paying a foul-caused injury. TRUE today only when prayer 13
 * «¡Con faltas y a lo loco!» is active for the acting team («causing an Injury
 * from a FAULT action earns 2 PE»); the default foul=0 stays pinned without it.
 * L87 CLOSES the skill question (user verbatim: «para las faltas no hay una
 * habilidad, solo plegarias»): there is NO skill-based foul SPP and none may be
 * added — prayer 13 is the ONLY unlock. (T27's skill rows — «Innovador
 * Violento», «Vuelo Letal», «Llave de Brazo» — never touch faltas.) */
export function foulSppException(prayers: ActivePrayers): boolean {
  return prayers.includes("foul-and-frenzy");
}

/** The crowd-push SPP exception seam (T25): TRUE today only when prayer 12
 * «Apoyo del público» is active («if a rival player is Injured being pushed
 * off the pitch, the pusher earns 2 PE»); the default crowd=0 stays pinned. */
export function crowdSppException(prayers: ActivePrayers): boolean {
  return prayers.includes("crowd-support");
}
