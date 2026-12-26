import { describe, expect, it, vi, beforeEach } from "vitest";

const prismaMock = vi.hoisted(() => ({
  user: {
    create: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
}));

const bcryptMock = vi.hoisted(() => ({
  hash: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: prismaMock,
}));

vi.mock("bcryptjs", () => bcryptMock);

// Mail is best-effort: the signup must return 201 even when the notifier
// fails (mirrors how the propose route test stubs the mail layer).
const notifyMock = vi.hoisted(() => vi.fn());
const existsMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/mail/notify", () => ({
  notifyEmailVerification: notifyMock,
  notifyAccountExists: existsMock,
}));

import { POST } from "./route";
import { MAX_PASSWORD_LENGTH } from "@/lib/password";
import { hashVerificationValue } from "@/lib/verification";
import { AUTH_RATE_LIMITS, resetRateLimits } from "@/lib/rateLimit";

describe("POST /api/auth/signup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimits();
    notifyMock.mockResolvedValue(undefined);
    existsMock.mockResolvedValue(undefined);
  });

  it("creates a user and returns 201 with the created user when credentials are valid", async () => {
    bcryptMock.hash.mockResolvedValue("hashed-password");
    prismaMock.user.create.mockResolvedValue({
      id: "user-1",
      email: "coach@example.com",
      name: null,
    });

    const req = new Request("http://localhost:3000/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email: "coach@example.com", password: "SuperSecret123!" }),
      headers: { "content-type": "application/json" },
    });

    const res = await POST(req);
    expect(res.status).toBe(201);

    const body = await res.json();
    expect(body).toEqual({ email: "coach@example.com", verifyRequired: expect.any(Boolean) });

    // Password must be hashed before persisting — never stored in plaintext.
    expect(bcryptMock.hash).toHaveBeenCalledWith("SuperSecret123!", expect.any(Number));
    expect(prismaMock.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: "coach@example.com",
          passwordHash: "hashed-password",
        }),
      }),
    );
  });

  it("stores an optional trimmed display name", async () => {
    bcryptMock.hash.mockResolvedValue("hashed-password");
    prismaMock.user.create.mockResolvedValue({
      id: "user-1",
      email: "coach@example.com",
      name: "Coach",
    });

    const req = new Request("http://localhost:3000/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        email: "coach@example.com",
        password: "SuperSecret123!",
        name: "  Coach  ",
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(prismaMock.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: "coach@example.com",
          passwordHash: "hashed-password",
          name: "Coach",
        }),
      }),
    );
  });

  it("captures the account locale from the bb-locale cookie (RAU-58)", async () => {
    bcryptMock.hash.mockResolvedValue("hashed-password");
    prismaMock.user.create.mockResolvedValue({
      id: "user-1",
      email: "coach@example.com",
      name: null,
      locale: "en",
    });

    const req = new Request("http://localhost:3000/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email: "coach@example.com", password: "SuperSecret123!" }),
      headers: {
        "content-type": "application/json",
        cookie: "bb-locale=en",
      },
    });

    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(prismaMock.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ email: "coach@example.com", locale: "en" }),
      }),
    );
  });

  it("ignores an invalid bb-locale cookie value and leaves the DB default (es)", async () => {
    bcryptMock.hash.mockResolvedValue("hashed-password");
    prismaMock.user.create.mockResolvedValue({
      id: "user-1",
      email: "coach@example.com",
      name: null,
      locale: "es",
    });

    const req = new Request("http://localhost:3000/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email: "coach@example.com", password: "SuperSecret123!" }),
      headers: {
        "content-type": "application/json",
        cookie: "bb-locale=fr",
      },
    });

    await POST(req);
    expect(prismaMock.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ locale: undefined }),
      }),
    );
  });

  it("returns 400 when the payload is missing required fields", async () => {
    const req = new Request("http://localhost:3000/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email: "", password: "" }),
      headers: { "content-type": "application/json" },
    });

    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  describe("when the email is already registered", () => {
    const signup = (email: string) =>
      new Request("http://localhost:3000/api/auth/signup", {
        method: "POST",
        body: JSON.stringify({ email, password: "SuperSecret123!", name: "Intruder" }),
        headers: { "content-type": "application/json" },
      });

    beforeEach(() => {
      bcryptMock.hash.mockResolvedValue("hashed-password");
      prismaMock.user.create.mockRejectedValue(
        Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
      );
      prismaMock.user.findUnique.mockResolvedValue({
        id: "user-9",
        locale: "en",
        emailVerifiedAt: new Date(),
      });
    });

    it("answers exactly like a new signup", async () => {
      const taken = await POST(signup("taken@example.com"));

      prismaMock.user.create.mockResolvedValue({
        id: "user-1",
        email: "fresh@example.com",
        locale: "es",
      });
      const fresh = await POST(signup("fresh@example.com"));

      expect(taken.status).toBe(fresh.status);
      const takenBody = await taken.json();
      const freshBody = await fresh.json();
      expect(takenBody).toEqual({ email: "taken@example.com", verifyRequired: freshBody.verifyRequired });
      expect(freshBody).toEqual({ email: "fresh@example.com", verifyRequired: takenBody.verifyRequired });
    });

    it("mails the owner a notice and leaves the account untouched", async () => {
      await POST(signup("Taken@Example.com"));

      expect(existsMock).toHaveBeenCalledWith({
        userId: "user-9",
        email: "taken@example.com",
        locale: "en",
      });
      expect(notifyMock).not.toHaveBeenCalled();
      expect(prismaMock.user.updateMany).not.toHaveBeenCalled();
    });

    describe("and that account was never verified", () => {
      beforeEach(() => {
        prismaMock.user.findUnique.mockResolvedValue({
          id: "user-9",
          locale: "en",
          emailVerifiedAt: null,
        });
        prismaMock.user.updateMany.mockResolvedValue({ count: 1 });
      });

      it("hands it to the latest signup, with fresh secrets mailed to the address", async () => {
        const res = await POST(signup("taken@example.com"));

        expect(res.status).toBe(201);
        const { where, data } = prismaMock.user.updateMany.mock.calls[0][0];
        expect(where).toEqual({ id: "user-9", emailVerifiedAt: null });
        const { code, token } = notifyMock.mock.calls[0][0];
        expect(data).toMatchObject({
          passwordHash: "hashed-password",
          name: "Intruder",
          emailVerificationCodeHash: hashVerificationValue(code, "taken@example.com"),
          emailVerificationTokenHash: hashVerificationValue(token, "taken@example.com"),
        });
        expect(existsMock).not.toHaveBeenCalled();
      });

      it("takes over at most once a minute, leaving credentials and code untouched", async () => {
        const first = await POST(signup("taken@example.com"));
        const second = await POST(signup("taken@example.com"));

        expect(second.status).toBe(first.status);
        expect(prismaMock.user.updateMany).toHaveBeenCalledTimes(1);
        expect(notifyMock).toHaveBeenCalledTimes(1);
        expect(existsMock).not.toHaveBeenCalled();
      });

      it("only sends the notice when the account was verified meanwhile", async () => {
        prismaMock.user.updateMany.mockResolvedValue({ count: 0 });

        await POST(signup("taken@example.com"));

        expect(notifyMock).not.toHaveBeenCalled();
        expect(existsMock).toHaveBeenCalledTimes(1);
      });
    });

    it("mails at most one notice per address per hour, with the same answer", async () => {
      const first = await POST(signup("taken@example.com"));
      const second = await POST(signup("taken@example.com"));

      expect(second.status).toBe(first.status);
      expect(await second.json()).toEqual(await first.json());
      expect(existsMock).toHaveBeenCalledTimes(1);
    });

    it("keeps the same answer when the notice cannot be sent", async () => {
      prismaMock.user.findUnique.mockRejectedValue(new Error("db down"));

      const res = await POST(signup("taken@example.com"));

      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({
        email: "taken@example.com",
        verifyRequired: expect.any(Boolean),
      });
    });
  });

  it("still returns 500 when the insert fails for another reason", async () => {
    bcryptMock.hash.mockResolvedValue("hashed-password");
    prismaMock.user.create.mockRejectedValue(new Error("db down"));

    const res = await POST(
      new Request("http://localhost:3000/api/auth/signup", {
        method: "POST",
        body: JSON.stringify({ email: "coach@example.com", password: "SuperSecret123!" }),
        headers: { "content-type": "application/json" },
      }),
    );

    expect(res.status).toBe(500);
    expect(existsMock).not.toHaveBeenCalled();
  });

  it("returns 400 when the password is longer than the shared max", async () => {
    const req = new Request("http://localhost:3000/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        email: "coach@example.com",
        password: "a".repeat(MAX_PASSWORD_LENGTH + 1),
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(bcryptMock.hash).not.toHaveBeenCalled();
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("returns 400 when the display name exceeds 50 characters", async () => {
    const req = new Request("http://localhost:3000/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        email: "coach@example.com",
        password: "SuperSecret123!",
        name: "n".repeat(51),
      }),
      headers: { "content-type": "application/json" },
    });

    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("returns 429 with Retry-After after the per-IP signup limit", async () => {
    bcryptMock.hash.mockResolvedValue("hashed-password");
    prismaMock.user.create.mockResolvedValue({
      id: "user-1",
      email: "burst@example.com",
      name: null,
    });

    const make = () =>
      new Request("http://localhost:3000/api/auth/signup", {
        method: "POST",
        body: JSON.stringify({ email: "burst@example.com", password: "SuperSecret123!" }),
        headers: { "content-type": "application/json" },
      });

    for (let i = 0; i < AUTH_RATE_LIMITS.signup.limit; i++) {
      const ok = await POST(make());
      expect(ok.status).toBe(201);
    }

    const denied = await POST(make());
    expect(denied.status).toBe(429);
    expect(Number(denied.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect((await denied.json()).error).toBe("Too many requests");
    // The denied attempt never reaches bcrypt/Prisma.
    expect(prismaMock.user.create).toHaveBeenCalledTimes(AUTH_RATE_LIMITS.signup.limit);
  });

  it("stores hashed verification secrets and mails code + link, without changing the 201", async () => {
    bcryptMock.hash.mockResolvedValue("hashed-password");
    prismaMock.user.create.mockResolvedValue({
      id: "user-1",
      email: "coach@example.com",
      name: null,
      locale: "es",
    });

    const req = new Request("http://localhost:3000/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email: "coach@example.com", password: "SuperSecret123!" }),
      headers: { "content-type": "application/json" },
    });

    const res = await POST(req);
    expect(res.status).toBe(201);
    // The body carries nothing about the account: an existing address must be
    // able to answer with exactly the same shape.
    expect(Object.keys(await res.json()).sort()).toEqual(["email", "verifyRequired"]);

    // Only hashes/expiries hit the DB — the stored values are exactly
    // sha256(secret + ":" + email) of the plaintexts that were mailed, and
    // the account starts UNVERIFIED (PR 2 enforces; the migration backfilled
    // old rows).
    const data = prismaMock.user.create.mock.calls[0][0].data;
    const { code, token } = notifyMock.mock.calls[0][0];
    expect(data.emailVerificationCodeHash).toBe(
      hashVerificationValue(code, "coach@example.com"),
    );
    expect(data.emailVerificationTokenHash).toBe(
      hashVerificationValue(token, "coach@example.com"),
    );
    expect(data.emailVerifiedAt).toBeUndefined();

    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        email: "coach@example.com",
        locale: "es",
        code: expect.stringMatching(/^\d{6}$/),
        token: expect.any(String),
      }),
    );
  });

  it("still returns 201 when the verification mail fails", async () => {
    bcryptMock.hash.mockResolvedValue("hashed-password");
    prismaMock.user.create.mockResolvedValue({
      id: "user-1",
      email: "coach@example.com",
      name: null,
      locale: "es",
    });
    notifyMock.mockRejectedValue(new Error("mail provider down"));

    const req = new Request("http://localhost:3000/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email: "coach@example.com", password: "SuperSecret123!" }),
      headers: { "content-type": "application/json" },
    });

    const res = await POST(req);
    expect(res.status).toBe(201);
    expect((await res.json()).email).toBe("coach@example.com");
  });

  it("resolves verifyRequired from AUTH_MODE (false = local, true = auth)", async () => {
    bcryptMock.hash.mockResolvedValue("hashed-password");
    prismaMock.user.create.mockResolvedValue({
      id: "user-1",
      email: "coach@example.com",
      name: null,
      locale: "es",
    });
    const make = () =>
      new Request("http://localhost:3000/api/auth/signup", {
        method: "POST",
        body: JSON.stringify({ email: "coach@example.com", password: "SuperSecret123!" }),
        headers: { "content-type": "application/json" },
      });

    try {
      // AUTH_MODE=local: no session exists at all, so the client skips the
      // code screen straight to the LocalStorage dashboard.
      vi.stubEnv("AUTH_MODE", "local");
      expect((await (await POST(make())).json()).verifyRequired).toBe(false);

      vi.stubEnv("AUTH_MODE", "auth");
      expect((await (await POST(make())).json()).verifyRequired).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
