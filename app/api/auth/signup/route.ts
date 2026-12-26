import { NextResponse } from "next/server";
import { hash } from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { isValidEmail, normalizeEmail } from "@/lib/email";
import { isPasswordAcceptable, PASSWORD_SALT_ROUNDS } from "@/lib/password";
import { isLocale } from "@/lib/i18n/serverLocale";
import { isAuthEnabled } from "@/lib/auth-mode";
import { logError } from "@/lib/logger";
import { notifyAccountExists, notifyEmailVerification } from "@/lib/mail/notify";
import { newVerificationSecrets } from "@/lib/verification";
import {
  AUTH_RATE_LIMITS,
  clientIp,
  rateLimit,
  tooManyRequests,
} from "@/lib/rateLimit";

/** Same bound the player-rename route uses — names stay display-sized. */
const MAX_NAME_LENGTH = 50;

/**
 * RAU-58: the account starts in the language the user was browsing in. The
 * client's I18nProvider persists the resolved locale to the `bb-locale` cookie
 * on first render, so by the time the signup form is submitted the cookie
 * reflects the browser preference. Fall back to the DB default (es) when the
 * cookie is absent/invalid.
 */
function readSignupLocale(req: Request): "es" | "en" | undefined {
  const header = req.headers.get("cookie") ?? "";
  const value = header
    .split("; ")
    .find((part) => part.startsWith("bb-locale="))
    ?.split("=")[1];
  return isLocale(value) ? value : undefined;
}

/** The one success body, for a new and an already-registered address alike. */
function signupAccepted(email: string): Response {
  return NextResponse.json({ email, verifyRequired: isAuthEnabled() }, { status: 201 });
}

interface DuplicateSignup {
  email: string;
  passwordHash: string;
  name: string;
  locale: "es" | "en" | undefined;
}

/**
 * The address is taken. A VERIFIED account is left alone and its owner gets a
 * notice. An unverified one has no proven owner, so the latest signup takes it
 * over: otherwise whoever registered the address first would have their password
 * activated by the code the real owner types. Activation also requires that
 * password, so a later signup by someone else can delay the owner, not get in.
 * A takeover is throttled per address as a whole (write and mail), so it cannot
 * flood the inbox or void a code without sending the next one. Never changes the
 * response.
 */
async function handleTakenEmail(signup: DuplicateSignup): Promise<void> {
  const { email, passwordHash, name, locale } = signup;
  try {
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, locale: true, emailVerifiedAt: true },
    });
    if (!user) return;

    if (user.emailVerifiedAt === null) {
      const { limit, windowMs } = AUTH_RATE_LIMITS.resend;
      if (!rateLimit(`signup-takeover:${email}`, limit, windowMs).ok) return;
      const secrets = newVerificationSecrets(email);
      // Guarded on still-unverified, so a concurrent activation wins.
      const { count } = await prisma.user.updateMany({
        where: { id: user.id, emailVerifiedAt: null },
        data: { passwordHash, locale, name: name || null, ...secrets.data },
      });
      if (count === 1) {
        await notifyEmailVerification({
          userId: user.id,
          email,
          locale: locale ?? user.locale,
          code: secrets.code,
          token: secrets.token,
        });
        return;
      }
    }

    const { limit, windowMs } = AUTH_RATE_LIMITS.signupExists;
    if (!rateLimit(`signup-exists:${email}`, limit, windowMs).ok) return;
    await notifyAccountExists({ userId: user.id, email, locale: user.locale });
  } catch (error) {
    logError("signup.takenEmail.failed", error);
  }
}

/**
 * POST /api/auth/signup
 *
 * Body: `{ email, password, name? }`. Validates input, hashes the password with
 * bcryptjs, and persists a new User (locale captured from the `bb-locale`
 * cookie so the account inherits the signup language). Returns 201 with
 * `{ email, verifyRequired }`, or 400 on invalid input. The client does NOT
 * sign in afterwards (issue #197): in auth mode it asks for the mailed code
 * first; in local mode `verifyRequired: false` sends it straight home.
 *
 * NO-ENUMERATION: an already-registered address gets the same 201 and body (see
 * `handleTakenEmail`). Signing in afterwards still behaves differently for a new
 * and a verified address, which is inherent to choosing the password at signup.
 */
export async function POST(req: Request) {
  let body: { email?: string; password?: string; name?: string };
  try {
    body = (await req.json()) as { email?: string; password?: string; name?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const email = normalizeEmail(body.email);
  const password = body.password ?? "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const locale = readSignupLocale(req);

  // Abuse control: burst signups from one IP before any bcrypt work.
  const gate = rateLimit(
    `signup:${clientIp(req)}`,
    AUTH_RATE_LIMITS.signup.limit,
    AUTH_RATE_LIMITS.signup.windowMs,
  );
  if (!gate.ok) {
    return tooManyRequests(gate.retryAfterMs);
  }

  if (
    !isValidEmail(email) ||
    !isPasswordAcceptable(password) ||
    name.length > MAX_NAME_LENGTH
  ) {
    return NextResponse.json(
      {
        error:
          "A valid email, a password of 8-128 characters, and a name of at most 50 characters are required",
      },
      { status: 400 },
    );
  }

  const passwordHash = await hash(password, PASSWORD_SALT_ROUNDS);

  try {
    // Secrets are generated BEFORE the insert and stored (hashed) IN the
    // insert, so a row never exists without its mail having been queued in
    // the same request.
    const secrets = newVerificationSecrets(email);
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash,
        locale,
        ...(name ? { name } : {}),
        ...secrets.data,
      },
      select: { id: true, email: true, locale: true },
    });

    // Best-effort by contract: notifyEmailVerification NEVER throws, and the
    // extra guard mirrors the propose route — a mail problem must not change
    // the 201 (sendMail resolves false instead of rejecting).
    try {
      await notifyEmailVerification({
        userId: user.id,
        email: user.email,
        locale: user.locale,
        code: secrets.code,
        token: secrets.token,
      });
    } catch (error) {
      logError("mail.verification.failed", error, { userId: user.id });
    }

    return signupAccepted(email);
  } catch (error) {
    const isDuplicate = (error as { code?: string }).code === "P2002";
    if (isDuplicate) {
      await handleTakenEmail({ email, passwordHash, name, locale });
      return signupAccepted(email);
    }
    return NextResponse.json({ error: "Signup failed" }, { status: 500 });
  }
}
