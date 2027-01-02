import type { Locale } from "@/lib/i18n/dictionaries";

/** What changed, newest first. Add an entry when a release changes something a coach can see. */
export const RELEASE_NOTES: { date: string; text: Record<Locale, string> }[] = [
  {
    date: "2027-01-02",
    text: {
      es: "Las ligas pueden publicar sus partidos del día.",
      en: "Leagues can publish their matches of the day.",
    },
  },
  {
    date: "2026-12-30",
    text: {
      es: "El tema Nocturno llega a ligas, equipos, partidos y perfil.",
      en: "The Nocturno theme now covers leagues, teams, matches and profile.",
    },
  },
  {
    date: "2026-12-28",
    text: {
      es: "El entrenador que espera puede tomar el turno durante el partido.",
      en: "The waiting coach can take the turn during a match.",
    },
  },
  {
    date: "2026-12-27",
    text: {
      es: "Los textos del reglamento salen en tu idioma.",
      en: "Rulebook texts now show in your language.",
    },
  },
];
