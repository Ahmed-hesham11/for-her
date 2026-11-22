# FOR HER Environment Variables

This document reflects variables found in the application and repository scripts. Secret values must remain in private environment files or Hostinger hPanel.

## Application database

| Variable | Required | Purpose | Local guidance | Test guidance | Hostinger production |
|---|---|---|---|---|---|
| `DATABASE_URL` | Yes, or DB_* alternative | Primary MySQL/MariaDB connection | Hostinger URL or loopback test URL | Loopback test database URL | `mysql://...@host:3306/database` |
| `DB_HOST` | Alternative to DATABASE_URL | MariaDB host | Local loopback or Hostinger host | `127.0.0.1` | Hostinger-approved host |
| `DB_PORT` | Optional alternative | MariaDB port | `3306` or `3307` locally | `3307` | `3306` |
| `DB_USER` | Alternative to DATABASE_URL | MariaDB user | Private local/test user | Local container root or test user | Hostinger database user |
| `DB_PASSWORD` | Alternative to DATABASE_URL | MariaDB password | Private local/test password | Test password only | Hostinger password |
| `DB_NAME` | Alternative to DATABASE_URL | MariaDB database | Hostinger or test database | Database name containing `test` | Hostinger database name |
| `DB_POOL_SIZE` | Optional | Connections per Node process | `4` or `8` | `8` | Keep total processes × size <=60 |
| `DB_CONNECT_TIMEOUT_MS` | Optional | TCP/handshake timeout | `10000` | `10000` | `10000` |
| `DB_QUERY_TIMEOUT_MS` | Optional | Per-query timeout | `30000` | `30000` | `30000` |
| `DB_QUEUE_LIMIT` | Optional | Pool queue limit | `100` | `100` | `100` |
| `DB_IDLE_TIMEOUT_MS` | Optional | Idle connection close time | `60000` | `60000` | `60000` |
| `DB_SSL` | Optional | TLS with certificate verification | `false` unless required | `false` | `true` only if Hostinger requires and verifies TLS |

## Public site and UI

| Variable | Required | Purpose | Local guidance | Test guidance | Hostinger production |
|---|---|---|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | Production required; build-time | Absolute site URL used in image host config | `http://127.0.0.1:3000` | `http://127.0.0.1:3110` | `https://forher-272.com` |
| `NEXT_PUBLIC_APP_ENV` | Optional | `staging` disables Pixel/CAPI | Leave unset or `staging` for isolated UI tests | `staging` | Must be absent in production |
| `NEXT_PUBLIC_META_PIXEL_ID` | Optional | Public browser Pixel ID | Test value or leave unset | Leave empty | Preserve existing public Pixel ID |

## Meta and cron

| Variable | Required | Purpose | Local guidance | Test guidance | Hostinger production |
|---|---|---|---|---|---|
| `META_CAPI_ACCESS_TOKEN` | Optional | Meta Conversions API server token | Leave empty for no real events | Empty | Preserve existing private token |
| `META_CAPI_TEST_EVENT_CODE` | Optional | Meta Test Events code | Leave empty | Empty | Empty in normal production |
| `META_GRAPH_VERSION` | Optional | Graph API version | `v24.0` | `v24.0` | `v24.0` unless intentionally changed |
| `META_CRON_SECRET` | Required only when cron is enabled | Bearer secret for Meta outbox route | Private dev value at least 16 characters | `e2e-cron-secret` | Existing private secret; exact match in cron URL |

## Uploads

| Variable | Required | Purpose | Local guidance | Test guidance | Hostinger production |
|---|---|---|---|---|---|
| `UPLOAD_DIR` | Production required | Server filesystem upload directory | Local dedicated upload folder | `./.e2e-uploads` | `/home/u893466605/for-her-uploads` |
| `UPLOADS_READ_ONLY` | Optional | Reject upload/delete operations | `false` | `true` | `false` or absent |

## Built-in and test variables

| Variable | Purpose | Notes |
|---|---|---|
| `NODE_ENV` | Runtime mode | Set automatically by Next.js or Playwright; do not manually copy secrets around it |
| `TEST_MYSQL_URL` | Unit/integration real MariaDB tests | Loopback only; database name must contain `test` |
| `PERF_MYSQL_URL` | Performance tests | Loopback only; database name must contain `test` |
| `E2E_MYSQL_URL` | Playwright E2E tests | Loopback only; database name must contain `test` |
| `TEST_NO_TRIGGERS` | Skip optional trigger assertions | `1` disables trigger expectation in tests |
| `RUNTIME_DB_URL` | Runtime audit scripts | Loopback test database only |
| `BASE_URL` | Runtime/UI audit base URL | Local loopback URL |
| `SERVER_PID` | Optional performance server process ID | Used only by performance reporting |
| `CRON_SECRET` | Runtime audit script credential | Use a test secret; never production |
| `SHOW_META_PAYLOAD` | Development test diagnostics | Leave unset |
| `PROBE_DATABASE_URL` | Hostinger compatibility probe | Operator-only; never normal runtime |
| `PROBE_DB_SSL` | Compatibility probe TLS switch | `true` only with a valid certificate |

## Migration and export variables

These are operator-only variables, not application runtime requirements.

| Variable | Purpose |
|---|---|
| `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `PGSSLMODE` | Fresh Supabase PostgreSQL backup/export |
| `PROD_IMPORT_URL` | Existing production importer target; private shell-only |
| `MIGRATE_TARGET_URL` | Loopback-only migration/comparison scripts |

## Supabase variables

The MariaDB application no longer reads these runtime variables. They are obsolete for normal application traffic and must not be introduced into the Hostinger build.

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

Keep private copies only for rollback evidence until Supabase retirement is approved. Migration/export scripts use `PG*`, not the Supabase JavaScript variables.

## Hostinger hPanel configuration

Configure under the Node.js application's Environment Variables section:

1. Set `DATABASE_URL` or all of `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`.
2. Set `NEXT_PUBLIC_SITE_URL` before the build.
3. Set `NEXT_PUBLIC_META_PIXEL_ID` and Meta server values consistently; remove `META_CAPI_TEST_EVENT_CODE` in normal production.
4. Set `UPLOAD_DIR` to the persistent production upload directory.
5. Set `META_CRON_SECRET` only if a cron schedule is enabled.
6. Leave `NEXT_PUBLIC_APP_ENV` absent.
7. Leave `UPLOADS_READ_ONLY` absent or set to `false`.
8. Ensure `PORT` is supplied by Hostinger; do not add a secret value in this document.

No deploy, DNS, database write, or credential rotation was performed while creating this documentation.
