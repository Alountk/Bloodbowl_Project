import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useSession } from "next-auth/react";
import { MatchView } from "./MatchView";
import type { LiveMatchView, LiveMatchViewState, MatchDetail } from "./api";
import { PRAYERS_OF_NUFFLE } from "@/lib/rules/inducements";

/**
 * The v4 Acta side identity of a `live-event-row`. The `data-testid` sits on the
 * wrapping `<li>`, while the `home`/`away`/`neutral` module class lives on the
 * inner `<article>` — read it off that child and compare tokens exactly (a loose
 * `toContain` would match unrelated substrings).
 */
function sideClasses(row: Element): string[] {
  return (row.querySelector("article")?.className ?? "").split(" ");
}

// `MatchView` uses the session to derive the viewer's side when no live row
// exists (D19). Default the viewer to the home coach (u1).
vi.mock("next-auth/react", () => ({
  useSession: vi.fn(() => ({ data: { user: { id: "u1" } } })),
}));

/** Fake EventSource so MatchView's `useLiveMatch` (LiveActiveMatch) can connect. */
class FakeEventSource {
  url: string;
  onopen: (() => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  close = vi.fn();
  listeners: Record<string, (ev: { data: string; lastEventId: string }) => void> = {};
  constructor(url: string) {
    this.url = url;
  }
  addEventListener = vi.fn((type: string, fn: (ev: { data: string; lastEventId: string }) => void) => {
    this.listeners[type] = fn;
  });
  removeEventListener = vi.fn();
  dispatch(type: string, data: string) {
    this.listeners[type]?.({ data, lastEventId: "" } as unknown as MessageEvent);
  }
}

const liveInstances: FakeEventSource[] = [];

function stubLiveEventSource() {
  liveInstances.length = 0;
  vi.stubGlobal(
    "EventSource",
    class extends FakeEventSource {
      constructor(url: string) {
        super(url);
        liveInstances.push(this);
      }
    },
  );
}

/**
 * Dispatches a live `state` frame once the SSE EventSource actually exists.
 * The hook opens the stream in an effect AFTER the first commit, so content
 * rendered from the static detail (`detail.live`) can be visible before the
 * stream connects; dispatching synchronously in that window made the old
 * `liveInstances[0]?.dispatch(...)` a silent no-op (flake under full-suite
 * load). Awaiting the instance makes every dispatch deterministic.
 */
async function dispatchState(data: string) {
  await waitFor(() => {
    expect(liveInstances.length).toBeGreaterThan(0);
  });
  act(() => {
    liveInstances[0]?.dispatch("state", data);
  });
}

/**
 * MatchView behavioral tests (MV-2/MV-3/MV-5/MV-6/MV-7). The client fetch is
 * exercised through the real getMatchDetail → readJson wiring by stubbing
 * global fetch (repo convention: LeagueDetail/MatchCard stub global fetch).
 */

afterEach(() => {
  vi.unstubAllGlobals();
  // Restore the default home-coach viewer (u1) — a test-local `mockReturnValue`
  // for u2 (away coach) would otherwise leak into subsequent tests.
  vi.mocked(useSession).mockReturnValue({ data: { user: { id: "u1" } } } as never);
});

function playedDetail(): MatchDetail {
  return {
    fixture: {
      id: "f1",
      leagueId: "l1",
      round: 1,
      homeTeamId: "t1",
      awayTeamId: "t2",
      createdAt: "2026-02-01",
      scheduledAt: "2026-03-01T20:00:00",
      winnerId: "t1",
      homeScore: 2,
      awayScore: 1,
      status: "played",
      homeOwner: { id: "u1", name: "Coach A" },
      awayOwner: { id: "u2", name: "Coach B" },
      proposals: [],
    },
    result: {
      id: "mr1",
      fixtureId: "f1",
      weather: "heat",
      scores: {
        home: {
          score: 2,
          postFf: 4,
          winnings: 45_000,
          casualties: [{ team: "home", rosterPlayerId: "p1", outcome: { kind: "grave" } }],
          pe: [
            { rosterPlayerId: "p1", pe: 7 },
            { rosterPlayerId: "p2", pe: 3 },
          ],
        },
        away: {
          score: 1,
          postFf: 2,
          winnings: 35_000,
          casualties: [{ team: "away", rosterPlayerId: "p3", outcome: { kind: "dead" } }],
          pe: [{ rosterPlayerId: "p3", pe: 3 }],
        },
        winnerId: "t1",
        mvp: { home: "p1", away: "p3" },
      },
      pettyCash: 150_000,
      loadedBy: "u1",
      createdAt: "2026-03-01T21:00:00.000Z",
    },
    homeTeam: {
      id: "t1",
      name: "Reavers",
      raceId: "human",
      user: { id: "u1", name: "Coach A", avatar: null },
      players: [
        { rosterPlayerId: "p1", name: "Blitzer A", positionalKey: "blitzer", pe: 7, skills: [], injuries: [], alive: true, missNextMatch: false, valueBonus: 0 },
        { rosterPlayerId: "p2", name: "Thrower A", positionalKey: "thrower", pe: 3, skills: [], injuries: [], alive: true, missNextMatch: false, valueBonus: 0 },
      ],
    },
    awayTeam: {
      id: "t2",
      name: "Dwarves",
      raceId: "dwarf",
      user: { id: "u2", name: "Coach B", avatar: null },
      players: [
        { rosterPlayerId: "p3", name: "Blitzer B", positionalKey: "blitzer", pe: 3, skills: [], injuries: [], alive: true, missNextMatch: false, valueBonus: 0 },
      ],
    },
    live: null,
    liveWinnings: null,
  };
}

function scheduledDetail(): MatchDetail {
  const base = playedDetail();
  base.fixture.status = "scheduled";
  base.fixture.homeScore = null;
  base.fixture.awayScore = null;
  base.fixture.winnerId = null;
  base.result = null;
  return base;
}

function pendingDetail(): MatchDetail {
  const base = scheduledDetail();
  base.fixture.scheduledAt = null;
  base.fixture.status = "pending";
  return base;
}

function walkoverDetail(): MatchDetail {
  const base = playedDetail();
  base.result = null; // forfeit: snapshot absent, scores present
  base.fixture.scheduledAt = null;
  base.fixture.homeScore = 2;
  base.fixture.awayScore = 0;
  base.fixture.status = "played";
  return base;
}

function stubMatch(detail: MatchDetail) {
  const fetchMock = vi.fn(() =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(detail) }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderPlayed() {
  return render(<MatchView leagueId="l1" fixtureId="f1" />);
}

describe("MatchView — played full summary (MV-2)", () => {
  it("renders score, winner, teams with race + coach, FF, winnings, casualties, weather and the +4 MVP row", async () => {
    stubMatch(playedDetail());
    renderPlayed();

    // Scoreboard: score + winner team name (Reavers won). The team name also
    // appears in the teams section and header, so use findAllByText.
    const winnerNames = await screen.findAllByText("Reavers");
    expect(winnerNames.length).toBeGreaterThan(0);

    // Teams: both names render (race + coach come along in the summary). Coach
    // names sit inside a combined `<p>` so match substrings.
    expect(screen.getAllByText("Dwarves").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Coach A/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Coach B/).length).toBeGreaterThan(0);

    // Dedicated fans postFf.
    expect(screen.getByText(/Afición/)).toBeTruthy();

    // Winnings.
    expect(screen.getByText(/Ganancias/)).toBeTruthy();

    // Casualty labels (Spanish rulebook).
    expect(screen.getByText(/Herida grave/)).toBeTruthy();
    expect(screen.getByText(/Muerto/)).toBeTruthy();

    // Weather Spanish label.
    expect(screen.getByText(/Calor asfixiante/)).toBeTruthy();

    // +4 PE MVP row for the persisted grantee (one badge per side that resolved).
    expect(screen.getAllByText(/Blitzer A/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/\+4 PE/).length).toBeGreaterThan(0);
  });
});

describe("MatchView — scheduled / pending (MV-3, D16 consent-start)", () => {
  it("shows the consent-start panel (not the legacy 'Programado:' date) for a scheduled fixture", async () => {
    stubLiveEventSource();
    stubMatch(scheduledDetail());
    renderPlayed();

    // A scheduled fixture now renders the two-phase consent start (D16).
    expect(await screen.findByText(/Partido programado/)).toBeTruthy();
    expect(screen.queryByText(/Programado:/)).toBeNull();
  });

  it("always offers the start panel for a pending fixture (no agreed date)", async () => {
    stubLiveEventSource();
    stubMatch(pendingDetail());
    renderPlayed();

    // An unscheduled fixture still shows the consent start — the date
    // negotiation is an optional reminder (avisador), never a gate.
    expect(await screen.findByText(/Partido sin programar/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Iniciar partido/i })).toBeTruthy();
    expect(screen.queryByText(/Programado:/)).toBeNull();
    expect(screen.queryByText(/Sin jornada programada/)).toBeNull();
  });

  it("shows the waiting copy (no consent button) to a viewer without a side on a pending fixture", async () => {
    vi.mocked(useSession).mockReturnValue({ data: null } as never);
    stubLiveEventSource();
    stubMatch(pendingDetail());
    renderPlayed();

    expect(
      await screen.findByText(/Esperando a los entrenadores para iniciar el partido/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Iniciar partido/i })).toBeNull();
  });
});

describe("MatchView — walkover and inert live shells (MV-2/MV-5/MV-6)", () => {
  it("renders the fixture scores + walkover notice and zero summary sections", async () => {
    stubMatch(walkoverDetail());
    renderPlayed();

    // Walkover notice copy.
    expect(await screen.findByText(/Victoria por incomparecencia/)).toBeTruthy();

    // A walkover shows no scoreboard/teams/fans/winnings/casualties/weather rows.
    expect(screen.queryByText(/Afición/)).toBeNull();
    expect(screen.queryByText(/Ganancias/)).toBeNull();
    expect(screen.queryByText(/Clima/)).toBeNull();
  });

  it("renders no visible live/timeline/clock chrome in the played summary or the walkover body", async () => {
    // The uniform rulebook header only covers pending/scheduled/live/finished;
    // the result-loaded summary and the walkover keep their own bodies (the
    // auth e2e asserts `/turno|minuto|½/` is absent from the played page).
    const cases = [playedDetail(), walkoverDetail()];
    for (const detail of cases) {
      vi.unstubAllGlobals();
      stubMatch(detail);
      const { container } = renderPlayed();
      await waitFor(() => expect(container.textContent?.length ?? 0).toBeGreaterThan(0));
      // No turn/clock/half/event-feed digits, and no rulebook header.
      expect(container.textContent).not.toMatch(/turno \d|tiempo|mitad|evento|:\d{2}/i);
      expect(container.querySelector("[data-testid='rulebook-header']")).toBeNull();
    }
  });
});

describe("MatchView — uniform sticky rulebook header across states", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders the sticky header for a PENDING fixture (inert tracks, '–' clocks, '- : -' score)", async () => {
    stubLiveEventSource();
    stubMatch(pendingDetail());
    renderPlayed();
    await waitFor(() => expect(screen.getByText(/Partido sin programar/)).toBeTruthy());

    const header = screen.getByTestId("rulebook-header");
    expect(header).toBeTruthy();
    // Sticky presence: solid navy bar pinned to the viewport top.
    expect(header.className).toContain("sticky");
    expect(header.className).toContain("top-0");
    expect(header.className).toContain("z-40");
    expect(header.className).toContain("bg-navy");

    // Top bar: label + half badge + the always-visible Mitad · Turno line.
    expect(screen.getByText(/Jornada 1/)).toBeTruthy();
    expect(screen.getByText(/1ª PARTE/i)).toBeTruthy();
    expect(screen.getByText(/Mitad 1 · Turno 1/)).toBeTruthy();
    // Pre-kickoff clocks are inert "–" (no H:MM:SS digits).
    expect(screen.getAllByText("–").length).toBeGreaterThan(0);
    expect(screen.queryByText(/0:00/)).toBeNull();
    // Hero: no-played score + the meta row.
    // Concept B: scores are per-side under each acronym emblem column.
    expect(screen.getByTestId("score-home").textContent).toBe("-");
    expect(screen.getByTestId("score-away").textContent).toBe("-");
    expect(screen.getByText(/Clima · sin tirar/)).toBeTruthy();
    // Gating: no highlight, no "Turno {team}"/"Dar el turno" before live.
    const highlighted = screen
      .getAllByLabelText(/Turno \d/)
      .filter((c) => c.getAttribute("aria-current") === "true");
    expect(highlighted).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Dar el turno/i })).toBeNull();
    expect(screen.queryByText(/Turno Reavers/)).toBeNull();
  });

  it("renders the sticky header above the consent panel for a SCHEDULED fixture (no live row)", async () => {
    stubLiveEventSource();
    stubMatch(scheduledDetail());
    renderPlayed();
    await screen.findByText(/Partido programado/);

    // The header shares the exact same chrome (top bar + hero + meta row).
    expect(screen.getByTestId("rulebook-header")).toBeTruthy();
    expect(screen.getByText(/Mitad 1 · Turno 1/)).toBeTruthy();
    expect(screen.getByText(/1ª PARTE/i)).toBeTruthy();
    // Concept B: scores are per-side under each acronym emblem column.
    expect(screen.getByTestId("score-home").textContent).toBe("-");
    expect(screen.getByTestId("score-away").textContent).toBe("-");
    // The consent panel stays in the BODY below the header.
    expect(screen.getByRole("button", { name: /Iniciar partido/i })).toBeTruthy();
    // Gating: the home coach HAS a side but the match is not live → no turn button.
    expect(screen.queryByRole("button", { name: /Dar el turno/i })).toBeNull();
    expect(screen.queryByText(/Turno Reavers/)).toBeNull();
  });

  it("renders the header for a FINISHED live match with the final score + frozen clocks and no turn controls", async () => {
    stubMatch(finishedLiveDetail());
    const { container } = renderPlayed();
    await waitFor(() => expect(screen.getByText(/Fin del partido/)).toBeTruthy());

    expect(screen.getByTestId("rulebook-header")).toBeTruthy();
    // Frozen per-side final scores (Concept B — no composed center league score).
    expect(screen.getByTestId("score-home").textContent).toBe("2");
    expect(screen.getByTestId("score-away").textContent).toBe("1");
    expect(screen.getByText(/2ª PARTE/i)).toBeTruthy();
    expect(screen.getByText(/Mitad 2 · Turno 8/)).toBeTruthy();
    // Frozen base clocks render H:MM:SS (finished values carry real time).
    expect(container.textContent).toMatch(/0:00:01/);
    // Inert: no active highlight, no "Turno {team}"/"Dar el turno" (not live).
    const highlighted = screen
      .getAllByLabelText(/Turno \d/)
      .filter((c) => c.getAttribute("aria-current") === "true");
    expect(highlighted).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Dar el turno/i })).toBeNull();
    expect(screen.queryByText(/Turno Reavers/)).toBeNull();
  });

  it("gates 'Dar el turno' + 'Turno {team}' to LIVE active participants only (spectator hidden)", async () => {
    stubLiveEventSource();
    // A spectator member owns neither team → session-derived viewerSide null.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (vi.mocked(useSession) as any).mockReturnValue({ data: { user: { id: "user-spectator" } } });
    stubMatch(liveDetail());
    renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);

    // The header renders, the match IS live, but the viewer has no side → the
    // turn controls stay hidden (only the ACTIVE participant may pass).
    expect(screen.getByTestId("rulebook-header")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Dar el turno/i })).toBeNull();
    expect(screen.queryByText(/Turno Reavers/)).toBeNull();
  });

  it("renders the Design-A chronology NEWEST FIRST (mockup 196' → 0')", async () => {
    stubMatch(finishedLiveDetail());
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Inicio del partido"));

    const rows = Array.from(container.querySelectorAll("[data-testid='live-event-row']"));
    // finishedLiveDetail events have seq 1 (start), 5 (td), 9 (casualty), 10
    // (endMatch) → the list must read 10, 9, 5, 1 from top to bottom.
    expect(rows).toHaveLength(4);
    expect(rows[0].textContent).toContain("Fin del partido");
    // WHY changed (T18, intentional — user chose design/acta-folder-tabs artboard
    // A): the casualty card's title is now the category tab «Casualty» (the
    // user's brief wording, red tab) — the band bucket "Baja" left the title
    // (its consequence still renders on the row's Efecto line).
    expect(rows[1].textContent).toContain("Casualty");
    expect(rows[2].textContent).toContain("Touchdown");
    expect(rows[3].textContent).toContain("Inicio del partido");
  });
});

