# Bloodbowl Teams — Agent Guide

Project: Blood Bowl 2025 team manager (teams, leagues, championships, matchday scheduling).
Stack: Next.js 16 (App Router, Turbopack) · React 19 · TypeScript · Tailwind v4 · Prisma + PostgreSQL · Auth.js v5 (Credentials + JWT, bcryptjs) · Vitest + Playwright · Docker/GHCR.

## Non-negotiable rules

1. **Conventional Commits only** — `type(scope): description` (`feat`, `fix`, `chore`, `test`, `docs`, `refactor`). NEVER add `Co-Authored-By` or AI attribution.
2. **Tests must stay green** — before finishing any task run:
   - `pnpm test` (Vitest unit+integration)
   - `AUTH_MODE=local pnpm exec playwright test` (local e2e)
   - `pnpm lint` and `npx tsc --noEmit`
   - If you touch auth/leagues/matchday: `pnpm run test:e2e:auth` (needs Docker + Postgres)
   The e2e suites assert exact labels/regions/aria — do not break them; update tests only when the behavior intentionally changes.
3. **Business rules live server-side** — never trust frontend-only validation. Enforce in API routes: minimum 11 players, league guards, user scoping (`findFirst` by owner → 404, no existence leak), 401/403/404/409 semantics.
4. **SDD for substantial changes** — follow the Spec-Driven Development flow documented in `CONTRIBUTING.md`: artifacts in `openspec/changes/<change>/`, specs consolidated in `openspec/specs/`. Deliver large changes as stacked PRs (slices < 400 lines). Check `openspec/specs/` for existing requirements before changing behavior.
5. **Two design systems during the redesign** — screens not yet redesigned keep "rulebook light" (`#12225a` navy, `#d11938` red, `#f8fafc` background, white square panels). Redesigned screens use Tactical Broadcast HUD: `tac-*` tokens and the components in `components/tactical/` (square corners, copy passed as props). Do not mix both on one screen and do not introduce values outside the tokens.
6. **Localization** — reply to the user in their language. Generated technical artifacts (code, comments, specs, docs) default to English. UI copy follows the reader's language: put every string in both dictionaries (`lib/i18n/dictionaries.ts`) and render it with `t()`. Match and acta screens still hardcode Spanish.

## Workflow

- Branch: `type/description` from `main`. One PR per feature/fix with the PR template.
- Once the PR is merged into `main`, delete **both** the local and the remote branch: `git pull --ff-only`, check `git branch --merged main`, then `git branch -d <branch>` and `git push origin --delete <branch>` (batches of ~8 — GitHub rejects one push carrying dozens of ref deletions). Plain `-d` (never `-D`) is the guard — it fails unless the work is really merged, so the convention cannot discard unpushed work. Delete **only** what is actually merged; branches holding unmerged work stay. `git fetch --prune` does not do this: it only drops refs whose remote branch is already gone, so a merged-but-still-published branch survives it. Stale merged branches have sent an agent into a loop before, so this is part of closing the task, not optional cleanup.
- Before assuming a bug persists, check if it's a stale deploy: in production (Komodo, stack `bloodbowl`) many "fixed" bugs are old images — verify `docker compose pull && docker compose up -d` (the old `pull web && up -d --force-recreate web` skips the `migrate` service) and that CI published the image.
- Read `README.md`, `ROADMAP.md`, `docs/auth.md` for context. `ROADMAP.md` lists planned features (live match, standings, avatars/profile, notifications).

## Skills

The repo versions the workflow skills in `.opencode/skills/` (SDD phases, branch-pr, chained-pr, work-unit-commits, etc.). Load the matching skill before task-specific work — they encode the project's phase contracts.

## Stack notes

- Next.js 16 uses `proxy.ts` (NOT `middleware.ts`) for route protection.
- Auth.js v5 Credentials forces JWT strategy; sessions live in a signed cookie. `AUTH_MODE=local` = anonymous (LocalStorage), `AUTH_MODE=auth` = login + Postgres.
- Prisma client must be generated before tests (`pnpm db:generate`); migrations are additive.
- The repo has no jest-dom matchers — use `.textContent`/regex assertions in component tests.
