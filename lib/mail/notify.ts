import { prisma } from "@/lib/prisma";
import { isAuthEnabled } from "@/lib/auth-mode";
import { logError, logger } from "@/lib/logger";
import { sendMail, type MailOutcome } from "./index";
import {
  accountExistsMail,
  dateProposedMail,
  passwordResetMail,
  verificationMail,
} from "./templates";

export interface NotifyDateProposedParams {
  leagueName: string;
  homeTeam: { name: string; userId: string };
  awayTeam: { name: string; userId: string };
  proposerUserId: string;
  date: Date;
  leagueId: string;
  fixtureId: string;
}

/** One counterpart owner plus the opponent name to show them. */
interface Recipient {
  userId: string;
  opponentTeam: string;
}

/**
 * Base URL for the league link. The repo has no public-base env var yet, so
 * `APP_URL` is the contract; when unset the link stays relative (`/leagues/x`)
 * and the mail client resolves it against the webmail origin. No trailing
 * slash, so the join cannot produce `//leagues`.
 */
function leagueUrl(leagueId: string): string {
  const base = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  return `${base}/leagues/${leagueId}`;
}

/**
 * Activation link for the verification mail: `${APP_URL}/verify?token=…&email=…`
 * with trailing slashes stripped (the `leagueUrl` rule above). The email rides
 * in the link on purpose: both stored hashes are domain-separated by the
 * address (`sha256(secret + ":" + email)`), so the verify screen must POST the
 * pair back — the token alone cannot be looked up. Neither value is secret to
 * the recipient; they arrive in the same mailbox.
 */
function verificationUrl(token: string, email: string): string {
  const base = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  const query = `token=${encodeURIComponent(token)}&email=${encodeURIComponent(email)}`;
  return `${base}/verify?${query}`;
}

/**
 * Writes the delivery claim for one notification, honestly by outcome:
 *
 * - `delivered` → `<event>.sent` (info): a real provider accepted it.
 * - `printed` → NOTHING was delivered (console transport only). With
 *   `AUTH_MODE=auth` that is a WARN — `<event>.notDelivered`: signup/resend
 *   just told the user to watch an inbox that will never receive the code, so
 *   a default compose deploy with no `RESEND_API_KEY` must be visible as a
 *   failure, not as success. With `AUTH_MODE=local` printing IS the intended
 *   sink (tests and anonymous browsing run credential-free), so it stays
 *   informational as `<event>.printed`.
 * - `failed` → no claim line here: `sendMail` already logged `mail.failed`.
 *
 * Reserving `.sent` for real delivery is the whole point of this helper: the
 * outcome must never be indistinguishable between a delivered mail and a line
 * printed to stdout.
 */
function logMailOutcome(
  event: string,
  outcome: MailOutcome,
  fields: Record<string, unknown>,
): void {
  if (outcome === "delivered") {
    logger.info(`${event}.sent`, fields);
  } else if (outcome === "printed") {
    const printed = { ...fields, transport: "console" };
    if (isAuthEnabled()) {
      logger.warn(`${event}.notDelivered`, {
        ...printed,
        reason: "no mail provider configured (set RESEND_API_KEY and MAIL_FROM)",
      });
    } else {
      logger.info(`${event}.printed`, printed);
    }
  }
}

/**
 * Notifies the counterpart coach (or coaches) that a match date was proposed.
 *
 * Best-effort by contract: it NEVER throws, so a mail outage cannot turn a
 * successful negotiation into a failed request. Recipients are every owner of
 * the two teams who is not the proposer — normally exactly one counterpart, but
 * a privileged non-participant who proposes produces two.
 *
 * The recipient's email is never logged (the logger does not redact it); logs
 * carry `userId` only.
 */
