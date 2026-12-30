import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useSession } from "next-auth/react";
import { UiFlagProvider } from "@/lib/ui-flag";
import Page from "@/app/leagues/[id]/fixtures/[fixtureId]/page";
import type { MatchDetail, LiveMatchView } from "./api";

// `MatchView` reads the session to derive the viewer's side (D19) — mock the
// same way `MatchView.test.tsx` does so the legacy surface renders.
vi.mock("next-auth/react", () => ({
  useSession: vi.fn(() => ({ data: { user: { id: "u1" } } })),
}));

/**
 * MatchViewV2 + seam tests (tasks 1.1 and 1.3, UIR-2).
 *
 * Slice 1 pins the SIXTH declared seam (`app/leagues/[id]/fixtures/[fixtureId]/page.tsx`):
 *  - flag ON (`UiFlagProvider initialUiFlag`) → `MatchViewV2` mounts
 *    (`ui-v2-match-*` vocabulary), the legacy surface never does
 *    (`rulebook-header` absent — never both);
 *  - flag OFF (provider absent OR `initialUiFlag={false}`) → the legacy
 *    `MatchView` mounts (`rulebook-header` present after detail loads), V2
 *    never does;
 *  - both surfaces take `{leagueId, fixtureId}` (the route passes both) — the
 *    fetch assertion pins the identical props contract by effect.
 *
 * The V2 is presentation-only: it reuses the legacy surface's OWN machinery
 * (`getMatchDetail` → single `GET /api/leagues/{id}/fixtures/{fid}`,
 * `useLeague` → `GET /api/leagues/{id}`) — no new fetch, no duplicated
 * loading/not-found/error semantics. Assertions run in the ES dictionary (bare
 * `useI18n()` fallback; match copy is Spanish per AGENTS.md).
 *
 * No flag-ON e2e test walks the fixture route today (traced — design.md S7):
 * `createTeamAndOpenList` ends on `/teams`, the dashboard V2 next-match card
 * is never clicked, and the 9 fixture specs are flag-OFF, so the contract here
 * is the surface itself; the flag-ON e2e cases goto directly (cookie first).
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A minimal session stub the mocked `useSession` may return (typed via cast:
 *  the factory mock only ever carries the fields the surfaces read). */
function sessionStub(id: string) {
  return { data: { user: { id } } } as unknown as ReturnType<typeof useSession>;
}

/** A pending fixture (no scheduled date, no live row) — the consent baseline. */
function pendingDetail(): MatchDetail {
  return {
    fixture: {
      id: "f1",
      leagueId: "l1",
      round: 1,
      homeTeamId: "t1",
      awayTeamId: "t2",
      createdAt: "2026-02-01",
      scheduledAt: null,
      winnerId: null,
      status: "pending",
      homeOwner: { id: "u1", name: "Coach A" },
      awayOwner: { id: "u2", name: "Coach B" },
      proposals: [],
    },
    result: null,
    homeTeam: {
      id: "t1",
      name: "Reavers",
      raceId: "human",
      user: { id: "u1", name: "Coach A", avatar: null },
      players: [
        {
          rosterPlayerId: "p1",
          name: "Blitzer A",
          positionalKey: "blitzer",
          pe: 3,
          skills: [],
          injuries: [],
          alive: true,
          missNextMatch: false,
          valueBonus: 0,
        },
      ],
    },
    awayTeam: {
      id: "t2",
      name: "Dwarves",
      raceId: "dwarf",
      user: { id: "u2", name: "Coach B", avatar: null },
      players: [
        {
          rosterPlayerId: "p3",
          name: "Blitzer B",
          positionalKey: "blitzer",
          pe: 3,
          skills: [],
          injuries: [],
          alive: true,
          missNextMatch: false,
          valueBonus: 0,
        },
      ],
    },
    live: null,
    liveWinnings: null,
  };
}

function ok(body: unknown) {
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
}

/**
 * URL-routed stub mirroring the legacy channel: the fixture GET (detail) and
 * the league GET (`useLeague`); everything else 404s. Pass `fixtureResponse`
 * to simulate the fixture outcome (404 → not-found, 500 → error).
 */
function stubMatchFetch(
  fixtureResponse?: { status: number; body: unknown },
  leagueOverride?: Record<string, unknown>,
) {
  // ONE stable response object per stub (the `MatchView.test.tsx`
  // `stubMatch(detail)` pattern): the bare `useI18n()` fallback returns a new
  // `t` per render, so `useMatchDetail`'s effect re-runs after each detail
  // state change — returning a FRESH object every call would loop forever
  // (setDetail always differs). Same object → React bails out → loop ends.
  const detail = pendingDetail();
  const league = leagueOverride ?? { id: "l1", name: "North Reikland", ownerId: "u1", status: "open" };
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/leagues/l1/fixtures/f1") {
      if (fixtureResponse != null) {
        const { status, body } = fixtureResponse;
        return Promise.resolve({
          ok: status >= 200 && status < 300,
          status,
          json: () => Promise.resolve(body),
        });
      }
      return ok(detail);
    }
    if (url === "/api/leagues/l1") {
      return ok(league);
    }
    return Promise.resolve({
      ok: false,
      status: 404,
      json: () => Promise.resolve({ error: "Not found" }),
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/**
 * Renders the ROUTE PAGE (the seam itself) the way the root layout mounts it,
 * plus `UiFlagProvider` only when a flag value is given (absent provider must
 * fall back to legacy — UIR-1). Session stub mirrors `MatchView.test.tsx`.
 */
async function renderSeam(
  uiFlag?: boolean,
  fixtureResponse?: { status: number; body: unknown },
  leagueOverride?: Record<string, unknown>,
) {
  const fetchMock = stubMatchFetch(fixtureResponse, leagueOverride);
  // Suspense boundary like `app/leagues/[id]/page.test.tsx`: `use(params)`
  // suspends on the unresolved params promise, so the render must flush inside
  // an async act for the legacy surface to commit.
  const page = (
    <Suspense fallback={null}>
      <Page params={Promise.resolve({ id: "l1", fixtureId: "f1" })} />
    </Suspense>
  );
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(
      uiFlag === undefined ? (
        page
      ) : (
        <UiFlagProvider initialUiFlag={uiFlag}>{page}</UiFlagProvider>
      ),
    );
  });
  // Return the FETCH stub (tests assert the props contract through the URLs
  // it received); `screen`/`document` cover the rendered output.
  void result;
  return fetchMock;
}

