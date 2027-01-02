import { UI_FLAG_COOKIE } from "./flag";

/**
 * The three values of the `bb-ui` cookie: absent (classic), `next` (the V2
 * surfaces) and `hud` (Tactical Broadcast, so far only the home screen).
 */
export type UiView = "classic" | "next" | "hud";

export function resolveUiView(cookieUi?: string | null): UiView {
  return cookieUi === "next" || cookieUi === "hud" ? cookieUi : "classic";
}

/** Client-side write; pair it with `router.refresh()` to re-render the server. */
export function writeUiView(view: UiView): void {
  try {
    document.cookie =
      view === "classic"
        ? `${UI_FLAG_COOKIE}=; path=/; max-age=0; SameSite=Lax`
        : `${UI_FLAG_COOKIE}=${view}; path=/; max-age=31536000; SameSite=Lax`;
  } catch {
    // Cookie access can throw in restricted contexts: ignore it.
  }
}
