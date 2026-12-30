import { test, expect, type Page } from "@playwright/test";
import { E2E_VERIFICATION_CODE } from "./verificationCode";

/**
 * Real-DB auth E2E (run via `pnpm run test:e2e:auth` with AUTH_MODE=auth and a
 * running Postgres). Verifies the full signed-in journey:
 * signup → create team → reload (DB-persisted) → logout → login → team persists.
 */

/** Unique email per run so a persisted Postgres never collides across runs. */
const uniqueEmail = () => `user-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.local`;

async function signup(page: Page, email: string, password: string) {
  await page.goto("/signup");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByLabel("Name").fill("E2E Coach");
  await page.getByRole("button", { name: "Sign up" }).last().click();
  // Signup creates the account but no session (#197): enter the mailed code.
  await page.getByLabel("Verification code").fill(E2E_VERIFICATION_CODE);
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page).toHaveURL("/");
}

async function login(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in" }).last().click();
  await expect(page).toHaveURL("/");
}

/** Logs out through the avatar user menu (the nav's right-slot action). */
async function logout(page: Page) {
  await page.getByRole("button", { name: "User menu" }).click();
  await page.getByRole("button", { name: "Log out" }).click();
  // `/` is the dashboard for signed-in users, so the URL alone cannot prove the
  // session cleared — wait for the public landing heading instead.
  await expect(
    page.getByRole("heading", { name: "Your league, in your pocket." }),
  ).toBeVisible();
}

async function createTeam(page: Page, name: string) {
  await page.goto("/teams/create");
  await page.getByLabel("Team name", { exact: true }).fill(name);
  await page.getByLabel("Race").selectOption("human");
  await page.getByRole("button", { name: "Next →" }).click();
  // 11 Linemen so the team meets the BB2025 minimum roster size.
  const addLineman = page.getByRole("button", { name: "Add Human Lineman" }).first();
  for (let i = 0; i < 11; i++) await addLineman.click();
  await page.getByRole("button", { name: /create team/i }).click();
  // Redirect home, then confirm the saved team on the teams page — the home
  // shows only a summary now (#268).
  await expect(page).toHaveURL("/");
  await page.goto("/teams");
  await expect(page.getByText(name)).toBeVisible();
}

test.describe("Auth E2E (real Postgres)", () => {
  test("signup → create team → reload → logout → login (team persists)", async ({ page }) => {
    const email = uniqueEmail();
    const password = "password-123";

    await signup(page, email, password);

    const teamName = "Reikland Reavers";
    await createTeam(page, teamName);

    // Reload the teams page: the team must come from the DB (not localStorage),
    // so it is still present after a full navigation.
    await page.reload();
    await expect(page.getByText(teamName)).toBeVisible();

    // Logout lands on the public landing and no longer shows the team (session cleared).
    await logout(page);
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("heading", { name: "Your league, in your pocket." })).toBeVisible();
    await expect(page.getByText(teamName)).not.toBeVisible();

    // Log back in with the same account: the team is still there from the DB.
    await login(page, email, password);
    await page.goto("/teams");
    await expect(page.getByText(teamName)).toBeVisible();
  });

  /**
   * The #197 lockout fix: sign up, NEVER enter the code (missed mail / the
   * 15-minute code expired), then log in with the CORRECT password. The
   * refusal must open the code screen — with a resend — and the mailed code
   * must still complete the sign-in from there.
   */
  test("unverified account with the correct password reaches the code screen (no lockout)", async ({
    page,
  }) => {
    const email = uniqueEmail();
    const password = "password-123";

    // Sign up but do NOT enter the code.
    await page.goto("/signup");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByLabel("Name").fill("E2E Coach");
    await page.getByRole("button", { name: "Sign up" }).last().click();
    await expect(page.getByLabel("Verification code")).toBeVisible();
    await page.getByRole("button", { name: "Back" }).click();

    // Correct password on an unverified account → the check-your-email screen
    // (code field + Resend code), never a dead-end error on the login form.
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Log in" }).last().click();
    await expect(page.getByLabel("Verification code")).toBeVisible();
    await expect(page.getByRole("button", { name: "Resend code" })).toBeVisible();

    // The code closes the loop from the login path.
    await page.getByLabel("Verification code").fill(E2E_VERIFICATION_CODE);
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page).toHaveURL("/");
  });
});

/**
 * Unauthenticated-access audit (RAU-54): with AUTH_MODE=auth every mutating API
 * route and every user-scoped GET must return 401 without a session, and every
 * protected page must redirect to /login. This test pins that contract on a
 * fresh browser context with NO cookies (no signup/login first).
 */
test.describe("Unauthenticated access (auth mode)", () => {
  test("API mutating routes and user-scoped GETs reject with 401", async ({ page }) => {
    // Mutating routes: creating a league, joining a team, expelling a member.
    const createLeague = await page.request.post("/api/leagues", {
      data: { name: "Sneaky" },
    });
    expect(createLeague.status()).toBe(401);

    const createTeam = await page.request.post("/api/teams", {
      data: { name: "Sneaky", raceId: "human", roster: [], coaching: {} },
    });
    expect(createTeam.status()).toBe(401);

    const join = await page.request.post("/api/leagues/l1/teams", {
      data: { teamId: "t1" },
    });
    expect(join.status()).toBe(401);

    // User-scoped GETs: profile, own teams, open leagues, rulesets selector.
    expect((await page.request.get("/api/me")).status()).toBe(401);
    expect((await page.request.get("/api/teams")).status()).toBe(401);
    expect((await page.request.get("/api/leagues")).status()).toBe(401);
    expect((await page.request.get("/api/rulesets")).status()).toBe(401);
  });

  test("protected pages redirect to /login without a session", async ({ page }) => {
    await page.goto("/teams");
    await expect(page).toHaveURL(/\/login$/);

    await page.goto("/leagues");
    await expect(page).toHaveURL(/\/login$/);

    await page.goto("/teams/create");
    await expect(page).toHaveURL(/\/login$/);
  });
});