describe("MatchView — rulebook header back arrow (MVT-3/4.4)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders a back arrow inside the sticky header linking to the jornada", async () => {
    stubMatch(finishedLiveDetail());
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Inicio del partido"));

    const header = screen.getByTestId("rulebook-header");
    // The back arrow lives INSIDE the sticky header (top-left, before the
    // league·round label) and points to the jornada (league page).
    const back = within(header).getByRole("link", { name: /volver/i });
    expect(back.getAttribute("href")).toBe("/leagues/l1");
  });
});

/** A scheduled fixture with an active LiveMatch (status live). */
function liveDetail(overrides: Partial<MatchDetail> = {}): MatchDetail {
  const raw = scheduledDetail();
  return {
    ...raw,
    live: {
      seq: 6,
      status: "live",
      half: 1,
      turnNumber: 3,
      activeSide: "home",
      homeConsented: true,
      awayConsented: true,
      viewerSide: "home",
      startedAt: 8000,
      elapsed: 2100,
      homeTurnMs: 2100,
      awayTurnMs: 0,
      homeScore: 1,
      awayScore: 0,
      paused: false,
      finishedAt: null,
      concedeProposedBy: null,
    mvpNominations: { home: null, away: null }, resolutionState: { home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false }, away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false } },
      events: [
        { seq: 1, kind: "start", side: null, playerRosterId: null, half: 1, turnNumber: 1, payload: {}, at: 1000 },
        { seq: 5, kind: "td", side: "home", playerRosterId: "p1", half: 1, turnNumber: 3, payload: {}, at: 9000 },
      ],
    },
    ...overrides,
  };
}

/** A hub fan-out frame carrying delta events (viewerSide null per D19). */
function liveFrameWithEvents(
  seq: number,
  overrides: Partial<LiveMatchViewState>,
  events: Record<string, unknown>[],
): string {
  const base = liveDetail().live!;
  return JSON.stringify({
    seq,
    status: "live",
    half: base.half,
    turnNumber: base.turnNumber,
    activeSide: base.activeSide,
    homeConsented: true,
    awayConsented: true,
    viewerSide: null,
    startedAt: base.startedAt,
    elapsed: base.elapsed,
    homeTurnMs: base.homeTurnMs,
    awayTurnMs: base.awayTurnMs,
    paused: false,
    homeScore: base.homeScore,
    awayScore: base.awayScore,
    finishedAt: null,
    ...overrides,
    events,
  });
}

/** A played fixture whose LiveMatch finished (persisted timeline). */
function finishedLiveDetail(): MatchDetail {
  const raw = playedDetail();
  return {
    ...raw,
    live: {
      seq: 12,
      status: "finished",
      half: 2,
      turnNumber: 8,
      activeSide: "away",
      homeConsented: true,
      awayConsented: true,
      viewerSide: null,
      startedAt: 1000,
      elapsed: 3100,
      homeTurnMs: 1500,
      awayTurnMs: 1600,
      homeScore: 2,
      awayScore: 1,
      paused: false,
      finishedAt: 5000,
      concedeProposedBy: null,
    mvpNominations: { home: null, away: null }, resolutionState: { home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false }, away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false } },
      events: [
        { seq: 1, kind: "start", side: null, playerRosterId: null, half: 1, turnNumber: 1, payload: {}, at: 1000 },
        { seq: 5, kind: "td", side: "home", playerRosterId: "p1", half: 1, turnNumber: 3, payload: {}, at: 2000 },
        { seq: 9, kind: "casualty", side: "away", playerRosterId: "p3", half: 2, turnNumber: 6, payload: { band: "grave" }, at: 3000 },
        { seq: 10, kind: "endMatch", side: null, playerRosterId: null, half: 2, turnNumber: 8, payload: {}, at: 4000 },
      ],
    } as LiveMatchView,
  };
}

describe("MatchView — live fixture (MV-5 shells fed + controls)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders the live turn bar, unified clock, score and event feed from the live state", async () => {
    stubLiveEventSource();
    stubMatch(liveDetail());
    const { container } = renderPlayed();

    // The live section shows real server state: header (half/turn), score.
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    // Concept B: live scores are per-side next to the acronym emblems.
    expect(screen.getByTestId("score-home").textContent).toBe("1");
    expect(screen.getByTestId("score-away").textContent).toBe("0");
    // Per-coach clock (homeTurnMs=2100 → H:MM:SS 0:00:02) + the coach accent.
    expect(container.textContent).toMatch(/0:00:02/);
    expect(container.textContent).toMatch(/Tu turno/);
    // The timeline legend reuses the Spanish labels for the TD + start events.
    expect(screen.getAllByText(/Touchdown/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Inicio del partido/).length).toBeGreaterThan(0);
  });

  it("renders hero mini-stats as per-team pills via deriveTeamStats (1td+1comp+1lastingcas → home 1/1/1/★6)", async () => {
    stubLiveEventSource();
    // The initial snapshot carries the full LM-19 home event set (the hub frame
    // only carries DELTAS, so seed the timeline in the detail).
    const detail = liveDetail();
    detail.live = {
      ...detail.live!,
      events: [
        { seq: 1, kind: "start", side: null, playerRosterId: null, half: 1, turnNumber: 1, payload: {}, at: 8000 },
        { seq: 5, kind: "td", side: "home", playerRosterId: "p1", half: 1, turnNumber: 3, payload: {}, at: 9000 },
        { seq: 6, kind: "completion", side: "home", playerRosterId: "p2", half: 1, turnNumber: 3, payload: {}, at: 9100 },
        { seq: 7, kind: "casualty", side: "home", playerRosterId: "p1", half: 1, turnNumber: 3, payload: { band: "grave" }, at: 9200 },
        { seq: 8, kind: "foul", side: "home", playerRosterId: "p2", half: 1, turnNumber: 3, payload: {}, at: 9300 },
      ],
    };
    stubMatch(detail);
    renderPlayed();
    await waitFor(() => expect(screen.getByTestId("mini-spp-home").textContent).toContain("6"));
    // Per-team pills: home carries its own TD/comp/cas/★ values; the away side
    // mirrors the same visible stats (0) for the side-by-side compare.
    expect(screen.getByTestId("mini-td-home").textContent).toContain("1");
    expect(screen.getByTestId("mini-comp-home").textContent).toContain("1");
    expect(screen.getByTestId("mini-cas-home").textContent).toContain("1");
    expect(screen.getByTestId("mini-td-away").textContent).toContain("0");
    // Design 10 drops the "Faltas" stat from the mini grid.
    expect(screen.queryByTestId("mini-foul-home")).toBeNull();
  });

  it("pays the completion ★2 from the earner's «Pase perfecto» in the mini SPP pill (MVT-12/S4a)", async () => {
    stubLiveEventSource();
    // Same 5-event home set as the default-★6 pill above, but the home coach
    // recorded prayer roll 10 («Pase perfecto») — the completion becomes ★2
    // (3 td + 2 completion + 2 casualty = 7).
    const detail = liveDetail();
    detail.live = {
      ...detail.live!,
      prayerRolls: { home: [10], away: [] },
      events: [
        { seq: 1, kind: "start", side: null, playerRosterId: null, half: 1, turnNumber: 1, payload: {}, at: 8000 },
        { seq: 5, kind: "td", side: "home", playerRosterId: "p1", half: 1, turnNumber: 3, payload: {}, at: 9000 },
        { seq: 6, kind: "completion", side: "home", playerRosterId: "p2", half: 1, turnNumber: 3, payload: {}, at: 9100 },
        { seq: 7, kind: "casualty", side: "home", playerRosterId: "p1", half: 1, turnNumber: 3, payload: { band: "grave" }, at: 9200 },
        { seq: 8, kind: "foul", side: "home", playerRosterId: "p2", half: 1, turnNumber: 3, payload: {}, at: 9300 },
      ],
    };
    stubMatch(detail);
    renderPlayed();
    await waitFor(() => expect(screen.getByTestId("mini-spp-home").textContent).toContain("7"));
  });

  it("shows the LiveActionDock for the ACTIVE coach in a live match (Design A, dock)", async () => {
    stubLiveEventSource();
    stubMatch(liveDetail()); // home coach, active side home → live dock
    renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    expect(screen.getByTestId("live-action-dock")).toBeTruthy();
  });

  it("hides the LiveActionDock for a spectator (no side, LM-20 no-side)", async () => {
    stubLiveEventSource();
    // A spectator member user owns neither team → session-derived viewerSide null.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (vi.mocked(useSession) as any).mockReturnValue({ data: { user: { id: "user-spectator" } } });
    stubMatch(liveDetail());
    renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("live-action-dock")).toBeNull();
  });

  it("sends a control command when the coach clicks 'Dar el turno'", async () => {
    const fetchMock = vi.fn((url: string) => {
      // getMatchDetail GET → the live detail; sendCommand POST → the new view.
      return Promise.resolve(
        /\/live$/.test(url)
          ? { ok: true, status: 200, json: () => Promise.resolve({ view: { seq: 7, status: "live", half: 1, turnNumber: 4, activeSide: "away", homeConsented: true, awayConsented: true, viewerSide: "home", startedAt: 8000, elapsed: 2400, homeTurnMs: 2100, awayTurnMs: 300, paused: false, homeScore: 1, awayScore: 0, finishedAt: null } }) }
          : { ok: true, status: 200, json: () => Promise.resolve(liveDetail()) },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    stubLiveEventSource();

    renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    // MVT-7: the pass control lives in the bottom dock — open the reason
    // modal and click a reason, which fires endTurn immediately.
    fireEvent.click(screen.getByRole("button", { name: /Dar el turno/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Voluntario/ }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/leagues/l1/fixtures/f1/live",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("shows 'Dar el turno' for the ACTIVE coach (viewerSide === activeSide, LM-12/D19)", async () => {
    stubLiveEventSource();
    stubMatch(liveDetail()); // viewerSide home, activeSide home → active
    renderPlayed();

    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    // The active coach sees the pass control in the dock (no status label).
    expect(screen.getByRole("button", { name: /Dar el turno/i })).toBeTruthy();
    // The active coach does not see the "Pedir turno" nudge.
    expect(screen.queryByRole("button", { name: /Pedir turno/i })).toBeNull();
  });

  it("shows 'Pedir turno' (and no 'Dar el turno') for the NON-active coach", async () => {
    stubLiveEventSource();
    // The away coach (u2) is the viewer; the active side is home → NOT the active one.
    vi.mocked(useSession).mockReturnValue({ data: { user: { id: "u2" } } } as never);
    const detail = liveDetail();
    detail.live = { ...detail.live!, viewerSide: "away" };
    stubMatch(detail);
    renderPlayed();

    // viewerSide away, activeSide home → the away coach is NOT the active one.
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Pedir turno/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Dar el turno/i })).toBeNull();
    expect(screen.queryByText(/Turno Reavers/)).toBeNull();
  });

  it("shows the LM-29 reason feed-top chip on a reload-shaped live view (no live turnStart row)", async () => {
    stubLiveEventSource();
    // A reloaded fixture GET carries `lastTurnReason` state but NO turnStart row
    // in the (display-only) events → the feed-top chip surfaces the reason.
    const detail = liveDetail();
    detail.live = { ...detail.live!, lastTurnReason: "injury" };
    stubMatch(detail);
    renderPlayed();

    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    const chip = screen.getByTestId("turn-reason-chip");
    expect(chip.getAttribute("data-reason")).toBe("injury");
    expect(chip.textContent).toBe("Baja");
  });

  it("does NOT duplicate the reason when a live turnStart row already carries it (steady-live)", async () => {
    stubLiveEventSource();
    // Steady live: a hub-frame turnStart for the ACTIVE side carries the same
    // reason the state records → no feed-top chip (rendered on that row only).
    const detail = liveDetail();
    detail.live = {
      ...detail.live!,
      lastTurnReason: "turnover",
      events: [
        ...detail.live!.events,
        { seq: 9, kind: "turnStart", side: "home", playerRosterId: null, half: 1, turnNumber: 3, payload: { reason: "turnover" }, at: 16000 },
      ],
    };
    stubMatch(detail);
    renderPlayed();

    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("turn-reason-chip")).toBeNull();
  });
});

/** A promise whose resolution the test controls (a pending fetch response). */
function deferredResponse(): { promise: Promise<unknown>; resolve: (value: unknown) => void } {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** The view the server returns after the home coach's endTurn (one flip). */
const turnFlippedView = () => ({
  seq: 7,
  status: "live",
  half: 1,
  turnNumber: 4,
  activeSide: "away",
  homeConsented: true,
  awayConsented: true,
  viewerSide: "home",
  startedAt: 8000,
  elapsed: 2400,
  homeTurnMs: 2100,
  awayTurnMs: 300,
  paused: false,
  homeScore: 1,
  awayScore: 0,
  finishedAt: null,
});

describe("MatchView — double-click guard on live commands (in-flight lock)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("advances the turn by exactly one on a normal single 'Dar el turno' click", async () => {
    stubLiveEventSource();
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        /\/live$/.test(url)
          ? { ok: true, status: 200, json: () => Promise.resolve({ view: turnFlippedView() }) }
          : { ok: true, status: 200, json: () => Promise.resolve(liveDetail()) },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    stubLiveEventSource();

    renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    // MVT-7: open the bottom dock's reason modal and click Voluntario — the
    // chip fires endTurn immediately (exactly one flip).
    fireEvent.click(screen.getByRole("button", { name: /Dar el turno/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Voluntario/ }));

    // Exactly ONE live POST, and the turn advances by one (3 → 4, no jump to 5).
    await waitFor(() => {
      const livePosts = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/live"));
      expect(livePosts).toHaveLength(1);
    });
    await waitFor(() => {
      expect(screen.getAllByText(/Mitad 1 · Turno 4/).length).toBeGreaterThan(0);
    });
    expect(screen.queryByText(/Mitad 1 · Turno 5/)).toBeNull();
  });

  it("drops a rapid second 'Dar el turno' while the first command is in flight (one flip, not two)", async () => {
    stubLiveEventSource();
    const { promise, resolve } = deferredResponse();
    let livePostCount = 0;
    const fetchMock = vi.fn((url: string) => {
      if (/\/live$/.test(url)) {
        livePostCount += 1;
        return promise;
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(liveDetail()) });
    });
    vi.stubGlobal("fetch", fetchMock);
    stubLiveEventSource();

    renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);

    // Open the reason modal ONCE, then double-click its Voluntario reason while
    // the first POST is still pending — the in-flight lock drops the 2nd command.
    fireEvent.click(screen.getByRole("button", { name: /Dar el turno/i }));
    const reasonButton = await screen.findByRole("button", { name: /Voluntario/ });
    act(() => {
      reasonButton.click();
      reasonButton.click();
    });

    // The in-flight ref lock drops the second invocation — ONE command.
    expect(livePostCount).toBe(1);

    // The server resolves → the optimistic view applies: one flip to turn 4.
    act(() => {
      resolve({ ok: true, status: 200, json: () => Promise.resolve({ view: turnFlippedView() }) });
    });

    await waitFor(() => {
      expect(screen.getAllByText(/Mitad 1 · Turno 4/).length).toBeGreaterThan(0);
    });
    // No second flip: turn 5 never renders and no extra command was sent.
    expect(livePostCount).toBe(1);
    expect(screen.queryByText(/Mitad 1 · Turno 5/)).toBeNull();
  });
});

