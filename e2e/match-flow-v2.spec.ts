import { test, expect, type Browser, type Page } from "@playwright/test";
import { E2E_VERIFICATION_CODE } from "./verificationCode";
test.use({ locale: "es-ES" });

/**
 * Real-DB E2E of the version 2 guided pre-match (docs/match-flow-v2.md): two
 * coaches, two browser sessions, consent → line-up → fan die → weather →
 * inducements (with one purchase) → kick toss (tie, re-roll, receiver choice)
 * → "Empezar partido". Every pre-match command goes through the UI.
 *
 * The server writes `flowVersion` from `MATCH_FLOW` when the match is created,
 * so the spec only runs with `MATCH_FLOW=2`.
 *
 * The admin drafts 11 linemen and the rival adds two blitzers, so the rival has
 * the higher team value (buys first) and the admin gets the petty cash.
 */
test.skip(process.env.MATCH_FLOW !== "2", "needs MATCH_FLOW=2");
test.setTimeout(240_000);

const PASSWORD = "password-123";
const uniqueEmail = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.local`;

type Side = "home" | "away";

interface Live {
  status: string;
  preMatch: {
    playersChecked?: Record<Side, boolean>;
    fanDice?: Record<Side, number | null>;
    weatherDice: Record<Side, number | null>;
    kickDice: Record<Side, number | null>;
    kicking: Side | null;
    kickTies?: number;
  } | null;
  inducements: Record<Side, { id: string; count: number }[]> | null;
}

async function signup(page: Page, email: string) {
  await page.goto("/signup");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByLabel("Nombre").fill("Entrenador E2E");
  await page.getByRole("button", { name: "Registrarse" }).last().click();
  await page.getByLabel("Código de verificación").fill(E2E_VERIFICATION_CODE);
  await page.getByRole("button", { name: "Verificar" }).click();
  await expect(page).toHaveURL("/");
}

async function createTeam(page: Page, name: string, blitzers: number) {
  await page.goto("/teams/create");
  await page.getByLabel("Nombre del equipo").fill(name);
  await page.getByLabel("Raza").selectOption("human");
  await page.getByRole("button", { name: "Siguiente →" }).click();
  const lineman = page.getByRole("button", { name: "Añadir Human Lineman" }).first();
  for (let i = 0; i < 11 - blitzers; i++) await lineman.click();
  const blitzer = page.getByRole("button", { name: "Añadir Human Blitzer" }).first();
  for (let i = 0; i < blitzers; i++) await blitzer.click();
  await page.getByRole("button", { name: /crear equipo/i }).click();
  await expect(page).toHaveURL("/");
  await page.goto("/teams");
  await expect(page.getByText(name)).toBeVisible();
}

async function openLeague(page: Page, leagueName: string) {
  await page.goto("/leagues");
  await page
    .locator("li")
    .filter({ hasText: leagueName })
    .getByRole("link", { name: "Ver", exact: true })
    .click();
  await expect(page).toHaveURL(/\/leagues\/.+$/);
}

async function joinLeague(page: Page, team: string) {
  await page.getByLabel("Tu equipo").selectOption({ label: team });
  await page.getByRole("button", { name: "Apuntarse" }).click();
  await expect(page.getByText(team)).toBeVisible();
}

/** A started one-jornada league plus its single, scheduled fixture. */
async function buildMatch(browser: Browser) {
  // Random too: parallel repeats can start in the same millisecond.
  const tag = `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6)}`;
  const contexts = [
    await browser.newContext({ locale: "es-ES" }),
    await browser.newContext({ locale: "es-ES" }),
  ];
  const [lower, higher] = [await contexts[0].newPage(), await contexts[1].newPage()];
  const close = async () => {
    for (const context of contexts) await context.close();
  };

  try {
    const lowerTeam = `MF2-low-${tag}`;
    const higherTeam = `MF2-high-${tag}`;
    const leagueName = `MF2 Liga ${tag}`;
    await signup(lower, uniqueEmail("mf2-admin"));
    await createTeam(lower, lowerTeam, 0);
    await lower.goto("/leagues");
    await lower.getByRole("button", { name: "+ Nueva liga" }).first().click();
    await lower.getByLabel("Nombre").fill(leagueName);
    await lower.getByRole("button", { name: "Crear liga" }).click();
    await expect(lower.getByText(leagueName)).toBeVisible();
    await openLeague(lower, leagueName);
    const leagueId = new URL(lower.url()).pathname.split("/")[2];
    await joinLeague(lower, lowerTeam);

    await signup(higher, uniqueEmail("mf2-rival"));
    await createTeam(higher, higherTeam, 2);
    await openLeague(higher, leagueName);
    await joinLeague(higher, higherTeam);

    await lower.reload();
    await lower.getByRole("button", { name: "Iniciar liga" }).click();
    const dialog = lower.getByRole("dialog", { name: "Iniciar liga" });
    await dialog.getByLabel("¿Cuántas jornadas?").fill("1");
    await dialog.getByRole("button", { name: "Iniciar liga" }).click();
    await expect(lower.getByText("Iniciada")).toBeVisible();

    const res = await lower.request.get(`/api/leagues/${leagueId}`);
    expect(res.status()).toBe(200);
    const body = (await res.json()) as {
      fixtures: { id: string; homeTeamId: string }[];
      teams: { id: string; name: string }[];
    };
    const fixture = body.fixtures[0];
    const homeName = body.teams.find((team) => team.id === fixture.homeTeamId)?.name;
    const lowerSide: Side = homeName === lowerTeam ? "home" : "away";
    const higherSide: Side = lowerSide === "home" ? "away" : "home";

    const fixtureUrl = `/api/leagues/${leagueId}/fixtures/${fixture.id}`;
    const proposal = await higher.request.post(`${fixtureUrl}/propose`, {
      data: { date: new Date(Date.now() + 10 * 86400_000).toISOString() },
    });
    expect(proposal.status()).toBe(200);
    const accepted = await lower.request.post(`${fixtureUrl}/accept`, {
      data: { proposalId: ((await proposal.json()) as { id: string }).id },
    });
    expect(accepted.status()).toBe(200);

    return {
      lower: { page: lower, team: lowerTeam, side: lowerSide },
      higher: { page: higher, team: higherTeam, side: higherSide },
      matchUrl: `/leagues/${leagueId}/fixtures/${fixture.id}`,
      fixtureUrl,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Waits until the server holds what a UI action should have persisted. */
async function expectLive(page: Page, fixtureUrl: string, read: (live: Live) => unknown, expected: unknown) {
  await expect
    .poll(async () => {
      const res = await page.request.get(fixtureUrl);
      const { live } = (await res.json()) as { live: Live | null };
      return live ? read(live) : null;
    })
    .toEqual(expected);
}

const completeButton = (page: Page) =>
  page.getByRole("button", { name: "Completar secuencia pre-partido" });
const wizard = (page: Page) => page.getByRole("dialog", { name: "Antes del partido" });
const currentStep = (page: Page) => wizard(page).locator('li[aria-current="step"]');
const next = (page: Page, name: string) => wizard(page).getByRole("button", { name, exact: true });
const receiverPicker = (page: Page) => page.getByRole("group", { name: "¿Quién recibe el balón?" });
const waitingFor = (page: Page, team: string) =>
  page.getByRole("status").filter({ hasText: `Esperando a ${team}.` });

async function openWizard(page: Page, step: string) {
  await completeButton(page).click();
  await expect(currentStep(page)).toContainText(step);
}

/**
 * Rolls the coach's own die with a fixed face: the browser owns the roll, so
 * `Math.random` is pinned around the click. The wizard must offer this coach's
 * die only.
 */
async function roll(page: Page, team: string, die: 3 | 6, face: number) {
  await expect(wizard(page).getByText(`Tu tirada · ${team}`)).toBeVisible();
  await expect(wizard(page).getByText(/Tu tirada ·/)).toHaveCount(1);
  const button = wizard(page).getByRole("button", { name: `Tirar 1D${die}` });
  await expect(button).toHaveCount(1);
  await page.evaluate((value) => {
    const original = Math.random;
    Object.assign(window, { restoreRandom: () => (Math.random = original) });
    Math.random = () => value;
  }, die === 3 ? ((face - 1) * 2) / 6 : (face - 1) / 6);
  await button.click();
  await page.evaluate(() => (window as unknown as { restoreRandom: () => void }).restoreRandom());
}

test("v2 guided pre-match: two coaches from consent to start match", async ({ browser }) => {
  const match = await buildMatch(browser);
  const { lower, higher, matchUrl, fixtureUrl } = match;
  try {
    // ── Consent ────────────────────────────────────────────────────────────
    await lower.page.goto(matchUrl);
    await lower.page.getByRole("button", { name: "Iniciar partido" }).click();
    await expect(lower.page.getByText("Listo, esperando al rival.")).toBeVisible();
    await expect(completeButton(lower.page)).toHaveCount(0);
    const created = await lower.page.request.get(fixtureUrl);
    expect(((await created.json()) as { flowVersion: number }).flowVersion).toBe(2);

    await higher.page.goto(matchUrl);
    await higher.page.getByRole("button", { name: "Iniciar partido" }).click();
    for (const { page } of [higher, lower]) {
      await expect(completeButton(page)).toBeVisible();
      await expect(page.getByRole("button", { name: "Empezar partido" })).toBeDisabled();
    }

    // ── Line-up ────────────────────────────────────────────────────────────
    for (const coach of [lower, higher]) {
      await openWizard(coach.page, "Los Jugadores");
      await next(coach.page, "Avanzar a Los Hinchas").click();
      await expectLive(coach.page, fixtureUrl, (live) => live.preMatch?.playersChecked?.[coach.side], true);
    }

    // Reload resumes at the pending step, not at the start.
    await lower.page.reload();
    await openWizard(lower.page, "Los Hinchas");

    // ── Fan die ────────────────────────────────────────────────────────────
    for (const [coach, face] of [[lower, 2], [higher, 3]] as const) {
      await expect(currentStep(coach.page)).toContainText("Los Hinchas");
      await roll(coach.page, coach.team, 3, face);
      await expectLive(coach.page, fixtureUrl, (live) => live.preMatch?.fanDice?.[coach.side], face);
      await next(coach.page, "Avanzar al Clima").click();
    }

    // ── Weather ────────────────────────────────────────────────────────────
    await higher.page.reload();
    await openWizard(higher.page, "El Clima");
    for (const [coach, face] of [[higher, 3], [lower, 4]] as const) {
      await roll(coach.page, coach.team, 6, face);
      await expectLive(coach.page, fixtureUrl, (live) => live.preMatch?.weatherDice[coach.side], face);
      await next(coach.page, "Avanzar a Incentivos").click();
    }

    // ── Inducements: the higher value team buys first ──────────────────────
    await expect(currentStep(lower.page)).toContainText("Incentivos");
    await expect(next(lower.page, "Avanzar al Equipo pateador")).toBeDisabled();
    await lower.page.reload();
    await expect(waitingFor(lower.page, higher.team)).toBeVisible();
    await expect(completeButton(lower.page)).toHaveCount(0);
    await expect(completeButton(higher.page)).toBeVisible();
    await expect(waitingFor(higher.page, lower.team)).toHaveCount(0);

    await next(higher.page, "Avanzar al Equipo pateador").click();
    await expectLive(higher.page, fixtureUrl, (live) => live.inducements?.[higher.side], []);
    // The higher coach now waits: no die to roll while the rival's cart is open.
    await expect(currentStep(higher.page)).toContainText("Equipo pateador");
    await expect(wizard(higher.page).getByRole("button", { name: "Tirar 1D6" })).toHaveCount(0);
    await next(higher.page, "Cerrar").click();
    await expect(waitingFor(higher.page, lower.team)).toBeVisible();
    await expect(completeButton(higher.page)).toHaveCount(0);

    // The lower coach gets the turn without reloading, and buys one keg.
    await expect(waitingFor(lower.page, higher.team)).toHaveCount(0);
    await openWizard(lower.page, "Incentivos");
    await wizard(lower.page).getByRole("button", { name: /^Añadir .*Bloodweiser/ }).click();
    await next(lower.page, "Avanzar al Equipo pateador").click();
    await expectLive(lower.page, fixtureUrl, (live) => live.inducements?.[lower.side], [
      { id: "bloodweiser-kegs", count: 1 },
    ]);
    await expect(currentStep(lower.page)).toContainText("Equipo pateador");

    // ── Kick toss: a tie is rolled again ───────────────────────────────────
    await openWizard(higher.page, "Equipo pateador");
    await roll(higher.page, higher.team, 6, 3);
    await expectLive(higher.page, fixtureUrl, (live) => live.preMatch?.kickDice[higher.side], 3);
    await roll(lower.page, lower.team, 6, 3);
    await expectLive(lower.page, fixtureUrl, (live) => live.preMatch?.kickTies, 1);
    for (const coach of [higher, lower]) {
      await expect(coach.page.getByText("Empate: repetid la tirada.")).toBeVisible();
      await expect(wizard(coach.page).getByRole("button", { name: "Tirar 1D6" })).toBeVisible();
    }

    await roll(higher.page, higher.team, 6, 6);
    await expectLive(higher.page, fixtureUrl, (live) => live.preMatch?.kickDice[higher.side], 6);
    await next(higher.page, "Finalizar").click();
    await expect(waitingFor(higher.page, lower.team)).toBeVisible();
    await expect(receiverPicker(higher.page)).toHaveCount(0);

    await roll(lower.page, lower.team, 6, 2);
    await expectLive(lower.page, fixtureUrl, (live) => live.preMatch?.kickDice[lower.side], 2);
    await next(lower.page, "Finalizar").click();

    // ── Receiver choice: the toss winner only ──────────────────────────────
    await expect(receiverPicker(higher.page)).toBeVisible();
    await expect(waitingFor(lower.page, higher.team)).toBeVisible();
    await expect(receiverPicker(lower.page)).toHaveCount(0);
    for (const { page } of [higher, lower]) {
      await page.reload();
      await expect(page.getByRole("button", { name: "Empezar partido" })).toBeDisabled();
    }
    await expect(receiverPicker(higher.page)).toBeVisible();
    await expect(waitingFor(lower.page, higher.team)).toBeVisible();
    await expect(receiverPicker(lower.page)).toHaveCount(0);

    await receiverPicker(higher.page).getByText(`Recibe ${higher.team}`).click();
    await receiverPicker(higher.page).getByRole("button", { name: "Aceptar" }).click();
    await expectLive(higher.page, fixtureUrl, (live) => live.preMatch?.kicking, lower.side);

    // ── Start match ────────────────────────────────────────────────────────
    for (const { page } of [higher, lower]) {
      await expect(page.getByRole("button", { name: "Empezar partido" })).toBeEnabled();
      await expect(receiverPicker(page)).toHaveCount(0);
      await expect(completeButton(page)).toHaveCount(0);
    }
    await lower.page.getByRole("button", { name: "Empezar partido" }).click();
    await expectLive(lower.page, fixtureUrl, (live) => live.status, "live");
    for (const { page } of [lower, higher]) {
      // The chosen receiver plays turn 1.
      await expect(page.getByText(`T1 · ${higher.team}`)).toBeVisible();
    }
    await expect(higher.page.getByRole("button", { name: "Fin Turno" })).toBeVisible();
    await expect(higher.page.getByRole("button", { name: "Pedir turno" })).toHaveCount(0);
    await expect(lower.page.getByRole("button", { name: "Pedir turno" })).toBeVisible();
    await expect(lower.page.getByRole("button", { name: "Fin Turno" })).toHaveCount(0);
  } finally {
    await match.close();
  }
});
