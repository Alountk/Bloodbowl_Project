import { describe, expect, it } from "vitest";
import { stripSessionReissue } from "./proxyCookies";

/**
 * #318 — the proxy re-signed `authjs.session-token` on EVERY authenticated
 * response, so an in-flight response arriving after logout's cookie clear
 * revived the session (`migration.spec.ts:117`). The proxy must drop those
 * re-issues while keeping every other Set-Cookie entry intact.
 */
describe("stripSessionReissue", () => {
  it("drops a non-empty authjs.session-token re-issue", () => {
    const out = stripSessionReissue([
      "authjs.session-token=eyJhbGciOiJIUzI1NiJ9.abc.def; Path=/; Expires=Tue, 17 Nov 2026 18:19:29 GMT; HttpOnly; SameSite=Lax",
    ]);
    expect(out).toEqual([]);
  });

  it("drops the __Secure- variant used behind HTTPS", () => {
    const out = stripSessionReissue([
      "__Secure-authjs.session-token=eyJhbGciOiJIUzI1NiJ9.abc.def; Path=/; HttpOnly; Secure; SameSite=Lax",
    ]);
    expect(out).toEqual([]);
  });

  it("keeps the cookie-clearing entry (empty value) so stale tokens are still collected", () => {
    const clearing = "authjs.session-token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax";
    expect(stripSessionReissue([clearing])).toEqual([clearing]);
  });

  it("keeps csrf-token, callback-url and unrelated cookies", () => {
    const input = [
      "authjs.csrf-token=abc123; Path=/; HttpOnly; SameSite=Lax",
      "authjs.callback-url=http%3A%2F%2Flocalhost%3A3001%2F; Path=/; HttpOnly; SameSite=Lax",
      "locale=es; Path=/",
    ];
    expect(stripSessionReissue([...input])).toEqual(input);
  });

  it("filters only the session entries and preserves the order of the rest", () => {
    const keep1 = "authjs.csrf-token=abc; Path=/; HttpOnly";
    const drop = "authjs.session-token=eyJ...; Path=/; HttpOnly";
    const keep2 = "authjs.callback-url=%2F; Path=/; HttpOnly";
    expect(stripSessionReissue([keep1, drop, keep2])).toEqual([keep1, keep2]);
  });

  it("is a no-op for an empty list", () => {
    expect(stripSessionReissue([])).toEqual([]);
  });

  // Auth.js chunks values over 3936 chars into `authjs.session-token.N=…`;
  // those re-issues must be stripped too or the race silently reopens.
  it("drops chunked session re-issues (authjs.session-token.0=…)", () => {
    const out = stripSessionReissue([
      "authjs.session-token.0=eyJhbGciOiJkaXIifQ.abc.def; Path=/; HttpOnly",
      "__Secure-authjs.session-token.1=ghi.jkl; Path=/; HttpOnly; Secure",
    ]);
    expect(out).toEqual([]);
  });

  it("keeps chunked clearing entries (empty value) for garbage collection", () => {
    const clearing =
      "authjs.session-token.0=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly";
    expect(stripSessionReissue([clearing])).toEqual([clearing]);
  });
});