describe("MatchView — mockup layout + client ticking clock", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("renders the mockup structure: turn tracks with the current turn highlighted, hero blocks and timeline dots", async () => {
    stubLiveEventSource();
    stubMatch(liveDetail());
    const { container } = renderPlayed();
    await screen.findAllByText(/Mitad 1 · Turno 3/);

    // Top bar: league/jornada label + half indicator.
    expect(container.textContent).toMatch(/Jornada 1/);
    expect(container.textContent).toMatch(/1ª PARTE/i);

    // Turn track (Concept B): ONE shared 8-cell inline track at the header
    // center — the global 1-8 sequence in half 1 with exactly ONE highlighted
    // cell, the ACTIVE side's current GLOBAL turn (home active turn 3 → "3").
    const cells = screen.getAllByLabelText(/Turno \d/);
    expect(cells).toHaveLength(8);
    const highlighted = cells.filter((c) => c.getAttribute("aria-current") === "true");
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0].textContent).toBe("3");

    // The single track renders the full global range 1-8; the per-side wrapper
    // labels ("Turnos de {team}") are GONE (D5) — one track, no teamsOf label.
    expect(cells[0].textContent).toBe("1");
    expect(cells[7].textContent).toBe("8");
    expect(screen.queryByLabelText(/Turnos de/)).toBeNull();
    // Design-10 navy bar on the single track: the ACTIVE turn is the red
    // highlight; the rest are the muted navy cells (mockup `.tn`).
    expect(screen.getByLabelText("Turno 3").className).toContain("bg-red");
    expect(screen.getByLabelText("Turno 2").className).toContain("bg-navy-tint");

    // Concept B header: NO full-name/subtitle visible text — only the per-side
    // acronym emblem + the header center coach accent (home coach active).
    const header = screen.getByTestId("rulebook-header");
    expect(within(header).getByText(/Tu turno/)).toBeTruthy();
    expect(screen.queryByText(/Human · Coach A/)).toBeNull();
    expect(screen.queryByText(/Dwarf · Coach B/)).toBeNull();

    // Per-team mini pills in the FEED strip (MVT-10) — derived via
    // deriveTeamStats, never inside the sticky header: only stats with data on
    // either side render (TD present via the live td; no casualties → no cas pill).
    expect(within(header).queryByTestId("mini-td-home")).toBeNull();
    expect(screen.getByTestId("mini-td-home")).toBeTruthy();
    expect(screen.queryByTestId("mini-cas-home")).toBeNull();

    // Design-A timeline: one row per display event (start + td) with the
    // Spanish label + ★ SPP; the no-player start row renders the label only.
    expect(container.querySelectorAll("[data-testid='live-event-row']").length).toBe(2);
    expect(screen.getByText(/Inicio del partido/)).toBeTruthy();
    expect(screen.getByText(/Touchdown/)).toBeTruthy();
  });

  it("shows the GLOBAL sequence 9-16 on both tracks during half 2 (active away highlights its global turn)", async () => {
    stubLiveEventSource();
    const detail = liveDetail();
    detail.live = { ...detail.live!, half: 2, turnNumber: 5, activeSide: "away" };
    stubMatch(detail);
    renderPlayed();
    await screen.findAllByText(/Mitad 2 · Turno 5/);

    // Half 2 → the single shared track shows the global 9-16 range; the ACTIVE
    // (away) coach's current GLOBAL turn: half 2 turn 5 → cell "13".
    const cells = screen.getAllByLabelText(/Turno \d/);
    expect(cells).toHaveLength(8);
    const highlighted = cells.filter((c) => c.getAttribute("aria-current") === "true");
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0].textContent).toBe("13");

    expect(screen.getByLabelText("Turno 9").textContent).toBe("9");
    expect(screen.getByLabelText("Turno 16").textContent).toBe("16");
    expect(screen.getByLabelText("Turno 13").getAttribute("aria-current")).toBe("true");
    expect(screen.queryByLabelText(/Turnos de/)).toBeNull();
  });

  it("ticks the unified clock and the ACTIVE coach's clock every second while live", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-08-13T10:00:00Z"));
    stubLiveEventSource();
    stubMatch(liveDetail());
    const { container } = renderPlayed();

    // Flush the detail/league fetches so LiveActiveMatch mounts and anchors the
    // clock; the per-coach clock starts at homeTurnMs 2100 → 0:00:02.
    await act(async () => {});
    expect(container.textContent).toMatch(/0:00:02/);

    // After 3s of ticks the ACTIVE side's clock + the unified Tiempo advance.
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(container.textContent).toMatch(/0:00:05/);
    // The NON-active (away) side stays frozen at 0:00:00.
    expect(container.textContent).toMatch(/0:00:00/);
  });
});

describe("MatchView — casi rulebook hero (Design 10)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders both team emblems and the weather/stadium meta row in the live hero", async () => {
    stubLiveEventSource();
    stubMatch(liveDetail());
    renderPlayed();
    await screen.findAllByText(/Mitad 1 · Turno 3/);

    // Each team column shows its deterministic emblem (initial badge).
    expect(screen.getByTestId("emblem-t1").textContent).toBe("R"); // Reavers
    expect(screen.getByTestId("emblem-t2").textContent).toBe("D"); // Dwarves

    // The weather/stadium row: a live match has no weather yet → the neutral
    // "Clima · sin tirar" + the rulebook-neutral "Estadio · Reglamentario".
    expect(screen.getByText(/Clima · sin tirar/)).toBeTruthy();
    expect(screen.getByText(/Estadio · Reglamentario/)).toBeTruthy();
  });

  it("passes the turn ONLY from the bottom dock (Dar el turno)", async () => {
    stubLiveEventSource();
    stubMatch(liveDetail()); // home coach active → sees the channel dock pass chip
    const { container } = renderPlayed();
    await screen.findAllByText(/Mitad 1 · Turno 3/);

    // MVT-3: the 'Dar el turno' action lives in the bottom dock, not the navy
    // header. The dock carries NO "Turno {team}" status label — the header's
    // turn chip and the active coach's "Tu turno" accent already carry it.
    expect(container.textContent).toMatch(/1ª PARTE/i);
    expect(screen.getByRole("button", { name: /Dar el turno/i })).toBeTruthy();
    expect(screen.queryByText(/Turno Reavers/)).toBeNull();
    // The active coach sees no "Pedir turno" (that stays for the NON-active).
    expect(screen.queryByRole("button", { name: /Pedir turno/i })).toBeNull();
  });

  it("keeps 'Pedir turno' in the bottom controls for the non-active coach", async () => {
    stubLiveEventSource();
    vi.mocked(useSession).mockReturnValue({ data: { user: { id: "u2" } } } as never);
    const detail = liveDetail();
    detail.live = { ...detail.live!, viewerSide: "away" };
    stubMatch(detail);
    renderPlayed();

    await screen.findAllByText(/Mitad 1 · Turno 3/);
    expect(screen.getByRole("button", { name: /Pedir turno/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Dar el turno/i })).toBeNull();
    expect(screen.queryByText(/Turno Reavers/)).toBeNull();
  });
});

/** Weather and kick toss already recorded: nothing but the other gates blocks. */
const PRE_MATCH_DONE = {
  weatherDice: { home: 3, away: 4 },
  kickDice: { home: 5, away: 2 },
  kicking: "away" as const,
};

describe("MatchView — two-phase consent / begin (LM-11, D16)", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A scheduled fixture with no LiveMatch row yet → consent start panel. */
  function scheduledNoLive(): MatchDetail {
    const raw = scheduledDetail();
    // No row: the fixture is scheduled with no LiveMatch.
    return { ...raw, live: null };
  }

  it("shows 'Iniciar partido' for a home coach on a scheduled fixture with no live row", async () => {
    stubLiveEventSource();
    stubMatch(scheduledNoLive());
    renderPlayed();

    // The consent-start panel renders for a scheduled fixture with no row.
    expect(await screen.findByText(/Partido programado/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Iniciar partido/i })).toBeTruthy();
  });

  const pendingView = (homeConsented: boolean, awayConsented: boolean) =>
    ({
      seq: 1, status: "pending", half: 1, turnNumber: 1, activeSide: "home",
      homeConsented, awayConsented, viewerSide: "home", startedAt: null, elapsed: 0,
      homeTurnMs: 0, awayTurnMs: 0, paused: false, homeScore: 0, awayScore: 0,
      finishedAt: null, concedeProposedBy: null, events: [],
    }) as unknown as NonNullable<MatchDetail["live"]>;

  it("does not say a coach wants to start before anyone confirmed", async () => {
    stubLiveEventSource();
    stubMatch({ ...scheduledNoLive(), live: pendingView(false, false) });
    renderPlayed();

    await screen.findByRole("button", { name: /Iniciar partido/i });
    expect(screen.queryByText(/quiere empezar/)).toBeNull();
  });

  it("asks for your confirmation when the rival already confirmed", async () => {
    stubLiveEventSource();
    stubMatch({ ...scheduledNoLive(), live: pendingView(false, true) });
    renderPlayed();

    expect(await screen.findByText(/quiere empezar\. Falta tu confirmación\./)).toBeTruthy();
  });

  it("shows a pending 'listo, esperando al rival' state after the first consent", async () => {
    stubLiveEventSource();
    const detail = scheduledNoLive();
    detail.live = {
      seq: 1,
      status: "pending",
      half: 1,
      turnNumber: 1,
      activeSide: "home",
      homeConsented: true,
      awayConsented: false,
      viewerSide: "home",
      startedAt: null,
      elapsed: 0,
      homeTurnMs: 0,
      awayTurnMs: 0,
      paused: false,
      homeScore: 0,
      awayScore: 0,
      finishedAt: null,
      concedeProposedBy: null,
    mvpNominations: { home: null, away: null }, resolutionState: { home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false }, away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false } },
      events: [],
    };
    stubMatch(detail);
    renderPlayed();

    // The home coach sees their side confirmed + the retract control.
    expect(await screen.findByText(/Listo, esperando al rival/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Retirar consentimiento/i })).toBeTruthy();
  });

  it("shows 'Empezar partido' (begin) once both coaches consent (ready)", async () => {
    stubLiveEventSource();
    const detail = scheduledNoLive();
    detail.live = {
      seq: 2,
      status: "ready",
      half: 1,
      turnNumber: 1,
      activeSide: "home",
      homeConsented: true,
      awayConsented: true,
      viewerSide: "home",
      startedAt: null,
      elapsed: 0,
      homeTurnMs: 0,
      awayTurnMs: 0,
      paused: false,
      homeScore: 0,
      awayScore: 0,
      finishedAt: null,
      concedeProposedBy: null,
    mvpNominations: { home: null, away: null }, resolutionState: { home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false }, away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false } },
      events: [],
    };
    stubMatch(detail);
    renderPlayed();

    expect(await screen.findByText(/Listo para empezar/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Empezar partido/i })).toBeTruthy();
  });

  it("sends a begin command when the coach clicks 'Empezar partido'", async () => {
    stubLiveEventSource();
    const detail = scheduledNoLive();
    detail.live = {
      seq: 2,
      status: "ready",
      half: 1,
      turnNumber: 1,
      activeSide: "home",
      homeConsented: true,
      awayConsented: true,
      viewerSide: "home",
      startedAt: null,
      elapsed: 0,
      homeTurnMs: 0,
      awayTurnMs: 0,
      paused: false,
      homeScore: 0,
      awayScore: 0,
      finishedAt: null,
      concedeProposedBy: null,
    mvpNominations: { home: null, away: null }, resolutionState: { home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false }, away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false } },
      events: [],
      preMatch: PRE_MATCH_DONE,
    };
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        /\/live$/.test(url)
          ? { ok: true, status: 200, json: () => Promise.resolve({ view: { seq: 3, status: "live", half: 1, turnNumber: 1, activeSide: "home", homeConsented: true, awayConsented: true, viewerSide: "home", startedAt: 1000, elapsed: 0, homeTurnMs: 0, awayTurnMs: 0, paused: false, homeScore: 0, awayScore: 0, finishedAt: null } }) }
          : { ok: true, status: 200, json: () => Promise.resolve(detail) },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    stubLiveEventSource();
    renderPlayed();

    expect(await screen.findByText(/Listo para empezar/)).toBeTruthy();
    act(() => {
      screen.getByRole("button", { name: /Empezar partido/i }).click();
    });

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/leagues/l1/fixtures/f1/live",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    // The POST body is the begin command (two-phase lifecycle, LM-11).
    const livePost = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/live"));
    expect(livePost).toBeDefined();
    const init = (livePost as unknown[])[1] as { body: string };
    expect((JSON.parse(init.body) as { type: string }).type).toBe("begin");
  });
});

