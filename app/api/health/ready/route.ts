import { NextResponse } from "next/server";
import { logError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

/**
 * Readiness: the app answers AND can reach its database. Used by the container
 * health check. `/api/health` stays database-free because the deploy waits on it
 * for the new build's identity.
 *
 * Anonymous by design (see `isPublicApiPath`): the body never carries the error.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    await prisma.$queryRaw`SELECT 1`;
    return NextResponse.json({ status: "ok" }, { headers });
  } catch (error) {
    logError("health.ready.failed", error);
    return NextResponse.json({ status: "unavailable" }, { status: 503, headers });
  }
}
