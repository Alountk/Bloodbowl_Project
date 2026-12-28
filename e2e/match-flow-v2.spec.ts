import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { E2E_VERIFICATION_CODE } from "./verificationCode";
import { recordPreMatchDice } from "./preMatchDice";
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
 *
 * The second journey covers a concession (rejected, then accepted), its report
 * through the resolution wizard and the hire of the journeyman that played.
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
    await expect(higher.page.getByRole("button", { name: "Coger el turno" })).toHaveCount(0);
    await expect(lower.page.getByRole("button", { name: "Fin Turno" })).toHaveCount(0);

    // The waiting coach takes the turn without asking; both screens follow.
    await lower.page.getByRole("button", { name: "Coger el turno" }).click();
    for (const { page } of [lower, higher]) {
      await expect(page.getByText(`T1 · ${lower.team}`)).toBeVisible();
    }
    await expect(lower.page.getByRole("button", { name: "Fin Turno" })).toBeVisible();
    await expect(higher.page.getByRole("button", { name: "Coger el turno" })).toBeVisible();
  } finally {
    await match.close();
  }
});

// ── Concession + journeyman hire ───────────────────────────────────────────

interface FixtureView {
  flowVersion: number;
  fixture: { status: string; winnerId: string | null; homeScore: number | null; awayScore: number | null };
  result: unknown;
  live: {
    status: string;
    concedeProposedBy: Side | null;
    events: { kind: string }[];
    journeymen: Record<Side, { id: string; name: string }[]> | null;
  } | null;
}

async function fixtureView(page: Page, fixtureUrl: string) {
  const res = await page.request.get(fixtureUrl);
  expect(res.status()).toBe(200);
  return (await res.json()) as FixtureView;
}

async function ownTeam(page: Page, name: string) {
  const res = await page.request.get("/api/teams");
  expect(res.status()).toBe(200);
  const teams = (await res.json()) as {
    name: string;
    treasury: number;
    roster: { id: string; name: string; positionalKey: string }[];
  }[];
  return teams.find((team) => team.name === name)!;
}

async function command(page: Page, fixtureUrl: string, data: Record<string, unknown>) {
  const res = await page.request.post(`${fixtureUrl}/live`, { data });
  expect(res.status(), `live command ${JSON.stringify(data)}`).toBe(200);
  return (await res.json()) as { view: { activeSide: Side } };
}

/** Consent → inducements → dice → begin, through the API (the UI is covered above). */
async function beginThroughApi(home: Page, away: Page, fixtureUrl: string) {
  await command(home, fixtureUrl, { type: "consent", side: "home" });
  await command(away, fixtureUrl, { type: "consent", side: "away" });
  // The higher value side confirms first; the server rejects the wrong order.
  for (let round = 0; round < 2; round++) {
    for (const [page, side] of [[home, "home"], [away, "away"]] as const) {
      await page.request.post(`${fixtureUrl}/live`, { data: { type: "confirmInducements", side } });
    }
  }
  await recordPreMatchDice(home, away, fixtureUrl.split("/")[3], fixtureUrl.split("/")[5]);
  return command(home, fixtureUrl, { type: "begin" });
}

/**
 * A started three-team, two-jornada league. A new team always has 11 players,
 * so a journeyman needs a casualty first: round 1 is played through the API and
 * leaves the pivot (the team that also plays round 2) with 10 available.
 */
