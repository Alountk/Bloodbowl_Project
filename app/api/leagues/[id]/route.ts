import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getDbRole, resolveLeagueAccess } from "@/lib/leagueAccess";
import { requirePermission } from "@/lib/devGuard";
import { rulesetToDto } from "@/lib/rulesets";
import { attachPeToTeams } from "@/lib/players";
import { liveHub } from "@/lib/liveHub";
import { expireStaleLiveMatches } from "@/lib/liveStore";
import type { FixtureLiveLite, FixtureStatus } from "@/features/leagues/api";

/** The scheduling/result fields a fixture derives its lifecycle status from. */
export interface FixtureStatusInput {
  scheduledAt?: Date | string | null;
  winnerId?: string | null;
  homeScore?: number | null;
  awayScore?: number | null;
  result?: unknown;
}

/**
 * Pure: derives a fixture's lifecycle status from its scheduling and result
 * fields.
 *
 * A fixture is `played` when a result has been recorded — scored via the result
 * route or a walkover (both write home/away scores) or when a persisted result
 * record is present. `scheduledAt` alone only schedules; `winnerId` alone is
 * display-only and no longer marks a match played (winnerId is derived from the
 * scores when a result loads). League-season delta: `played ⇔ scores present ∥
 * result present`.
 */
export function deriveFixtureStatus(fixture: FixtureStatusInput): FixtureStatus {
  if (fixture.homeScore != null || fixture.awayScore != null) return "played";
  // Forward-compat: a persisted result record marks the match played even if a
  // legacy row has no raw score on the fixture (result route always writes both).
  if (fixture.result) return "played";
  if (fixture.scheduledAt) return "scheduled";
  return "pending";
}

/** A raw Prisma fixture with the nested data the detail GET needs to enrich. */
interface FixtureWithMatchday {
  id: string;
  leagueId: string;
  round: number;
  homeTeamId: string;
  awayTeamId: string;
  createdAt: Date | string;
  scheduledAt: Date | string | null;
  winnerId: string | null;
  homeScore?: number | null;
  awayScore?: number | null;
  result?: unknown;
  homeTeam?: { user?: { id: string; name: string | null; avatar?: string | null } | null } | null;
  awayTeam?: { user?: { id: string; name: string | null; avatar?: string | null } | null } | null;
  proposals?: unknown[];
  /** The nested LiveMatch row (card-lite select) when the fixture has one. */
  liveMatch?: FixtureLiveLite | null;
  [key: string]: unknown;
}

/** Owner shape embedded on an enriched fixture. `avatar` is optional so a
 * user row without one (or an unresolvable nested user) enriches cleanly to an
 * owner with no avatar — MatchCard then shows nothing beside the name. */
export interface FixtureOwnerRef {
  id: string;
  name: string | null;
  avatar?: string | null;
}

/**
 * Pure: enriches a raw Prisma fixture (with nested homeTeam/awayTeam user and
 * proposals) into the shape the client expects — derived status, resolved
 * owner names, and its proposal history. Defensive: anything missing becomes
 * null/empty so plain fixture rows (no nested data) still enrich cleanly.
 */
export function enrichFixture(fixture: FixtureWithMatchday): FixtureWithMatchday & {
  status: FixtureStatus;
  homeOwner: FixtureOwnerRef | null;
  awayOwner: FixtureOwnerRef | null;
  proposals: unknown[];
  live: FixtureLiveLite | null;
} {
  const homeUser = fixture.homeTeam?.user ?? null;
  const awayUser = fixture.awayTeam?.user ?? null;
  return {
    ...fixture,
    status: deriveFixtureStatus(fixture),
    homeOwner: homeUser
      ? { id: homeUser.id, name: homeUser.name, avatar: homeUser.avatar ?? null }
      : null,
    awayOwner: awayUser
      ? { id: awayUser.id, name: awayUser.name, avatar: awayUser.avatar ?? null }
      : null,
    proposals: Array.isArray(fixture.proposals) ? fixture.proposals : [],
    // The card-lite live snapshot (MV-5): null when the fixture has no LiveMatch.
    live: fixture.liveMatch
      ? {
          status: fixture.liveMatch.status,
          homeScore: fixture.liveMatch.homeScore,
          awayScore: fixture.liveMatch.awayScore,
          half: fixture.liveMatch.half,
          turnNumber: fixture.liveMatch.turnNumber,
        }
      : null,
  };
}

/**
 * Pure: groups fixtures by round and computes each round's `complete` flag.
 * A round is complete only when EVERY fixture in it derives `played` (has a
 * recorded result — scores present or a result record). winnerId alone never
 * completes a round (league-season delta).
 */
export function buildRoundsWithCompletion(
  fixtures: (FixtureStatusInput & { id: string; round: number })[],
): { round: number; fixtures: string[]; complete: boolean }[] {
  const grouped = new Map<number, typeof fixtures>();
  for (const fixture of fixtures) {
    const list = grouped.get(fixture.round) ?? [];
    list.push(fixture);
    grouped.set(fixture.round, list);
  }
  return Array.from(grouped.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([round, list]) => ({
      round,
      fixtures: list.map((f) => f.id),
      complete: list.every((f) => deriveFixtureStatus(f) === "played"),
    }));
}