describe("MatchView — ready-phase inducement purchase step (IND-2/3, LM-30/S2)", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A `ready` fixture whose HOME team (human) is the LOWER-TV side — eligible
   * with a 300.000 budget. Away (dwarf) is richer. */
  function readyWithBudget(
    overrides: {
      inducementBudget?: { side: "home" | "away" | null; budget: number };
      inducementPlan?: NonNullable<LiveMatchView["inducementPlan"]>;
      inducements?: {
        home: { id: string; count: number }[];
        away: { id: string; count: number }[];
        done?: { home: boolean; away: boolean };
      } | null;
    } = {},
  ): MatchDetail {
    const raw = scheduledDetail();
    return {
      ...raw,
      homeTeam: { ...raw.homeTeam, user: { id: "u1", name: "Coach A", avatar: null } },
      awayTeam: { ...raw.awayTeam, user: { id: "u2", name: "Coach B", avatar: null } },
      live: {
        seq: 2,
        status: "ready",
        half: 1,
        turnNumber: 1,
        activeSide: "home",
        homeConsented: true,
        awayConsented: true,
        viewerSide: "home",
        startedAt: null,
        elapsed: 0,
        homeTurnMs: 0,
        awayTurnMs: 0,
        paused: false,
        homeScore: 0,
        awayScore: 0,
        finishedAt: null,
        concedeProposedBy: null,
        mvpNominations: { home: null, away: null },
        resolutionState: {
          home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
          away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
        },
        // The book order (p. 94): by default the richer AWAY side already
        // confirmed, so the lower HOME coach may buy.
        inducements: {
          ...(overrides.inducements ?? { home: [], away: [] }),
          done: overrides.inducements?.done ?? { home: false, away: true },
        },
        inducementBudget: overrides.inducementBudget ?? { side: "home", budget: 300_000 },
        inducementPlan:
          overrides.inducementPlan ??
          (overrides.inducementBudget?.side === null
            ? { higher: null, lowerMustWait: false, funds: { kind: "empate", potencial: 0, spent: 0, restante: 0 } }
            : {
                higher: "away",
                lowerMustWait: false,
                funds: { kind: "menor", delta: 300_000, rivalSpend: 0, treasuryUsed: 0, potencial: 300_000, spent: 0, restante: 300_000 },
              }),
        events: [],
      } as LiveMatchView,
    };
  }

  it("renders the purchase step for the ELIGIBLE coach only while ready and the budget is positive", async () => {
    stubLiveEventSource();
    stubMatch(readyWithBudget()); // session default u1 = home owner → viewerSide home.
    renderPlayed();

    // The ready consent panel shows AND the purchase step appears below it.
    expect(await screen.findByText(/Listo para empezar/)).toBeTruthy();
    expect(screen.getByTestId("inducement-purchase")).toBeTruthy();
    // The server-derived budget renders (300.000 M.O.).
    expect(screen.getByText(/Presupuesto disponible: 300\.000/)).toBeTruthy();
    // The step lists the race-filtered catalog with the effective cost…
    expect(screen.getAllByText(/Sobornos/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Añadir Mago" })).toBeTruthy();
    // …but EXCLUDES race-gated entries the human team cannot buy (plague-doctor
    // is nurgle-only) — listInducements filters via isEligible.
    expect(screen.queryByText(/Médico de la Peste/)).toBeNull();
    expect(screen.queryByText(/Asistente de Morgue/)).toBeNull();
  });

  it("does NOT render the purchase step for a spectator (no side)", async () => {
    stubLiveEventSource();
    vi.mocked(useSession).mockReturnValue({ data: { user: { id: "user-spectator" } } } as never);
    stubMatch(readyWithBudget());
    renderPlayed();
    expect(await screen.findByText(/Listos para empezar/)).toBeTruthy();
    expect(screen.queryByTestId("inducement-purchase")).toBeNull();
  });

  it("hides the step outside ready (live) and for an equal-TV zero budget", async () => {
    stubLiveEventSource();
    // Live status → no ready phase → no step even for the eligible coach.
    const liveDetail = readyWithBudget();
    liveDetail.live = { ...liveDetail.live!, status: "live", startedAt: 1000, events: [] } as LiveMatchView;
    stubMatch(liveDetail);
    renderPlayed();
    expect(await screen.findAllByText(/Mitad 1 · Turno 1/)).toBeTruthy();
    expect(screen.queryByTestId("inducement-purchase")).toBeNull();
    vi.unstubAllGlobals();

    // Equal TVs → { side: null, budget: 0 } → nobody may buy.
    stubLiveEventSource();
    stubMatch(readyWithBudget({ inducementBudget: { side: null, budget: 0 } }));
    renderPlayed();
    expect(await screen.findByText(/Listo para empezar/)).toBeTruthy();
    expect(screen.queryByTestId("inducement-purchase")).toBeNull();
  });

  describe("book order (p. 94): the higher-value team buys first", () => {
    const livePosts = (fetchMock: ReturnType<typeof vi.fn>) =>
      fetchMock.mock.calls
        .filter((c) => String(c[0]).endsWith("/live") && (c[1] as { method?: string })?.method === "POST")
        .map((c) => JSON.parse((c[1] as { body: string }).body) as { type: string; side?: string });

    it("the LOWER side waits with a message while the higher side has not confirmed (no purchase step)", async () => {
      stubLiveEventSource();
      stubMatch(
        readyWithBudget({
          inducements: { home: [], away: [], done: { home: false, away: false } },
          inducementPlan: {
            higher: "away",
            lowerMustWait: true,
            funds: { kind: "menor", delta: 300_000, rivalSpend: 0, treasuryUsed: 0, potencial: 300_000, spent: 0, restante: 300_000 },
          },
        }),
      ); // u1 = home = the lower side
      renderPlayed();
      expect(await screen.findByText(/Listo para empezar/)).toBeTruthy();
      expect(
        screen.getByText("El equipo con mayor valoración está eligiendo sus incentivos. Espera a que acabe."),
      ).toBeTruthy();
      expect(screen.queryByTestId("inducement-purchase")).toBeNull();
    });

    it("the HIGHER side buys first with its own treasury as the budget", async () => {
      stubLiveEventSource();
      vi.mocked(useSession).mockReturnValue({ data: { user: { id: "u2" } } } as never); // away = higher
      stubMatch(
        readyWithBudget({
          inducements: { home: [], away: [], done: { home: false, away: false } },
          inducementPlan: {
            higher: "away",
            lowerMustWait: true,
            funds: { kind: "mayor", potencial: 900_000, spent: 0, restante: 900_000 },
          },
        }),
      );
      renderPlayed();
      expect(await screen.findByTestId("inducement-purchase")).toBeTruthy();
      expect(screen.getByText(/Presupuesto disponible: 900\.000/)).toBeTruthy();
      expect(screen.queryByText(/está eligiendo sus incentivos/)).toBeNull();
    });

    it("the lower side's panel breaks the budget down: difference + rival spend + own treasury", async () => {
      stubLiveEventSource();
      stubMatch(
        readyWithBudget({
          inducementPlan: {
            higher: "away",
            lowerMustWait: false,
            funds: { kind: "menor", delta: 80_000, rivalSpend: 50_000, treasuryUsed: 10_000, potencial: 140_000, spent: 0, restante: 140_000 },
          },
        }),
      );
      renderPlayed();
      const panel = await screen.findByTestId("inducement-purchase");
      expect(within(panel).getByText(/Presupuesto disponible: 140\.000/)).toBeTruthy();
      expect(panel.textContent).toMatch(/Diferencia 80\.000/);
      expect(panel.textContent).toMatch(/gasto del rival 50\.000/);
      expect(panel.textContent).toMatch(/tu Tesorería 10\.000/);
    });

    it("«Terminar mis incentivos» sends confirmInducements for the viewer's side", async () => {
      stubLiveEventSource();
      stubMatch(readyWithBudget());
      const fetchMock = vi.fn((url: string) =>
        Promise.resolve(
          /\/live$/.test(url)
            ? { ok: true, status: 200, json: () => Promise.resolve({ view: { seq: 3, status: "ready", viewerSide: "home", inducements: { home: [], away: [], done: { home: true, away: true } } } }) }
            : { ok: true, status: 200, json: () => Promise.resolve(readyWithBudget()) },
        ),
      );
      vi.stubGlobal("fetch", fetchMock);
      renderPlayed();
      await screen.findByTestId("inducement-purchase");
      fireEvent.click(screen.getByRole("button", { name: "Terminar mis incentivos" }));
      await waitFor(() => expect(livePosts(fetchMock)).toContainEqual({ type: "confirmInducements", side: "home" }));
    });

    it("«Empezar partido» stays disabled while the inducement step is open, and enables once both finished", async () => {
      stubLiveEventSource();
      stubMatch(readyWithBudget()); // away (higher) done, home (lower) not yet
      renderPlayed();
      await screen.findByTestId("inducement-purchase");
      expect((screen.getByRole("button", { name: "Empezar partido" }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText("El partido empieza cuando los dos equipos terminen sus incentivos.")).toBeTruthy();
      vi.unstubAllGlobals();

      stubLiveEventSource();
      const finished = readyWithBudget({ inducements: { home: [], away: [], done: { home: true, away: true } } });
      finished.live = { ...finished.live!, preMatch: PRE_MATCH_DONE };
      stubMatch(finished);
      renderPlayed();
      await waitFor(() =>
        expect(
          screen.getAllByRole("button", { name: "Empezar partido" }).some((b) => !(b as HTMLButtonElement).disabled),
        ).toBe(true),
      );
    });

    it("once confirmed the cart is locked: no add/remove/save, and a status says so", async () => {
      stubLiveEventSource();
      stubMatch(
        readyWithBudget({ inducements: { home: [{ id: "bribes", count: 1 }], away: [], done: { home: true, away: true } } }),
      );
      renderPlayed();
      const panel = await screen.findByTestId("inducement-purchase");
      expect(within(panel).getByText("Incentivos confirmados. Ya no se pueden cambiar.")).toBeTruthy();
      expect((screen.getByRole("button", { name: "Añadir Mago" }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.queryByRole("button", { name: "Terminar mis incentivos" })).toBeNull();
      expect(screen.queryByRole("button", { name: /Reemplazar incentivos/i })).toBeNull();
      // The confirmed cart still shows.
      expect(within(panel).getByText(/1× Sobornos/)).toBeTruthy();
    });
  });

  it("adds/removes cart lines with maxPerMatch and blocks an over-budget confirm", async () => {
    stubLiveEventSource();
    stubMatch(readyWithBudget()); // budget 300.000.
    renderPlayed();

    expect(await screen.findByTestId("inducement-purchase")).toBeTruthy();
    const addSobornos = screen.getByRole("button", { name: /Añadir Sobornos/ });
    // Confirm is disabled while the cart is empty.
    expect(
      (screen.getByRole("button", { name: /Confirmar incentivos/i }) as HTMLButtonElement).disabled,
    ).toBe(true);

    // Add 3× Sobornos (human base cost 100k → 300k = exactly the budget).
    fireEvent.click(addSobornos);
    fireEvent.click(addSobornos);
    fireEvent.click(addSobornos);
    expect(screen.getByText(/3× Sobornos/)).toBeTruthy();
    // The max for Sobornos is 3 → the 4th add is a no-op (button disables).
    expect((screen.getByRole("button", { name: /Añadir Sobornos/ }) as HTMLButtonElement).disabled).toBe(true);

    // A 4th Sobornos would exceed the budget → confirm stays disabled at 3×
    // (300k spent = exactly the budget, so it IS enabled at the boundary).
    const confirmBtn = screen.getByRole("button", { name: /Confirmar incentivos/i }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(false);

    // Now push over the budget: add Mago (150k) → 450k spent > 300k.
    fireEvent.click(screen.getByRole("button", { name: "Añadir Mago" }));
    expect(screen.getByRole("alert")).toBeTruthy(); // over-budget warning
    expect(
      (screen.getByRole("button", { name: /Confirmar incentivos/i }) as HTMLButtonElement).disabled,
    ).toBe(true);

    // Remove the Mago → back within budget and confirm re-enables.
    fireEvent.click(screen.getByRole("button", { name: "Quitar Mago" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      (screen.getByRole("button", { name: /Confirmar incentivos/i }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("fires the purchaseInducements command with the drafted items on confirm", async () => {
    stubLiveEventSource();
    stubMatch(readyWithBudget());
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        /\/live$/.test(url)
          ? {
              ok: true,
              status: 200,
              json: () =>
                Promise.resolve({
                  view: {
                    seq: 3, status: "ready", half: 1, turnNumber: 1, activeSide: "home",
                    homeConsented: true, awayConsented: true, viewerSide: "home",
                    startedAt: null, elapsed: 0, homeTurnMs: 0, awayTurnMs: 0, paused: false,
                    homeScore: 0, awayScore: 0, finishedAt: null, concedeProposedBy: null,
                    mvpNominations: { home: null, away: null },
                    resolutionState: {
                      home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
                      away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
                    },
                    inducements: { home: [{ id: "wizard", count: 1 }], away: [] },
                  },
                }),
            }
          : { ok: true, status: 200, json: () => Promise.resolve(readyWithBudget()) },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderPlayed();

    expect(await screen.findByTestId("inducement-purchase")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Añadir Mago" }));
    fireEvent.click(screen.getByRole("button", { name: /Confirmar incentivos/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const livePost = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/live"));
    expect(livePost).toBeDefined();
    const init = (livePost as unknown[])[1] as { body: string };
    const body = JSON.parse(init.body) as { type: string; side: string; items: { id: string; count: number }[] };
    expect(body.type).toBe("purchaseInducements");
    expect(body.side).toBe("home");
    expect(body.items).toEqual([{ id: "wizard", count: 1 }]);
  });

  it("shows the persisted cart with the replace action when one exists", async () => {
    stubLiveEventSource();
    stubMatch(
      readyWithBudget({
        inducements: { home: [{ id: "bribes", count: 2 }], away: [] },
      }),
    );
    renderPlayed();

    expect(await screen.findByTestId("inducement-purchase")).toBeTruthy();
    // The current cart renders with the replace semantics label.
    expect(screen.getByText(/2× Sobornos/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Reemplazar incentivos/i })).toBeTruthy();
  });

  it("surfaces a server rejection as an a11y alert", async () => {
    stubLiveEventSource();
    stubMatch(readyWithBudget());
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        /\/live$/.test(url)
          ? { ok: false, status: 409, json: () => Promise.resolve({ error: "purchase only when ready" }) }
          : { ok: true, status: 200, json: () => Promise.resolve(readyWithBudget()) },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderPlayed();

    expect(await screen.findByTestId("inducement-purchase")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Añadir Mago" }));
    fireEvent.click(screen.getByRole("button", { name: /Confirmar incentivos/i }));

    // The rejection surfaces as an a11y alert (the step's own error line).
    const panel = screen.getByTestId("inducement-purchase");
    await waitFor(() =>
      expect(within(panel).getByRole("alert").textContent).toMatch(/purchase only when ready/),
    );
  });

  /**
   * Issue #270. The real flow is NOT "open the page on a ready match": the coach
   * lands on the SCHEDULED fixture, so the first fixture GET has `live: null` —
   * the LiveMatch row only exists after the FIRST consent (lib/liveStore.ts,
   * create-on-first-consent). The budget is fixture-GET data and the SSE frames
   * carry status but never `inducementBudget`, so without a refetch the ready
   * transition can never surface the purchase step.
   */
  it("refetches the detail when the match reaches ready, so a page opened before the live row gets the budget", async () => {
    stubLiveEventSource();

    const withBudget = readyWithBudget();
    const beforeRow: MatchDetail = { ...withBudget, live: null };

    // The budget may only become available ONCE the page learns the match is
    // ready: every fixture GET before that instant returns `live: null`, exactly
    // like the real API (no LiveMatch row yet). Keying this off the call COUNT
    // would let an incidental second fetch at mount satisfy the test for free.
    let readySeen = false;
    let fixtureGets = 0;
    const fetchMock = vi.fn((input: unknown) => {
      if (/\/api\/leagues\/l1\/fixtures\/f1(\?|$)/.test(String(input))) fixtureGets += 1;
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(readySeen ? withBudget : beforeRow),
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderPlayed();
    expect(await screen.findByText(/Partido programado/)).toBeTruthy();
    // No live row → no budget → no purchase step, whatever fetches ran at mount.
    expect(screen.queryByTestId("inducement-purchase")).toBeNull();
    const getsBeforeReady = fixtureGets;

    // Both coaches consented → the hub frame flips the page to ready. It carries
    // status only; `inducementBudget` is not part of it.
    readySeen = true;
    await dispatchState(
      JSON.stringify({
        seq: 2,
        status: "ready",
        half: 1,
        turnNumber: 1,
        activeSide: "home",
        homeConsented: true,
        awayConsented: true,
        viewerSide: null,
        startedAt: null,
        elapsed: 0,
        homeTurnMs: 0,
        awayTurnMs: 0,
        paused: false,
        homeScore: 0,
        awayScore: 0,
        finishedAt: null,
        concedeProposedBy: null,
        mvpNominations: { home: null, away: null },
        resolutionState: {
          home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
          away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
        },
        inducements: { home: [], away: [], done: { home: false, away: true } },
        events: [],
      }),
    );

    expect(await screen.findByText(/Listo para empezar/)).toBeTruthy();
    // The detail must be requested AGAIN after ready — the budget lives only there.
    await waitFor(() => expect(fixtureGets).toBeGreaterThan(getsBeforeReady));
    expect(await screen.findByTestId("inducement-purchase")).toBeTruthy();
    expect(screen.getByText(/Presupuesto disponible: 300\.000/)).toBeTruthy();
  });
});

describe("MatchView — D19: viewerSide survives hub state frames (no viewerSide)", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A hub fan-out `state` frame: authoritative live fields, viewerSide null (D19). */
  function hubFrame(overrides: Partial<LiveMatchViewState> = {}): string {
    return JSON.stringify({
      seq: 1,
      status: "pending",
      half: 1,
      turnNumber: 1,
      activeSide: "home",
      homeConsented: false,
      awayConsented: false,
      viewerSide: null,
      startedAt: null,
      elapsed: 0,
      homeTurnMs: 0,
      awayTurnMs: 0,
      paused: false,
      homeScore: 0,
      awayScore: 0,
      finishedAt: null,
      ...overrides,
    });
  }

  it("keeps the consent button for the home coach when a hub frame (no viewerSide) applies", async () => {
    stubLiveEventSource();
    stubMatch(scheduledDetail());
    renderPlayed();

    expect(await screen.findByText(/Partido programado/)).toBeTruthy();
    // The coach has not yet consented — the "Iniciar partido" button is live.
    expect(screen.getByRole("button", { name: /Iniciar partido/i })).toBeTruthy();

    // The hub's fan-out `state` frame carries NO viewerSide (D19) and overwrites
    // hookLive → viewerSide must survive via the session-derived prop.
    await dispatchState(hubFrame());

    // Regression: the frame previously blanked the side → "Esperando a los
    // entrenadores..." with no button.
    expect(screen.getByRole("button", { name: /Iniciar partido/i })).toBeTruthy();
  });

  it("keeps 'Listo, esperando al rival.' after the consent POST is overwritten by a hub frame", async () => {
    stubLiveEventSource();
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        /\/live$/.test(url)
          ? {
              ok: true,
              status: 200,
              json: () =>
                Promise.resolve({
                  view: {
                    seq: 1,
                    status: "pending",
                    half: 1,
                    turnNumber: 1,
                    activeSide: "home",
                    homeConsented: true,
                    awayConsented: false,
                    viewerSide: "home",
                    startedAt: null,
                    elapsed: 0,
                    homeTurnMs: 0,
                    awayTurnMs: 0,
                    paused: false,
                    homeScore: 0,
                    awayScore: 0,
                    finishedAt: null,
                  },
                }),
            }
          : { ok: true, status: 200, json: () => Promise.resolve(scheduledDetail()) },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    stubLiveEventSource();
    renderPlayed();

    const button = await screen.findByRole("button", { name: /Iniciar partido/i });
    act(() => {
      button.click();
    });
    // The consent POST response (viewerSide home) shows the waiting state.
    expect(await screen.findByText(/Listo, esperando al rival/)).toBeTruthy();

    // The hub's fan-out frame (viewerSide null) arrives right after the POST.
    await dispatchState(hubFrame({ homeConsented: true, awayConsented: false }));

    // The viewer still knows their side → the waiting state (and retract) persists.
    expect(screen.getByText(/Listo, esperando al rival/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Retirar consentimiento/i })).toBeTruthy();
  });

  it("keeps 'Empezar partido' disabled until the weather and kick-off dice are recorded", async () => {
    stubLiveEventSource();
    stubMatch(scheduledDetail());
    renderPlayed();
    await screen.findByText(/Partido programado/);
    await dispatchState(hubFrame({ seq: 2, status: "ready", homeConsented: true, awayConsented: true }));

    const begin = (await screen.findByRole("button", { name: "Empezar partido" })) as HTMLButtonElement;
    expect(begin.disabled).toBe(true);
    expect(screen.getByText("El partido empieza cuando estén las tiradas de clima y saque.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Clima" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Saque inicial" })).toBeTruthy();

    await dispatchState(
      hubFrame({ seq: 3, status: "ready", homeConsented: true, awayConsented: true, preMatch: PRE_MATCH_DONE }),
    );
    expect(begin.disabled).toBe(false);
  });

  it("sends the coach's own weather die", async () => {
    stubLiveEventSource();
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        /\/live$/.test(url)
          ? { ok: true, status: 200, json: () => Promise.resolve({ view: { seq: 3, status: "ready", viewerSide: "home" } }) }
          : { ok: true, status: 200, json: () => Promise.resolve(scheduledDetail()) },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderPlayed();
    await screen.findByText(/Partido programado/);
    await dispatchState(hubFrame({ seq: 2, status: "ready", homeConsented: true, awayConsented: true }));

    const weather = await screen.findByRole("region", { name: "Clima" });
    fireEvent.click(within(weather).getByRole("button", { name: "Tirar 1D6" }));

    await waitFor(() => {
      const post = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/live"));
      const body = JSON.parse(((post as unknown[])[1] as { body: string }).body);
      expect(body).toMatchObject({ type: "preMatchDie", side: "home", kind: "weather" });
    });
  });

  it("renders 'Empezar partido' from a ready hub frame and drives begin on click", async () => {
    stubLiveEventSource();
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        /\/live$/.test(url)
          ? {
              ok: true,
              status: 200,
              json: () =>
                Promise.resolve({
                  view: {
                    seq: 3,
                    status: "live",
                    half: 1,
                    turnNumber: 1,
                    activeSide: "home",
                    homeConsented: true,
                    awayConsented: true,
                    viewerSide: "home",
                    startedAt: 1000,
                    elapsed: 0,
                    homeTurnMs: 0,
                    awayTurnMs: 0,
                    paused: false,
                    homeScore: 0,
                    awayScore: 0,
                    finishedAt: null,
                  },
                }),
            }
          : { ok: true, status: 200, json: () => Promise.resolve(scheduledDetail()) },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    stubLiveEventSource();
    renderPlayed();

    expect(await screen.findByText(/Partido programado/)).toBeTruthy();
    // Both coaches consented → the ready state arrives via the hub frame (no viewerSide).
    await dispatchState(
      hubFrame({ seq: 2, status: "ready", homeConsented: true, awayConsented: true, preMatch: PRE_MATCH_DONE }),
    );

    expect(await screen.findByText(/Listo para empezar/)).toBeTruthy();
    act(() => {
      screen.getByRole("button", { name: /Empezar partido/i }).click();
    });

    await waitFor(() => {
      const livePost = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/live"));
      expect(livePost).toBeDefined();
      const init = (livePost as unknown[])[1] as { body: string };
      expect((JSON.parse(init.body) as { type: string }).type).toBe("begin");
    });
  });

  it("keeps 'Pedir turno' for the NON-active coach after a live hub frame (LM-12)", async () => {
    stubLiveEventSource();
    // The away coach (u2) is the viewer — the prop, not the DTO, is authoritative.
    vi.mocked(useSession).mockReturnValue({ data: { user: { id: "u2" } } } as never);
    const detail = liveDetail();
    detail.live = { ...detail.live!, viewerSide: "away" };
    stubMatch(detail);
    renderPlayed();

    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Pedir turno/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Dar el turno/i })).toBeNull();

    // Live-phase hub frame (viewerSide null) — the away coach keeps the control.
    await dispatchState(
      hubFrame({
        seq: 7,
        status: "live",
        half: 1,
        turnNumber: 3,
        activeSide: "home",
        homeConsented: true,
        awayConsented: true,
        startedAt: 8000,
        elapsed: 2400,
        homeTurnMs: 2100,
        awayTurnMs: 300,
        homeScore: 1,
        awayScore: 0,
      }),
    );

    expect(screen.getByRole("button", { name: /Pedir turno/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Dar el turno/i })).toBeNull();
    expect(screen.queryByText(/Turno Reavers/)).toBeNull();
  });
});

describe("MatchView — 'Tu rival pide el turno' nudge banner (LM-13, D17)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const requestTurn = (seq: number, side: "home" | "away") => ({
    seq,
    kind: "requestTurn",
    side,
    playerRosterId: null,
    half: 1,
    turnNumber: 3,
    payload: {},
    at: 5000,
  });

  it("shows the banner on the ACTIVE coach's page when the opponent's requestTurn arrives live", async () => {
    stubLiveEventSource();
    stubMatch(liveDetail()); // home coach (u1) viewer, activeSide home → active
    renderPlayed();

    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Tu rival pide el turno/)).toBeNull();

    // The away (opponent) coach nudges → a requestTurn event frame arrives.
    await dispatchState(liveFrameWithEvents(7, {}, [requestTurn(7, "away")]));
    expect(screen.getByText(/Tu rival pide el turno/)).toBeTruthy();
  });

  it("does NOT restore the banner after a reload (D25: the snapshot feed is filtered live-only)", async () => {
    stubLiveEventSource();
    // The server filters `requestTurn` from the feed DTOs (LM-16/D25), so a
    // reload's snapshot never carries the nudge — the banner is LIVE-only.
    const detail = liveDetail();
    detail.live = { ...detail.live!, events: [] }; // snapshot has no persisted nudge
    stubMatch(detail);
    renderPlayed();

    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    // A reloaded (filtered) snapshot restores NO nudge banner.
    expect(screen.queryByText(/Tu rival pide el turno/)).toBeNull();
  });

  it("clears the banner when the turn flips (a turnStart event arrives)", async () => {
    stubLiveEventSource();
    stubMatch(liveDetail());
    renderPlayed();

    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    await dispatchState(liveFrameWithEvents(7, {}, [requestTurn(7, "away")]));
    expect(screen.getByText(/Tu rival pide el turno/)).toBeTruthy();

    // The active coach passes the turn → the opponent's turnStart lands.
    await dispatchState(
      liveFrameWithEvents(8, { activeSide: "away", turnNumber: 4 }, [
        { seq: 8, kind: "turn", side: null, playerRosterId: null, half: 1, turnNumber: 4, payload: {}, at: 6000 },
        { seq: 9, kind: "turnStart", side: "away", playerRosterId: null, half: 1, turnNumber: 4, payload: {}, at: 6000 },
      ]),
    );
    expect(screen.queryByText(/Tu rival pide el turno/)).toBeNull();
  });

  it("does NOT show the banner to the requester (non-active coach)", async () => {
    stubLiveEventSource();
    // The away coach (u2) is the viewer; the active side is home → requester view.
    vi.mocked(useSession).mockReturnValue({ data: { user: { id: "u2" } } } as never);
    const detail = liveDetail();
    detail.live = { ...detail.live!, viewerSide: "away" };
    stubMatch(detail);
    renderPlayed();

    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    await dispatchState(liveFrameWithEvents(7, {}, [requestTurn(7, "away")]));
    expect(screen.queryByText(/Tu rival pide el turno/)).toBeNull();
    expect(screen.getByRole("button", { name: /Pedir turno/i })).toBeTruthy();
  });
});

describe("MatchView — finished live match timeline (LM-10 / Design-A, LM-17)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders the Design-A chronological row list from persisted events", async () => {
    stubMatch(finishedLiveDetail());
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Inicio del partido"));

    // Design-A rows carry minute + global turn tag + player name + label + ★.
    // home TD at at=2000, startedAt=1000 → minute 1'; half 1 turn 3 → T3.
    expect(container.textContent).toContain("Touchdown");
    expect(container.textContent).toContain("Blitzer A");
    // LM-18 + WHY changed (T18, intentional): the lasting casualty now renders
    // the artboard-A category tab «Casualty» instead of the "Baja" band-bucket
    // title («en la solapa pondriamos Casualty / …» — the user's brief).
    expect(container.textContent).toContain("Casualty");
    expect(container.textContent).toContain("Blitzer B");
    expect(container.textContent).toContain("Fin del partido");
    // ★ SPP via eventSpp: td ★3, lasting casualty ★2.
    expect(container.textContent).toContain("★3");
    expect(container.textContent).toContain("★2");
    // The final score now lives in the UNIFORM sticky header as frozen PER-SIDE
    // scores ("2"/"1" under the acronym columns) — no composed "2 : 1" node.
    expect(screen.getByTestId("score-home")).toBeTruthy();
    expect(screen.getByTestId("score-home").textContent).toBe("2");
    expect(screen.getByTestId("score-away").textContent).toBe("1");
    expect(screen.queryByText("2 : 1")).toBeNull();
  });

  it("renders minute, global turn tag and dorsal per row from liveFeed derivations", async () => {
    stubMatch(finishedLiveDetail());
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Inicio del partido"));

    // td at=2000 from startedAt=1000 → 0'; half 1 turn 3 → the v4 meta reads
    // "Turno 3 · 0'" (the Acta sheet uses the literal "Turno" copy, not "T3").
    expect(container.textContent).toContain("Turno 3 · 0'");
    // dorsal = roster index+1: home Blitzer A (p1) → #1.
    expect(container.textContent).toContain("#1");
  });

  it("renders a null-player row (start/boundary) gracefully with no dorsal/name", async () => {
    stubMatch(finishedLiveDetail());
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Inicio del partido"));
    // The `start` event has playerRosterId null → no dorsal/name, label only;
    // while a player row (td → Blitzer A) DOES carry a dorsal (#1) and name.
    const rows = Array.from(container.querySelectorAll("[data-testid='live-event-row']"));
    const startRow = rows.find((li) => li.textContent?.includes("Inicio del partido"));
    const tdRow = rows.find((li) => li.textContent?.includes("Touchdown"));
    expect(startRow).toBeTruthy();
    expect(startRow!.textContent).not.toMatch(/#\d/);
    expect(startRow!.textContent).not.toMatch(/Blitzer/);
    // The td row resolves its player: dorsal #1 + "Blitzer A" name.
    expect(tdRow).toBeTruthy();
    expect(tdRow!.textContent).toContain("#1");
    expect(tdRow!.textContent).toContain("Blitzer A");
  });

  it("mirrors the VISITOR cards to the away side so each team reads its chronology from its own side (MVT-1)", async () => {
    stubMatch(finishedLiveDetail());
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Inicio del partido"));

    const rows = Array.from(container.querySelectorAll("[data-testid='live-event-row']"));
    const localRow = rows.find((li) => li.textContent?.includes("Blitzer A"));
    const visitorRow = rows.find((li) => li.textContent?.includes("Blitzer B"));
    expect(localRow).toBeTruthy();
    expect(visitorRow).toBeTruthy();

    // rulebook mirroring (MVT-1/D3): the LOCAL (home) card carries the v4 `home`
    // side class and the VISITOR (away) card the `away` class (the side class
    // lives on the inner `<article>`, not on the testid `<li>`), so each team
    // reads its chronology from its own side.
    expect(sideClasses(localRow!)).toContain("home");
    expect(sideClasses(visitorRow!)).toContain("away");
    // Both team cards still carry the turn + minute meta; the v4 Acta sheet
    // reads the literal "Turno {n}" (home td turn 3, away casualty turn 6) with
    // no global "T{n}" tag. The away card keeps the `away` side identity.
    expect(localRow!.textContent).toContain("Turno 3");
    expect(visitorRow!.textContent).toContain("Turno 6");
    // WHY changed (T18, intentional): the casualty title is the «Casualty»
    // category tab now (artboard A; the "Baja" band label left the title).
    expect(visitorRow!.textContent).toContain("Casualty");
    expect(visitorRow!.textContent).toContain("Blitzer B");
  });
});

describe("MatchView — finished-live snapshot summary rows (MVT-4)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders the summary rows ABOVE the event cards inside the finished feed", async () => {
    stubMatch(finishedLiveDetail());
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Inicio del partido"));

    // "Partido reportado" green success row with the report date.
    const reported = screen.getByTestId("summary-row-reported");
    expect(reported.textContent).toMatch(/Partido reportado/);
    expect(reported.textContent).toMatch(/01\/03\/2026/);

    // Ganancias (per-team winnings) + Fanáticos dedicados (per-team FF).
    const rows = Array.from(container.querySelectorAll("[data-testid='summary-row']"));
    const texts = rows.map((r) => r.textContent ?? "");
    expect(texts.some((t) => t.includes("Ganancias") && t.includes("45.000") && t.includes("35.000"))).toBe(true);
    expect(texts.some((t) => t.includes("Fanáticos dedicados") && t.includes("4") && t.includes("2"))).toBe(true);
    // Incentivos: LEGACY snapshot (top-level pettyCash, no per-side inducements)
    // → the single home-assigned row shows the pettyCash budget and NO chips.
    const incentives = texts.filter((t) => t.includes("Incentivos"));
    expect(incentives).toHaveLength(1);
    expect(incentives[0]).toContain("150.000");
    expect(incentives[0]).not.toContain("×");

    // The summary rows sit ABOVE the event cards in the DOM.
    const summary = container.querySelector("[data-testid='summary-row']");
    const firstCard = container.querySelector("[data-testid='live-event-row']");
    expect(summary && firstCard ? summary.compareDocumentPosition(firstCard) & Node.DOCUMENT_POSITION_FOLLOWING : 0).toBeTruthy();
  });

  it("renders NO summary rows and no placeholder for a finished live walkover (no snapshot, MV-2 guard)", async () => {
    const detail = finishedLiveDetail();
    detail.result = null; // finished live but no MatchResult snapshot → walkover
    stubMatch(detail);
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Inicio del partido"));

    // The event cards still render, but no summary rows appear.
    expect(container.querySelector("[data-testid='summary-row']")).toBeNull();
    expect(container.querySelector("[data-testid='summary-row-reported']")).toBeNull();
    expect(container.querySelectorAll("[data-testid='live-event-row']").length).toBeGreaterThan(0);
  });

  it("shows the Ganancias row IMMEDIATELY at live finish when the result is not loaded yet (RAU-44)", async () => {
    const detail = finishedLiveDetail();
    detail.result = null; // the result form has not been loaded yet
    detail.fixture.homeScore = null;
    detail.fixture.awayScore = null;
    detail.fixture.winnerId = null;
    // The persisted finish-time winnings (deterministic: 1D3 + dedicated fans).
    detail.liveWinnings = { home: 55_000, away: 45_000 };
    stubMatch(detail);
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Inicio del partido"));

    // Only the winnings summary row exists at this point — no reported/fans/
    // incentives (they need the snapshot).
    const rows = Array.from(container.querySelectorAll("[data-testid='summary-row']"));
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toMatch(/Ganancias/);
    expect(rows[0].textContent).toMatch(/55\.000/);
    expect(rows[0].textContent).toMatch(/45\.000/);
    expect(container.querySelector("[data-testid='summary-row-reported']")).toBeNull();
  });

  it("renders per-team Incentivos rows with budget + chip pills from the per-side snapshot (MVT-4)", async () => {
    const detail = finishedLiveDetail();
    // Post-S3 snapshot: the away (lower-TV) side bought 2× Sobornos; the home
    // side has NO per-side entry → its row shows the zero budget and no chips.
    if (detail.result) {
      detail.result.scores.away.inducements = {
        budget: 150_000,
        cards: [{ name: "Sobornos", count: 2 }],
      };
    }
    stubMatch(detail);
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Inicio del partido"));

    const rows = Array.from(container.querySelectorAll("[data-testid='summary-row']"));
    const incentives = rows.filter((r) => r.textContent?.includes("Incentivos"));
    expect(incentives).toHaveLength(2);

    // Home row: zero budget, no chips (its label shows the home team name).
    const home = incentives.find((r) => r.textContent?.includes("Reavers"));
    expect(home).toBeDefined();
    expect(home!.textContent).toContain("Incentivos");
    expect(home!.textContent).toContain("0");
    expect(home!.textContent).not.toContain("×");

    // Away row: budget + the "2× Sobornos" chip pill, labeled with the away name.
    const away = incentives.find((r) => r.textContent?.includes("Dwarves"));
    expect(away).toBeDefined();
    expect(away!.textContent).toContain("150.000");
    expect(away!.textContent).toContain("2× Sobornos");
  });

  it("keys the two per-team Incentivos rows uniquely (type + side) without a duplicate-key warning", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const detail = finishedLiveDetail();
      if (detail.result) {
        // Both sides carried a snapshot entry → two distinct incentives rows.
        detail.result.scores.home.inducements = { budget: 0, cards: [{ name: "Mago", count: 1 }] };
        detail.result.scores.away.inducements = {
          budget: 150_000,
          cards: [{ name: "Sobornos", count: 2 }],
        };
      }
      stubMatch(detail);
      const { container } = renderPlayed();
      await waitFor(() => expect(container.textContent).toContain("Inicio del partido"));

      const rows = Array.from(container.querySelectorAll("[data-testid='summary-row']"));
      const incentives = rows.filter((r) => r.textContent?.includes("Incentivos"));
      expect(incentives).toHaveLength(2);
      expect(incentives[0]!.textContent).toContain("Mago");
      expect(incentives[1]!.textContent).toContain("Sobornos");

      const duplicateKey = errorSpy.mock.calls.some((args) =>
        String(args[0] ?? "").includes("same key"),
      );
      expect(duplicateKey).toBe(false);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("MatchView — inducement spend", () => {
  it("shows the spend next to the budget when the snapshot recorded it", async () => {
    const detail = finishedLiveDetail();
    detail.result!.scores.home.inducements = {
      budget: 120_000,
      spent: 50_000,
      cards: [{ name: "Chef", count: 1 }],
    };
    stubMatch(detail);
    const { container } = renderPlayed();
    await waitFor(() =>
      expect(container.textContent).toContain("gastado 50.000 gp. · presupuesto 120.000 gp."),
    );
  });
});

describe("MatchView — copy + tokens + notFound (MV-7)", () => {
  it("renders Spanish league-section copy and rulebook-light tokens only", async () => {
    stubMatch(playedDetail());
    const { container } = renderPlayed();
    await screen.findAllByText("Reavers"); // header/winner/teams all render

    // Rulebook-light tokens only: navy/red token utilities (the hex values live
    // in app/globals.css @theme now, not inline in the markup).
    const html = container.outerHTML;
    expect(html).toContain("navy");
    expect(html).toContain("red");
    expect(html).not.toMatch(/dark|bg-black|text-black/i);
  });

  it("uses success-green tokens on the reported row and navy/red card gradients (MV-7 S2)", async () => {
    stubMatch(finishedLiveDetail());
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Partido reportado"));

    // "Partido reportado": light green background, darker green text (success).
    const reported = container.querySelector("[data-testid='summary-row-reported']");
    const reportedCls = reported?.getAttribute("class") ?? "";
    expect(reportedCls).toContain("bg-green-50");
    expect(reportedCls).toContain("text-green-700");

    // Cards: navy (home) / red (away) side identity over the panel base. The v4
    // Acta sheet carries the `acta` base class + the `home`/`away` side class on
    // the inner `<article>`, so assert those module classes here.
    const cards = Array.from(container.querySelectorAll("[data-testid='live-event-row']"));
    const cls = cards
      .map((c) => c.querySelector("article")?.getAttribute("class") ?? "")
      .join(" ");
    expect(cls.split(" ")).toContain("home");
    expect(cls.split(" ")).toContain("away");
    expect(cls).toMatch(/\bacta\b/);
  });

  it("collapses to the not-found view when the API returns 404", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: "Not found" }) }),
      ),
    );
    renderPlayed();

    expect(await screen.findByText(/Partido no encontrado/)).toBeTruthy();
  });
});

/** A finished live fixture whose feed includes the kickoff rows (LM-21 sequence). */
function kickoffLiveDetail(): MatchDetail {
  const raw = scheduledDetail();
  raw.fixture.status = "scheduled";
  raw.fixture.homeScore = null;
  raw.fixture.awayScore = null;
  raw.fixture.winnerId = null;
  raw.result = null;
  return {
    ...raw,
    live: {
      seq: 12,
      status: "live",
      half: 1,
      turnNumber: 1,
      activeSide: "home",
      homeConsented: true,
      awayConsented: true,
      viewerSide: "home",
      startedAt: 1000,
      elapsed: 0,
      homeTurnMs: 0,
      awayTurnMs: 0,
      homeScore: 0,
      awayScore: 0,
      paused: false,
      finishedAt: null,
      events: [
        // LM-21 seq order: em(home), em(away), fan_factor, start, turnStart — all at 0'.
        { seq: 1, kind: "expensive_mistake", side: "home", playerRosterId: null, half: 1, turnNumber: 1, payload: { outcome: "serious-incident", treasuryBefore: 234000, treasuryAfter: 214000 }, at: 1000 },
        { seq: 2, kind: "expensive_mistake", side: "away", playerRosterId: null, half: 1, turnNumber: 1, payload: { outcome: "minor-incident", treasuryBefore: 334000, treasuryAfter: 319000 }, at: 1000 },
        { seq: 3, kind: "fan_factor", side: null, playerRosterId: null, half: 1, turnNumber: 1, payload: { home: { base: 2, dice: 2, total: 4 }, away: { base: 1, dice: 3, total: 4 } }, at: 1000 },
        { seq: 4, kind: "start", side: null, playerRosterId: null, half: 1, turnNumber: 1, payload: {}, at: 1000 },
        { seq: 5, kind: "turnStart", side: "home", playerRosterId: null, half: 1, turnNumber: 1, payload: {}, at: 1000 },
      ],
    } as LiveMatchView,
  };
}

describe("MatchView — kickoff feed rendering (MVT-6/LM-24)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders the expensive_mistake team cards (navy home / red away) with outcome + treasury lines in the feed", async () => {
    stubLiveEventSource();
    stubMatch(kickoffLiveDetail());
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Error costoso"));

    const rows = Array.from(container.querySelectorAll("[data-testid='live-event-row']"));
    const emHome = rows.find((li) => li.textContent?.includes("234.000 → 214.000 M.O."));
    const emAway = rows.find((li) => li.textContent?.includes("334.000 → 319.000 M.O."));
    // Both em cards carry their side identity + outcome label (MVT-6). The v4
    // `home`/`away` module class lives on the inner `<article>`.
    expect(emHome).toBeTruthy();
    expect(emAway).toBeTruthy();
    expect(sideClasses(emHome!)).toContain("home");
    expect(emHome!.textContent).toContain("Incidente grave");
    expect(sideClasses(emAway!)).toContain("away");
    expect(emAway!.textContent).toContain("Incidente menor");
  });

  it("renders the fan_factor row centered at 100% with the compact per-team totals (MVP-6/LM-24)", async () => {
    stubLiveEventSource();
    stubMatch(kickoffLiveDetail());
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Factor de aficionados"));

    const rows = Array.from(container.querySelectorAll("[data-testid='live-event-row']"));
    const fan = rows.find((li) => li.textContent?.includes("Factor de aficionados"));
    expect(fan).toBeTruthy();
    // Centered side-less card (generic branch → the v4 `neutral` side class).
    expect(sideClasses(fan!)).toContain("neutral");
    expect(fan!.textContent).toContain("Local");
    expect(fan!.textContent).toContain("👥2 + 🎲2 = 4");
    expect(fan!.textContent).toContain("Visitante");
    expect(fan!.textContent).toContain("👥1 + 🎲3 = 4");
  });

  it("preserves the live-event-row count for the full 5-row kickoff feed (MVT-1 continuity)", async () => {
    stubLiveEventSource();
    stubMatch(kickoffLiveDetail());
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Inicio del partido"));

    const rows = Array.from(container.querySelectorAll("[data-testid='live-event-row']"));
    // em, em, fan, start, turnStart — the LIVE feed (SSE-accumulated) carries the
    // home turnStart, now rendered as a TEAM card "Turno Reavers" (RAU-36/37).
    const feedRows = rows.filter((li) => {
      const t = li.textContent ?? "";
      return (
        t.includes("Error costoso") || t.includes("Factor de aficionados") || t.includes("Inicio del partido")
      );
    });
    expect(feedRows).toHaveLength(4);
    expect(rows.length).toBeGreaterThanOrEqual(4);
    // The v4 turnStart team card reads "Inicio de turno" + the team name (not
    // the compact "Turno {team}" label) and keeps the `home` side class.
    const turnStart = rows.find((li) => li.textContent?.includes("Inicio de turno"));
    expect(turnStart).toBeTruthy();
    expect(sideClasses(turnStart!)).toContain("home");
    expect(turnStart!.querySelector("article")!.className).toMatch(/\bacta\b/);
  });
});

describe("MatchView — RAU-38 concede flow (propose → accept/decline)", () => {
  afterEach(() => vi.unstubAllGlobals());

  function concedeLive(proposedBy: "home" | "away" | null = null): MatchDetail {
    const detail = liveDetail();
    detail.live = { ...detail.live!, concedeProposedBy: proposedBy };
    return detail;
  }

  it("shows the 'Conceder' control to a coach with a side while live and hides it for a spectator and a finished match", async () => {
    stubLiveEventSource();
    stubMatch(concedeLive());
    const { unmount: unmountHome } = renderPlayed();
    expect(await screen.findByText(/Mitad 1 · Turno 3/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Conceder" })).toBeTruthy();
    unmountHome();

    // A spectator member (no side) never sees the concede control.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (vi.mocked(useSession) as any).mockReturnValue({ data: { user: { id: "user-spectator" } } });
    stubLiveEventSource();
    stubMatch(concedeLive());
    const { unmount: unmountSpectator } = renderPlayed();
    expect(await screen.findByText(/Mitad 1 · Turno 3/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Conceder" })).toBeNull();
    unmountSpectator();

    // A finished live match hides the concede control too.
    stubLiveEventSource();
    stubMatch(finishedLiveDetail());
    renderPlayed();
    await waitFor(() => expect(screen.getByText("Fin del partido")).toBeTruthy());
    expect(screen.queryByRole("button", { name: /Conceder/i })).toBeNull();
  });

  it("fires { type: 'concede' } only after the inline confirm (Cancelar aborts)", async () => {
    stubLiveEventSource();
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        /\/live$/.test(url)
          ? { ok: true, status: 200, json: () => Promise.resolve({ view: { ...liveDetail().live, concedeProposedBy: "home" } }) }
          : { ok: true, status: 200, json: () => Promise.resolve(concedeLive()) },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);

    // First click only expands the inline confirm — nothing is posted yet.
    act(() => screen.getByRole("button", { name: "Conceder" }).click());
    expect(screen.getByText(/¿Conceder el partido?/)).toBeTruthy();
    let livePosts = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/live"));
    expect(livePosts).toHaveLength(0);

    // Cancelar closes the confirm without posting.
    act(() => screen.getByRole("button", { name: "Cancelar" }).click());
    expect(screen.queryByText(/¿Conceder el partido?/)).toBeNull();
    livePosts = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/live"));
    expect(livePosts).toHaveLength(0);

    // Confirm → the concede command fires.
    act(() => screen.getByRole("button", { name: "Conceder" }).click());
    act(() => screen.getByRole("button", { name: /Sí, conceder/i }).click());
    await waitFor(() => {
      const posts = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/live"));
      expect(posts).toHaveLength(1);
      const init = (posts[0] as unknown as [string, RequestInit])[1];
      expect(JSON.parse(String(init.body))).toEqual({ type: "concede" });
    });
  });

  it("shows the proposer 'Esperando respuesta del rival…' and the rival Aceptar/Rechazar while a proposal is pending", async () => {
    stubLiveEventSource();
    stubMatch(concedeLive("home"));
    const { unmount: unmountHome } = renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    // The PROPOSER (home coach, u1) sees the waiting copy and no buttons.
    expect(screen.getByText(/Esperando respuesta del rival/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Aceptar|Rechazar|Conceder/i })).toBeNull();
    unmountHome();

    // The RIVAL (away coach, u2) sees the surrender in an EXPLANATORY MODAL
    // (RAU-43) with accept/decline buttons.
    stubLiveEventSource();
    vi.mocked(useSession).mockReturnValue({ data: { user: { id: "u2" } } } as never);
    const rivalDetail = concedeLive("home");
    rivalDetail.live = { ...rivalDetail.live!, viewerSide: "away" };
    stubMatch(rivalDetail);
    renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    expect(screen.getByRole("dialog", { name: /Propuesta de rendición del rival/i })).toBeTruthy();
    expect(screen.getByText(/El rival se rinde/)).toBeTruthy();
    expect(screen.getByText(/Si aceptas, el partido termina con la victoria para tu equipo/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Aceptar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rechazar" })).toBeTruthy();
    expect(screen.queryByText(/Esperando respuesta del rival/)).toBeNull();
  });

  it("Aceptar fires { type: 'concedeRespond', accept: true } and Rechazar the decline", async () => {
    const acceptView = {
      ...liveDetail().live,
      status: "finished",
      finishedAt: 5000,
      homeScore: 0,
      awayScore: 2,
      concedeProposedBy: null,
    };
    const rivalDetail = concedeLive("home");
    rivalDetail.live = { ...rivalDetail.live!, viewerSide: "away" };
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        /\/live$/.test(url)
          ? { ok: true, status: 200, json: () => Promise.resolve({ view: acceptView }) }
          : { ok: true, status: 200, json: () => Promise.resolve(rivalDetail) },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    stubLiveEventSource();
    // The RIVAL (away coach) responds.
    vi.mocked(useSession).mockReturnValue({ data: { user: { id: "u2" } } } as never);
    const { unmount } = renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    // The rival's response lives in the explanatory modal (RAU-43).
    expect(screen.getByRole("dialog", { name: /Propuesta de rendición del rival/i })).toBeTruthy();

    act(() => screen.getByRole("button", { name: "Aceptar" }).click());
    await waitFor(() => {
      const posts = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/live"));
      expect(posts).toHaveLength(1);
      const init = (posts[0] as unknown as [string, RequestInit])[1];
      expect(JSON.parse(String(init.body))).toEqual({ type: "concedeRespond", accept: true });
    });
    unmount();

    // Rechazar fires the decline (fresh render so the mock resets).
    const declineFetchMock = vi.fn((url: string) =>
      Promise.resolve(
        /\/live$/.test(url)
          ? { ok: true, status: 200, json: () => Promise.resolve({ view: concedeLive().live }) }
          : { ok: true, status: 200, json: () => Promise.resolve(rivalDetail) },
      ),
    );
    vi.stubGlobal("fetch", declineFetchMock);
    stubLiveEventSource();
    renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    expect(screen.getByRole("dialog", { name: /Propuesta de rendición del rival/i })).toBeTruthy();
    act(() => screen.getByRole("button", { name: "Rechazar" }).click());
    await waitFor(() => {
      const posts = declineFetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/live"));
      expect(posts).toHaveLength(1);
      const init = (posts[0] as unknown as [string, RequestInit])[1];
      expect(JSON.parse(String(init.body))).toEqual({ type: "concedeRespond", accept: false });
    });
  });

  it("renders the accepted concession as a centered 'Concesión' feed card", async () => {
    stubLiveEventSource();
    const finished = liveDetail();
    finished.live = {
      ...finished.live!,
      status: "finished",
      finishedAt: 9000,
      concedeProposedBy: null,
    mvpNominations: { home: null, away: null }, resolutionState: { home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false }, away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false } },
      events: [
        { seq: 1, kind: "start", side: null, playerRosterId: null, half: 1, turnNumber: 1, payload: {}, at: 1000 },
        { seq: 6, kind: "concede", side: "home", playerRosterId: null, half: 1, turnNumber: 3, payload: { winnerSide: "away" }, at: 9000 },
      ],
    };
    stubMatch(finished);
    const { container } = renderPlayed();
    await waitFor(() => expect(container.textContent).toContain("Concesión"));
    const rows = Array.from(container.querySelectorAll("[data-testid='live-event-row']"));
    const concedeRow = rows.find((li) => li.textContent?.includes("Concesión"));
    expect(concedeRow).toBeTruthy();
    // Side-less concession → the v4 `neutral` side class on the inner article.
    expect(sideClasses(concedeRow!)).toContain("neutral");
    // The v4 sheet splits the v3 one-liner: the surrendering team (name +
    // "Se rinde") and the winner under the "Victoria" row.
    const concedeCard = concedeRow!.querySelector("article")!;
    expect(concedeCard.textContent).toContain("Reavers");
    expect(concedeCard.textContent).toContain("Se rinde");
    expect(concedeCard.textContent).toContain("Victoria");
    expect(concedeCard.textContent).toContain("Dwarves");
  });
});

describe("MatchView — design B: single-phase casualty + non-blocking ack (RAU-82)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders a DIRECT casualty event card (no confirm modal, no waiting copy) when the active coach records one", async () => {
    // The casualty event is consumed instantly as a card in the timeline — the
    // rival's ✓/✗ acknowledgement is informational only, never a gate.
    const detail = liveDetail();
    detail.live = {
      ...detail.live!,
      events: [
        {
          seq: 7,
          kind: "casualty",
          side: "away",
          playerRosterId: "p3",
          half: 1,
          turnNumber: 3,
          payload: {
            victimRosterId: "p3",
            causerRosterId: "p1",
            cause: "blitz",
            roll16: 13,
            roll6: 4,
            band: "permanent",
            permanentAttribute: "ps",
          },
          at: 9200,
          ackStatus: "pending",
          ackAt: null,
          ackedBy: null,
        },
      ],
    };
    stubLiveEventSource();
    stubMatch(detail);
    const { unmount } = renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    // The direct casualty card renders with the causer/victim relation (no
    // modal): the v4 Acta action sheet names the victim under the "Acción" row.
    expect(screen.getByText(/Herida a/)).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: /Baja registrada por el rival/i })).toBeNull();
    expect(screen.queryByText(/El rival registra una baja/)).toBeNull();
    expect(screen.queryByText(/Esperando confirmación del rival/)).toBeNull();
    unmount();
  });

  it("does NOT render the rival's acknowledge buttons (the user's cotejo is disabled) — only the status badge", async () => {
    const detail = liveDetail();
    detail.live = {
      ...detail.live!,
      viewerSide: "away",
      events: [
        {
          seq: 2,
          kind: "td",
          side: "home",
          playerRosterId: "p1",
          half: 1,
          turnNumber: 1,
          payload: {},
          // Recent: stays "pending" (auto-verify only after ACK_TIMEOUT_MS).
          at: Date.now(),
          ackStatus: "pending",
          ackAt: null,
          ackedBy: null,
        },
      ],
    };
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        /\/live$/.test(url)
          ? { ok: true, status: 200, json: () => Promise.resolve({ view: detail.live }) }
          : { ok: true, status: 200, json: () => Promise.resolve(detail) },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    stubLiveEventSource();
    vi.mocked(useSession).mockReturnValue({ data: { user: { id: "u2" } } } as never);
    renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    // The user's cotejo is DISABLED: the rival gets no ✓/✗ buttons.
    expect(screen.queryByRole("button", { name: /Correcto/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Revisar/i })).toBeNull();
    // The status badge still renders (pending until the auto-verify timeout).
    expect(screen.getByText(/Sin cotejar/)).toBeTruthy();
    // …and no acknowledgeEvent POST is ever fired.
    const posts = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/live"));
    expect(posts).toHaveLength(0);
  });

  it("renders the ack status badge on an acknowledged card", async () => {
    const detail = liveDetail();
    detail.live = {
      ...detail.live!,
      events: [
        {
          seq: 2,
          kind: "td",
          side: "home",
          playerRosterId: "p1",
          half: 1,
          turnNumber: 1,
          payload: {},
          at: 9000,
          ackStatus: "ok",
          ackAt: 9500,
          ackedBy: "u2",
        },
      ],
    };
    stubLiveEventSource();
    stubMatch(detail);
    const { unmount } = renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    expect(screen.getByText(/Cotejado/)).toBeTruthy();
    unmount();
  });
});

