/** Which of the viewer's matches the home screen lists, and in what state. */

export type HomeMatchState = "live" | "confirm" | "pickDate" | "teams" | "waiting" | "report";

export interface HomeFixtureInput {
  id: string;
  leagueId: string;
  round: number;
  scheduledAt: string | null;
  played: boolean;
  liveStatus: string | null;
  /** The active (neither accepted nor closed) date proposal. */
  proposal: { id: string; date: string; userId: string } | null;
}

/** Most urgent first. */
const URGENCY: HomeMatchState[] = ["live", "confirm", "pickDate", "teams", "waiting", "report"];

export function matchState(fixture: HomeFixtureInput, viewerId: string): HomeMatchState {
  if (fixture.played) return "report";
  if (fixture.liveStatus === "live") return "live";
  if (fixture.proposal) return fixture.proposal.userId === viewerId ? "waiting" : "confirm";
  return fixture.scheduledAt ? "teams" : "pickDate";
}

/** Per league: the next unplayed match, any live or proposed one, and the last played. */
export function selectHomeMatches<F extends HomeFixtureInput>(
  fixtures: readonly F[],
  viewerId: string,
): { fixture: F; state: HomeMatchState }[] {
  const byLeague = new Map<string, F[]>();
  for (const fixture of [...fixtures].sort((a, b) => a.round - b.round || a.id.localeCompare(b.id))) {
    byLeague.set(fixture.leagueId, [...(byLeague.get(fixture.leagueId) ?? []), fixture]);
  }

  const picked: F[] = [];
  for (const rows of byLeague.values()) {
    const open = rows.filter((row) => !row.played);
    picked.push(...open.filter((row, index) => index === 0 || row.proposal || row.liveStatus === "live"));
    const last = rows.filter((row) => row.played).at(-1);
    if (last) picked.push(last);
  }

  const when = (fixture: F) => fixture.scheduledAt ?? fixture.proposal?.date ?? "9999";
  return picked
    .map((fixture) => ({ fixture, state: matchState(fixture, viewerId) }))
    .sort(
      (a, b) =>
        URGENCY.indexOf(a.state) - URGENCY.indexOf(b.state) ||
        when(a.fixture).localeCompare(when(b.fixture)) ||
        a.fixture.round - b.fixture.round,
    );
}
