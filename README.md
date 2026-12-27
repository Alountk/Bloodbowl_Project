# Bloodbowl Teams

**English** | [Español](README.es.md) | [Català](README.ca.md)

---

Team, league and championship manager for **Blood Bowl 2025** — with a design inspired by the official rulebook ("book" theme: light panels, navy/red headers, rulebook-style tables).

Stack: **Next.js 16** (App Router, Turbopack) · React 19 · TypeScript · Tailwind v4 · **Prisma + PostgreSQL** · **Auth.js v5** (email + password) · Vitest + Playwright · Docker/GHCR · structured logging (zero-dep) · email layer (Resend, zero-dep).

---

## Features

### Teams (BB2025)
- Complete catalog of **31 races / 163 positionals** (Slann included) with stats (MV/ST/AG/PA/AV), skills in Spanish, skill access (G/A/P/S/M/T), costs and caps aligned with the **BB2025 rulebook**. The catalog lives in JSON (`features/teams/data/races.catalog.json`) with a validator and a rulebook scraper as the reference source.
- **Fantasy names** per race: player name banks ("First Last" composition) and team names, with a 🎲 button in creation and when renaming players.
- **2-step creation**: name + race → roster (minimum **11 players**, 1,000,000 gc budget) → coaching staff → save.
- **Rulebook-style roster**: dense table with built-in progression (segmented SPP bar, NI, "Miss next" badge), improve modal with PE-filtered selects, jersey number next to the position, reorder arrows and **hire/fire** against the real treasury balance.
- **Journeymen**: if fewer than 11 are available, the roster is filled with journeymen from the race's name bank (deterministic names); they earn PE, are MVP-eligible and after the match can be **signed (one-time fee) or released**.
- **Team detail** book-style view: roster, coaching staff, treasury; **archive (soft delete)** with confirmation modal; a team in a league **cannot be archived** (409 guard, kick out first).
- **`/teams` page**: your teams split into "No league" / "In league", cards with TV, treasury and a "ready to improve" hint.
- **Custom team crest**: the owner uploads a shield from the team detail page (server-side WebP 512×512, ≤2MB, type-checked by magic bytes) that replaces the deterministic emblem on cards, the detail view and the match card (placeholder fallback).

### Authentication & account
- **Auth.js v5** (Credentials + JWT, bcryptjs): open registration, login, logout, protected routes (`AUTH_MODE=auth`); **modal auth** (top-sheet on mobile).
- **Public landing + dashboard**: `/` shows the landing (anonymous) or the dashboard (logged in); unified nav (**Teams · Leagues · Matches**).
- **Account roles**: `user` and `developer`; the developer role unlocks the dev-only ruleset section (403 server-side guard).
- **My Profile**: avatar (256×256 WebP), password change, **career stats** (championships, wins/draws/losses) and **per-account language** (ES/EN, cookie + selector).
- **PostgreSQL + Prisma**: teams and leagues per user; automatic migrations on deploy.
- **Storage**: local mode (no login) uses an **in-memory store** (localStorage deprecated); the **legacy localStorage → account migration** is kept (idempotent, source never deleted).
- **RBAC + plans**: additive `User.plan` (`free`/`club`/`premium`), a typed permission layer (`lib/permissions`) and a generalized `requirePermission` guard; a developer-only `/dev/users` section manages roles and plans (server-side 403, self-role lockout).
- **Account theme**: `vintage` (default), `scoreboard` or `nocturno` (dark live match), resolved server-side on `<html data-theme>` (account → cookie → default) with a toggle in the nav and a selector in My Profile (anti-FOUC).
- **Security hardening**: rate limiting on signup/login/password change, security headers + CSP, JWT invalidation on password change, a 401 JSON gate for unmatched `/api` paths in the proxy, payload caps and deep roster validation, and fail-fast when `AUTH_SECRET` is missing.