describe("MatchView — RAU-49 finished-live resolution flow", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A finished live match whose result is NOT loaded yet (resolve pending). */
  function unresolvedFinishedDetail(): MatchDetail {
    const detail = finishedLiveDetail();
    detail.result = null;
    detail.fixture.homeScore = null;
    detail.fixture.awayScore = null;
    detail.fixture.winnerId = null;
    detail.liveWinnings = { home: 55_000, away: 45_000 };
    // RAU-51: the per-viewer side drives the modal — the home coach sees their
    // OWN side's pickers only.
    detail.live = { ...detail.live!, viewerSide: "home" };
    return detail;
  }

  it("shows the 'Resolver partido' banner and opens the per-side resolution modal for a finished-unresolved match", async () => {
    stubMatch(unresolvedFinishedDetail());
    renderPlayed();
    await waitFor(() => expect(screen.getByText(/Inicio del partido/)).toBeTruthy());

    // The persistent "Informar del fin del partido" card keeps the resolution
    // reachable and surfaces the current wizard step (resume-at-step).
    const resolveButton = screen.getByRole("button", { name: "Reanudar" });
    expect(screen.getByText("Informar del fin del partido")).toBeTruthy();
    expect(screen.getByText("Paso actual: Ganancias y mantenimiento")).toBeTruthy();

    fireEvent.click(resolveButton);
    const dialog = screen.getByRole("dialog", { name: "Resolver partido" });
    // The wizard RESUMES at the persisted step — a fresh finish opens at the
    // FIRST step (Ganancias y mantenimiento) with its Continuar action.
    expect(within(dialog).getByText("Paso: Ganancias y mantenimiento")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Continuar" })).toBeTruthy();
  });

  it("hides the resolve banner once the match is resolved (result present)", async () => {
    stubMatch(finishedLiveDetail()); // playedDetail carries a result
    renderPlayed();
    await waitFor(() => expect(screen.getByText(/Inicio del partido/)).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Reanudar" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Resolver partido" })).toBeNull();
  });

  it("shows the 'Informar del fin del partido' card with the CURRENT persisted step — the modal resumes there (resume-at-step)", async () => {
    const detail = unresolvedFinishedDetail();
    detail.live = {
      ...detail.live!,
      viewerSide: "home",
      resolutionState: {
        home: { step: "casualties", fansDone: true, fans: { roll: 4, before: 2, after: 3, direction: "up" }, mvpConfirmed: true, mvpRolled: true, casualtiesDone: false, journeymenDone: false },
        away: { step: "mvp-done", fansDone: true, fans: { roll: 2, before: 2, after: 2, direction: "stay" }, mvpConfirmed: true, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
      },
    };
    stubMatch(detail);
    renderPlayed();
    await waitFor(() => expect(screen.getByText(/Inicio del partido/)).toBeTruthy());
    // The card surfaces the OWN side's persisted step — the exact resume target.
    expect(screen.getByText("Informar del fin del partido")).toBeTruthy();
    expect(screen.getByText("Paso actual: MVP y bajas")).toBeTruthy();
  });

  it("auto-opens the resolution modal once when the live match finishes via SSE", async () => {
    stubLiveEventSource();
    const live = liveDetail();
    const finished = unresolvedFinishedDetail();
    // The initial load returns the LIVE match; the SSE-triggered refresh
    // returns the finished (still unresolved) detail. The league-name fetch
    // resolves separately so it never consumes the fixture sequence.
    let calls = 0;
    const fetchMock = vi.fn((url: string) => {
      if (!url.includes("/fixtures/f1")) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ name: "Liga" }) });
      }
      calls += 1;
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(calls === 1 ? live : finished),
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderPlayed();
    expect((await screen.findAllByText(/Mitad 1 · Turno 3/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole("dialog", { name: "Resolver partido" })).toBeNull();

    // The hub fans a finished frame out → the page refreshes and auto-opens.
    await dispatchState(liveFrameWithEvents(8, { status: "finished", finishedAt: 5000 }, []));

    await waitFor(() => expect(screen.getByRole("dialog", { name: "Resolver partido" })).toBeTruthy());
  });
});

