import type { NextRequest } from "next/server";
import { auth } from "./auth";
import { stripSessionReissue } from "./lib/auth/proxyCookies";

// #318: Auth.js re-signs the session cookie on every response this proxy
// wraps. An in-flight response arriving after logout's cookie clear then
// rewrote `authjs.session-token` and revived the session (the
// `migration.spec.ts:117` flake, and a real "Cerrar sesión" no-op in
// production). Keep the Auth.js proxy for gating/authorized behavior, but
// drop the re-issue at the boundary — session refresh stays on
// `/api/auth/session` (excluded from the matcher), which SessionAppProvider
// reads once per page load.
export async function proxy(
  request: NextRequest,
  context: unknown,
): Promise<Response> {
  const authProxy = auth as unknown as (
    req: NextRequest,
    ctx: unknown,
  ) => Promise<Response>;
  const response = await authProxy(request, context);
  const setCookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [];
  const kept = stripSessionReissue(setCookies);
  if (kept.length !== setCookies.length) {
    response.headers.delete("set-cookie");
    for (const entry of kept) response.headers.append("set-cookie", entry);
  }
  return response;
}

// Proxy matcher (Next 16 convention). Gate every route EXCEPT the intentionally
// public Auth.js API (`/api/auth/*`), the capability-token share reads
// (`/api/watch/*`), the logout helper (`/api/logout`), Next.js internals, and
// any URL containing a file extension (e.g. favicon.ico).
//
// `/api/*` is now MATCHED: an unauthenticated hit on a protected API path is
// denied with 401 JSON from the `authorized` callback (never a /login
// redirect). Each API route still does its own `auth()` check — the proxy is
// defense-in-depth so a forgotten guard cannot ship as a public endpoint.
// `/login` and `/signup` stay matched so authenticated users are bounced home.
export const config = {
  matcher: [
    "/((?!api/auth|api/watch|api/logout|_next/static|_next/image|.*\\..*).*)",
  ],
};
