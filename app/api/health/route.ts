import { NextResponse } from "next/server";

/**
 * Public liveness and build identity, so a deploy can be checked from outside.
 *
 * Anonymous by design (see `isPublicApiPath`): it reports only the build stamped
 * into the image and never touches the database or other environment values.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json(
    {
      status: "ok",
      version: process.env.APP_VERSION || "dev",
      sha: process.env.APP_SHA || "local",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