describe("MatchView — RAU-14 post-resolve JourneymenHirePanel gating", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A RESOLVED finished live match (result present) whose HOME side persisted
   * a fielded journeyman — the exact shape the user's post-match hire journey
   * hits: finished live + reported result + `live.journeymen` still served. */
  function resolvedFinishedDetail(): MatchDetail {
    const detail = finishedLiveDetail(); // carries the played result
    detail.live = {
      ...detail.live!,
      viewerSide: "home",
      // RAU-14: the journeymen persisted at begin survive the resolve.
      journeymen: { home: [{ id: "journeyman-t1-1", name: "Aldric Martillo" }], away: [] },
    };
    return detail;
  }

  it("renders NO standalone hire panel for a RESOLVED finished-live match — the hire step lives INSIDE the resolution modal (RAU-52)", async () => {
    stubMatch(resolvedFinishedDetail());
    renderPlayed();
    await waitFor(() => expect(screen.getByText(/Inicio del partido/)).toBeTruthy());

    // The match was reported → the resolution modal is gone and NO separate
    // post-report panel renders: the post-match hire is the LAST STEP of the
    // resolution sequence (inside the modal), not a standalone panel.
    expect(screen.queryByRole("button", { name: "Reanudar" })).toBeNull();
    expect(screen.queryByTestId("journeymen-hire")).toBeNull();
    expect(screen.queryByRole("button", { name: "Contratar marcados" })).toBeNull();
  });

  it("does NOT render the hire panel while the finished match is UNRESOLVED (the resolution flow shows instead)", async () => {
    const detail = resolvedFinishedDetail();
    detail.result = null; // finished but NOT reported yet → resolve first
    stubMatch(detail);
    renderPlayed();
    await waitFor(() => expect(screen.getByText(/Inicio del partido/)).toBeTruthy());

    expect(screen.queryByTestId("journeymen-hire")).toBeNull();
    expect(screen.getByRole("button", { name: "Reanudar" })).toBeTruthy();
  });

  it("renders NO hire panel when the viewer's side fielded no journeymen (only the rival's offers exist)", async () => {
    const detail = resolvedFinishedDetail();
    detail.live = {
      ...detail.live!,
      journeymen: { home: [], away: [{ id: "journeyman-t2-1", name: "Brunhild Hacha" }] },
    };
    stubMatch(detail);
    renderPlayed();
    await waitFor(() => expect(screen.getByText(/Inicio del partido/)).toBeTruthy());

    // The home coach (u1) sees nothing: the remaining offers belong to away.
    expect(screen.queryByTestId("journeymen-hire")).toBeNull();
  });

  it("renders NO hire panel when the match never persisted journeymen (live.journeymen null)", async () => {
    const detail = resolvedFinishedDetail();
    detail.live = { ...detail.live!, journeymen: null };
    stubMatch(detail);
    renderPlayed();
    await waitFor(() => expect(screen.getByText(/Inicio del partido/)).toBeTruthy());

    expect(screen.queryByTestId("journeymen-hire")).toBeNull();
  });
});

