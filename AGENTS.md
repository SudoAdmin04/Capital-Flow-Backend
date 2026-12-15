# AGENTS.md

## Stack & layout

- NestJS 10 + TypeORM 0.3 + PostgreSQL, TypeScript → CommonJS (`tsconfig.json`, target ES2021).
- pnpm is authoritative (`packageManager: pnpm@12.16.1`, `pnpm-lock.yaml`). `package-lock.json` exists but nothing uses it. Node `>=20 <25`.
- Code lives in `src/modules/<domain>/` as `*.entity.ts`, `dto/`, `*.service.ts`, `*.controller.ts`, `*.module.ts`. Register new modules in `src/app.module.ts`.
- Shared code: `src/common/` (base/owned entities, enums, decimal transformer, guards, decorators, filters, interceptors), `src/config/` (env validation + shared DB/TLS config), `src/database/` (data source, migrations, seeds).

## Commands

```bash
pnpm install
docker compose up -d db        # local Postgres 16 on :5432 (matches DB_* defaults)
pnpm run start:dev             # watch, http://localhost:${PORT}/api
pnpm run build                 # nest build -> dist/
pnpm run start:prod            # node dist/main
pnpm run seed                  # ts-node src/database/seeds/seed.ts
pnpm run migration:run         # CLI on src/database/data-source.ts (ts-node)
pnpm run migration:revert
pnpm run migration:generate -- src/database/migrations/Name
pnpm run migration:run:prod    # CLI on dist/database/data-source.js (run build first)
pnpm run migrate:deploy        # node dist/database/migrate.js (baseline-aware runner)
pnpm run test                  # ts-node + node:test (mapper spec; no jest)
```

- **No lint, format, or typecheck script/config.** `pnpm run test` runs only `src/modules/statement-import/services/statement-mapper.service.spec.ts`; verify everything else with `pnpm run build` plus manual HTTP calls. `*.spec.ts` is excluded from the build via `tsconfig.build.json`.
- `pnpm run seed` boots a full Nest app context, so it needs valid env (notably `JWT_SECRET`).
- Swagger is served at `/api/docs` only when `NODE_ENV !== 'production'`. All routes use the `/api` prefix. `PORT` falls back to `4002`; the server binds `0.0.0.0`.
- Global `ThrottlerGuard` allows **120 requests/minute per IP** (`app.module.ts`).

## Local env gotchas

- `validateEnv` (`src/config/env.validation.ts`) throws at boot unless `JWT_SECRET` is **≥32 chars**. This applies to `start:dev`, `start:prod`, and `pnpm run seed`.
- `JWT_EXPIRES_IN` is present in `.env`/`.env.example` but is **ignored**: `AuthService.signPair` hardcodes `expiresIn: '1d'` for both access and refresh tokens.
- The checked-out `.env` points at a **Neon** database with `DB_SYNCHRONIZE=true`, so local runs write to a real remote DB. For a throwaway DB, start `docker compose up -d db` and set `DB_HOST=localhost` (or unset `DATABASE_URL`, which takes precedence).
- CORS: in dev any origin is reflected; in production only `CORS_ORIGINS` (comma-separated) is allowed.

## Auth & RBAC

- JWT is enforced globally (`JwtAuthGuard` in `app.module.ts`); opt out per handler/class with `@Public()`.
- Routes are `POST /api/auth/registro`, `POST /api/auth/login`, `POST /api/auth/refresh`, `GET /api/auth/profile` — **not** the `/auth/register` and `/auth/me` paths the README claims.
- `@UsuarioActual()` (alias `@CurrentUser()`) returns the caller with a normalized `userId` (`userId`/`sub`/`id`).
- `JwtStrategy.validate` re-loads the user and rebuilds `permisos` from `roles`/`role_screens`/`screens` on **every request** (one extra DB read per call). An inactive user is rejected even with a valid token.
- RBAC: `roles` (integer id) → `role_screens` (CRUD flags) → `screens`. Admin roles get every active screen with full CRUD; normal roles only get assigned screens. Permissions are also embedded in the JWT at login/refresh.
- `AdminGuard` is applied only to `/users`. `/roles`, `/screens`, and `/role-screens` require JWT only — add `AdminGuard` yourself for new admin-only routes.
- Registration assigns `PermisosService.defaultRoleId()` (first active non-admin role) and seeds the default category catalog.

