# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Отвечай по-русски и лаконично. (Respond to the user in Russian, concisely. Code comments and docs in this repo are in Russian.)

## Project

Canfly is a literary platform: public catalog and reader, an author Studio, AI character chat, and an admin-only MCP server. Next.js 16 App Router (React 19, TypeScript, Tailwind 4, shadcn/ui), PostgreSQL via raw `pg` (no ORM), NextAuth v5, Vercel AI SDK, Vercel Blob. Package manager is pnpm; Node.js 24.

**This is not the Next.js you know.** Next 16 has breaking changes relative to older conventions (e.g. `proxy.ts` replaces `middleware.ts`). Read the relevant guide in `node_modules/next/dist/docs/01-app/` before writing Next-specific code. Imports from `next/dist/**` are banned by ESLint.

## Commands

```bash
pnpm dev                 # local dev (config from .env.example, secrets in .env.local)
pnpm lint                # eslint . (e2e/, scripts/, postgres/ are ignored)
pnpm build               # next build — this is also the typecheck; prerender may query the connected DB
pnpm test:unit           # tests/unit — no DB, no browser, no web server; always safe
pnpm test:unit tests/unit/reader-pagination.spec.ts   # single file (add -g "name" for a single test)
pnpm test:db             # tests/db — repository integration tests against PostgreSQL
pnpm test:e2e e2e/studio.spec.ts                      # browser E2E, single file (or -g)
pnpm test:smoke          # e2e/smoke.spec.ts
pnpm db:migrate:status | up | verify                  # versioned migrations (needs CANFLY_MIGRATION_DATABASE_URL and --confirm=host:port/db)
pnpm next:check          # verify Next/Turbopack/agent-browser versions for the live dev loop
```

All tests run on Playwright's runner (including unit tests) with separate configs: `playwright.unit.config.ts`, `playwright.db.config.ts`, `playwright.config.ts` (browser), plus `playwright.v2*.config.ts` (read-only public `/v2` checks) and `playwright.watch.config.ts` (headed).

After code changes: narrow test → `pnpm lint` → `pnpm build`.

### Test database rules

- `test:db`, `test:e2e`, `test:smoke` refuse to run unless `CANFLY_E2E_DATABASE_URL` is set explicitly to a disposable PostgreSQL 17 database named `canfly_e2e_*` on `127.0.0.1` with an explicit port and no URL options (enforced in `e2e/setup/environment.ts`). Setup steps (initdb → `db:bootstrap:test` → `db:migrate:baseline` → `db:migrate:up`) are in `postgres/baseline/README.md`.
- Browser E2E starts its own `next dev` on port 3100 (`PORT` to override), creates a temporary admin in global setup and removes it in teardown. It does not reuse a running server — if `next dev` is already running in this working copy, use a separate checkout. Do not delete `.next` while a dev server is running.
- Never point tests, migrations, `pnpm db:structure`, or a dev server used for verification at the working/production database. Without an isolated test DB, do not run migrations or anything that writes. Writes to a real DB need explicit permission.
- Do not present mocked-SQL tests as proof of real transaction behavior; report unit / DB-integration / browser results separately, with what was not tested.

## Architecture

```
Browser → Next.js App Router
  Server Components (app/**)  ┐
  Route Handlers (app/api/**) ├→ lib/server/* (repositories, all SQL) → lib/db.ts (pg Pool) → PostgreSQL
  Server Actions (lib/actions)┘
```