describe("MatchView — RAU-13 Journeymen notice", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the per-side notice when a live match fields Journeymen", async () => {
    stubLiveEventSource();
    const detail = liveDetail();
    detail.awayTeam = {
      ...detail.awayTeam,
      players: [
        ...detail.awayTeam.players,
        {
          rosterPlayerId: "journeyman-t2-1",
          name: "Novato 1",
          positionalKey: "lineman",
          pe: 0,
          skills: [],
          injuries: [],
          alive: true,
          missNextMatch: false,
          valueBonus: 0,
          journeyman: true,
        },
      ],
    };
    stubMatch(detail);
    renderPlayed();
    const notice = await screen.findByTestId("journeymen-notice");
    expect(notice.textContent).toContain("Faltan 1 jugadores — se añaden 1 novatos");
  });

  it("renders no notice when neither side has Journeymen", async () => {
    stubLiveEventSource();
    stubMatch(liveDetail());
    renderPlayed();
    await waitFor(() => expect(screen.getByTestId("rulebook-header")).toBeTruthy());
    expect(screen.queryByTestId("journeymen-notice")).toBeNull();
  });
});

/**
 * LMR-7: the manual reset control on the match page. Visibility is gated by the
 * league owner (resolved from the league detail) OR a developer/admin holding
 * `live.manage`, and by the presence of a resettable live match on a
 * non-finished league. The confirm POSTs the reset route and refreshes.
 */
function stubMatchAndLeague(
  detail: MatchDetail,
  leagueOverrides: Partial<{ ownerId: string; status: string }> = {},
) {
  const league = {
    id: "l1",
    name: "Liga",
    description: null,
    ownerId: "u1",
    createdAt: "2026-01-01",
    status: "started",
    seasonLength: null,
    startedAt: null,
    championTeamId: null,
    ownerName: null,
    memberCount: 2,
    isMember: true,
    turnClockEnabled: false,
    turnClockSeconds: 120,
    rulesetId: null,
    rulesetName: null,
    teams: [],
    fixtures: [],
    rounds: [],
    ...leagueOverrides,
  };
  const fetchMock = vi.fn((url: string) => {
    const payload = url.includes("/fixtures/") ? detail : league;
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(payload) });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("MatchView — manual reset control (LMR-7)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the reset control to the league owner when a live match exists", async () => {
    stubLiveEventSource();
    stubMatchAndLeague(liveDetail()); // ownerId u1 === session u1
    renderPlayed();
    expect(await screen.findByRole("button", { name: "Reiniciar partido" })).toBeTruthy();
  });

  it("shows the reset control to a developer (live.manage) who is not the owner", async () => {
    vi.mocked(useSession).mockReturnValue({
      data: { user: { id: "u-dev", role: "developer" } },
    } as never);
    stubLiveEventSource();
    stubMatchAndLeague(liveDetail(), { ownerId: "u-owner" });
    renderPlayed();
    expect(await screen.findByRole("button", { name: "Reiniciar partido" })).toBeTruthy();
  });

  it("hides the reset control from a participant (not owner, no role)", async () => {
    stubLiveEventSource();
    stubMatchAndLeague(liveDetail(), { ownerId: "u-owner" });
    renderPlayed();
    await screen.findByText(/Mitad 1 · Turno 3/);
    expect(screen.queryByRole("button", { name: "Reiniciar partido" })).toBeNull();
  });

  it("hides the reset control from a spectator (no side, no role)", async () => {
    vi.mocked(useSession).mockReturnValue({ data: null } as never);
    stubLiveEventSource();
    stubMatchAndLeague(liveDetail(), { ownerId: "u-owner" });
    renderPlayed();
    await screen.findByText(/Mitad 1 · Turno 3/);
    expect(screen.queryByRole("button", { name: "Reiniciar partido" })).toBeNull();
  });

  it("hides the reset control on a finished league", async () => {
    stubLiveEventSource();
    stubMatchAndLeague(liveDetail(), { ownerId: "u1", status: "finished" });
    renderPlayed();
    await screen.findByText(/Mitad 1 · Turno 3/);
    expect(screen.queryByRole("button", { name: "Reiniciar partido" })).toBeNull();
  });

  it("hides the reset control when the live match is finished", async () => {
    stubMatchAndLeague(finishedLiveDetail(), { ownerId: "u1" });
    renderPlayed();
    await waitFor(() => expect(screen.getByTestId("rulebook-header")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Reiniciar partido" })).toBeNull();
  });

  it("confirms the reset: POSTs the reset route and refreshes the detail", async () => {
    const fetchMock = stubMatchAndLeague(liveDetail());
    stubLiveEventSource();
    renderPlayed();
    fireEvent.click(await screen.findByRole("button", { name: "Reiniciar partido" }));
    fireEvent.click(screen.getByRole("button", { name: "Sí, reiniciar" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/leagues/l1/fixtures/f1/reset", {
        method: "POST",
      });
    });
  });
});