/** Fetch URL proving `{leagueId, fixtureId}` reached the surface unchanged. */
const DETAIL_URL = "/api/leagues/l1/fixtures/f1";

describe("live match seam (UIR-2): app/leagues/[id]/fixtures/[fixtureId]/page.tsx", () => {
  it("flag ON: initialUiFlag mounts the V2 surface, never the legacy one", async () => {
    const fetchMock = await renderSeam(true);

    expect(await screen.findByTestId("ui-v2-match-header")).toBeTruthy();
    // Never both: the legacy sticky header testid must not exist.
    expect(document.querySelector('[data-testid="rulebook-header"]')).toBeNull();
    expect(document.querySelector('[data-testid^="ui-v2-match-"]')).toBeTruthy();
    // Identical props contract: the route passed {leagueId, fixtureId} on.
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((call) => String(call[0]) === DETAIL_URL)).toBe(true),
    );
  });

  it("flag OFF without a provider: the legacy surface mounts, never V2", async () => {
    const fetchMock = await renderSeam();

    expect(await screen.findByTestId("rulebook-header")).toBeTruthy();
    expect(document.querySelector('[data-testid^="ui-v2-match-"]')).toBeNull();
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((call) => String(call[0]) === DETAIL_URL)).toBe(true),
    );
  });

  it("flag OFF with the provider seeded false: the legacy surface mounts", async () => {
    await renderSeam(false);

    expect(await screen.findByTestId("rulebook-header")).toBeTruthy();
    expect(document.querySelector('[data-testid^="ui-v2-match-"]')).toBeNull();
  });
});

/** Dynamic import with a NON-literal specifier: vite defers resolution, so the
 *  seam tests above still execute while `MatchViewV2.tsx` is absent (RED). */
async function mountV2(fixtureResponse?: { status: number; body: unknown }) {
  stubMatchFetch(fixtureResponse);
  const spec = "./MatchViewV2";
  const { MatchViewV2 } = await import(/* @vite-ignore */ spec);
  return render(<MatchViewV2 leagueId="l1" fixtureId="f1" />);
}

describe("MatchViewV2 core (slice 1 — skeleton on the legacy channel)", () => {
  it("loads the detail through the SAME channel and renders the shell + team blocks", async () => {
    await mountV2();

    // Acta shell top bar (MVA-2): the running score line binds team names.
    const header = await screen.findByTestId("ui-v2-match-header");
    expect(header.textContent).toMatch(/Reavers\s*0\s*-\s*0\s*Dwarves/);
    // Status line (MVA-1/S5): league name + round come from data.
    expect(screen.getByTestId("ui-v2-match-status").textContent).toContain("North Reikland");
    const score = screen.getByTestId("ui-v2-match-score");
    expect(score.textContent).toContain("Reavers");
    expect(score.textContent).toContain("Dwarves");
  });

  it("shows the loading zone until the detail resolves", async () => {
    // Never-resolving fetch: the skeleton must render its loading zone.
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const spec = "./MatchViewV2";
    const { MatchViewV2 } = await import(/* @vite-ignore */ spec);
    render(<MatchViewV2 leagueId="l1" fixtureId="f1" />);

    expect(screen.getByTestId("ui-v2-match-loading")).toBeTruthy();
  });

  it("not-found parity: a 404 collapses to the legacy copy (match.notFound)", async () => {
    await mountV2({ status: 404, body: { error: "Not found" } });

    const zone = await screen.findByTestId("ui-v2-match-not-found");
    expect(zone.textContent).toContain("Partido no encontrado.");
    // Legacy back link kept (parity with the legacy not-found panel).
    expect(document.querySelector('a[href="/leagues"]')).toBeTruthy();
    expect(document.querySelector('[data-testid^="ui-v2-match-header"]')).toBeNull();
  });

  it("error parity: a 500 surfaces readJson's message (Request failed (500))", async () => {
    await mountV2({ status: 500, body: {} });

    const zone = await screen.findByTestId("ui-v2-match-error");
    expect(zone.textContent).toMatch(/Request failed \(500\)/);
    expect(document.querySelector('[data-testid^="ui-v2-match-header"]')).toBeNull();
  });

  it("stays on the legacy channel: source imports the legacy machinery, not new fetch", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const content = readFileSync(path.join(dir, "MatchViewV2.tsx"), "utf8");

    // Presentation-only (UIR-2): reuses the legacy surface's own channel; the
    // endpoint fetch lives ONLY in `features/leagues/api.ts` (used by
    // `getMatchDetail`, which legacy itself imports).
    expect(content).toContain("getMatchDetail");
    expect(content).toContain("useLeague");
    expect(content).not.toMatch(/\bfetch\s*\(/);
    // Never-both vocabulary: legacy testids are never emitted by V2 source.
    expect(content).not.toMatch(
      /data-testid="rulebook-header"|data-testid="mini-strip"|data-testid="share-link"/,
    );
    // Slice 2 (task 2.1) — the machinery whitelist is imported, and the
    // remaining legacy-surface testids (summary/score/journeymen/dock-legacy
    // vocabulary, shared-atom testids rendered ONLY by the atoms themselves)
    // never appear in V2's own source.
    expect(content).toContain("useLiveMatch");
    // Slice B (T8): the V2 feed is the Acta en Vivo turn timeline (MVA-3/MVA-4)
    // — the v4 `LiveEventCardsActa` atom is superseded on this surface.
    expect(content).toContain("ActaTurnTimeline");
    // Slice C (T9): the shared dock atom renders behind the Acta quick-capture
    // variant (MVA-5) — V1 keeps the legacy chip bar (same atom, no variant).
    expect(content).toContain("LiveActionDock");
    expect(content).toContain('variant="acta"');
    // Slice F (T5): the V2 closure is the ONE Acta closure surface (MAW-10);
    // the legacy `MatchResolveModal`/`MatchActaWizard` duplication stays V1-only
    // (it may be named in comments — never imported or rendered here).
    expect(content).not.toMatch(/import[^\n]*MatchResolveModal|<MatchResolveModal\b/);
    expect(content).toContain("ActaClosure");
    expect(content).toContain("canCloseActa");
    expect(content).toContain("ResetLiveMatchModal");
    expect(content).toContain("buildMatchSummary");
    expect(content).toContain("buildSummaryFeedRows");
    expect(content).toContain("createShareLink");
    expect(content).not.toMatch(
      /data-testid="summary-row|data-testid="score-|data-testid="journeymen-notice"|data-testid="inducement-purchase"|data-testid="turn-reason-chip"/,
    );
  });
});