- **Content model:** `releases → editions → chapters`, with chapter text history in `chapter_versions`. A *release* is a work/media entity, not a format; formats (book, magazine, comic, audio, `digital`, `artwork`) live on editions, and some need no chapters. Series, characters, places, games, news are linked subsystems, not alternative content models — do not build parallel models, APIs or stores.
- **Public routes:** `/releases` (catalog), `/release/[slug]` (release page), `/vvvvv/[slug]` (reader; picks `SpreadReader` / `ReleaseComicReader` / `ReleaseAudioPlayer` / `ArtworkViewer` by edition format; client logic in `lib/reader/`). `/v2` is an experimental `noindex` homepage reusing the same repositories.
- **`proxy.ts`** (Next 16 middleware) does early auth redirects for `/user`, `/profile`, `/user-settings`, `/admin`, `/studio` and 301s for retired paths (`/books`, `/shop`, `/cart`, `/reader`, `/scroll`, `/release/[slug]/*` sub-routes, `/home`). Its `matcher` is an allow-list: paths not listed never hit the proxy. Keep these redirects and the retired responses of `/api/books` and `/api/orders`; do not resurrect retired routes. `next.config.mjs` holds CSP/HSTS headers and rewrites (`/.well-known/oauth-*`, `/vvvvv/:slug.md|.docx` → route handlers).
- **Auth:** NextAuth config lives in `app/(auth)/` (`auth.ts`, `auth.config.ts`); OAuth providers plus magic links (`lib/server/magic-token.ts`). Server session via `lib/server/session.ts`. Public role (`reader`/`author`), `is_admin`, and editor system roles are separate concepts.
- **Studio** (`app/studio/`): forms → Server Actions in `lib/actions/studio*.ts` → Zod schema from `lib/schemas/` → guard from `lib/server/studio-auth.ts` → repository in `lib/server/` → `revalidatePath`. The proxy only checks that a session exists; every mutation must itself check rights, including `require*Ownership()` for each release/edition/chapter ID coming from the client (IDOR).
- **Chapter editing** is the most delicate flow. One editing session per chapter, enforced by `chapter_edit_leases` (heartbeat 20s, TTL 60s). The editor sends a partial patch plus the `chapters.revision` of its last confirmed snapshot; `lib/server/chapters.ts` checks lease + revision under `SELECT … FOR UPDATE` and writes chapter and history atomically. On conflict the local draft is kept for manual recovery — never substitute a fresh revision server-side or auto-retry a stale patch. Studio actions and MCP tools both go through this same repository. See `docs/architecture/studio.md`, `docs/refactor/chapter-save-stage-1.md`, `docs/refactor/chapter-edit-lease.md`.
- **AI character chat:** `app/api/characters/`, `lib/ai/character-chat/` (access, availability, prompt, canon, generate, turn status), client state in `lib/chat/`, turn persistence in `lib/server/users.ts`. `requestId` = logical question, `attemptId` = one attempt; there is no strict exactly-once. Modes `manual`/`hybrid` never auto-generate; `blocked`/`disabled` or an empty `system_role` forbid calling the model. A reply is confirmed from the saved turn, not from stream EOF, and an expired `pending` is not safe to retry as a new paid call. Public character DTOs must not expose `system_role`, `passport` or private metadata.
- **MCP:** `/api/mcp` registers tools from `lib/mcp/tools/`; admin-only, authorized by static token or OAuth (`lib/server/mcp-oauth.ts`, routes under `app/api/oauth/mcp/`). Tools hit the DB directly without Studio ownership checks — the gate is at the MCP entrance. Contract: `docs/MCP.md`. New tools: `zod-v4` (only inside `lib/mcp/**`; the rest of the app uses `zod` v3), `z.object()` for `inputSchema`, UUID validation, `annotations`, `limit`/`offset` on lists. Delete tools require an explicit decision.
- **Docs:** `docs/architecture/README.md` indexes per-subsystem pages (content, identity, characters, games, studio, analytics, mcp, flows). They describe a pinned commit — verify against current code. Task-specific playbooks are in `.agents/skills/*/SKILL.md` (architecture, guardrails, data-access, e2e, refactor, next-dev-loop). Update docs when architecture or a contract changes.

## Data access

- All SQL lives in `lib/server/` and runs through `lib/db.ts` (`dbQuery`, `dbQueryOne`, `dbUpdatePartial`, `withTransaction`). Always parameterized; dynamic identifiers only from fixed whitelists. Related mutations go in `withTransaction` using `client.query` (not `dbQuery`, which takes a different pooled client).
- Partial updates: a missing key / `undefined` means "leave untouched", explicit `null` means "clear". Pass only changed fields.
- The pool is capped at 3 connections per process — avoid fan-out of concurrent queries.
- Migrations: `postgres/baseline/` (schema for empty local/CI databases), `postgres/versioned/` (applied by `scripts/db-migrate.mjs`), and historical `postgres/NNN_*.sql` + `schema.sql`, which do **not** form a reliable linear history of production. A SQL file in the repo does not prove it was applied; see `docs/architecture/postgresql-schema-drift.md`. Never edit an applied migration; add a new one after checking history and the actual schema, and update types, Zod schemas and tests with it.

## Conventions and guardrails

- TypeScript without `any`, two spaces, single quotes, trailing commas, `@/` alias. Components PascalCase, modules kebab-case. Server Components by default. UI from shadcn/ui (`components/ui/`) and the `cf-*` classes in `app/globals.css`.
- Route Handlers are wrapped in `apiHandler()` (`lib/api-handler.ts`), following existing exceptions. Keep rate limiting (`lib/server/rate-limit.ts`), server-side HTML sanitizing via `lib/sanitize.ts` before save, file signature checks on uploads, and CSP.
- Changes to routes, access, redirects or APIs need a regression test. E2E files are `e2e/<feature>.spec.ts` with `test.describe`, asserting on visible results and accessible roles rather than CSS classes.
- Literary canon is the author's: do not modify works/sources for a technical test, and do not treat seed data or AI output as canon.
- Run `git status --short` before and after a task and leave other tasks' uncommitted changes alone. Check `git diff --check` after edits. No `git reset --hard`, `clean`, push, migration or deploy as "cleanup" without permission. Do not print `.env*` contents, tokens or connection URLs.
- Conventional Commits. PRs state effect, checks run, migrations, new env variables, and UI screenshots.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
