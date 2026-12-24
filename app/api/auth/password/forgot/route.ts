import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { notifyPasswordReset } from "@/lib/mail/notify";
import { RESET_TOKEN_TTL_MS } from "@/lib/passwordReset";
import { AUTH_RATE_LIMITS, clientIp, rateLimit, tooManyRequests } from "@/lib/rateLimit";
import { generateLinkToken, hashVerificationValue } from "@/lib/verification";
import { readEmail } from "@/lib/verificationServer";

/**
 * POST /api/auth/password/forgot — mail a reset link. Sessionless. Known and
 * unknown addresses get the same `200 { ok: true }`, and both throttles run
 * before the lookup, so the route does not reveal which accounts exist.
 */
export async function POST(req: Request) {
  let body: { email?: unknown } | null;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  const email = readEmail(body?.email);
  if (email === null) {
    return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
  }

  // Address first: a refusal here sends no mail, so it must not use up the
  // caller's hourly budget.
  const { forgot, forgotIp } = AUTH_RATE_LIMITS;
  const cooldown = rateLimit(`forgot:${email}`, forgot.limit, forgot.windowMs);
  if (!cooldown.ok) return tooManyRequests(cooldown.retryAfterMs);
  const caller = rateLimit(`forgot-ip:${clientIp(req)}`, forgotIp.limit, forgotIp.windowMs);
  if (!caller.ok) return tooManyRequests(caller.retryAfterMs);

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, locale: true },
  });
  if (!user) return NextResponse.json({ ok: true });

  const token = generateLinkToken();
  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordResetTokenHash: hashVerificationValue(token, email),
      passwordResetExpiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
    },
  });

  try {
    await notifyPasswordReset({ userId: user.id, email, locale: user.locale, token });
  } catch (error) {
    logError("mail.passwordReset.failed", error, { userId: user.id });
  }

  return NextResponse.json({ ok: true });
}