### Leagues & championships
- **Rulesets**: define allowed races, starting treasury, TV cap, roster min/max and hiring policy; leagues pick one at creation (seed "Estándar BB2025"). Dev-only section with card/tab wizard.
- **Open public leagues**: any logged-in user creates leagues (admin = creator) and joins with their teams; **one user = one team per league** (409 guard).
- **Championships**: the admin picks the number of **matchdays** (1..teams-1) and **pairings are automatic** (round-robin with shuffle, no repeated rivals; with an odd number of teams one rests).
- **League closure & champion**: when the last matchday completes the league closes automatically; **3/1/0 standings** with tiebreakers (points → TD difference → TDs scored → head-to-head) decide the **champion** ("Finished" badge + champion panel).
- **Matchday**: date negotiation (give-and-take), admin forfeit (walkover), rival scouting, matchday completeness, **re-schedule** (renegotiate before playing) and result correction by both captains.
- **Match resolution** (wizard per side, resumable): **winnings** → **fan factor roll** (↑/=/↓) → **MVP** (checkboxes, max. 6 per side) → **casualties** → **journeymen**; when both sides finish, the match closes itself.
- **Live match (real-time)**: SSE-driven two-coach mode with server-derived clocks, turn synchronization, consent/ready phase, an event feed persisted from day one, recovery on a new device, and a lazy auto-close after 8h that freezes the score.
- **Match rules enforced server-side**: correct turn order (home T1 → away T1 → home T2), ★2 only on the causer, **concession**, kickoff events (Costly error + Fan factor) and 100% server-side dice.
- **Action entry**: a contextual dock registers TD/pass/casualty/foul from the active coach's side (with guided 1D16/1D6 steppers and "both down" symmetry); every card is acknowledged by the rival with ✓/✗, auto-verifying after 60s.
- **Pre-match incentives**: the lower-TV coach buys from a 16-card BB2025 catalogue during the `ready` phase against a ΔTV budget; the finished feed shows them as per-team chips.
- **Public share link**: a fixed 192-bit token lets a guest open `/watch/[token]` and follow the match read-only (score, clock, timeline) with no account; it expires once the result is in.
- **`/matches` page**: upcoming matches grouped by date, with **LIVE** badge while running.

### UI / UX
- Coherent **rulebook light** design (shell, sidebar, cards, tables, modals).
- **i18n ES/EN**: own dictionaries with no dependencies; per-account language (selector in My Profile) and per-browser (cookie `bb-locale`).
- **Responsive / mobile**: hamburger drawer, stacked tables on mobile, native 16px combos, no horizontal scroll.
- **Two visual themes**: the default "reglamento vintage" direction (cream paper + editorial ink, self-hosted Fraunces + Space Grotesk) and an opt-in "scoreboard" theme (`[data-theme=scoreboard]`).
- **Storybook design system**: versioned token gallery plus component stories, with UI/UX skills versioned in `.opencode/skills`.
- **Accessibility**: landmarks and labelled regions throughout, an APG menu-button pattern on match cards, and a dedicated 375px mobile e2e suite asserting no horizontal scroll.

---

## Getting started

### Requirements
- Node.js 22+ · pnpm 8.6.6 · Docker (for Postgres and e2e)

### 1. Local environment

```bash
pnpm install
cp .env.example .env.development.local   # then fill DATABASE_URL / AUTH_SECRET / AUTH_MODE
docker compose up -d postgres            # Postgres (published port: POSTGRES_PORT, default 5433)
pnpm db:generate && pnpm db:migrate      # Prisma client + migrations
pnpm dev                                 # http://localhost:3000
```

> `.env.development.local` (gitignored): `DATABASE_URL`, `AUTH_SECRET` (generate with `openssl rand -base64 32`), `AUTH_TRUST_HOST=true`, `AUTH_MODE=auth|local`.
> `AUTH_MODE=local` = anonymous without login (in-memory data, no persistence); `AUTH_MODE=auth` = login + real Postgres persistence.

### 2. Scripts

```bash
pnpm test                # Unit + integration (Vitest)
pnpm run test:e2e        # Local e2e (AUTH_MODE=local) — requires AUTH_MODE=local in the environment
pnpm run test:e2e:auth   # Real-DB e2e (auth, leagues, matchday, live match) — starts Postgres + app in AUTH_MODE=auth
pnpm lint                # ESLint
pnpm storybook           # Storybook design system http://localhost:6006
pnpm build-storybook     # Static Storybook build → storybook-static/
pnpm db:generate         # Prisma client
pnpm db:migrate          # Apply migrations
pnpm docker:build        # Build local image
pnpm playground          # migrate + seed + dev (playground)
```

### 3. Deploy (Docker / Komodo)

See [docs/auth.md](./docs/auth.md) for the full detail. Summary:

- Production runs on **Komodo** (stack `bloodbowl`) at <https://bb.marchan.dev>: traffic goes Cloudflare → Nginx Proxy Manager → `web`. The app listens on `3444` (a proxy route targeting the default `3000` gets a 404). The image carries its own health check; Komodo deploys from a compose file kept on the host, so changes to `docker-compose.yml` have to be copied there.
- The image is built and published to **GHCR** from GitHub Actions (push to `main`); CI publishes date-versioned tags and a weekly workflow prunes the 10 oldest images. Two targets are published: `:latest` (web runner) and `:migrate` (Prisma CLI only).
- `docker-compose.yml`: `web` service (image `ghcr.io/<org>/bloodbowl_project:latest`) on the external `dokploy-network` + `postgres` (loopback-only host port, default `5433`, kept for the auth e2e leg), plus a one-shot `migrate` service (image `...:migrate`).
- Migrations run in the `migrate` service (`prisma migrate deploy`), one-shot, before `web` (`depends_on: service_completed_successfully`) — automatic on every stack (re)deploy.
- Environment variables: `DATABASE_URL`, `AUTH_SECRET`, `AUTH_TRUST_HOST`, `AUTH_MODE=auth`, `POSTGRES_PORT` (default 5433), `APP_URL` (`https://bb.marchan.dev`, base for absolute links in outgoing mail).

