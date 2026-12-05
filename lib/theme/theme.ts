/**
 * The shared theme domain for theme-selector: exactly three visual themes.
 * `vintage` (Reglamento) is the product default; `scoreboard` (Tablón) is the
 * opt-in look; `nocturno` is the dark live-match look (scoreboard palette
 * outside the match surface, dark palette inside it — see app/globals.css). Shared by the server resolver (layout SSR), the client
 * ThemeProvider, and the future ThemeSwitcher UI (Slice B).
 */

/** The visual theme of the app. Only "vintage", "scoreboard" and "nocturno" are valid. */
export type Theme = "vintage" | "scoreboard" | "nocturno";

/** The product default: Reglamento vintage (the pre-theme-selector look). */
export const DEFAULT_THEME: Theme = "vintage";

/** Narrower type guard: any value is a valid theme only when vintage|scoreboard|nocturno. */
export function isTheme(value: unknown): value is Theme {
  return value === "vintage" || value === "scoreboard" || value === "nocturno";
}

/**
 * The selectable themes. `labelKey` is the i18n dot-key that the UI resolves
 * against the active dictionary (added in Slice B); the VALUE is stable and
 * server-side, so it must never depend on the UI language.
 */
export const THEME_OPTIONS = [
  { value: "vintage", labelKey: "theme.vintage" },
  { value: "scoreboard", labelKey: "theme.scoreboard" },
  { value: "nocturno", labelKey: "theme.nocturno" },
] as const;