## Data & API conventions

- User-scoped entities extend `OwnedEntity` (adds indexed `userId` + FK `ON DELETE CASCADE`); others extend `AppBaseEntity` (UUID id + timestamptz timestamps).
- Services take `userId` first and must verify that referenced accounts/categories/debts belong to that user. Never trust ids from the request alone.
- Money is `DECIMAL(14,2)` mapped to `number` via `decimalTransformer`; round computed values with `round2` (`src/common/decimal.transformer.ts`). Domain enums live in `src/common/enums.ts`; unique violations become 409 via `rethrowUnique`.
- Success responses are wrapped by `TransformInterceptor`: `{ message, ...data }`, arrays → `{ message, items }`. Decorate handlers with `@ResponseMessage()` + `@ApiGlobalResponse()` instead of hand-building the envelope. Errors are normalized by `HttpExceptionFilter` to `{ statusCode, message, path, timestamp }`.
- Two pagination DTOs coexist: `PaginationQueryDto` (`src/common/dto/pagination-query.dto.ts`, `pagina`/`registros`/`buscar`, used by `/users`, `/roles`, `/screens`, `/role-screens`, `/notifications`, `/categories` `GET .../paginado`) and `PaginationDto` (`src/common/pagination.dto.ts`, `page`/`limit`). Paginated services return `{ data, total }`. Match the surrounding controller.
- `ValidationPipe` uses `whitelist` + `forbidNonWhitelisted` + `transform`, so unknown fields return 400 and query strings are coerced.
- `GET /api/exports/*` (`dashboard/pdf|xlsx`, `transactions/pdf|xlsx`) writes buffers via `@Res()` and bypasses the response interceptor.
- Naming mixes English and Spanish (`concept`, `pagina`, `buscar`); follow the file you are editing.

## Statement import (bank PDFs)

- Module `src/modules/statement-import/`: `POST /api/statement-imports/parse` → returns `importId` + editable drafts; `POST /api/statement-imports/:id/commit` saves them inside one `DataSource.transaction`. Preview state lives in `statement_imports` (jsonb), not memory.
- History: `GET /api/statement-imports` (paginated `pagina`/`registros`/`buscar` + `status`/`accountId`, response `{ message, data, total }`) and `GET /api/statement-imports/:id` (stored header, drafts, checks, committed IDs).
- The LLM adapter is behind `STATEMENT_EXTRACTION_CLIENT`. `STATEMENT_LLM_PROVIDER` (`gemini` | `openai`) picks the client; if unset it is inferred from `STATEMENT_LLM_BASE_URL` (contains `generativelanguage.googleapis.com`) or the key prefix (`AIza`/`AQ.` → Gemini), else OpenAI. Gemini uses `GeminiStatementExtractionClient`: `generateContent` + `responseMimeType`/`responseSchema` (`toGeminiSchema` strips `additionalProperties`/`strict` and maps `['x','null']` → `nullable`) and the PDF as `inlineData`. OpenAI uses `OpenAiStatementExtractionClient` (Responses API + strict `json_schema`, PDF as `input_file`). Configure `STATEMENT_LLM_API_KEY`/`BASE_URL`/`MODEL`; without a key `parse` returns 503. Gemini defaults: `gemini-3.5-flash`, timeout 120s, 32k output, PDF ≤ ~14 MB (inline limit ~20 MB); optional `STATEMENT_LLM_TEMPERATURE`/`STATEMENT_LLM_THINKING_LEVEL`.
- `StatementMapperService` is pure (no DB) and owns the domain rules: merchant rules before AI, `income` vs non-`income` categories, transfers without `categoryId`, direction→type, balance reconciliation and duplicate detection. `pnpm run test` covers it.
- `merchant_rules` is a per-user table applied before the model suggestion; `parse` also accepts ad-hoc rules in `merchantRules`.
- `main.ts` raises the JSON body limit to 20 MB so `pdfBase64`/`text` payloads work; the multipart `file` path is capped at 15 MB.

## Database & migrations

