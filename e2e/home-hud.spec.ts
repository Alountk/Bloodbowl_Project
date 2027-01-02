import { test, expect, type Browser, type Page } from "@playwright/test";
import { E2E_VERIFICATION_CODE } from "./verificationCode";
test.use({ locale: "es-ES" });

/**
 * Redesigned home (`bb-ui=hud`) against the real database: two coaches agree a
 * match date entirely from their home screens. Set HOME_HUD_SHOTS to a folder
 * to keep screenshots.
 */
test.setTimeout(240_000);

const PASSWORD = "password-123";
const uniqueEmail = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.local`;

/** Signs up and lands on the home page with an active session. */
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

/** Creates a human team of `playerCount` (default 11, the BB2025 minimum). */
async function createTeam(page: Page, name: string, playerCount = 11) {
  await page.goto("/teams/create");
  await page.getByLabel("Nombre del equipo").fill(name);
  await page.getByLabel("Raza").selectOption("human");
  await page.getByRole("button", { name: "Siguiente →" }).click();
  const add = page.getByRole("button", { name: "Añadir Human Lineman" }).first();
  for (let i = 0; i < playerCount; i++) await add.click();
  // Normalize the auto-generated fantasy names to deterministic "Player N" so
  // later steps can address players by a stable name.
  const nameInputs = page.getByLabel(/Nombre del jugador para /);
  for (let i = 0; i < playerCount; i++) {
    await nameInputs.nth(i).fill(`Player ${i + 1}`);
  }
  await page.getByRole("button", { name: /crear equipo/i }).click();
  await expect(page).toHaveURL("/");
  // The home shows only a summary now (#268): confirm the card on /teams.
  await page.goto("/teams");
  await expect(page.getByText(name)).toBeVisible();
}

async function createLeague(page: Page, name: string) {
  await page.goto("/leagues");
  await expect(page.getByRole("heading", { level: 1, name: "Mis Ligas" })).toBeVisible();
  await page.getByRole("button", { name: "+ Nueva liga" }).first().click();
  await page.getByLabel("Nombre").fill(name);
  await page.getByLabel("Descripción").fill("Liga completa multi-jugador");
  await page.getByRole("button", { name: "Crear liga" }).click();
  await expect(page.getByText(name)).toBeVisible();
}

/** Opens the league card named `leagueName` and returns its detail URL. */
async function openLeagueCard(page: Page, leagueName: string): Promise<string> {
  await page
    .locator("li")
    .filter({ hasText: leagueName })
    .getByRole("link", { name: "Ver", exact: true })
    .click();
  await expect(page).toHaveURL(/\/leagues\/.+$/);
  return page.url();
}

interface TwoMemberLeague {
  admin: Page;
  rival: Page;
  leagueId: string;
  teamAName: string;
  teamBName: string;
  close: () => Promise<void>;
}

async function buildTwoMemberStartedLeague(
  browser: Browser,
  tag: string,
): Promise<TwoMemberLeague> {
  const contextA = await browser.newContext({ locale: "es-ES" });
  const contextB = await browser.newContext({ locale: "es-ES" });
  const admin = await contextA.newPage();
  const rival = await contextB.newPage();
  const close = async () => {
    await contextA.close();
    await contextB.close();
  };

  try {
    await signup(admin, uniqueEmail(`fl-admin-${tag}`));
    const teamAName = `FA-${tag} ${Date.now()}`;
    await createTeam(admin, teamAName);
    const leagueName = `FL Liga ${tag} ${Date.now()}`;
    await createLeague(admin, leagueName);
    const leagueUrl = await openLeagueCard(admin, leagueName);
    const leagueId = /\/leagues\/(.+)$/.exec(leagueUrl)?.[1];
    expect(leagueId).toBeDefined();
    await admin.getByLabel("Tu equipo").selectOption({ label: teamAName });
    await admin.getByRole("button", { name: "Apuntarse" }).click();
    await expect(admin.getByText(teamAName)).toBeVisible();

    await signup(rival, uniqueEmail(`fl-rival-${tag}`));
    const teamBName = `FB-${tag} ${Date.now()}`;
    await createTeam(rival, teamBName);
    await rival.goto("/leagues");
    await openLeagueCard(rival, leagueName);
    await rival.getByLabel("Tu equipo").selectOption({ label: teamBName });
    await rival.getByRole("button", { name: "Apuntarse" }).click();
    await expect(rival.getByText(teamBName)).toBeVisible();

    await admin.reload();
    await expect(admin.getByRole("heading", { name: leagueName })).toBeVisible();
    const startButton = admin.getByRole("button", { name: "Iniciar liga" });
    await expect(startButton).toBeEnabled();
    await startButton.click();
    await expect(admin.getByRole("dialog", { name: "Iniciar liga" })).toBeVisible();
    await admin.getByLabel("¿Cuántas jornadas?").fill("1");
    await admin
      .getByRole("dialog", { name: "Iniciar liga" })
      .getByRole("button", { name: "Iniciar liga" })
      .click();
    await expect(admin.getByText("Iniciada")).toBeVisible();
    await expect(admin.getByRole("region", { name: "Jornada 1" })).toBeVisible();

    return { admin, rival, leagueId: leagueId as string, teamAName, teamBName, close };
  } catch (error) {
    await close();
    throw error;
  }
}


async function openHud(page: Page) {
  await page.context().addCookies([{ name: "bb-ui", value: "hud", url: "http://localhost:3000" }]);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Tus enfrentamientos" })).toBeVisible();
}

async function shot(page: Page, name: string) {
  const dir = process.env.HOME_HUD_SHOTS;
  if (!dir) return;
  for (const [size, width] of [["mobile", 390], ["desktop", 1280]] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.screenshot({ path: `${dir}/${name}-${size}.png`, fullPage: true });
  }
}

/** A datetime-local value late today, so the match is listed as today's. */
function lateToday() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T23:59`;
}