/**
 * Regression: the login → teams → logout → login flow must work WITHOUT a
 * manual reload. This mirrors the production host (LAN IP, not localhost) —
 * the reported bug ("no access until refresh") reproduced only against old
 * images/deploys, so this pins the exact production-shaped journey.
 */
test.describe("Auth flow regression (LAN host)", () => {
  test("login lands on teams with data, no refresh needed", async ({ page }) => {
    const email = uniqueEmail();
    const password = "password-123";
    // LAN base URL so the cookie/redirect path matches production (not localhost).
    const base = "http://111.111.111.100:3000";

    await page.goto(`${base}/signup`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByLabel("Name").fill("E2E Coach");
    await page.getByRole("button", { name: "Sign up" }).last().click();
    // Two-step signup (#197): verify with the mailed code before the session.
    await page.getByLabel("Verification code").fill(E2E_VERIFICATION_CODE);
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page).toHaveURL(`${base}/`);

    // Create a team (11 Linemen).
    await page.goto(`${base}/teams/create`);
    await page.getByLabel("Team name", { exact: true }).fill("LAN Reavers");
    await page.getByLabel("Race").selectOption("human");
    await page.getByRole("button", { name: "Next →" }).click();
    const add = page.getByRole("button", { name: "Add Human Lineman" }).first();
    for (let i = 0; i < 11; i++) await add.click();
    await page.getByRole("button", { name: /create team/i }).click();
    await expect(page).toHaveURL(`${base}/`);
    // The card lives on /teams now (#268); reach it via the home summary.
    await page.getByRole("link", { name: /ready to improve/i }).click();
    await expect(page.getByText("LAN Reavers")).toBeVisible();

    // Logout → the public landing.
    await logout(page);
    // Await the landing (not just the URL, which is already "/" on the
    // dashboard) so the async sign-out has cleared the session cookie.
    await expect(
      page.getByRole("heading", { name: "Your league, in your pocket." }),
    ).toBeVisible();

    // Login — WITHOUT any reload, teams must be visible and other sections reachable.
    await page.goto(`${base}/login`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Log in" }).last().click();
    await expect(page).toHaveURL(`${base}/`);
    // No reload: the home summary (only the list moved to /teams, #268) links
    // to the teams page through client-side navigation.
    await page.getByRole("link", { name: /ready to improve/i }).click();
    await expect(page.getByText("LAN Reavers")).toBeVisible();

    // No refresh: navigating to another protected section must work.
    await page.goto(`${base}/teams/create`);
    await expect(page.getByLabel("Team name", { exact: true })).toBeVisible();
  });

  // #318: the proxy used to re-sign `authjs.session-token` on EVERY
  // authenticated response, so an in-flight response arriving after logout's
  // cookie clear rewrote the cookie and revived the session (the
  // `migration.spec.ts:117` flake, and a real "Cerrar sesión" no-op). Pin the
  // fix: no proxied response may carry a non-empty session cookie, while the
  // refresh channel and the proxy gating stay intact.
  test("proxied authenticated responses never re-issue the session cookie (#318)", async ({ page, request }) => {
    await signup(page, uniqueEmail(), "password-123");

    // 1) Authenticated API responses through the proxy: no re-issued session.
    const sessionReissue = /authjs\.session-token(?:\.\d+)?=ey/;
    for (const path of ["/api/teams", "/api/leagues"]) {
      const res = await page.request.get(path);
      expect(res.status(), path).toBe(200);
      const reissues = res
        .headersArray()
        .filter(
          (h) => h.name.toLowerCase() === "set-cookie" && sessionReissue.test(h.value),
        );
      expect(reissues, `${path} must not re-issue the session cookie`).toEqual([]);
    }

    // 2) The document GET of `/` (and any prefetch of it) — the exact channel
    //    the logout race exploited — must not re-issue either. Browser
    //    `Response.headers()` HIDES cookie headers, so read headersArray()
    //    per response and await every read before asserting.
    const navReissues: string[] = [];
    const headerReads: Promise<void>[] = [];
    page.on("response", (r) => {
      if (new URL(r.url()).pathname !== "/") return;
      headerReads.push(
        r.headersArray().then((headers) => {
          const hit = headers.some(
            (h) => h.name.toLowerCase() === "set-cookie" && sessionReissue.test(h.value),
          );
          if (hit) navReissues.push(r.url());
        }),
      );
    });
    await page.reload();
    await page.waitForLoadState("load");
    await Promise.all(headerReads);
    expect(navReissues).toEqual([]);

    // 3) Refresh channel intact: /api/auth/session (excluded from the matcher)
    //    still re-signs, so sliding expiry keeps working.
    const session = await page.request.get("/api/auth/session");
    expect(session.status()).toBe(200);
    expect(
      session
        .headersArray()
        .some(
          (h) => h.name.toLowerCase() === "set-cookie" && sessionReissue.test(h.value),
        ),
      "/api/auth/session must keep re-signing (sliding refresh)",
    ).toBe(true);

    // 4) Gating unchanged: a request without a session still gets 401 JSON.
    const anon = await request.get("/api/teams");
    expect(anon.status()).toBe(401);
  });
});