/**
 * GET /api/leagues/[id]
 * Returns a league together with its non-archived member teams, the owner's
 * name, and (when started) the season fixtures grouped by round (each fixture
 * carries its jornada `round` with labeled home/away teams).
 *
 * Visibility: an OPEN league is readable by any authenticated user; a STARTED
 * league is readable only by its owner, a current member, or a `leagues.manage`
 * holder (a FINISHED league keeps the same shield — its fixtures and champion
 * stay member-visible). A foreign non-member requesting a started/finished
 * league gets 404 (no existence/status leak), and a nonexistent id returns 404.
 * The response carries a server-computed `canManage` flag (owner or privileged)
 * so the client never authorizes (LAC-3/LAC-5).
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // LMR-3: lazily auto-close any abandoned (>8h) live match in this league
  // BEFORE reading fixtures, so the served fixtures/rounds are never stale. The
  // sweep is seq-guarded and idempotent; a failure must not break the read.
  try {
    await expireStaleLiveMatches({ prisma, hub: liveHub }, { leagueId: id });
  } catch {
    // Transparent maintenance — the next GET retries.
  }

  const league = await prisma.league.findFirst({
    where: { id },
    include: {
      owner: { select: { id: true, name: true } },
      // RAU-52/56: the league's FULL ruleset — the badge uses the name, and the
      // create-team-on-join wizard needs races/treasury/min-max/TV cap to
      // preconfigure the form (the server still enforces them on POST).
      ruleset: true,
      teams: {
        where: { archivedAt: null },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!league) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // LAC-2: resolve the caller's relationship to the league ONCE (owner first,
  // then a `leagues.manage` holder). The DB role is authoritative — never the
  // JWT snapshot.
  const isMember = league.teams.some((team) => team.userId === userId);
  const role = await getDbRole(userId);
  const access = resolveLeagueAccess({
    userId,
    role,
    ownerId: league.ownerId,
    isMember,
  });

  // Started/finished league: owner/member/privileged only — a foreign plain
  // user still gets 404 (no existence/status leak).
  if (
    (league.status === "started" || league.status === "finished") &&
    access === "foreign"
  ) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Owner-equivalent management: the owner or a `leagues.manage` holder.
  const canManage = access === "owner" || access === "privileged";

  const fixtures =
    league.status === "started" || league.status === "finished"
      ? await prisma.fixture.findMany({
          where: { leagueId: id },
          orderBy: [{ round: "asc" }, { createdAt: "asc" }],
          include: {
            homeTeam: { select: { id: true, user: { select: { id: true, name: true, avatar: true } } } },
            awayTeam: { select: { id: true, user: { select: { id: true, name: true, avatar: true } } } },
            proposals: { orderBy: { createdAt: "desc" } },
            // Card-lite live snapshot (LM-lite): the Jornadas EN VIVO badge + live
            // score need only these fields (the full DTO is served by the fixture GET).
            liveMatch: { select: { status: true, homeScore: true, awayScore: true, half: true, turnNumber: true } },
          },
        })
      : [];

  const { owner, ruleset, teams, ...rest } = league;
  // RAU-14: member rosters carry their Player `pe` so the member list can show
  // each team's experience at a glance.
  const teamsWithPe = await attachPeToTeams(teams);
  return NextResponse.json({
    ...rest,
    status: rest.status,
    ownerName: owner?.name ?? null,
    rulesetName: ruleset?.name ?? null,
    ruleset: ruleset ? rulesetToDto(ruleset) : null,
    teams: teamsWithPe,
    fixtures: fixtures.map((fixture) => enrichFixture(fixture as FixtureWithMatchday)),
    rounds: buildRoundsWithCompletion(fixtures as never),
    canManage,
  });
}

/**
 * PATCH /api/leagues/[id] `{ publicMatches }` — the league's only editable
 * setting. Same authority as DELETE: the owner or a `leagues.manage` holder;
 * anyone else gets the 404 a missing league gets.
 */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const league = await prisma.league.findFirst({ where: { id }, select: { id: true, ownerId: true } });
  if (!league || (league.ownerId !== userId && !(await requirePermission("leagues.manage")).ok)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const body = (await req.json().catch(() => null)) as { publicMatches?: unknown } | null;
  if (typeof body?.publicMatches !== "boolean") {
    return NextResponse.json({ error: "publicMatches must be a boolean" }, { status: 400 });
  }
  await prisma.league.update({ where: { id }, data: { publicMatches: body.publicMatches } });
  return NextResponse.json({ publicMatches: body.publicMatches });
}

/**
 * DELETE /api/leagues/[id]
 * Deletes an OPEN league, clearing each member team's `leagueId` (SetNull)
 * BEFORE the league row is removed so teams survive. The league owner or a
 * `leagues.manage` holder (developer/admin) may delete it. A STARTED (or
 * FINISHED) league is immutable: DELETE returns 409 and performs no mutation
 * (teams and fixtures remain). A foreign league id returns 404 for a plain
 * user — the privileged 403 is mapped to 404 so nothing leaks.
 */
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Look up by id only (no owner scope) so the owner AND a `leagues.manage`
  // holder can act; a missing id → 404 (no existence leak).
  const league = await prisma.league.findFirst({ where: { id } });
  if (!league) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Owner-first: the owner may always delete. Otherwise the caller needs
  // `leagues.manage` (developer/admin). Its failure is mapped to 404 so a plain
  // user (or member) cannot tell a foreign league from a missing one. This runs
  // BEFORE the lifecycle guard so a foreign STARTED league never leaks its
  // status to a plain user (today's 404 is preserved).
  if (league.ownerId !== userId) {
    const guard = await requirePermission("leagues.manage");
    if (!guard.ok) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
  }

  if (league.status === "started" || league.status === "finished") {
    return NextResponse.json(
      { error: "A started league cannot be deleted" },
      { status: 409 },
    );
  }

  // Clear membership before deleting the league so member teams survive.
  await prisma.team.updateMany({
    where: { leagueId: id },
    data: { leagueId: null },
  });
  await prisma.league.delete({ where: { id } });
  return new NextResponse(null, { status: 204 });
}