test("two coaches agree a date from the redesigned home", async ({ browser }) => {
  const { admin, rival, leagueId, teamAName, teamBName, close } = await buildTwoMemberStartedLeague(browser, "hud");
  try {
    await openHud(admin);
    await expect(admin.getByText(teamAName).first()).toBeVisible();
    await expect(admin.getByText("Entrenador E2E")).toHaveCount(2);
    await shot(admin, "1-pick-date");

    await admin.getByRole("button", { name: "Escoger día y hora" }).click();
    await admin.getByLabel("Día y hora del partido").fill(lateToday());
    await admin.getByRole("button", { name: "Enviar propuesta" }).click();
    await expect(admin.getByRole("button", { name: "Esperando al rival" })).toBeDisabled();

    await openHud(rival);
    await shot(rival, "2-confirm");
    await rival.getByRole("button", { name: "Confirmar día y hora" }).click();
    await expect(rival.getByRole("link", { name: "Ver equipos" })).toBeVisible();
    await shot(rival, "3-teams");
    await expect(rival.getByText("Novedades")).toBeVisible();
    const overflow = await rival.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    // The owner opts in; a visitor without a session then sees team names only.
    await admin.goto(`/leagues/${leagueId}`);
    const toggle = admin.getByRole("checkbox", { name: "Partidos públicos" });
    await expect(toggle).not.toBeChecked();
    const saved = admin.waitForResponse((response) => response.request().method() === "PATCH");
    await toggle.check();
    expect((await saved).status()).toBe(200);
    await admin.reload();
    await expect(toggle).toBeChecked();

    const context = await browser.newContext({ locale: "es-ES" });
    await context.addCookies([{ name: "bb-ui", value: "hud", url: "http://localhost:3000" }]);
    const visitor = await context.newPage();
    await visitor.goto("/");
    const open = visitor.getByRole("region", { name: "Partidos abiertos de hoy" });
    const match = open.getByRole("listitem").filter({ hasText: teamAName });
    await expect(match).toContainText(teamBName);
    await expect(visitor.getByText("Entrenador E2E")).toHaveCount(0);
    await shot(visitor, "4-visitor");
    await match.getByRole("link", { name: "Ver encuentro" }).click();
    await expect(visitor).toHaveURL(/\/watch\/.+/);
    await expect(visitor.getByText(teamAName).first()).toBeVisible();
    await context.close();
  } finally {
    await close();
  }
});
