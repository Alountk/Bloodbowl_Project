import { beforeEach, describe, expect, it, vi } from "vitest";
import { compare } from "bcryptjs";

// `after` needs a request scope; here it queues the work so a test can tell
// what happens before the response from what happens after it.
const deferred = vi.hoisted(() => [] as Array<() => Promise<void>>);
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => void deferred.push(task),
}));

const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const notifyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/mail/notify", () => ({ notifyPasswordReset: notifyMock }));

import { POST as forgotRoute } from "./forgot/route";
import { POST as reset } from "./reset/route";
import { hashVerificationValue } from "@/lib/verification";
import { AUTH_RATE_LIMITS, rateLimit, resetRateLimits } from "@/lib/rateLimit";

const EMAIL = "coach@example.com";
const TOKEN = "reset-token";
const PASSWORD = "BrandNewSecret1";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "user-1",
    locale: "es",
    emailVerifiedAt: new Date("2026-09-01T00:00:00.000Z"),
    passwordResetTokenHash: hashVerificationValue(TOKEN, EMAIL),
    passwordResetExpiresAt: new Date(Date.now() + 60_000),
    ...overrides,
  };
}

function post(path: string, body: unknown) {
  return new Request(`http://localhost:3000/api/auth/password/${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

async function runDeferred() {
  for (const task of deferred.splice(0)) await task();
}

/** The request plus the work it leaves for after the response. */
async function forgot(req: Request) {
  const res = await forgotRoute(req);
  await runDeferred();
  return res;
}

const resetBody = { email: EMAIL, token: TOKEN, password: PASSWORD };

beforeEach(() => {
  vi.clearAllMocks();
  deferred.length = 0;
  resetRateLimits();
  prismaMock.user.findUnique.mockResolvedValue(row());
  prismaMock.user.update.mockResolvedValue({});
  prismaMock.user.updateMany.mockResolvedValue({ count: 1 });
  notifyMock.mockResolvedValue("delivered");
});

describe("POST /api/auth/password/forgot", () => {
  it("stores only the token hash, for one hour, and mails the token", async () => {
    const before = Date.now();
    const res = await forgot(post("forgot", { email: "  Coach@Example.com " }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const { token, email, locale } = notifyMock.mock.calls[0][0];
    expect(email).toBe(EMAIL);
    expect(locale).toBe("es");
    const { where, data } = prismaMock.user.update.mock.calls[0][0];
    expect(where).toEqual({ id: "user-1" });
    expect(data.passwordResetTokenHash).toBe(hashVerificationValue(token, EMAIL));
    const ttl = data.passwordResetExpiresAt.getTime() - before;
    expect(ttl).toBeGreaterThanOrEqual(60 * 60 * 1000);
    expect(ttl).toBeLessThan(61 * 60 * 1000);
    expect(JSON.stringify(data)).not.toContain(token);
  });

  it("answers an unknown address the same way and does nothing", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await forgot(post("forgot", { email: EMAIL }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("throttles one address and one caller", async () => {
    expect((await forgot(post("forgot", { email: EMAIL }))).status).toBe(200);
    expect((await forgot(post("forgot", { email: EMAIL }))).status).toBe(429);

    for (let i = 1; i < AUTH_RATE_LIMITS.forgotIp.limit; i++) {
      expect((await forgot(post("forgot", { email: `a${i}@example.com` }))).status).toBe(200);
    }
    expect((await forgot(post("forgot", { email: "z@example.com" }))).status).toBe(429);
    expect(notifyMock).toHaveBeenCalledTimes(AUTH_RATE_LIMITS.forgotIp.limit);
  });

  it("answers before storing or mailing, so timing does not reveal the account", async () => {
    const res = await forgotRoute(post("forgot", { email: EMAIL }));

    expect(res.status).toBe(200);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
    await runDeferred();
    expect(notifyMock).toHaveBeenCalledTimes(1);
  });

  it("does not use up an address's slot when the caller is already over budget", async () => {
    for (let i = 0; i < AUTH_RATE_LIMITS.forgotIp.limit; i++) {
      await forgot(post("forgot", { email: `b${i}@example.com` }));
    }
    expect((await forgot(post("forgot", { email: EMAIL }))).status).toBe(429);

    const owner = post("forgot", { email: EMAIL });
    owner.headers.set("x-forwarded-for", "203.0.113.9");
    expect((await forgot(owner)).status).toBe(200);
  });

  it("keeps the previous link alive when the mail cannot be sent", async () => {
    const previous = row();
    prismaMock.user.findUnique.mockResolvedValue(previous);
    notifyMock.mockResolvedValue("failed");
    await forgot(post("forgot", { email: EMAIL }));

    const written = prismaMock.user.update.mock.calls[0][0].data.passwordResetTokenHash;
    expect(prismaMock.user.updateMany).toHaveBeenCalledWith({
      where: { id: "user-1", passwordResetTokenHash: written },
      data: {
        passwordResetTokenHash: previous.passwordResetTokenHash,
        passwordResetExpiresAt: previous.passwordResetExpiresAt,
      },
    });
  });

  it("rejects a malformed address without touching the database", async () => {
    const res = await forgot(post("forgot", { email: "nope" }));
    expect(res.status).toBe(400);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });
});

describe("POST /api/auth/password/reset", () => {
  it("stores the new password, consumes the link and closes open sessions", async () => {
    const res = await reset(post("reset", resetBody));

    expect(res.status).toBe(200);
    const { where, data } = prismaMock.user.updateMany.mock.calls[0][0];
    // Conditional write: two concurrent submits cannot both use the link.
    expect(where).toEqual({
      id: "user-1",
      passwordResetTokenHash: hashVerificationValue(TOKEN, EMAIL),
    });
    expect(await compare(PASSWORD, data.passwordHash)).toBe(true);
    expect(data.sessionVersion).toEqual({ increment: 1 });
    expect(data.passwordResetTokenHash).toBeNull();
    expect(data.passwordResetExpiresAt).toBeNull();
    expect(data).not.toHaveProperty("emailVerifiedAt");
  });

  it("also verifies a pending address, since the link proves the mailbox", async () => {
    prismaMock.user.findUnique.mockResolvedValue(row({ emailVerifiedAt: null }));
    await reset(post("reset", resetBody));

    const { data } = prismaMock.user.updateMany.mock.calls[0][0];
    expect(data.emailVerifiedAt).toBeInstanceOf(Date);
    expect(data.emailVerificationCodeHash).toBeNull();
    expect(data.emailVerificationTokenHash).toBeNull();
  });

  it("clears the login throttle for that address", async () => {
    const { limit, windowMs } = AUTH_RATE_LIMITS.login;
    for (let i = 0; i < limit; i++) rateLimit(`login:${EMAIL}`, limit, windowMs);
    await reset(post("reset", resetBody));
    expect(rateLimit(`login:${EMAIL}`, limit, windowMs).ok).toBe(true);
  });

  it.each([
    ["unknown address", null],
    ["no pending link", row({ passwordResetTokenHash: null, passwordResetExpiresAt: null })],
    ["expired link", row({ passwordResetExpiresAt: new Date(Date.now() - 1) })],
    ["wrong token", row({ passwordResetTokenHash: hashVerificationValue("other", EMAIL) })],
  ])("refuses with one same answer: %s", async (_name, found) => {
    prismaMock.user.findUnique.mockResolvedValue(found);
    const res = await reset(post("reset", resetBody));

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid-reset-link");
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a link another request consumed first", async () => {
    prismaMock.user.updateMany.mockResolvedValue({ count: 0 });
    const res = await reset(post("reset", resetBody));
    expect(res.status).toBe(400);
  });

  it("applies the shared password rule before looking anything up", async () => {
    const res = await reset(post("reset", { ...resetBody, password: "short" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("weak-new-password");
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it("caps attempts per caller", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    for (let i = 0; i < AUTH_RATE_LIMITS.reset.limit; i++) {
      await reset(post("reset", resetBody));
    }
    expect((await reset(post("reset", resetBody))).status).toBe(429);
  });
});
