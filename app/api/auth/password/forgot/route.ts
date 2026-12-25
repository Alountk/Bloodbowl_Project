import { after, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { notifyPasswordReset } from "@/lib/mail/notify";
import { RESET_TOKEN_TTL_MS } from "@/lib/passwordReset";
import { AUTH_RATE_LIMITS, clientIp, rateLimit, resetRateLimits, tooManyRequests } from "@/lib/rateLimit";
import { generateLinkToken, hashVerificationValue } from "@/lib/verification";
import { readEmail } from "@/lib/verificationServer";

/**
 * POST /api/auth/password/forgot — mail a reset link. Sessionless. Known and
 * unknown addresses get the same `200 { ok: true }`, both throttles run before
 * the lookup, and the lookup, write and mail all happen after the response, so
 * neither the body nor the timing reveals which accounts exist.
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
  if (!caller.ok) {
    // Nothing was sent: give the address its slot back, or an exhausted caller
    // could keep the real owner locked out.
    resetRateLimits(`forgot:${email}`);
    return tooManyRequests(caller.retryAfterMs);
  }

  after(() => sendResetLink(email));
  return NextResponse.json({ ok: true });
}

async function sendResetLink(email: string): Promise<void> {
  try {
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, locale: true, passwordResetTokenHash: true, passwordResetExpiresAt: true },
    });
    if (!user) return;

    const token = generateLinkToken();
    const tokenHash = hashVerificationValue(token, email);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
      },
    });

    const outcome = await notifyPasswordReset({
      userId: user.id,
      email,
      locale: user.locale,
      token,
    });
    // The new link never left: keep the one already in the coach's inbox alive.
    if (outcome === "failed") {
      await prisma.user.updateMany({
        where: { id: user.id, passwordResetTokenHash: tokenHash },
        data: {
          passwordResetTokenHash: user.passwordResetTokenHash,
          passwordResetExpiresAt: user.passwordResetExpiresAt,
        },
      });
    }
  } catch (error) {
    logError("mail.passwordReset.failed", error, {});
  }
}