To ship a new `main`: CI publishes `:latest` and `:migrate`, then its `deploy` job calls a signed Komodo webhook that redeploys the full `bloodbowl` stack (`migrate` before `web`). A manual redeploy from Komodo does the same.

> **Deploy change:** the old `docker compose pull web && docker compose up -d --force-recreate web` command is scoped to `web` and skips the `migrate` service (leaving the DB unmigrated). Any redeploy path must run the full stack.

---

## Structure

```
app/                  # Routes (App Router): teams, leagues, matches, profile, dev, API routes
components/           # Shell (AppShell/AppNav), SessionProvider, MatchCard, UserAvatar
features/
  teams/              # Catalog (data/: JSON + validator, skills, names), rulebook roster, wizard
  leagues/            # Leagues, championships, matchday, live match, resolution, matchdays
  matches/            # /matches page (upcoming grouped by date)
  dashboard/          # Logged-in home
  rulesets/           # Rulesets (dev-only section)
  profile/            # My Profile (avatar, password, stats, language, theme)
  auth/ landing/ users/ migration/  # Auth modal, public landing, /dev/users, localStorage migration
lib/                  # Prisma client, pure domain (liveMatch/standings/rules), SSE hub, i18n, logger, mail, storage
prisma/               # Schema + migrations
e2e/                  # Playwright (playwright.config.ts local, playwright.config.auth.ts real-DB)
stories/              # Storybook design system
openspec/             # SDD: specs, archived changes
docs/                 # auth.md (ops/deploy)
.opencode/skills/     # Workflow skills versioned with the repo
```

---

## Development with Docker

Virtualized development environment (docker-compose.dev.yml): `next dev` with **Turbopack HMR** inside the container, code bind mount and dedicated dev Postgres. It does not touch the production compose (`docker-compose.yml`).

### Requirements
- Docker Desktop / Engine with a recent Compose (any modern version works; the file does not use `develop.watch`).
- Check with `docker compose version`; if your plugin is too old, use the standalone `docker-compose` with the same commands (`docker-compose -f docker-compose.dev.yml ...`).

### Start

```bash
cp .env.example .env          # optional
pnpm dev:docker:up            # or: docker compose -f docker-compose.dev.yml up --build -d
pnpm dev:docker:logs          # optional: follow next dev logs
# open http://localhost:3000
```

### Hot-reload
- The code is **bind-mounted** (`.:/app`): changes reflect instantly in the container and **Turbopack HMR** reloads the page without restarting anything.
- If you touch `prisma/schema.prisma`: create the migration and **restart the service** (`pnpm dev:docker:restart`).

### New migrations during dev

```bash
docker compose -f docker-compose.dev.yml exec web-dev pnpm prisma migrate dev --name <name>
```

### Dev Postgres
- `localhost:5434` (credentials `bloodbowl`/`bloodbowl`, db `bloodbowl`).

### AUTH_MODE
- `local` by default (no login); `AUTH_MODE=auth` to test the full flow (requires `AUTH_SECRET`).

### VS Code / Cursor
- Install the **Dev Containers** extension and "Reopen in Container" (uses `.devcontainer/devcontainer.json`).

### Stop

```bash
pnpm dev:docker:down          # keeps the Postgres volume
```

---

## Quality

- **Unit + integration**: `pnpm test` (Vitest) — 200 files / ~2900 tests.
- **E2E**: `pnpm run test:e2e` (local, `AUTH_MODE=local`, no database needed) and `pnpm run test:e2e:auth` (real PostgreSQL; requires Docker).
- **Static gates**: `pnpm lint` and `npx tsc --noEmit`; `pnpm build` is the only gate that runs the production type-check.
- **CI** (`.github/workflows/docker-publish.yml`): `pnpm test` → `pnpm lint` → `pnpm build`, then publishes the image to GHCR on `main`.
- **Known gap**: the Playwright suites are not wired into CI yet ([issue #271](https://github.com/Alountk/bloodbowl_project/issues/271)).

## Documentation

- [docs/auth.md](./docs/auth.md) — Auth, PostgreSQL, migrations, auth e2e, Komodo deploy.
- [ROADMAP.md](./ROADMAP.md) — Feature/bug history and pending roadmap.
- [CONTRIBUTING.md](./CONTRIBUTING.md) — How to contribute (branches, commits, PRs, tests).

## License

MIT (see [LICENSE](./LICENSE)).
