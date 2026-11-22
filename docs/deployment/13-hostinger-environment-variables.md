# 13 — Hostinger Environment Variables Audit

Date: 2026-11-21

Status: documentation-only audit. No environment file was modified, no production credential was read or printed, and no Hostinger/Supabase connection was made.

## 1. Scope

The audit searched application code, scripts, tests, configuration, and migration documentation for:

- `process.env`
- `NEXT_PUBLIC_*`
- database configuration
- authentication/session configuration
- uploads
- Meta Pixel/CAPI
- cron and external integrations

The application has no environment-based session secret: custom sessions use opaque SHA-256 token hashes in the `sessions` table. The old Supabase code is not used by the migrated application.

## 2. Hostinger production variables

`DATABASE_URL` or the full `DB_*` alternative is required. The two connection forms are alternatives, not additions that should be mixed.

| Variable | Classification | Timing | Secret | Purpose | Default if missing |
|---|---|---|---|---|---|
| `DATABASE_URL` | Required (alternative to `DB_HOST` + `DB_USER` + `DB_NAME`) | Runtime | Yes | MariaDB connection URL | If no individual `DB_*` set, startup/application query fails with database-not-configured error |
| `DB_HOST` | Conditional Required | Runtime | No | MariaDB host when `DATABASE_URL` is unset | Empty string |
| `DB_PORT` | Conditional Optional | Runtime | No | MariaDB port | `3306` |
| `DB_USER` | Conditional Required | Runtime | Yes in practice | MariaDB user when `DATABASE_URL` is unset | Empty string |
| `DB_PASSWORD` | Conditional Required | Runtime | Yes | MariaDB password when `DATABASE_URL` is unset | Empty string |
| `DB_NAME` | Conditional Required | Runtime | No | MariaDB database name | Empty string |
| `DB_POOL_SIZE` | Optional; strongly recommended to set | Runtime | No | Maximum pooled connections per Node process | `4` |
| `DB_CONNECT_TIMEOUT_MS` | Optional | Runtime | No | TCP/handshake timeout | `10000` ms |
| `DB_QUERY_TIMEOUT_MS` | Optional | Runtime | No | Per-query client timeout; `0` disables it | `30000` ms |
| `DB_QUEUE_LIMIT` | Optional | Runtime | No | Waiting callers allowed when pool is exhausted; `0` is unlimited | `100` |
| `DB_IDLE_TIMEOUT_MS` | Optional | Runtime | No | Close idle pooled connections | `60000` ms |
| `DB_SSL` | Optional; Conditional | Runtime | No | Set `true` to require TLS verification | Off |
| `NEXT_PUBLIC_SITE_URL` | Required | Build-time and Runtime | No | Canonical public origin for metadata, sitemap, images and upload responses | `http://localhost:3000` |
| `UPLOAD_DIR` | Required | Runtime | No | Persistent disk location for uploaded products/categories/orders | `<current deploy directory>/uploads` |
| `NEXT_PUBLIC_META_PIXEL_ID` | Conditional Required for Meta Pixel/CAPI | Build-time | Public/non-secret | Meta Pixel ID | Code fallback to the current production Pixel ID |
| `NEXT_PUBLIC_APP_ENV` | Optional; staging-only | Build-time | No | Set exactly to `staging` to disable Pixel/CAPI; must be absent in production | Normal production behavior |
| `META_CAPI_ACCESS_TOKEN` | Conditional Required for CAPI | Runtime | Yes | Meta Conversions API access token | CAPI disabled/not configured |
| `META_CAPI_TEST_EVENT_CODE` | Optional | Runtime | No, but limit use to testing | Meta Events Manager test-event code | Unset; live events have no test code |
| `META_GRAPH_VERSION` | Optional | Runtime | No | Meta Graph API version | `v24.0` |
| `META_CRON_SECRET` | Required if Meta outbox cron is enabled | Runtime | Yes | Bearer secret for `/api/cron/meta-events` | Endpoint rejects all requests |
| `UPLOADS_READ_ONLY` | Optional; staging-only | Runtime | No | Set exactly `true` to refuse uploads and file deletion | `false` |
| `NODE_ENV` | Framework-provided Required | Build-time and Runtime | No | Sets secure cookies and development-only diagnostics | Next.js normally supplies `production` |

### Authentication/session security

No additional authentication variables are used. The application stores only SHA-256 token hashes in MariaDB. Cookies use:

- `HttpOnly`
- `SameSite=Lax`
- `Secure` when `NODE_ENV=production`

No `SESSION_SECRET`, JWT secret, Supabase auth secret, or cookie signing key is required by the migrated application.

## 3. Complete Hostinger MariaDB configuration

### Recommended URL form

`DATABASE_URL` should contain a placeholder-shaped value only:

```text
mysql://DB_USER_URL_ENCODED:<URL_ENCODED_PASSWORD>@srv991.hstgr.io:3306/u893466605_for_her
```

Known host-specific values:

- Database: `u893466605_for_her`
- User: `u893466605_ahmed_hesham`
- Host: `srv991.hstgr.io`
- Port: `3306`
- Maximum: 75 connections for the database user

Use URL encoding for password characters such as `@`, `:`, `/`, `#`, `?` and `%`. Hostinger may support `localhost` instead of `srv991.hstgr.io` from inside the Node application; this must be manually verified.

Alternative individual variables:

- `DB_HOST=srv991.hstgr.io` as a placeholder target, until the in-host behavior is verified
- `DB_PORT=3306`
- `DB_NAME=u893466605_for_her`
- `DB_USER=u893466605_ahmed_hesham`
- `DB_PASSWORD=<hostinger-database-password>`

Do not configure both forms with conflicting values. `DATABASE_URL` takes precedence.

### Pool configuration

The application limit should leave headroom below Hostinger's 75-connection limit.

- Target total: no more than 60 connections across all Node processes
- Recommended initial pool: `DB_POOL_SIZE=4` for a conservative single process
- If multiple processes exist: `process_count × DB_POOL_SIZE ≤ 60`
- The actual Hostinger process count is unresolved and must be manually confirmed

## 4. Exact deployment checklist

### Required at runtime

1. `DATABASE_URL`, or all of `DB_HOST`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME`
2. `DB_PORT=3306` if the individual-variable form is used
3. `UPLOAD_DIR=/home/u893466605/for-her-uploads`
4. `NEXT_PUBLIC_SITE_URL=https://forher-272.com`
5. `META_CRON_SECRET` if `/api/cron/meta-events` is scheduled

### Required for CAPI/Pixel

1. `NEXT_PUBLIC_META_PIXEL_ID=<current production Pixel ID>`
2. `META_CAPI_ACCESS_TOKEN=<Meta access token>`
3. Optionally `META_GRAPH_VERSION=v24.0`
4. Remove `META_CAPI_TEST_EVENT_CODE` from production

### Recommended runtime variables

- `DB_POOL_SIZE=<calculated-from-process-count>`
- `DB_CONNECT_TIMEOUT_MS=10000`
- `DB_QUERY_TIMEOUT_MS=30000`
- `DB_QUEUE_LIMIT=100`
- `DB_IDLE_TIMEOUT_MS=60000`
- `DB_SSL=true` only if confirmed required by Hostinger

### Build-time variables

These must be present during `next build`:

- `NEXT_PUBLIC_SITE_URL=https://forher-272.com`
- `NEXT_PUBLIC_META_PIXEL_ID=<production Pixel ID>`
- `NEXT_PUBLIC_APP_ENV` must be absent or not equal to `staging`

Changing a `NEXT_PUBLIC_*` variable requires a rebuild. A runtime environment-only restart is insufficient for an already-built bundle.

### Runtime-only variables

These require restart/reload only and do not require a rebuild:

- `DATABASE_URL` or `DB_*`
- Database pool/timeouts
- `UPLOAD_DIR`
- `UPLOADS_READ_ONLY`
- `META_CAPI_ACCESS_TOKEN`
- `META_CAPI_TEST_EVENT_CODE`
- `META_GRAPH_VERSION`
- `META_CRON_SECRET`

Changing `NEXT_PUBLIC_SITE_URL` affects both build-time Next configuration and runtime code, so rebuild and restart are safest.

## 5. Migration and tooling-only variables

These are not required to run the production Next.js server.

| Variable | Timing | Secret | Purpose |
|---|---|---|---|
| `PROBE_DATABASE_URL` | Manual tool runtime | Yes | Hostinger compatibility probe connection |
| `PROBE_DB_SSL` | Manual tool runtime | No | Enable TLS in the compatibility probe |
| `PROD_IMPORT_URL` | Manual import runtime | Yes | Gated MariaDB production import connection |
| `MIGRATE_TARGET_URL` | Local migration runtime | Yes | Loopback-only local MariaDB comparison/import |
| `TEST_MYSQL_URL` | Test runtime | Yes | Unit/integration throwaway MariaDB connection |
| `E2E_MYSQL_URL` | Test runtime | Yes | Playwright throwaway MariaDB connection |
| `PERF_MYSQL_URL` | Test runtime | Yes | Local performance-test MariaDB connection |
| `RUNTIME_DB_URL` | Audit runtime | Yes | Loopback runtime audit database |
| `TEST_NO_TRIGGERS` | Test runtime | No | Recreate the test schema without optional trigger SQL |
| `BASE_URL` | Audit/perf runtime | No | Local audit web-server origin |
| `SERVER_PID` | Audit runtime | No | Local server process ID for memory diagnostics |
| `CRON_SECRET` | Audit/runtime tool | Yes | Local audit secret for cron testing |
| `PGHOST` | Migration shell/runtime | No | PostgreSQL backup/export host |
| `PGPORT` | Migration shell/runtime | No | PostgreSQL backup/export port |
| `PGUSER` | Migration shell/runtime | Yes in practice | PostgreSQL backup/export user |
| `PGPASSWORD` | Migration shell/runtime | Yes | PostgreSQL backup/export password |
| `PGDATABASE` | Migration shell/runtime | No | PostgreSQL source database |
| `PGSSLMODE` | Migration shell/runtime | No | PostgreSQL export TLS mode |

