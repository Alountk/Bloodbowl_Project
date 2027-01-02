import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { deriveFixtureStatus } from "@/app/api/leagues/[id]/route";
import { selectHomeMatches, type HomeFixtureInput, type HomeMatchState } from "@/lib/home/matches";
import { computeStandings, type StandingsRow } from "@/lib/standings";
import { isReadyToImprove } from "@/lib/rules/improvements";
import { getRaceById } from "@/features/teams/data/races";
import { computeCoachingCost, computeRosterCostFromPlayers, computeSpendableBalance } from "@/features/teams/roster";
import type { Team } from "@/features/teams/types";

export interface HomeSide {
  teamId: string;
  team: string;
  /** Display name only: an account without one stays anonymous, never its email. */
  coach: string | null;
}

export interface HomeMatch {
  fixtureId: string;
  leagueId: string;
  leagueName: string;
  round: number;
  state: HomeMatchState;
  /** The agreed date, or the proposed one while a proposal is open. */
  date: string | null;
  proposalId: string | null;
  home: HomeSide;
  away: HomeSide;
}

export interface HomeTeam {
  id: string;
  name: string;
  /** Null when the race is not in the catalogue. */
  value: number | null;
  treasury: number | null;
  /** Living players who miss the next match. */
  casualties: number;
  ready: { id: string; name: string; pe: number }[];
}

export interface HomeLeague {
  id: string;
  name: string;
  standings: (StandingsRow & { name: string })[];
  team: HomeTeam | null;
}

export interface HomePayload {
  matches: HomeMatch[];
  /** The started leagues the viewer plays in. */
  leagues: HomeLeague[];
}

/** GET /api/me/home — everything the redesigned home screen needs, scoped to the session. */
export async function GET() {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const leagues = await prisma.league.findMany({
    where: { status: "started", teams: { some: { userId } } },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      teams: { select: { id: true, name: true, userId: true, user: { select: { name: true } } } },
      fixtures: {
        select: {
          id: true,
          round: true,
          scheduledAt: true,
          homeTeamId: true,
          awayTeamId: true,
          winnerId: true,
          homeScore: true,
          awayScore: true,
          result: { select: { id: true } },
          liveMatch: { select: { status: true } },
          proposals: {
            where: { acceptedAt: null, closedAt: null },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { id: true, date: true, userId: true },
          },
        },
      },
    },
  });

  const squads = await prisma.team.findMany({
    where: { userId, leagueId: { in: leagues.map((league) => league.id) } },
    select: {
      id: true,
      name: true,
      leagueId: true,
      raceId: true,
      roster: true,
      coaching: true,
      treasury: true,
      startingTreasury: true,
      players: {
        select: { id: true, name: true, pe: true, alive: true, missNextMatch: true, improvements: true },
      },
    },
  });

  type Row = HomeFixtureInput & { leagueName: string; home: HomeSide; away: HomeSide };
  const mine: Row[] = [];

  const summaries: HomeLeague[] = leagues.map((league) => {
    const teams = new Map(league.teams.map((team) => [team.id, team]));
    const side = (teamId: string): HomeSide => {
      const team = teams.get(teamId);
      return { teamId, team: team?.name ?? "", coach: team?.user.name?.trim() || null };
    };

    for (const fixture of league.fixtures) {
      const owners = [fixture.homeTeamId, fixture.awayTeamId].map((id) => teams.get(id)?.userId);
      if (!owners.includes(userId)) continue;
      const proposal = fixture.proposals[0];
      mine.push({
        id: fixture.id,
        leagueId: league.id,
        leagueName: league.name,
        round: fixture.round,
        scheduledAt: fixture.scheduledAt?.toISOString() ?? null,
        played: deriveFixtureStatus(fixture) === "played",
        liveStatus: fixture.liveMatch?.status ?? null,
        proposal: proposal ? { id: proposal.id, date: proposal.date.toISOString(), userId: proposal.userId } : null,
        home: side(fixture.homeTeamId),
        away: side(fixture.awayTeamId),
      });
    }

    const squad = squads.find((team) => team.leagueId === league.id);
    return {
      id: league.id,
      name: league.name,
      standings: computeStandings(league.fixtures).map((row) => ({ ...row, name: side(row.teamId).team })),
      team: squad ? summariseTeam(squad) : null,
    };
  });

  const matches: HomeMatch[] = selectHomeMatches(mine, userId).map(({ fixture, state }) => {
    const pending = state === "confirm" || state === "waiting";
    return {
      fixtureId: fixture.id,
      leagueId: fixture.leagueId,
      leagueName: fixture.leagueName,
      round: fixture.round,
      state,
      date: pending ? fixture.proposal!.date : fixture.scheduledAt,
      proposalId: pending ? fixture.proposal!.id : null,
      home: fixture.home,
      away: fixture.away,
    };
  });

  return NextResponse.json({ matches, leagues: summaries } satisfies HomePayload);
}

interface Squad {
  id: string;
  name: string;
  raceId: string;
  roster: unknown;
  coaching: unknown;
  treasury: number;
  startingTreasury: number;
  players: {
    id: string;
    name: string;
    pe: number;
    alive: boolean;
    missNextMatch: boolean;
    improvements: unknown;
  }[];
}

function summariseTeam(squad: Squad): HomeTeam {
  const race = getRaceById(squad.raceId);
  const money = {
    startingTreasury: squad.startingTreasury,
    treasury: squad.treasury,
    roster: squad.roster as Team["roster"],
    coaching: squad.coaching as Team["coaching"],
  };
  return {
    id: squad.id,
    name: squad.name,
    value: race ? computeRosterCostFromPlayers(race, money.roster) + computeCoachingCost(race, money.coaching) : null,
    treasury: race ? computeSpendableBalance(money, race) : null,
    casualties: squad.players.filter((player) => player.alive && player.missNextMatch).length,
    ready: squad.players
      .filter((player) =>
        isReadyToImprove({
          pe: player.pe,
          alive: player.alive,
          improvements: Array.isArray(player.improvements) ? player.improvements.length : 0,
        }),
      )
      .map(({ id, name, pe }) => ({ id, name, pe })),
  };
}