/**
 * Slice 2 (task 2.1) — the FULL surface across the pending/ready/live/finished
 * states, wired to the shared atoms. Each test pins one zone through the SAME
 * channel legacy uses (`sendLiveCommand` → POST `/live`, `createShareLink` →
 * POST `/share`, `resetLiveMatch` → POST `/reset`): no new data paths (UIR-2),
 * V2 vocabulary only (`ui-v2-match-*`), assertions in the ES dictionary.
 */

/** A full live row (state + feed) shaped like the fixture GET's `live` DTO. */
function resolutionState(): LiveMatchView["resolutionState"] {
  const side = {
    step: "winnings",
    fansDone: false,
    fans: null,
    mvpConfirmed: false,
    mvpRolled: false,
    casualtiesDone: false,
    journeymenDone: false,
  } as const;
  return { home: { ...side }, away: { ...side } };
}

function liveRow(overrides: Partial<LiveMatchView> = {}): LiveMatchView {
  const events: LiveMatchView["events"] = [
    { seq: 1, kind: "turnStart", side: "home", playerRosterId: null, half: 1, turnNumber: 1, payload: {}, at: 1000 },
    { seq: 2, kind: "turnStart", side: "away", playerRosterId: null, half: 1, turnNumber: 2, payload: {}, at: 60000 },
  ];
  return {
    seq: 2,
    status: "live",
    half: 1,
    turnNumber: 3,
    activeSide: "home",
    homeConsented: true,
    awayConsented: true,
    viewerSide: "home",
    startedAt: 1000,
    elapsed: 120000,
    homeTurnMs: 60000,
    awayTurnMs: 60000,
    paused: false,
    homeScore: 1,
    awayScore: 0,
    finishedAt: null,
    concedeProposedBy: null,
    mvpNominations: { home: null, away: null },
    resolutionState: resolutionState(),
    events,
    ...overrides,
  };
}

const PRE_MATCH_DONE = { weatherDice: { home: 3, away: 4 }, kickDice: { home: 5, away: 2 }, kicking: "away" as const };

/** `pendingDetail()` + a live row + a scheduled fixture (the startable shape). */
function detailWithLive(live: LiveMatchView): MatchDetail {
  const base = pendingDetail();
  return {
    ...base,
    fixture: { ...base.fixture, status: "scheduled", scheduledAt: "2026-03-01T20:00:00" },
    live,
  };
}

/** A played fixture WITH the persisted snapshot (buildMatchSummary sections). */
function playedDetail(): MatchDetail {
  const base = pendingDetail();
  return {
    ...base,
    fixture: {
      ...base.fixture,
      status: "played",
      scheduledAt: "2026-03-01T20:00:00",
      homeScore: 2,
      awayScore: 1,
      winnerId: "t1",
    },
    result: {
      id: "mr1",
      fixtureId: "f1",
      weather: "heat",
      scores: {
        home: { score: 2, postFf: 4, winnings: 45_000, casualties: [], pe: [{ rosterPlayerId: "p1", pe: 7 }] },
        away: { score: 1, postFf: 2, winnings: 35_000, casualties: [], pe: [] },
        winnerId: "t1",
        mvp: { home: "p1", away: "p3" },
      },
      pettyCash: 150_000,
      loadedBy: "u1",
      createdAt: "2026-03-01T21:00:00.000Z",
    },
    live: null,
  };
}

/** A played fixture WITHOUT a snapshot — the walkover/forfeit shape. */
function walkoverDetail(): MatchDetail {
  const base = pendingDetail();
  return {
    ...base,
    fixture: {
      ...base.fixture,
      status: "played",
      scheduledAt: null,
      homeScore: 2,
      awayScore: 0,
      winnerId: "t1",
    },
    result: null,
    live: null,
  };
}