Do not set migration-only variables on Hostinger production unless a controlled migration job requires them. `PROD_IMPORT_URL` and `PROBE_DATABASE_URL` are especially sensitive and should remain outside normal app environment configuration.

## 6. Unused, missing and inconsistent variables

### Variables missing or under-documented in `.env.example`

`.env.example` contains the core production variables but does not explicitly list:

- `DB_CONNECT_TIMEOUT_MS`
- `DB_QUERY_TIMEOUT_MS`
- `DB_QUEUE_LIMIT`
- `DB_IDLE_TIMEOUT_MS`
- `DB_SSL`
- `NODE_ENV`

The omission is low risk because these variables have validated defaults, but they are intentionally supported by `lib/db/config.ts` and should be documented for operational tuning.

Tool-only variables are correctly absent from the normal production example.

### Supabase variables no longer needed by the migrated application

The current MariaDB application does not reference:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- Supabase database/PG variables used only for the migration export

These variables should not be restored solely for the MariaDB build. During the rollback transition they may remain set privately because the old pre-MariaDB deployment can require them. Remove them only after the observation period and an explicit retention decision.

Supabase variables must never be placed in `NEXT_PUBLIC_*` on a publicly visible MariaDB build. The old `NEXT_PUBLIC_SUPABASE_URL` is public, while `SUPABASE_SERVICE_ROLE_KEY` must remain server-only.

### Inconsistent names

- Cron: production code uses `META_CRON_SECRET`; local audit tooling separately uses `CRON_SECRET`. They are not interchangeable.
- Database URL names: `DATABASE_URL` is the application variable; `PROBE_DATABASE_URL` and `PROD_IMPORT_URL` are tool-specific and intentionally isolated.
- Test DB names: `TEST_MYSQL_URL`, `PERF_MYSQL_URL`, `RUNTIME_DB_URL`, `E2E_MYSQL_URL` are different by purpose and are not production aliases.
- Supabase migration docs and migration shell commands use `PG*` variables, while the live application uses MariaDB variables.

### Dangerous defaults

1. `UPLOAD_DIR` default is inside the deployment working directory. A redeploy can remove it. Production must set the persistent expected path.
2. `NEXT_PUBLIC_SITE_URL` default is `http://localhost:3000`. Production builds must set the real public origin.
3. `NEXT_PUBLIC_META_PIXEL_ID` has a real production-Pixel fallback. This preserves existing behavior when absent, but accidental fallback in staging is prevented only by setting `NEXT_PUBLIC_APP_ENV=staging`.
4. `META_CRON_SECRET` unset means the cron endpoint rejects all requests; this is safe but silently disables delivery.
5. `META_CAPI_ACCESS_TOKEN` unset is fail-safe: CAPI events remain in the outbox instead of being sent without configuration.
6. `UPLOADS_READ_ONLY=true` is staging-only. It must be absent or `false` in production.
7. Database connection variables have no unsafe credential fallback; missing DB configuration fails closed.

### Public-secret exposure

No secret is currently assigned to a public name:

- `NEXT_PUBLIC_META_PIXEL_ID` is public by design.
- `NEXT_PUBLIC_SITE_URL` is public configuration.
- `NEXT_PUBLIC_APP_ENV` is public configuration only.

The CAPI token, cron secret, database password, and migration credentials must remain server/runtime variables. Do not rename any secret variable with a `NEXT_PUBLIC_` prefix.

## 7. External services and scheduled tasks

- Meta Pixel: browser-side, build-time Pixel ID
- Meta CAPI: server-side access token, runtime
- Meta outbox cron: `META_CRON_SECRET` protected `GET`/`POST` endpoint
- Hostinger MariaDB: runtime database pool
- Hostinger filesystem: runtime `UPLOAD_DIR` and public `/uploads` route
- No Redis, queue service, SMTP provider, payment gateway or separate session store is configured

## 8. Staging values

For a staging build that must not send live traffic:

