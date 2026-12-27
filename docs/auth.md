# Authentication & Database Ops

This document covers how accounts (email + password), PostgreSQL persistence,
and the legacy localStorage migration work, and how to run/deploy each part.

## Auth modes

The app runs in one of two modes, selected by `AUTH_MODE`:

| Mode | `AUTH_MODE` | Behavior |
|------|-------------|----------|
| Anonymous (default) | `local` | Route protection OFF; teams stored in `localStorage`. Used by the default unit/e2e suites. |
| Accounts + DB | `auth` | Route protection ON; teams persisted in PostgreSQL per user. **Production MUST set `auth`.** |

- `local` keeps the pre-account behavior so existing tests and anonymous
  browsing work unchanged.
- `auth` enables the Auth.js proxy gate and the user-scoped `/api/teams` API.
- Never ship `AUTH_MODE=local` to a real production host that is expected to
  protect user data.

## Environment variables

Copy `.env.example` to your own `.env` and fill in real values. All of these
are read at runtime (never committed):

| Variable | Example | Required for |
|----------|---------|--------------|
| `DATABASE_URL` | `postgresql://bloodbowl:bloodbowl@localhost:5432/bloodbowl?schema=public` | Prisma runtime + migrations |
| `AUTH_SECRET` | value of `openssl rand -base64 32` | Signing Auth.js session cookies |
| `AUTH_TRUST_HOST` | `true` (dev/LAN) / `false` behind HTTPS | Auth.js over plain HTTP on a LAN host |
| `AUTH_MODE` | `local` (dev) / `auth` (prod) | Route protection + store selection |
| `RESEND_API_KEY` | `re_…` (https://resend.com/api-keys) | **Hard prerequisite of `AUTH_MODE=auth`** — verification mail delivery |
| `MAIL_FROM` | `Blood Bowl Teams <no-reply@example.com>` (verified in Resend) | **Hard prerequisite of `AUTH_MODE=auth`** — the sender the code arrives from |

> **`AUTH_MODE=auth` requires BOTH mail variables.** Signup and resend are
> load-bearing on email in auth mode: without a configured provider the app
> falls back to a console transport that only prints the message, so no code
> ever reaches a mailbox, login is refused (`email_not_verified`), and the
> account can never be activated. The server logs this as
> `mail.verification.notDelivered` (warn) instead of a `sent` line, but the
> deploy is still broken — set both variables before enabling auth mode.
> `AUTH_MODE=local` needs neither (the console fallback is the intended sink).

> Keep `.env` gitignored. `AUTH_SECRET` in production must be a long random
> string, kept secret, and stable across restarts (rotating it logs everyone out).

## Password recovery

"Forgot your password?" in the sign-in dialog mails a link to `/reset-password`.
The link works once, expires in 1 hour and needs the same mail setup as
verification (`RESEND_API_KEY`, `MAIL_FROM`, `APP_URL`). Only its hash is
stored. Saving a new password closes every open session, verifies a pending
address and clears the login throttle. The request answers the same way whether
or not the account exists, and is limited to 1 per minute per address and 5 per
hour per IP.

## Starting PostgreSQL

Postgres runs via Docker Compose (see `docker-compose.yml`):

```bash
docker compose up -d postgres
# wait for the healthcheck to pass, then verify:
docker compose exec postgres pg_isready -U bloodbowl -d bloodbowl
```

The compose service publishes `localhost:5432` with user/password/db
`bloodbowl` by default (override with `POSTGRES_USER` / `POSTGRES_PASSWORD` /
`POSTGRES_DB`).

## Applying migrations (Prisma)

`DATABASE_URL` must point at the target Postgres before running migrations.

```bash
pnpm prisma migrate deploy   # applies pending migrations (production-safe)
# or, during active development:
pnpm prisma migrate dev      # creates/checks a dev migration against a local DB
```

- `pnpm db:generate` regenerates the Prisma client (`prisma generate`).
- `pnpm db:migrate` runs `prisma migrate deploy` (the CI/deploy wrapper).
- The one-shot `migrate` compose service runs `prisma migrate deploy` before
  `web` starts (`depends_on: service_completed_successfully`), so a fresh PG
  volume gets the schema; the runner image no longer carries the Prisma CLI.

## Legacy localStorage migration

When `AUTH_MODE=auth` and a browser logs in for the first time, the client
reads `bb_teams_v1` from `localStorage` and POSTs each team into the account
via `/api/teams`, then sets `bb_teams_migrated_v1`.

- It runs **once per browser** (idempotent, flag-gated).
- It **never clears** `bb_teams_v1` (the rollback copy is retained).
- On a partial failure it logs a non-blocking warning and leaves the flag unset,
  so the next login retries.
- After a successful migration the team list re-hydrates automatically.

## Running the auth end-to-end suite

The existing anonymous `test:e2e` stays green in `AUTH_MODE=local`. The
real-DB auth suites (`auth`, `migration`, `isolation`) require Postgres and run
in `AUTH_MODE=auth` via a dedicated script that starts Postgres, applies
migrations, and boots the app:

```bash
pnpm run test:e2e:auth
```

This runs `scripts/test-e2e-auth.sh`, which:

1. `docker compose up -d postgres` and waits for it to accept connections;
2. boots `next dev` with `AUTH_MODE=auth`, `DATABASE_URL`, `AUTH_SECRET`,
   `AUTH_TRUST_HOST=true` (via `playwright.config.auth.ts`);
3. runs the `auth`/`migration`/`isolation` Playwright suites against a real
   Postgres.

The default `pnpm run test:e2e` is unchanged and stays anonymous (`local`).

## Deployment (Komodo)

Production runs on **Komodo** (stack `bloodbowl`, images `:latest` and
`:migrate`), public domain <https://bb.marchan.dev>. Komodo uses its own copy of
`docker-compose.yml` on the host: copy any change made here to it.

- Cloudflare → Nginx Proxy Manager → `web` on port **3444** (the app's `PORT`;
  the default `3000` returns a 404). The host's proxy and firewall depend on
  that port, so tell whoever runs the server before changing it.
- The image declares the health check (`GET /api/health/ready`). The proxy does
  not read it and Docker does not restart an unhealthy container: it feeds the
  server's alerts, which also parse the JSON `level: "error"` log lines.
- The stack joins the external `dokploy-network`; `postgres` publishes only
  `127.0.0.1:${POSTGRES_PORT:-5433}` (the host-loopback leg the auth e2e
  needs) and is never reachable off-host.
- Wire `DATABASE_URL`, `AUTH_SECRET`, `AUTH_TRUST_HOST`, and `APP_URL`
  (`https://bb.marchan.dev` — absolute links in outgoing mail are built from
  it) into the service env. Without Postgres the auth signup/login/team APIs
  will not work.
- Ensure migrations run before the server accepts traffic (compose `migrate`
  service, gated by `web.depends_on`); for an existing database, run
  `pnpm prisma migrate deploy` against it during the rollout.
- Set `AUTH_MODE=auth` in production and do **not** ship `local` — together
  with `RESEND_API_KEY` and `MAIL_FROM` set (see Environment variables above;
  auth mode cannot activate accounts without real mail delivery).
- Confirm the compose `migrate` service ran before `web` started (`web.depends_on`
  gates it via `service_completed_successfully`) — the runner entrypoint no
  longer runs migrations (see the Open Question in `design.md`).

### Deploy automation (push → GHCR → Komodo)

- `.github/workflows/docker-publish.yml` fires on every push to `main` and
  publishes both image targets (`:latest` and `:migrate`) to GHCR.
- Its `deploy` job then calls the Komodo webhook for the `bloodbowl` stack,
  signed like a GitHub webhook (HMAC SHA-256) with the
  `KOMODO_WEBHOOK_SECRET` repository secret.
- The job then polls `GET /api/health` until it reports the published commit,
  and fails if it does not. The endpoint is public and returns
  `{ status, version, sha }`, where `version` is the `<YYYY.MM.DD>-<run number>`
  image tag.
- A manual redeploy from Komodo must run the full stack (equivalent to
  `docker compose pull && docker compose up -d` on a host), so `migrate` runs
  before `web`. A `web`-scoped update would skip migrations.
- The pull step is **mandatory** on any path: a restart/`up -d` alone reuses
  the locally cached image, so a freshly published `latest` is missed until a
  pull. This caused a stale-image bug (old slug error kept running after the
  fix merged).
- Image tags published by `.github/workflows/docker-publish.yml`:
  `latest` (mutable, used in production), `<YYYY.MM.DD>-<run number>`
  (e.g. `2026.08.11-3`, monotonic and human-readable), and `<git sha>`
  (exact traceability). To pin production to a specific version instead of
  `latest`, reference `ghcr.io/alountk/bloodbowl_project:<YYYY.MM.DD>-<n>`
  in `docker-compose.yml`.
- If a "fixed" bug still reproduces in production, first check the running
  image is current (a Komodo redeploy pulls `latest`) and that `migrate`
  ran for this rollout (a `web`-scoped command skips it).