/**
 * URL-routed stub covering the FULL surface: the fixture/league GETs plus the
 * three shared POST channels (`/live` commands, `/share`, `/reset`). Every
 * response is a stable object (unstable detail objects × the bare-i18n `t` re-
 * render loop — slice-1 lesson).
 */
function stubFullFetch(detail: MatchDetail, commandView?: LiveMatchView) {
  const league = { id: "l1", name: "North Reikland", ownerId: "u1", status: "open" };
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const json = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    if (method === "POST" && url.endsWith("/live")) {
      return json({ view: commandView ?? liveRow() });
    }
    if (method === "POST" && url.endsWith("/share")) {
      return json({ token: "share-token" });
    }
    if (method === "POST" && url.endsWith("/reset")) {
      return json({ ok: true });
    }
    if (url === "/api/leagues/l1/fixtures/f1") return json(detail);
    if (url === "/api/leagues/l1") return json(league);
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Mounts V2 directly against a full-surface stub; returns the fetch mock. */
async function mountV2Detail(detail: MatchDetail, commandView?: LiveMatchView) {
  const fetchMock = stubFullFetch(detail, commandView);
  const spec = "./MatchViewV2";
  const { MatchViewV2 } = await import(/* @vite-ignore */ spec);
  render(<MatchViewV2 leagueId="l1" fixtureId="f1" />);
  return fetchMock;
}

/** The parsed JSON body of the FIRST POST to `url` (assertion helper). The
 *  share POST (channel parity with `createShareLink`) carries NO body → `{}`. */
function postBody(fetchMock: ReturnType<typeof stubFullFetch>, url: string): unknown {
  const call = fetchMock.mock.calls.find(
    ([u, init]) => String(u) === url && (init as RequestInit | undefined)?.method === "POST",
  );
  expect(call).toBeDefined();
  const raw = (call![1] as RequestInit | undefined)?.body;
  return raw == null ? {} : JSON.parse(String(raw));
}

describe("MatchViewV2 full surface (slice 2, task 2.1 — consent/acta/timeline/summary/share)", () => {
  it("consent zone: a startable fixture offers the consent start control and POSTs consent", async () => {
    // No live row + session u1 owns the home side → viewerSide "home".
    const fetchMock = await mountV2Detail(pendingDetail(), liveRow({ status: "pending", homeConsented: true, startedAt: null, events: [] }));

    const zone = await screen.findByTestId("ui-v2-match-consent");
    expect(zone.textContent).toContain("Partido sin programar");
    fireEvent.click(screen.getByRole("button", { name: "Iniciar partido" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([u, init]) => String(u) === "/api/leagues/l1/fixtures/f1/live" && (init as RequestInit | undefined)?.method === "POST",
        ),
      ).toBe(true),
    );
    expect(postBody(fetchMock, "/api/leagues/l1/fixtures/f1/live")).toEqual({ type: "consent", side: "home" });
  });

  it("consent zone ready: both consented offers begin and POSTs the begin command", async () => {
    const fetchMock = await mountV2Detail(
      detailWithLive(liveRow({ status: "ready", startedAt: null, events: [], preMatch: PRE_MATCH_DONE })),
      liveRow(),
    );

    expect(await screen.findByTestId("ui-v2-match-consent")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Empezar partido" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u, init]) => String(u).endsWith("/live") && (init as RequestInit | undefined)?.method === "POST"),
      ).toBe(true),
    );
    expect(postBody(fetchMock, "/api/leagues/l1/fixtures/f1/live")).toEqual({ type: "begin" });
  });

  it("consent zone ready: an undead coach's journeyman Lineman choice rides the begin command", async () => {
    const base = detailWithLive(liveRow({ status: "ready", startedAt: null, events: [], preMatch: PRE_MATCH_DONE }));
    const detail = {
      ...base,
      homeTeam: {
        ...base.homeTeam,
        raceId: "shambling-undead",
        players: [
          ...base.homeTeam.players,
          {
            rosterPlayerId: "journeyman-home-1",
            name: "Novato",
            positionalKey: "skeleton-lineman",
            pe: 0,
            skills: [],
            injuries: [],
            alive: true,
            missNextMatch: false,
            valueBonus: 0,
            journeyman: true,
          },
        ],
      },
    } as MatchDetail;
    const fetchMock = await mountV2Detail(detail, liveRow());

    await screen.findByTestId("ui-v2-match-consent");
    fireEvent.click(screen.getByDisplayValue("zombie-lineman"));
    fireEvent.click(screen.getByRole("button", { name: "Empezar partido" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u, init]) => String(u).endsWith("/live") && (init as RequestInit | undefined)?.method === "POST"),
      ).toBe(true),
    );
    expect(postBody(fetchMock, "/api/leagues/l1/fixtures/f1/live")).toEqual({
      type: "begin",
      journeymen: { home: "zombie-lineman" },
    });
  });

  it("live zone: the turn stepper, acta timeline and the action dock come from the shell + shared atoms (endTurn through the dock)", async () => {
    // Two CAPTURED display events on closed turns (turnStart rows are never
    // served — LM-16 — so the timeline renders captured rows only).
    const events: LiveMatchView["events"] = [
      { seq: 3, kind: "td", side: "home", playerRosterId: "p1", half: 1, turnNumber: 1, payload: {}, at: 3000 },
      { seq: 4, kind: "completion", side: "away", playerRosterId: "p3", half: 1, turnNumber: 2, payload: {}, at: 4000 },
    ];
    const fetchMock = await mountV2Detail(detailWithLive(liveRow({ events })));

    // Acta shell turn stepper (MVA-3 half) — supersedes the old timeline bar
    // (MVT-2 superseded by MVA-3) on the V2 surface.
    expect(await screen.findByTestId("ui-v2-match-stepper")).toBeTruthy();
    // ActaTurnTimeline (MVA-3) — both captured rows render in their turn cards.
    expect((await screen.findAllByTestId("acta-event-row")).length).toBe(2);
    // V2 zones wrap the atoms (never-both vocabulary).
    expect(screen.getByTestId("ui-v2-match-acta")).toBeTruthy();
    expect(screen.getByTestId("ui-v2-match-dock")).toBeTruthy();

    // Acta quick-capture dock (MVA-5): "Fin Turno" opens the pass-turn reason
    // sheet and the reason chip POSTs endTurn (the existing command machinery).
    fireEvent.click(within(screen.getByTestId("ui-v2-match-dock")).getByRole("button", { name: "Fin Turno" }));
    const modal = await screen.findByTestId("live-action-modal");
    fireEvent.click(within(modal).getByRole("button", { name: "Voluntario" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u, init]) => String(u).endsWith("/live") && (init as RequestInit | undefined)?.method === "POST"),
      ).toBe(true),
    );
    expect(postBody(fetchMock, "/api/leagues/l1/fixtures/f1/live")).toEqual({
      type: "endTurn",
      side: "home",
      reason: "voluntary",
    });
  });

  it("live zone: the non-active coach gets the turn request control (POST requestTurn)", async () => {
    const fetchMock = await mountV2Detail(detailWithLive(liveRow({ activeSide: "away" })));

    fireEvent.click(await screen.findByRole("button", { name: "Pedir turno" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u, init]) => String(u).endsWith("/live") && (init as RequestInit | undefined)?.method === "POST"),
      ).toBe(true),
    );
    expect(postBody(fetchMock, "/api/leagues/l1/fixtures/f1/live")).toEqual({ type: "requestTurn" });
  });

  it("finished summary rows: the reported snapshot rows render from buildSummaryFeedRows", async () => {
    await mountV2Detail({ ...playedDetail(), live: liveRow({ status: "finished", finishedAt: 999_000 }) });

    const zone = await screen.findByTestId("ui-v2-match-summary");
    const reported = await screen.findByTestId("ui-v2-match-summary-reported");
    expect(reported.textContent).toContain("Partido reportado");
    // Winnings and fans are reported once, by the signed closing section.
    expect(zone.textContent).not.toContain("Ganancias");
    const closing = screen.getByRole("region", { name: "Después del partido" });
    expect(closing.textContent).toContain("Acta firmada");
    expect(closing.textContent).toContain("Ganancias 45.000");
    expect(closing.textContent).toContain("Factor fan: 4");
    // Never-both: the legacy row testids never appear in V2.
    expect(document.querySelector('[data-testid="summary-row-reported"]')).toBeNull();
    expect(document.querySelector('[data-testid="summary-row"]')).toBeNull();
  });

  it("finished summary rows: inducements show the spend next to the budget", async () => {
    const detail = playedDetail();
    detail.result!.scores.home.inducements = {
      budget: 120_000,
      spent: 50_000,
      cards: [{ name: "Chef", count: 1 }],
    };
    await mountV2Detail({ ...detail, live: liveRow({ status: "finished", finishedAt: 999_000 }) });

    const zone = await screen.findByTestId("ui-v2-match-summary");
    expect(zone.textContent).toContain("gastado 50.000 · presupuesto 120.000");
  });

  it("finished unresolved: the match's closing section opens the coach's own part, never the resolve modal", async () => {
    const base = detailWithLive(liveRow({ status: "finished", finishedAt: 999_000 }));
    await mountV2Detail({ ...base, result: null });

    const closing = await screen.findByRole("region", { name: "Después del partido" });
    fireEvent.click(within(closing).getByRole("button", { name: "Completar cierre" }));

    expect(await screen.findByTestId("closing-mvp-home")).toBeTruthy();
    expect(screen.queryByTestId("closing-mvp-away")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Resolver partido" })).toBeNull();
  });

  it("finished unresolved: a non-playable viewer gets no closure CTA (MAW-1 visibility guard)", async () => {
    vi.mocked(useSession).mockReturnValue(sessionStub("u9"));
    try {
      const base = detailWithLive(liveRow({ status: "finished", finishedAt: 999_000 }));
      await mountV2Detail({ ...base, result: null });

      // MAW-1: the primary action is hidden from a viewer that cannot load the
      // result (neither captain nor admin) — and the closure surface never
      // mounts (its own `canCloseActa` guard would deny it too). Neither the
      // new closure banner nor the retired resolve-era banner renders.
      expect(screen.queryByRole("button", { name: "Completar cierre" })).toBeNull();
      expect(document.querySelector('[data-testid="ui-v2-match-resolve-banner"]')).toBeNull();
      expect(document.querySelector('[data-testid="acta-closure"]')).toBeNull();
    } finally {
      vi.mocked(useSession).mockReturnValue(sessionStub("u1"));
    }
  });

  it("share/reset bar parity: share POSTs /share and flips Copiado; reset confirms through the shared modal", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    try {
      const fetchMock = await mountV2Detail(
        detailWithLive(liveRow({ status: "pending", homeConsented: false, awayConsented: false, startedAt: null, events: [] })),
      );

      const share = await screen.findByTestId("ui-v2-match-share");
      expect(share.textContent).toBe("Compartir");
      fireEvent.click(share);
      await waitFor(() => expect(screen.getByTestId("ui-v2-match-share").textContent).toBe("Copiado"));
      expect(postBody(fetchMock, "/api/leagues/l1/fixtures/f1/share")).toEqual({});

      fireEvent.click(screen.getByTestId("ui-v2-match-reset"));
      expect(await screen.findByRole("dialog", { name: "Reiniciar partido en vivo" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Sí, reiniciar" }));
      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some(([u, init]) => String(u).endsWith("/reset") && (init as RequestInit | undefined)?.method === "POST"),
        ).toBe(true),
      );
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Reiniciar partido en vivo" })).toBeNull());
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("walkover: a played fixture without a snapshot renders the forfeit panel", async () => {
    await mountV2Detail(walkoverDetail());

    const zone = await screen.findByTestId("ui-v2-match-walkover");
    expect(zone.textContent).toContain("Victoria por incomparecencia.");
    expect(zone.textContent).toContain("2");
    // No live chrome on a walkover (legacy renders no turn/clock header here).
    expect(document.querySelector('[data-testid="ui-v2-match-consent"]')).toBeNull();
    expect(document.querySelector('[data-testid="ui-v2-match-stepper"]')).toBeNull();
  });

  it("played summary: the reported result renders buildMatchSummary sections", async () => {
    await mountV2Detail(playedDetail());

    const zone = await screen.findByTestId("ui-v2-match-played");
    expect(zone.textContent).toContain("Reavers"); // score/teams section
    expect(zone.textContent).toContain("Calor asfixiante"); // weather section (ES)
    expect(zone.textContent).toContain("Ganancias");
    // Never-both: no consent/live chrome on a report-only fixture.
    expect(document.querySelector('[data-testid="ui-v2-match-consent"]')).toBeNull();
    expect(document.querySelector('[data-testid="ui-v2-match-dock"]')).toBeNull();
  });
});

/**
 * T7 Slice A (spec S4/S5 — `openspec/changes/match-live-acta`, MVA-1/MVA-2 +
 * the MVA-3 turn-stepper half): the "Acta en Vivo" shell (artboard
 * `design/match-report-redesign/08-acta-en-vivo.html`) replaces the superseded
 * sticky chrome (MVT-2/MVT-3) on the V2 surface ONLY. The timeline cards and
 * the pending-injury callout (MVA-3 rest / MVA-4) are Slice B, the dock
 * vocabulary is Slice C — asserted in its own describe below.
 */
describe("Acta en Vivo shell (MVA-1/MVA-2/MVA-3 stepper half — T7 Slice A)", () => {
  it("MVA-1: flag ON renders the sheet (top bar + subheader + turn stepper)", async () => {
    await renderSeam(true);

    expect(await screen.findByTestId("ui-v2-match-header")).toBeTruthy();
    expect(screen.getByTestId("ui-v2-match-status")).toBeTruthy();
    expect(screen.getByTestId("ui-v2-match-stepper")).toBeTruthy();
    expect(screen.getByTestId("ui-v2-match-status").textContent).toContain("Oficial");
    // Never both: the legacy surface is untouched.
    expect(document.querySelector('[data-testid="rulebook-header"]')).toBeNull();
  });

  it("MVA-1: flag OFF (V1) keeps the legacy surface and never renders the sheet", async () => {
    await renderSeam();

    expect(await screen.findByTestId("rulebook-header")).toBeTruthy();
    expect(document.querySelector('[data-testid="ui-v2-match-status"]')).toBeNull();
    expect(document.querySelector('[data-testid="ui-v2-match-stepper"]')).toBeNull();
    expect(document.querySelector('[data-testid="ui-v2-match-header"]')).toBeNull();
  });

  it("MVA-1/S5: the status line binds league name + round from data ('Liga Nuffle CRUAB' • 'Jornada 4')", async () => {
    const league = { id: "l1", name: "Liga Nuffle CRUAB", ownerId: "u1", status: "open" };
    const detail = pendingDetail();
    detail.fixture.round = 4;

    await renderSeam(true, { status: 200, body: detail }, league);

    const status = await screen.findByTestId("ui-v2-match-status");
    expect(status.textContent).toMatch(/Liga Nuffle CRUAB/i);
    expect(status.textContent).toMatch(/Jornada 4/);
  });

  it("MVA-2: the top bar score line and the TURNO badge reflect the live state (2-1, turn 6)", async () => {
    const detail = detailWithLive(liveRow({ homeScore: 2, awayScore: 1, turnNumber: 6, half: 1 }));

    await renderSeam(true, { status: 200, body: detail });

    const header = await screen.findByTestId("ui-v2-match-header");
    expect(header.textContent).toMatch(/Reavers\s*2\s*-\s*1\s*Dwarves/);
    expect(screen.getByTestId("ui-v2-match-stepper").textContent).toContain("TURNO 6 EN JUEGO");
  });
});

/**
 * T9 Slice C (MVA-5 — `openspec/changes/match-live-acta`): the fixed bottom
 * QUICK-CAPTURE dock (artboard 08 "FIXED BOTTOM QUICK-CAPTURE ACTION DOCK")
 * renders its five actions on the V2 surface with the artboard roles/labels.
 * The command wiring, the roll-inclusive casualty integrity rule and the V1
 * parity pin live in `liveActionDock.test.tsx`.
 */
describe("Acta quick-capture dock (MVA-5 — T9 Slice C)", () => {
  it("MVA-5: the V2 dock renders the five artboard actions (labels verbatim), never the V1 chips", async () => {
    await mountV2Detail(detailWithLive(liveRow()));

    const dockZone = await screen.findByTestId("ui-v2-match-dock");
    for (const label of ["+ TD", "+ Pase", "+ Baja", "+ Evento", "Fin Turno"]) {
      expect(within(dockZone).getByRole("button", { name: label })).toBeTruthy();
    }
    // Never both vocabularies on the V2 surface (the legacy chips stay V1).
    expect(within(dockZone).queryByRole("button", { name: "Dar el turno" })).toBeNull();
    expect(within(dockZone).queryByRole("button", { name: "Touchdown" })).toBeNull();
  });
});

/**
 * T5 Slice F (MAW-10 — `openspec/changes/match-live-acta`): "retire the
 * duplication" happens on the V2 surface ONLY (S4 constraint). On flag OFF the
 * legacy `MatchResolveModal` / `MatchActaWizard` flow stays byte-identical, so
 * the finished-live resume banner must still open the legacy resolve modal.
 */
describe("Slice F (T5) — V1 pins: legacy closure modals unchanged on flag OFF", () => {
  it("flag OFF: the finished-live resume banner still opens the legacy MatchResolveModal (unchanged)", async () => {
    const detail = { ...detailWithLive(liveRow({ status: "finished", finishedAt: 999_000 })), result: null };
    await renderSeam(undefined, { status: 200, body: detail });

    expect(await screen.findByText("Informar del fin del partido")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reanudar" }));

    expect(await screen.findByRole("dialog", { name: "Resolver partido" })).toBeTruthy();
    // The V2 closure surface never renders on V1 (never both).
    expect(document.querySelector('[data-testid="acta-closure"]')).toBeNull();
    expect(document.querySelector('[data-testid="ui-v2-match-closure-banner"]')).toBeNull();
  });

  it("flag OFF: the V2 closure surface never mounts even on a finished unresolved fixture", async () => {
    const detail = { ...detailWithLive(liveRow({ status: "finished", finishedAt: 999_000 })), result: null };
    await renderSeam(undefined, { status: 200, body: detail });

    expect(await screen.findByText("Informar del fin del partido")).toBeTruthy();
    expect(document.querySelector('[data-testid^="ui-v2-match-"]')).toBeNull();
    expect(document.querySelector('[data-testid="acta-closure"]')).toBeNull();
  });
});

/**
 * MVT-12/S3 (threading): the recorded prayer faces (`prayerRolls`, LM-34)
 * derive the per-side `MatchActivePrayers` via `matchActivePrayersFromRolls`
 * and reach the acta timeline's SPP marker — «Pase perfecto» (face 10) pays a
 * completed pass +2 SPP instead of the shared T24 default +1. Pins BOTH
 * `ActaTurnTimeline` call sites (the live shell and the finished sheet).
 */
describe("MatchViewV2 — MVT-12/S3: activePrayers threading into the acta timeline", () => {
  const completionEvents: LiveMatchView["events"] = [
    { seq: 3, kind: "completion", side: "away", playerRosterId: "p3", half: 1, turnNumber: 2, payload: {}, at: 4000 },
  ];

  it("live shell: face 10 «Pase perfecto» renders the completion marker as +2 SPP", async () => {
    await mountV2Detail(
      detailWithLive(liveRow({ events: completionEvents, prayerRolls: { home: [], away: [10] } })),
    );
    const row = await screen.findByTestId("acta-event-row");
    expect(row.textContent).toContain("+2 SPP");
  });

  it("finished sheet: the SAME derivation drives the persisted timeline (+2 SPP)", async () => {
    await mountV2Detail(
      detailWithLive(
        liveRow({
          status: "finished",
          finishedAt: 900_000,
          events: completionEvents,
          prayerRolls: { home: [], away: [10] },
        }),
      ),
    );
    const row = await screen.findByTestId("acta-event-row");
    expect(row.textContent).toContain("+2 SPP");
  });

  it("nothing recorded keeps the shared T24 earn rule (+1 SPP)", async () => {
    await mountV2Detail(detailWithLive(liveRow({ events: completionEvents })));
    const row = await screen.findByTestId("acta-event-row");
    expect(row.textContent).toContain("+1 SPP");
  });
});

/** The real pre-match on V2 (dice, inducements, waiting), shared with the classic view. */
describe("MatchViewV2 — real pre-match", () => {
  const LIVE_URL = "/api/leagues/l1/fixtures/f1/live";
  const ready = (overrides: Partial<LiveMatchView> = {}) =>
    detailWithLive(liveRow({ status: "ready", startedAt: null, events: [], ...overrides }));
  const beginButton = () => screen.getByRole("button", { name: "Empezar partido" }) as HTMLButtonElement;

  it("offers the weather and kick-off dice and blocks begin until they are rolled", async () => {
    await mountV2Detail(ready());

    expect(await screen.findByRole("region", { name: "Clima" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Saque inicial" })).toBeTruthy();
    expect(beginButton().disabled).toBe(true);
    expect(screen.getByText("El partido empieza cuando estén las tiradas de clima y saque.")).toBeTruthy();
  });

  it("makes the lower-value coach wait while the higher side buys", async () => {
    await mountV2Detail(
      ready({
        inducementPlan: {
          higher: "away",
          lowerMustWait: true,
          funds: { kind: "menor", potencial: 100_000, delta: 100_000, rivalSpend: 0, treasuryUsed: 0, spent: 0, restante: 100_000 },
        },
      }),
    );

    expect((await screen.findByTestId("inducement-waiting")).textContent).toContain("Espera a que acabe.");
    expect(screen.queryByTestId("inducement-purchase")).toBeNull();
    expect(screen.queryByRole("region", { name: "Saque inicial" })).toBeNull();
    expect(beginButton().disabled).toBe(true);
  });

  it("lets the higher-value coach finish their inducements", async () => {
    const fetchMock = await mountV2Detail(
      ready({ inducementPlan: { higher: "home", lowerMustWait: false, funds: { kind: "mayor", potencial: 100_000, spent: 0, restante: 100_000 } } }),
      liveRow({ status: "ready", startedAt: null, events: [] }),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Terminar mis incentivos" }));

    await waitFor(() => expect(postBody(fetchMock, LIVE_URL)).toEqual({ type: "confirmInducements", side: "home" }));
  });
});

describe("MatchViewV2 — concession (same controls and commands as the old screen)", () => {
  const liveUrl = "/api/leagues/l1/fixtures/f1/live";

  it("offers the concession only after the inline confirm and POSTs concede", async () => {
    const fetchMock = await mountV2Detail(detailWithLive(liveRow()));

    fireEvent.click(await screen.findByRole("button", { name: "Conceder" }));
    fireEvent.click(screen.getByRole("button", { name: "Sí, conceder" }));

    await waitFor(() => expect(postBody(fetchMock, liveUrl)).toEqual({ type: "concede" }));
  });

  it("lets the rival answer a pending proposal", async () => {
    const fetchMock = await mountV2Detail(detailWithLive(liveRow({ concedeProposedBy: "away" })));

    await screen.findByRole("dialog", { name: /Propuesta de rendición del rival/ });
    fireEvent.click(screen.getByRole("button", { name: "Aceptar" }));

    await waitFor(() => expect(postBody(fetchMock, liveUrl)).toEqual({ type: "concedeRespond", accept: true }));
  });

  it("offers no concession to a viewer without a side", async () => {
    vi.mocked(useSession).mockReturnValue(sessionStub("spectator"));
    await mountV2Detail(detailWithLive(liveRow({ viewerSide: null })));

    await screen.findByTestId("ui-v2-match-dock");
    expect(screen.queryByRole("button", { name: "Conceder" })).toBeNull();
    vi.mocked(useSession).mockReturnValue(sessionStub("u1"));
  });
});

/** A conceded match: the server closes the fixture at once, the report is pending. */
function concededDetail(): MatchDetail {
  const base = detailWithLive(
    liveRow({
      status: "finished",
      finishedAt: 999_000,
      events: [
        { seq: 3, kind: "concede", side: "away", playerRosterId: null, half: 1, turnNumber: 2, payload: { winnerSide: "home" }, at: 4000 },
      ],
    }),
  );
  return { ...base, fixture: { ...base.fixture, status: "played", homeScore: 2, awayScore: 0, winnerId: "t1" } };
}

describe("MatchViewV2 — closing a conceded match", () => {
  it("reports it through the old screen's resolution wizard, not the acta closing", async () => {
    await mountV2Detail(concededDetail());

    expect(await screen.findByText("Informar del fin del partido")).toBeTruthy();
    expect(screen.queryByTestId("acta-closing")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reanudar" }));

    expect(await screen.findByRole("dialog", { name: "Resolver partido" })).toBeTruthy();
  });

  it("opens the wizard by itself when the concession is accepted on this screen", async () => {
    const detail = detailWithLive(liveRow({ concedeProposedBy: "away" }));
    const conceded = concededDetail();
    conceded.live = { ...conceded.live!, seq: detail.live!.seq + 1 };
    await mountV2Detail(detail, conceded.live);

    const accept = await screen.findByRole("button", { name: "Aceptar" });
    Object.assign(detail, conceded);
    // A new object, so the refetch re-renders.
    vi.mocked(fetch).mockImplementation((input, init) => {
      const url = String(input);
      const body = init?.method === "POST"
        ? { view: conceded.live }
        : url === DETAIL_URL
          ? conceded
          : { id: "l1", name: "North Reikland", ownerId: "u1", status: "open" };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);
    });
    fireEvent.click(accept);

    expect(await screen.findByRole("dialog", { name: "Resolver partido" })).toBeTruthy();
  });
});

describe("MatchViewV2 — post-match journeyman hire", () => {
  /** A signed report with one home journeyman still to decide. */
  function signedDetail(): MatchDetail {
    const base = detailWithLive(
      liveRow({ status: "finished", finishedAt: 999_000, journeymen: { home: [{ id: "j1", name: "Novato 1" }], away: [] } }),
    );
    return { ...base, fixture: { ...base.fixture, status: "played" }, result: playedDetail().result };
  }

  it("hires the checked journeyman with the old screen's command", async () => {
    const fetchMock = await mountV2Detail(signedDetail());

    const step = await screen.findByTestId("journeymen-hire");
    fireEvent.click(within(step).getByRole("checkbox"));
    fireEvent.click(within(step).getByRole("button", { name: /Contratar marcados/ }));

    await waitFor(() =>
      expect(postBody(fetchMock, "/api/leagues/l1/fixtures/f1/live")).toEqual({
        type: "hireJourneyman",
        side: "home",
        journeymanId: "j1",
        hire: true,
      }),
    );
  });

  it("offers no hire to a viewer without a side", async () => {
    vi.mocked(useSession).mockReturnValue(sessionStub("spectator"));
    await mountV2Detail(signedDetail());

    await screen.findByTestId("acta-closing");
    expect(screen.queryByTestId("journeymen-hire")).toBeNull();
    vi.mocked(useSession).mockReturnValue(sessionStub("u1"));
  });
});
