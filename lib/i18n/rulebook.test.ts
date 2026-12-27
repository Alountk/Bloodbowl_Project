import { describe, expect, it } from "vitest";

import { skillDisplayName } from "@/lib/progression";
import { PRAYERS_OF_NUFFLE, listInducements } from "@/lib/rules/inducements";
import { KICKOFF_EVENTS } from "@/lib/rules/kickoffEvents";
import { RANDOM_SKILL_TABLE } from "@/lib/rules/skills";
import { STAR_PLAYERS } from "@/lib/rules/starPlayers";
import { translateRole } from "@/features/teams/roster-table/RosterTable";

import { t } from "./dictionaries";
import { inducementLabel } from "./rulebook";

const SPANISH = /[áéíóúñ¿¡]|\b(el|la|los|las|del|jugador|equipo|partido|que)\b/i;

const keys = [
  ...KICKOFF_EVENTS.flatMap((e) => [`rules.kickoff.${e.id}.name`, `rules.kickoff.${e.id}.effect`]),
  "rules.kickoff.intro",
  "rules.kickoff.landing",
  "rules.kickoff.freeReception",
  ...listInducements().map((e) => `rules.inducement.${e.id}`),
  ...["aficion", "arbitro", "salud", "magia", "plantilla", "plantilla.options"].map((id) => `rules.category.${id}`),
  ...PRAYERS_OF_NUFFLE.flatMap((p) => [`rules.prayer.${p.roll}.name`, `rules.prayer.${p.roll}.effect`]),
  ...STAR_PLAYERS.flatMap((s) => [`rules.star.${s.id}.position`, `rules.star.${s.id}.special`]),
];

describe("rulebook texts", () => {
  it.each(keys)("%s exists in both languages", (key) => {
    expect(t("es", key)).not.toBe(key);
    expect(t("en", key)).not.toBe(key);
    expect(t("en", key)).not.toMatch(SPANISH);
  });

  it("keeps the rule data as the Spanish wording", () => {
    for (const event of KICKOFF_EVENTS) expect(t("es", `rules.kickoff.${event.id}.effect`)).toBe(event.effect);
    for (const entry of listInducements()) expect(t("es", `rules.inducement.${entry.id}`)).toBe(entry.displayName);
  });

  it("translates stored inducement names and leaves unknown ones alone", () => {
    const en = (key: string) => t("en", key);
    expect(inducementLabel("Sobornos", en)).toBe("Bribes");
    expect(inducementLabel("bribes", en)).toBe("Bribes");
    expect(inducementLabel("Algo raro", en)).toBe("Algo raro");
  });

  it("shows every random-table skill in English, and keeps it in Spanish", () => {
    const names = Object.values(RANDOM_SKILL_TABLE).flatMap((block) =>
      Object.values(block).flatMap((row) => Object.values(row)),
    );
    for (const name of names) expect(skillDisplayName(name, "en")).not.toBe(name);
    expect(skillDisplayName("Placar", "en")).toBe("Block");
    expect(skillDisplayName("block")).toBe("Placar");
    expect(skillDisplayName("Atrapar")).toBe("Atrapar");
    expect(skillDisplayName("catch", "en")).toBe("Catch");
  });

  it("shows the positional role in the reader's language", () => {
    expect(translateRole("Lineman", "en")).toBe("Lineman");
    expect(translateRole("Lineman")).toBe("Línea");
    expect(translateRole(undefined, "en")).toBe("Other");
  });
});