export async function notifyDateProposed(
  params: NotifyDateProposedParams,
): Promise<void> {
  try {
    const recipients: Recipient[] = [];
    const seen = new Set<string>();
    const add = (userId: string, opponentTeam: string) => {
      if (userId === params.proposerUserId || seen.has(userId)) return;
      seen.add(userId);
      recipients.push({ userId, opponentTeam });
    };
    // Each owner's opponent is the OTHER team in the fixture.
    add(params.homeTeam.userId, params.awayTeam.name);
    add(params.awayTeam.userId, params.homeTeam.name);
    if (recipients.length === 0) return;

    // The proposer's display name is not part of the route payload, so it is
    // loaded once here (the template needs a human-readable sender).
    const proposer = await prisma.user.findUnique({
      where: { id: params.proposerUserId },
      select: { name: true },
    });
    const proposerName = proposer?.name ?? "";

    for (const recipient of recipients) {
      const user = await prisma.user.findUnique({
        where: { id: recipient.userId },
        select: { email: true, name: true, locale: true },
      });
      // A user without an email cannot be reached — skip rather than fail.
      if (!user?.email) continue;

      const outcome = await sendMail(
        dateProposedMail({
          to: user.email,
          locale: user.locale,
          leagueName: params.leagueName,
          proposerName,
          opponentTeam: recipient.opponentTeam,
          date: params.date,
          url: leagueUrl(params.leagueId),
        }),
      );

      logMailOutcome("mail.dateProposed", outcome, {
        fixtureId: params.fixtureId,
        userId: recipient.userId,
      });
    }
  } catch (error) {
    logError("mail.dateProposed.failed", error, {
      fixtureId: params.fixtureId,
      leagueId: params.leagueId,
    });
  }
}

export interface NotifyEmailVerificationParams {
  userId: string;
  email: string;
  locale: string;
  /** Plaintext 6-digit code — never stored, only mailed. */
  code: string;
  /** Plaintext activation token — only its hash is stored. */
  token: string;
}

/**
 * Sends the account-activation mail: the typed code AND the direct link,
 * either of which confirms the address (the link is there "por si cierra el
 * alta sin querer").
 *
 * Best-effort by contract, like `notifyDateProposed`: it NEVER throws, so a
 * mail outage cannot fail the signup or resend that triggered it. The delivery
 * claim is written by `logMailOutcome`: `mail.verification.sent` only for a
 * real provider, `mail.verification.notDelivered` (warn) when auth mode has no
 * provider configured and only the console printed the code. Every log line
 * THIS function writes carries `userId` only — no verification secret ever
 * reaches the logger. (The recipient address is a different story: `sendMail`'s
 * own failure path logs `{ to, subject }` — see `lib/mail/index.ts`. The claim
 * belongs to this function, not to the mail layer, which is why it is phrased
 * that way.)
 */
export async function notifyEmailVerification(
  params: NotifyEmailVerificationParams,
): Promise<void> {
  try {
    const outcome = await sendMail(
      verificationMail({
        to: params.email,
        locale: params.locale,
        code: params.code,
        url: verificationUrl(params.token, params.email),
      }),
    );
    logMailOutcome("mail.verification", outcome, { userId: params.userId });
  } catch (error) {
    logError("mail.verification.failed", error, { userId: params.userId });
  }
}

export interface NotifyPasswordResetParams {
  userId: string;
  email: string;
  locale: string;
  /** Plaintext reset token — only its hash is stored. */
  token: string;
}

/**
 * Sends the reset link. Best-effort like the other notifications: it never
 * throws, and its log lines carry `userId` only.
 */
export async function notifyPasswordReset(
  params: NotifyPasswordResetParams,
): Promise<MailOutcome> {
  try {
    const base = (process.env.APP_URL ?? "").replace(/\/+$/, "");
    const query = `token=${encodeURIComponent(params.token)}&email=${encodeURIComponent(params.email)}`;
    const outcome = await sendMail(
      passwordResetMail({
        to: params.email,
        locale: params.locale,
        url: `${base}/reset-password?${query}`,
      }),
    );
    logMailOutcome("mail.passwordReset", outcome, { userId: params.userId });
    return outcome;
  } catch (error) {
    logError("mail.passwordReset.failed", error, { userId: params.userId });
    return "failed";
  }
}

export interface NotifyAccountExistsParams {
  userId: string;
  email: string;
  locale: string;
}

/**
 * Tells the owner of an address that somebody tried to sign up with it.
 * Best-effort like the other notifications: never throws, logs `userId` only.
 */
export async function notifyAccountExists(params: NotifyAccountExistsParams): Promise<void> {
  try {
    const base = (process.env.APP_URL ?? "").replace(/\/+$/, "");
    const outcome = await sendMail(
      accountExistsMail({ to: params.email, locale: params.locale, url: `${base}/login` }),
    );
    logMailOutcome("mail.accountExists", outcome, { userId: params.userId });
  } catch (error) {
    logError("mail.accountExists.failed", error, { userId: params.userId });
  }
}