- Set `NEXT_PUBLIC_APP_ENV=staging`
- Set `UPLOADS_READ_ONLY=true`
- Use an isolated staging/empty MariaDB database
- Set `UPLOAD_DIR` to an isolated staging directory
- Leave `META_CAPI_ACCESS_TOKEN` unset or point only to approved test configuration
- Remove `META_CAPI_TEST_EVENT_CODE` after testing
- Set `NEXT_PUBLIC_SITE_URL` to the staging origin when using a staging build

A staging build using `NEXT_PUBLIC_APP_ENV=staging` requires a rebuild because `NEXT_PUBLIC_*` is inlined at build time.

## 9. Rebuild and restart matrix

| Change | Rebuild | Restart | Notes |
|---|---|---|---|
| `DATABASE_URL` / `DB_*` | No | Yes | MariaDB pool is created lazily at first runtime query |
| `DB_POOL_SIZE` / DB timeouts | No | Yes | Pool is process-local and singleton |
| `UPLOAD_DIR` | No | Yes | Module reads the directory at runtime |
| `UPLOADS_READ_ONLY` | No | Yes | Runtime module value |
| `META_CAPI_ACCESS_TOKEN` | No | Yes | Server-runtime CAPI configuration |
| `META_GRAPH_VERSION` | No | Yes | Server-runtime |
| `META_CRON_SECRET` | No | Yes | Cron authorization reads runtime environment |
| `META_CAPI_TEST_EVENT_CODE` | No | Yes | Runtime CAPI test configuration |
| `NEXT_PUBLIC_SITE_URL` | Yes | Yes | Build-time Next configuration plus runtime metadata |
| `NEXT_PUBLIC_META_PIXEL_ID` | Yes | Yes | Next public bundle value |
| `NEXT_PUBLIC_APP_ENV=staging` | Yes | Yes | Disables browser Pixel and CAPI fallback at build time |
| Supabase rollback variables | No for old build? | Yes | Only the old pre-MariaDB build needs them; preserve privately |

## 10. Final Hostinger setup checklist

- [ ] Set `DATABASE_URL` or set the full `DB_*` alternative
- [ ] Verify the database host inside the Hostinger Node environment
- [ ] Set database port `3306`
- [ ] Set database name `u893466605_for_her`
- [ ] Set database user `u893466605_ahmed_hesham`
- [ ] Set `DB_POOL_SIZE` from the verified Node process count
- [ ] Set `NEXT_PUBLIC_SITE_URL=https://forher-272.com`
- [ ] Set `UPLOAD_DIR=/home/u893466605/for-her-uploads`
- [ ] Set `NEXT_PUBLIC_META_PIXEL_ID` to the approved production Pixel ID
- [ ] Set `META_CAPI_ACCESS_TOKEN` in server-only configuration
- [ ] Set `META_CRON_SECRET`
- [ ] Remove `META_CAPI_TEST_EVENT_CODE`
- [ ] Ensure `NEXT_PUBLIC_APP_ENV` is absent in production
- [ ] Ensure `UPLOADS_READ_ONLY` is absent or `false` in production
- [ ] Confirm TLS requirement and set `DB_SSL=true` only if required
- [ ] Keep MariaDB credentials outside source control
- [ ] Retain old Supabase variables only if they are needed for an approved rollback build
- [ ] Rebuild after every `NEXT_PUBLIC_*` change
- [ ] Restart after runtime variable changes

## 11. Summary

The complete audited variable set contains **41 unique names** across the application, tests, migration scripts and shell/documentation references.

For production application configuration:

- **Required:** 7 names
  - `DATABASE_URL` or the complete `DB_*` alternative
  - `NEXT_PUBLIC_SITE_URL`
  - `UPLOAD_DIR`
  - `NEXT_PUBLIC_META_PIXEL_ID`
  - `META_CAPI_ACCESS_TOKEN`
  - `META_CRON_SECRET` only if cron is enabled
  - `NODE_ENV` is framework-provided
- **Optional:** 9 names in the database, build/runtime and Meta areas
- **Conditional:** database alternative variables, staging variables, CAPI test variables, TLS, and migration/audit variables

The exact count depends on whether migration/test names are included; including all code, test and migration references, this audit identifies 41 unique names.

Unresolved issues:

1. Hostinger in-process Node host: `srv991.hstgr.io` versus `localhost`
2. Node process count and therefore final `DB_POOL_SIZE`
3. Whether Hostinger MariaDB requires `DB_SSL=true`
4. Whether the Meta Pixel/CAPI values are supplied unchanged in hPanel
5. Whether the existing `UPLOAD_DIR` and `/uploads` route are backed by persistent Hostinger storage
6. Whether the old Supabase variables must remain for rollback or can be removed after approval

No secret values were exposed and no existing source or environment file was modified.