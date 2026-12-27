import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/devGuard";

/**
 * POST /api/leagues/[id]/fixtures/[fixtureId]/flow  { "version": 1 }
 * The way back: moves one live match to the previous flow. Only downgrades, so
 * a match never enters the new flow halfway through. Open screens pick it up on
 * reload. Allowed for the league owner or a `live.manage` holder.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; fixtureId: string }> },
) {
  const { id, fixtureId } = await params;
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const fixture = await prisma.fixture.findFirst({
    where: { id: fixtureId, leagueId: id },
    select: {
      league: { select: { ownerId: true, teams: { select: { userId: true } } } },
      liveMatch: { select: { id: true } },
    },
  });
  if (!fixture) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (fixture.league.ownerId !== userId) {
    const guard = await requirePermission("live.manage");
    if (!guard.ok) {
      if (guard.status === 401) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
      const isMember = fixture.league.teams.some((team) => team.userId === userId);
      return NextResponse.json(
        { error: isMember ? "Forbidden" : "Not found" },
        { status: isMember ? 403 : 404 },
      );
    }
  }

  const body = (await req.json().catch(() => null)) as { version?: unknown } | null;
  if (body?.version !== 1) {
    return NextResponse.json({ error: "Only version 1 can be set" }, { status: 400 });
  }
  if (!fixture.liveMatch) {
    return NextResponse.json({ error: "No live match" }, { status: 409 });
  }

  await prisma.liveMatch.updateMany({ where: { fixtureId }, data: { flowVersion: 1 } });
  return NextResponse.json({ ok: true });
}