/**
 * MSL-7/MV-8: the "Compartir" affordance on the match page. Visibility mirrors
 * the share endpoint RBAC — a match participant (home/away owner), the league
 * owner, or a developer/admin holding `live.manage`, and NEVER a spectator
 * member. A click mints the stable token, copies `${origin}/watch/${token}` and
 * flips the label to "Copiado"; a copy failure surfaces an alert instead.
 */
describe("MatchView — share link (MSL-7/MV-8)", () => {
  const writeText = vi.fn();

  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "clipboard");
  });

  /** Stubs the match detail, the league detail AND the share POST in one mock. */
  function stubMatchLeagueAndShare(
    detail: MatchDetail,
    leagueOverrides: Partial<{ ownerId: string; status: string }> = {},
    token = "tok-abc",
  ) {
    const league = {
      id: "l1",
      name: "Liga",
      description: null,
      ownerId: "u1",
      createdAt: "2026-01-01",
      status: "started",
      seasonLength: null,
      startedAt: null,
      championTeamId: null,
      ownerName: null,
      memberCount: 2,
      isMember: true,
      turnClockEnabled: false,
      turnClockSeconds: 120,
      rulesetId: null,
      rulesetName: null,
      teams: [],
      fixtures: [],
      rounds: [],
      ...leagueOverrides,
    };
    const fetchMock = vi.fn((url: string) => {
      if (url.endsWith("/share")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ token }),
        });
      }
      const payload = url.includes("/fixtures/") ? detail : league;
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(payload) });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("shows 'Compartir' to a match participant and copies the absolute watch URL", async () => {
    stubLiveEventSource();
    const fetchMock = stubMatchLeagueAndShare(liveDetail(), { ownerId: "u-owner" });
    renderPlayed();

    const button = await screen.findByRole("button", { name: "Compartir" });
    fireEvent.click(button);

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/watch/tok-abc`);
    expect(fetchMock).toHaveBeenCalledWith("/api/leagues/l1/fixtures/f1/share", {
      method: "POST",
    });
    expect(await screen.findByRole("button", { name: "Copiado" })).toBeTruthy();
  });

  it("shows 'Compartir' to the league owner who is not a participant", async () => {
    vi.mocked(useSession).mockReturnValue({ data: { user: { id: "u-owner" } } } as never);
    stubLiveEventSource();
    stubMatchLeagueAndShare(liveDetail(), { ownerId: "u-owner" });
    renderPlayed();
    expect(await screen.findByRole("button", { name: "Compartir" })).toBeTruthy();
  });

  it("shows 'Compartir' to a developer (live.manage) who is neither participant nor owner", async () => {
    vi.mocked(useSession).mockReturnValue({
      data: { user: { id: "u-dev", role: "developer" } },
    } as never);
    stubLiveEventSource();
    stubMatchLeagueAndShare(liveDetail(), { ownerId: "u-owner" });
    renderPlayed();
    expect(await screen.findByRole("button", { name: "Compartir" })).toBeTruthy();
  });

  it("hides 'Compartir' from a spectator member (no side, no owner, no role)", async () => {
    vi.mocked(useSession).mockReturnValue({ data: { user: { id: "user-spectator" } } } as never);
    stubLiveEventSource();
    stubMatchLeagueAndShare(liveDetail(), { ownerId: "u-owner" });
    renderPlayed();
    await screen.findByText(/Mitad 1 · Turno 3/);
    expect(screen.queryByRole("button", { name: "Compartir" })).toBeNull();
  });

  it("surfaces a copy failure as an alert and never shows 'Copiado'", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    stubLiveEventSource();
    stubMatchLeagueAndShare(liveDetail(), { ownerId: "u-owner" });
    renderPlayed();
    fireEvent.click(await screen.findByRole("button", { name: "Compartir" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("No se pudo copiar el enlace.");
    expect(screen.queryByRole("button", { name: "Copiado" })).toBeNull();
  });

  it("falls back to execCommand when the Clipboard API is unavailable", async () => {
    Reflect.deleteProperty(navigator, "clipboard");
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", {
      value: execCommand,
      configurable: true,
    });
    stubLiveEventSource();
    stubMatchLeagueAndShare(liveDetail(), { ownerId: "u-owner" });
    renderPlayed();

    fireEvent.click(await screen.findByRole("button", { name: "Compartir" }));

    await waitFor(() => expect(execCommand).toHaveBeenCalledWith("copy"));
    expect(writeText).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Copiado" })).toBeTruthy();
    Reflect.deleteProperty(document, "execCommand");
  });
});

describe("MatchView — ready-phase prayer rolls capture (MVT-12/S2)", () => {
  afterEach(() => vi.unstubAllGlobals());

  type PrayerRollsState = { home: number[]; away: number[] } | null;

  /** A `ready` fixture whose HOME coach is the eligible inducement buyer
   *  (budget side "home", viewer u1) with a persisted cart + optional LM-34
   *  `prayerRolls` riding the same live-view path as `inducements`. */
  function readyPrayerDetail(
    overrides: {
      cart?: { id: string; count: number }[];
      prayerRolls?: PrayerRollsState;
    } = {},
  ): MatchDetail {
    const raw = scheduledDetail();
    return {
      ...raw,
      homeTeam: { ...raw.homeTeam, user: { id: "u1", name: "Coach A", avatar: null } },
      awayTeam: { ...raw.awayTeam, user: { id: "u2", name: "Coach B", avatar: null } },
      live: {
        seq: 2,
        status: "ready",
        half: 1,
        turnNumber: 1,
        activeSide: "home",
        homeConsented: true,
        awayConsented: true,
        viewerSide: "home",
        startedAt: null,
        elapsed: 0,
        homeTurnMs: 0,
        awayTurnMs: 0,
        paused: false,
        homeScore: 0,
        awayScore: 0,
        finishedAt: null,
        concedeProposedBy: null,
        mvpNominations: { home: null, away: null },
        resolutionState: {
          home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
          away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
        },
        inducements: { home: overrides.cart ?? [], away: [], done: { home: false, away: true } },
        inducementBudget: { side: "home", budget: 300_000 },
        inducementPlan: {
          higher: "away",
          lowerMustWait: false,
          funds: { kind: "menor", delta: 300_000, rivalSpend: 0, treasuryUsed: 0, potencial: 300_000, spent: 0, restante: 300_000 },
        },
        prayerRolls: overrides.prayerRolls ?? null,
        events: [],
      } as LiveMatchView,
    };
  }

  /** A faithful LM-34 `recordPrayerRolls` 200 response: the fresh view carries
   *  the side's persisted rolls. `/live` POSTs get this view; GETs the detail. */
  function stubPrayerPost(
    detail: MatchDetail,
    response:
      | { ok: true; view: Record<string, unknown> }
      | { ok: false; status: number; error: string },
  ) {
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        /\/live$/.test(url)
          ? response.ok
            ? {
                ok: true,
                status: 200,
                json: () => Promise.resolve({ view: response.view }),
              }
            : {
                ok: false,
                status: response.status,
                json: () => Promise.resolve({ error: response.error }),
              }
          : { ok: true, status: 200, json: () => Promise.resolve(detail) },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  /** The fresh ready view body returned by a successful recordPrayerRolls. */
  function readyViewWith(prayerRolls: PrayerRollsState): Record<string, unknown> {
    return {
      seq: 3,
      status: "ready",
      half: 1,
      turnNumber: 1,
      activeSide: "home",
      homeConsented: true,
      awayConsented: true,
      viewerSide: "home",
      startedAt: null,
      elapsed: 0,
      homeTurnMs: 0,
      awayTurnMs: 0,
      paused: false,
      homeScore: 0,
      awayScore: 0,
      finishedAt: null,
      concedeProposedBy: null,
      mvpNominations: { home: null, away: null },
      resolutionState: {
        home: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
        away: { step: "winnings", fansDone: false, fans: null, mvpConfirmed: false, mvpRolled: false, casualtiesDone: false, journeymenDone: false },
      },
      inducements: { home: [{ id: "prayers-to-nuffle", count: 1 }], away: [], done: { home: false, away: true } },
      prayerRolls,
    };
  }

  it("does NOT render the prayer block when the cart has no prayers-to-nuffle (or count 0)", async () => {
    stubLiveEventSource();
    stubMatch(readyPrayerDetail()); // empty cart.
    renderPlayed();
    expect(await screen.findByTestId("inducement-purchase")).toBeTruthy();
    expect(screen.queryByTestId("prayer-rolls")).toBeNull();
    expect(screen.queryByText(/Tiradas pendientes/)).toBeNull();
    vi.unstubAllGlobals();

    stubLiveEventSource();
    stubMatch(readyPrayerDetail({ cart: [{ id: "prayers-to-nuffle", count: 0 }] }));
    renderPlayed();
    expect(await screen.findByTestId("inducement-purchase")).toBeTruthy();
    expect(screen.queryByTestId("prayer-rolls")).toBeNull();
    expect(screen.queryByText(/Tiradas pendientes/)).toBeNull();
  });

  it("renders the block with 1 purchased prayer and POSTs recordPrayerRolls with the entered face", async () => {
    stubLiveEventSource();
    const fetchMock = stubPrayerPost(
      readyPrayerDetail({ cart: [{ id: "prayers-to-nuffle", count: 1 }] }),
      { ok: true, view: readyViewWith({ home: [11], away: [] }) },
    );
    renderPlayed();

    const panel = await screen.findByTestId("prayer-rolls");
    expect(within(panel).getByText("Plegarias a Nuffle")).toBeTruthy();
    // remaining = count − recorded = 1 − 0.
    expect(within(panel).getByText("Tiradas pendientes: 1")).toBeTruthy();

    fireEvent.change(within(panel).getByRole("spinbutton"), { target: { value: "11" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Aceptar" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const livePost = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/live"));
    expect(livePost).toBeDefined();
    const init = (livePost as unknown[])[1] as { body: string };
    const body = JSON.parse(init.body) as { type: string; side: string; rolls: number[] };
    expect(body).toEqual({ type: "recordPrayerRolls", side: "home", rolls: [11] });
  });

  it("locks with «Tirada registrada» and a disabled input when the rolls are already recorded", async () => {
    stubLiveEventSource();
    stubMatch(
      readyPrayerDetail({
        cart: [{ id: "prayers-to-nuffle", count: 1 }],
        prayerRolls: { home: [11], away: [] },
      }),
    );
    renderPlayed();

    const panel = await screen.findByTestId("prayer-rolls");
    // remaining = 1 − 1 = 0 → locked state.
    expect(within(panel).getByText("Tirada registrada")).toBeTruthy();
    expect((within(panel).getByRole("spinbutton") as HTMLInputElement).disabled).toBe(true);
  });

  it("maps the 409 'Duplicate prayer roll' body inline and keeps the input editable", async () => {
    stubLiveEventSource();
    stubPrayerPost(
      readyPrayerDetail({
        cart: [{ id: "prayers-to-nuffle", count: 2 }],
        prayerRolls: { home: [11], away: [] },
      }),
      { ok: false, status: 409, error: "Duplicate prayer roll" },
    );
    renderPlayed();

    const panel = await screen.findByTestId("prayer-rolls");
    const input = within(panel).getByRole("spinbutton") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "11" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Aceptar" }));

    // The server 409 body is authoritative and maps to its own Spanish message.
    expect(
      (await within(panel).findByText(
        "Esa tirada ya está registrada: las repeticiones se vuelven a tirar.",
      )).textContent,
    ).toContain("Esa tirada ya está registrada");
    // The entered value stays editable after the error.
    expect(input.disabled).toBe(false);
    expect(input.value).toBe("11");
  });

  it("reveals the verbatim blessing for face 11 and locks after a 200", async () => {
    stubLiveEventSource();
    stubPrayerPost(
      readyPrayerDetail({ cart: [{ id: "prayers-to-nuffle", count: 1 }] }),
      { ok: true, view: readyViewWith({ home: [11], away: [] }) },
    );
    renderPlayed();

    const panel = await screen.findByTestId("prayer-rolls");
    fireEvent.change(within(panel).getByRole("spinbutton"), { target: { value: "11" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Aceptar" }));

    // The verbatim name comes from the PRAYERS_OF_NUFFLE model row (never a
    // hardcoded guess): face 11 is an id-bearing (10-13) blessing.
    const blessing11 = PRAYERS_OF_NUFFLE.find((b) => b.roll === 11);
    expect(blessing11?.label).toBeTruthy();
    expect((await within(panel).findByText(blessing11!.label)).textContent).toBe(blessing11!.label);
    // Success locks the block.
    expect(await within(panel).findByText("Tirada registrada")).toBeTruthy();
    expect((within(panel).getByRole("spinbutton") as HTMLInputElement).disabled).toBe(true);
  });
});

/**
 * MVT-12/S3 (threading): the recorded prayer faces (`prayerRolls`, LM-34)
 * derive the per-side `MatchActivePrayers` via `matchActivePrayersFromRolls`
 * and reach the feed's ★SPP markers — «Pase perfecto» (face 10) pays a
 * completed pass ★2 instead of the shared T24 default ★1. Pins BOTH
 * `LiveEventCardsActa` call sites: the live shell (LiveActiveMatch, the
 * SSE-fresh `currentPrayerRolls`) and the finished timeline
 * (`FinishedLiveTimeline`, `live.prayerRolls`).
 */
describe("MatchView — MVT-12/S3: activePrayers threading into the feed's ★SPP marker", () => {
  /** The single completion card's ★SPP tab (`acta-card-spp`). */
  const sppTab = (container: HTMLElement): string | null =>
    container.querySelector("[data-testid='acta-card-spp']")?.textContent ?? null;

  /** The display feed's ONLY rows: a boundary start + one home completion. */
  const completionEvents: LiveMatchView["events"] = [
    { seq: 1, kind: "start", side: null, playerRosterId: null, half: 1, turnNumber: 1, payload: {}, at: 1000 },
    { seq: 5, kind: "completion", side: "home", playerRosterId: "p1", half: 1, turnNumber: 3, payload: {}, at: 2000 },
  ];

  /** A finished live whose ONLY display row carrying a marker is the completion. */
  function finishedCompletion(prayerRolls: LiveMatchView["prayerRolls"]): MatchDetail {
    const detail = finishedLiveDetail();
    detail.live = { ...detail.live!, prayerRolls, events: completionEvents };
    return detail;
  }

  it("finished timeline: face 10 «Pase perfecto» renders ★2 — nothing recorded stays ★1", async () => {
    stubMatch(finishedCompletion({ home: [10], away: [] }));
    const { container, unmount } = renderPlayed();
    await waitFor(() =>
      expect(container.querySelectorAll("[data-testid='live-event-row']").length).toBeGreaterThan(0),
    );
    expect(sppTab(container)).toBe("★2");
    unmount();

    stubMatch(finishedCompletion(null));
    const plain = renderPlayed();
    await waitFor(() =>
      expect(plain.container.querySelectorAll("[data-testid='live-event-row']").length).toBeGreaterThan(0),
    );
    expect(sppTab(plain.container)).toBe("★1");
  });

  it("live shell: the SAME derivation drives the live feed card (face 10 → ★2)", async () => {
    stubLiveEventSource();
    const detail = liveDetail();
    detail.live = { ...detail.live!, prayerRolls: { home: [10], away: [] }, events: completionEvents };
    stubMatch(detail);
    const { container } = renderPlayed();
    await waitFor(() =>
      expect(container.querySelectorAll("[data-testid='live-event-row']").length).toBeGreaterThan(0),
    );
    expect(sppTab(container)).toBe("★2");
  });
});

describe("MatchView — header weather", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("names the weather rolled before kick-off", async () => {
    stubLiveEventSource();
    const detail = liveDetail();
    detail.live = {
      ...detail.live!,
      preMatch: { weatherDice: { home: 1, away: 1 }, kickDice: { home: null, away: null }, kicking: null },
    };
    stubMatch(detail);
    renderPlayed();

    expect(await screen.findByText(/Clima · Calor asfixiante/)).toBeTruthy();
  });
});
