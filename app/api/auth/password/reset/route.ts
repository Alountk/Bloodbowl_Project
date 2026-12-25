import { NextResponse } from "next/server";
import { hash } from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { isPasswordAcceptable, PASSWORD_SALT_ROUNDS, WEAK_NEW_PASSWORD_CODE } from "@/lib/password";
import { INVALID_RESET_LINK_CODE } from "@/lib/passwordReset";
import { AUTH_RATE_LIMITS, clientIp, rateLimit, resetRateLimits, tooManyRequests } from "@/lib/rateLimit";
import { hashVerificationValue } from "@/lib/verification";
import { readEmail, secretMatches } from "@/lib/verificationServer";

/** One answer for unknown address, wrong token, expired and already used. */
function invalidLink(): Response {
  return NextResponse.json(
    { error: "Invalid or expired reset link", code: INVALID_RESET_LINK_CODE },
    { status: 400 },
  );
}

/**
 * POST /api/auth/password/reset — `{ email, token, password }`. Sessionless:
 * holding the mailed token is the proof. Success consumes the link, ends every
 * open session and verifies a pending address.
 */
export async function POST(req: Request) {
  let body: { email?: unknown; token?: unknown; password?: unknown } | null;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  const email = readEmail(body?.email);
  const token = body?.token;
  const password = body?.password;
  if (email === null || typeof token !== "string") return invalidLink();
  if (typeof password !== "string" || !isPasswordAcceptable(password)) {
    return NextResponse.json(
      { error: "Password does not meet the length rule", code: WEAK_NEW_PASSWORD_CODE },
      { status: 400 },
    );
  }

  const { reset } = AUTH_RATE_LIMITS;
  const gate = rateLimit(`reset-ip:${clientIp(req)}`, reset.limit, reset.windowMs);
  if (!gate.ok) return tooManyRequests(gate.retryAfterMs);

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      emailVerifiedAt: true,
      passwordResetTokenHash: true,
      passwordResetExpiresAt: true,
    },
  });
  if (
    !user ||
    !secretMatches(user.passwordResetTokenHash, user.passwordResetExpiresAt, token, email)
  ) {
    return invalidLink();
  }

  const passwordHash = await hash(password, PASSWORD_SALT_ROUNDS);
  // Conditional on the hash, so two concurrent submits cannot both use it.
  const { count } = await prisma.user.updateMany({
    where: { id: user.id, passwordResetTokenHash: hashVerificationValue(token, email) },
    data: {
      passwordHash,
      sessionVersion: { increment: 1 },
      passwordResetTokenHash: null,
      passwordResetExpiresAt: null,
      ...(user.emailVerifiedAt === null && {
        emailVerifiedAt: new Date(),
        emailVerificationCodeHash: null,
        emailVerificationCodeExpiresAt: null,
        emailVerificationTokenHash: null,
        emailVerificationTokenExpiresAt: null,
      }),
    },
  });
  if (count === 0) return invalidLink();

  // A coach who locked themselves out guessing can sign in right away.
  resetRateLimits(`login:${email}`);
  return NextResponse.json({ ok: true });
}