- `DATABASE_URL` overrides the `DB_*` values. TLS is resolved once in `src/config/database.config.ts` (shared by `app.module.ts`, `data-source.ts`, and `migrate.ts`): explicit `DB_SSL` wins, then `sslmode` in the URL, then host detection (TLS for public domains like Neon; none for `localhost`, `host.docker.internal`, single-label hosts such as `db`/`dpg-xxxx-a`, `.local`/`.internal`).
- Dev relies on `DB_SYNCHRONIZE=true`; env validation rejects it when `NODE_ENV=production`.
- Four migrations cover the whole schema: `InitialSchema`, `AddSavingsGoalEntries`, `AddRbacNotificationsAndCalendar`, `AddStatementImports` (`statement_imports` + `merchant_rules`). On a fresh DB, `migration:run` creates everything. They use `uuid_generate_v4()`, so `uuid-ossp` is required (migrations create it with `IF NOT EXISTS`).
- `src/database/migrate.ts` is the container runner: it baselines `InitialSchema` when `users` already exists and `AddSavingsGoalEntries` when `savings_goal_entries` exists (DBs created with synchronize), then applies pending migrations. The RBAC migration is idempotent (`IF NOT EXISTS`).
- `data-source.ts` loads entities via glob `src/**/*.entity.{ts,js}`, so new entities are picked up automatically there; the Nest app uses `autoLoadEntities` via `TypeOrmModule.forFeature` in each module.
- `schema:log` still reports cosmetic drift (explicit constraint/index names vs TypeORM hashes). Review the generated SQL before committing a new migration.

## Seeding

- `pnpm run seed` creates `SEED_USER_EMAIL` if missing (via `AuthService.register`, so it also gets default categories) and then forces the `Administrador` role. It also creates base accounts and, with `SEED_DEMO_DATA=true`, Oct-2025 demo data. Expected dashboard totals: income **20,100**, expenses **26,619**, net **-6,519**, liquidity **20,830**.
- `GET /api/seed` is **public** and runs a different, idempotent seeder (`SeedService` + `src/modules/seed/data/inicio.ts`) that also creates roles, screens, role-screen permissions, and users such as `superAdmin@god.com`. It never truncates but does write a lot; avoid pointing it at real data.
- In production `GET /api/seed` requires header `x-seed-token` equal to `SEED_TOKEN`; if `SEED_TOKEN` is unset it always returns 401.

## Docker & Render

- `Dockerfile` is multi-stage: build installs with `pnpm install --frozen-lockfile`, runtime with `--prod`; runs `docker-entrypoint.sh` as user `node`. `pnpm-workspace.yaml` is **required** in the image because it declares `allowBuilds` (without it pnpm 11+ fails with `ERR_PNPM_IGNORED_BUILDS`).
- `docker-entrypoint.sh` runs `node dist/database/migrate.js` with retries (`MIGRATION_ATTEMPTS`/`MIGRATION_RETRY_SECONDS`) unless `RUN_MIGRATIONS=false`, then `exec node dist/main.js`. It exits 1 if migrations keep failing, so deploys fail instead of booting with an incomplete schema.
- `.dockerignore` excludes `node_modules`, `dist`, `.env`, and docs: the build must not depend on host files.
- `render.yaml` defines the Docker web service `capital-flow-api` (`plan: free`, health check `/api/health`). It does **not** create a database; `DATABASE_URL` (Neon) is set in the dashboard. `JWT_SECRET` and `SEED_TOKEN` are generated by Render; `CORS_ORIGINS` and `DATABASE_URL` are manual.
- `GET /api/health` is public, runs `SELECT 1`, and bypasses RBAC; it is Render's health check.

## Repo quirks

- `README.md` starts with unresolved merge-conflict markers and is stale (wrong auth paths, port 3001, `/reports`-only view). Trust code + `package.json`.
- Two dashboard surfaces: `/api/dashboard/*` is the richer, current one (used by PDF/XLSX exports); `/api/reports/*` (`dashboard`, `budget-overview`, `analytics`) is the older summary API.
- Non-obvious nesting: budget calendar at `/api/budgets/calendar` (module in `budgets/calendar/`); savings goals expose `/api/savings-goals/:id/deposits|withdrawals|entries`.
