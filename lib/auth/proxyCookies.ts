/**
 * #318 — Auth.js re-signs `authjs.session-token` on EVERY response the proxy
 * wraps (page loads and `/api/*` alike; confirmed empirically: each response
 * carried a fresh JWT). An in-flight response arriving after logout's cookie
 * clear therefore rewrote the cookie and revived the session — the root cause
 * of the `migration.spec.ts:117` flake and of "Cerrar sesión" silently failing
 * in production when requests were in flight.
 *
 * The proxy drops those re-issues at the boundary:
 * - non-empty session-token entries are removed (the re-sign path);
 * - empty-value entries are KEPT, so Auth.js can still collect a stale or
 *   invalidated token (garbage collection must never be blocked);
 * - every other Set-Cookie (csrf-token, callback-url, …) passes through
 *   untouched, and so does `/api/auth/session` (excluded from the matcher),
 *   which remains the session refresh channel via `useSession()`.
 */
const SESSION_ENTRY = /^(?:__Secure-)?authjs\.session-token(?:\.\d+)?=/;

export function stripSessionReissue(setCookies: readonly string[]): string[] {
  return setCookies.filter((entry) => {
    if (!SESSION_ENTRY.test(entry)) return true;
    const eq = entry.indexOf("=");
    const value = entry.slice(eq + 1).split(";")[0]?.trim() ?? "";
    return value === "";
  });
}