async function buildShortHandedSeason(browser: Browser) {
  const tag = `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6)}`;
  const contexts: BrowserContext[] = [];
  const close = async () => {
    for (const context of contexts) await context.close();
  };
  try {
    const leagueName = `MF2 Concede ${tag}`;
    const coaches: { page: Page; team: string }[] = [];
    let leagueId = "";
    for (let n = 0; n < 3; n++) {
      contexts.push(await browser.newContext({ locale: "es-ES" }));
      const page = await contexts[n].newPage();
      const team = `MF2-c${n}-${tag}`;
      coaches.push({ page, team });
      await signup(page, uniqueEmail(`mf2-concede-${n}`));
      await createTeam(page, team, 0);
      if (n === 0) {
        await page.goto("/leagues");
        await page.getByRole("button", { name: "+ Nueva liga" }).first().click();
        await page.getByLabel("Nombre").fill(leagueName);
        await page.getByRole("button", { name: "Crear liga" }).click();
        await expect(page.getByText(leagueName)).toBeVisible();
      }
      await openLeague(page, leagueName);
      leagueId = new URL(page.url()).pathname.split("/")[2];
      await joinLeague(page, team);
    }
    const admin = coaches[0].page;
    await admin.reload();
    await admin.getByRole("button", { name: "Iniciar liga" }).click();
    const dialog = admin.getByRole("dialog", { name: "Iniciar liga" });
    await dialog.getByLabel("¿Cuántas jornadas?").fill("2");
    await dialog.getByRole("button", { name: "Iniciar liga" }).click();
    await expect(admin.getByText("Iniciada")).toBeVisible();

    const res = await admin.request.get(`/api/leagues/${leagueId}`);
    expect(res.status()).toBe(200);
    const body = (await res.json()) as {
      fixtures: { id: string; round: number; homeTeamId: string; awayTeamId: string }[];
      teams: { id: string; name: string; roster: { id: string }[] }[];
    };
    const [first, second] = [1, 2].map((round) => body.fixtures.find((f) => f.round === round)!);
    const pivotId = [first.homeTeamId, first.awayTeamId].find(
      (id) => id === second.homeTeamId || id === second.awayTeamId,
    )!;
    const teamOf = (id: string) => body.teams.find((team) => team.id === id)!;
    const coachOf = (id: string) => coaches.find((coach) => coach.team === teamOf(id).name)!;
    const sideIn = (fixture: typeof first, id: string): Side => (fixture.homeTeamId === id ? "home" : "away");
    const urlOf = (fixture: typeof first) => `/api/leagues/${leagueId}/fixtures/${fixture.id}`;

    // Round 1: one lasting casualty on the pivot, then the report.
    const rivalId = first.homeTeamId === pivotId ? first.awayTeamId : first.homeTeamId;
    const sides = [first.homeTeamId, first.awayTeamId].map((id) => ({
      id,
      side: sideIn(first, id),
      page: coachOf(id).page,
    }));
    const url = urlOf(first);
    const rivalSide = sideIn(first, rivalId);
    let { view } = await beginThroughApi(sides[0].page, sides[1].page, url);
    if (view.activeSide !== rivalSide) {
      ({ view } = await command(coachOf(pivotId).page, url, { type: "endTurn", side: view.activeSide }));
    }
    await command(coachOf(rivalId).page, url, {
      type: "casualty",
      side: sideIn(first, pivotId),
      victimRosterId: teamOf(pivotId).roster[0].id,
      causerRosterId: teamOf(rivalId).roster[0].id,
      cause: "blitz",
      roll16: 9,
    });
    await command(admin, url, { type: "endMatch" });
    for (const { page, side, id } of sides) {
      await command(page, url, { type: "resolutionWinningsSeen", side });
      await command(page, url, { type: "resolutionFanRoll", side });
      await command(page, url, { type: "resolutionAdvance", side, step: "mvp" });
      const players = teamOf(id).roster.slice(1, 7).map((player) => player.id);
      await command(page, url, { type: "nominateMvp", side, players });
      await command(page, url, { type: "resolutionMvpConfirm", side });
    }
    await command(sides[0].page, url, { type: "resolutionMvpReveal", side: sides[0].side });
    for (const step of ["resolutionCasualtiesDone", "resolutionJourneymenDone"]) {
      for (const { page, side } of sides) await command(page, url, { type: step, side });
    }
    expect((await fixtureView(admin, url)).result).not.toBeNull();

    const otherId = second.homeTeamId === pivotId ? second.awayTeamId : second.homeTeamId;
    return {
      pivot: { ...coachOf(pivotId), side: sideIn(second, pivotId), teamId: pivotId },
      other: { ...coachOf(otherId), side: sideIn(second, otherId), teamId: otherId },
      matchUrl: `/leagues/${leagueId}/fixtures/${second.id}`,
      fixtureUrl: urlOf(second),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

const resolveDialog = (page: Page) => page.getByRole("dialog", { name: "Resolver partido" });
const concedeButton = (page: Page) => page.getByRole("button", { name: "Conceder", exact: true });
const surrenderDialog = (page: Page) =>
  page.getByRole("dialog", { name: "Propuesta de rendición del rival" });

async function offerConcession(page: Page) {
  await concedeButton(page).click();
  await page.getByRole("button", { name: "Sí, conceder" }).click();
  await expect(page.getByText("Esperando respuesta del rival…")).toBeVisible();
}

/** Wizard steps 1–3 for one coach, up to the final MVP confirmation. */
async function reportUpToMvp(page: Page) {
  const dialog = resolveDialog(page);
  await expect(dialog.getByText("Paso: Ganancias y mantenimiento")).toBeVisible();
  await dialog.getByRole("button", { name: "Continuar" }).click();
  await dialog.getByRole("button", { name: "Tirar 1D6" }).click();
  await expect(dialog.getByText(/factor fan/)).toBeVisible();
  await dialog.getByRole("button", { name: "Continuar" }).click();
  await expect(dialog.getByText("Paso: Nominaciones al MVP")).toBeVisible();
  for (let i = 0; i < 6; i++) await dialog.getByRole("checkbox").nth(i).check();
  await dialog.getByRole("button", { name: "Guardar mis nominaciones" }).click();
  await expect(dialog.getByText("Nominaciones enviadas")).toBeVisible();
  await dialog.getByRole("button", { name: "Confirmar" }).click();
  await dialog.getByRole("button", { name: "Sí, confirmar" }).click();
  await expect(dialog.getByText(/Paso: (MVP confirmado|MVP y bajas)/)).toBeVisible();
}

test("v2 concession: rejected, then accepted, reported in the wizard with a journeyman hire", async ({ browser }) => {
  const season = await buildShortHandedSeason(browser);
  const { pivot, other, matchUrl, fixtureUrl } = season;
  try {
    await beginThroughApi(
      (pivot.side === "home" ? pivot : other).page,
      (pivot.side === "home" ? other : pivot).page,
      fixtureUrl,
    );
    const started = await fixtureView(pivot.page, fixtureUrl);
    expect(started.flowVersion).toBe(2);
    expect(started.live?.journeymen?.[pivot.side]).toHaveLength(1);
    expect(started.live?.journeymen?.[other.side]).toHaveLength(0);
    const novato = started.live!.journeymen![pivot.side][0];
    await pivot.page.goto(matchUrl);
    await other.page.goto(matchUrl);

    // ── Rejected offer: the match goes on ──────────────────────────────────
    await offerConcession(other.page);
    await surrenderDialog(pivot.page).getByRole("button", { name: "Rechazar" }).click();
    for (const { page } of [pivot, other]) {
      await expect(surrenderDialog(page)).toHaveCount(0);
      await expect(concedeButton(page)).toBeVisible();
    }
    const rejected = await fixtureView(pivot.page, fixtureUrl);
    expect(rejected.live?.status).toBe("live");
    expect(rejected.live?.concedeProposedBy).toBeNull();
    expect(rejected.live?.events.map((event) => event.kind)).not.toContain("concede");
    expect(rejected.fixture).toEqual(started.fixture);

    // ── Accepted offer: the acceptor wins 2-0 ──────────────────────────────
    await offerConcession(other.page);
    await surrenderDialog(pivot.page).getByRole("button", { name: "Aceptar" }).click();
    for (const { page } of [pivot, other]) await expect(resolveDialog(page)).toBeVisible();
    const conceded = await fixtureView(pivot.page, fixtureUrl);
    expect(conceded.live?.status).toBe("finished");
    expect(conceded.live?.events.map((event) => event.kind)).toContain("concede");
    expect(conceded.fixture).toMatchObject({
      status: "played",
      winnerId: pivot.teamId,
      homeScore: pivot.side === "home" ? 2 : 0,
      awayScore: pivot.side === "away" ? 2 : 0,
    });
    expect(conceded.result).toBeNull();

    // ── Report through the resolution wizard ───────────────────────────────
    await reportUpToMvp(pivot.page);
    await reportUpToMvp(other.page);
    for (const { page } of [pivot, other]) {
      await expect(resolveDialog(page).getByText("Paso: MVP y bajas")).toBeVisible();
      await resolveDialog(page).getByRole("button", { name: "Continuar" }).click();
      await expect(resolveDialog(page).getByText("Paso: Novatos")).toBeVisible();
    }

    // ── Journeyman hire ────────────────────────────────────────────────────
    const before = await ownTeam(pivot.page, pivot.team);
    expect(before.roster).toHaveLength(11);
    const hire = resolveDialog(pivot.page).getByTestId("journeymen-hire");
    await expect(hire.getByRole("checkbox")).toHaveCount(1);
    await hire.getByRole("checkbox", { name: `Contratar a ${novato.name}` }).check();
    await hire.getByRole("button", { name: "Contratar marcados" }).click();
    await expect(hire).toHaveCount(0);

    const after = await ownTeam(pivot.page, pivot.team);
    expect(after.roster).toHaveLength(12);
    expect(after.roster.at(-1)).toMatchObject({ name: novato.name, positionalKey: "lineman" });
    expect(after.treasury).toBe(before.treasury - 50_000);
    expect((await fixtureView(pivot.page, fixtureUrl)).live?.journeymen?.[pivot.side]).toEqual([]);

    // The last side to finish closes the report.
    await resolveDialog(pivot.page).getByRole("button", { name: "Continuar" }).click();
    await expect(resolveDialog(other.page).getByTestId("journeymen-hire")).toHaveCount(0);
    await resolveDialog(other.page).getByRole("button", { name: "Continuar" }).click();
    for (const { page } of [other, pivot]) await expect(resolveDialog(page)).toHaveCount(0);
    await expect.poll(async () => (await fixtureView(pivot.page, fixtureUrl)).result).not.toBeNull();

    const reported = await fixtureView(pivot.page, fixtureUrl);
    // The report keeps the walkover outcome.
    const { status, winnerId, homeScore, awayScore } = conceded.fixture;
    expect(reported.fixture).toMatchObject({ status, winnerId, homeScore, awayScore });
    expect(reported.result).toMatchObject({
      scores: { winnerId: pivot.teamId, [pivot.side]: { score: 2 }, [other.side]: { score: 0 } },
    });
    for (const { page } of [pivot, other]) {
      await page.reload();
      await expect(page.getByTestId("ui-v2-match-summary")).toBeVisible();
      await expect(page.getByRole("button", { name: "Reanudar" })).toHaveCount(0);
      await expect(page.getByTestId("journeymen-hire")).toHaveCount(0);
    }
  } finally {
    await season.close();
  }
});
