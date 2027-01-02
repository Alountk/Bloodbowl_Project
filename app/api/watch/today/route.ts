import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { ensureShareToken } from "@/lib/watchAccess";

const HOUR = 3_600_000;
/** A live match older than this is treated as abandoned (same bound as the sweep). */
const STALE_LIVE = 8 * HOUR;

export interface PublicMatch {
  fixtureId: string;
  leagueName: string;
  round: number;
  home: string;
  away: string;
  scheduledAt: string | null;
  live: { homeScore: number; awayScore: number; half: number; turnNumber: number } | null;
  /** Opens the existing read-only `/watch/[token]` page. */
  watchToken: string;
}

/**
 * The viewer sends its local midnight. The server cannot know its timezone, so
 * any instant of the last 25 hours is accepted: the listing never reaches further
 * than a day either side of now.
 */
function dayStart(from: string | null, now: number): Date {
  const asked = from ? Date.parse(from) : Number.NaN;
  // A local midnight is always in the past, at most a 25-hour day ago.
  if (asked <= now && now - asked <= 25 * HOUR) return new Date(asked);
  return new Date(new Date(now).setUTCHours(0, 0, 0, 0));
}

/**
 * GET /api/watch/today?from=ISO — PUBLIC (the proxy leaves `/api/watch/*` open).
 * Live and scheduled matches of the leagues whose owner opted in. Team names
 * only: no coach, account or roster data is ever selected.
 */
export async function GET(req: Request) {
  const session = await auth();
  const viewerId = session?.user?.id;
  const now = Date.now();
  const start = dayStart(new URL(req.url).searchParams.get("from"), now);

  const rows = await prisma.fixture.findMany({
    where: {
      league: { status: "started", publicMatches: true },
      homeScore: null,
      awayScore: null,
      winnerId: null,
      OR: [
        { liveMatch: { is: { status: "live", startedAt: { gte: new Date(now - STALE_LIVE) } } } },
        {
          scheduledAt: { gte: start, lt: new Date(start.getTime() + 24 * HOUR) },
          NOT: { liveMatch: { is: { status: "finished" } } },
        },
      ],
      ...(viewerId
        ? { AND: [{ homeTeam: { userId: { not: viewerId } } }, { awayTeam: { userId: { not: viewerId } } }] }
        : {}),
    },
    orderBy: { scheduledAt: "asc" },
    // Generous: the live-first sort happens after the read, so the cap must not bite first.
    take: 200,
    select: {
      id: true,
      round: true,
      scheduledAt: true,
      shareToken: true,
      league: { select: { name: true } },
      homeTeam: { select: { name: true } },
      awayTeam: { select: { name: true } },
      liveMatch: { select: { status: true, startedAt: true, homeScore: true, awayScore: true, half: true, turnNumber: true } },
    },
  });

  // Still "live" past the sweep's bound means abandoned: do not advertise it.
  const current = rows.filter(
    ({ liveMatch }) =>
      liveMatch?.status !== "live" || (liveMatch.startedAt?.getTime() ?? 0) >= now - STALE_LIVE,
  );

  const matches: PublicMatch[] = await Promise.all(
    current.map(async (row) => {
      const live = row.liveMatch?.status === "live" ? row.liveMatch : null;
      return {
        fixtureId: row.id,
        leagueName: row.league.name,
        round: row.round,
        home: row.homeTeam.name,
        away: row.awayTeam.name,
        scheduledAt: row.scheduledAt?.toISOString() ?? null,
        live: live
          ? { homeScore: live.homeScore, awayScore: live.awayScore, half: live.half, turnNumber: live.turnNumber }
          : null,
        // Minted once and never rotated, exactly like the "share" button does.
        watchToken: row.shareToken ?? (await ensureShareToken(row.id, { prisma, randomBytes })),
      };
    }),
  );
  matches.sort((a, b) => Number(b.live !== null) - Number(a.live !== null));

  return NextResponse.json({ matches });
}
