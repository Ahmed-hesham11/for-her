# `lib/db/` — isolated MySQL layer (Phase 4 infrastructure)

Status: **built and unit-tested with fakes; NOT integrated.** Nothing in the app imports `lib/db`. Reverting =
delete `lib/db/`, `tests/db-*.test.ts`, and `npm uninstall mysql2`.

## Files
| File | Purpose |
|---|---|
| `lib/db/config.ts` | Reads env vars, validates, never echoes values in errors |
| `lib/db/errors.ts` | `BusinessError` (message === code, like the Postgres RPCs), `DatabaseError`, MySQL errno mapping, SIGNAL→BusinessError |
| `lib/db/pool.ts` | `globalThis` singleton `mysql2` pool, lazy creation, `db` Queryable, `pingDb`, `closePool` |
| `lib/db/transaction.ts` | `withTransaction(fn, {isolationLevel?, retries?})` |
| `lib/db/index.ts` | Public exports |

## Environment variables (server-only, never `NEXT_PUBLIC_`)
`DATABASE_URL=mysql://user:pass@host:3306/db` (URL-encode special chars in the password) **or**
`DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME`.
Tunables, all with small neutral defaults that do **not** assume Hostinger limits:
`DB_POOL_SIZE` (4), `DB_CONNECT_TIMEOUT_MS` (10000), `DB_QUERY_TIMEOUT_MS` (30000, 0 = off),
`DB_QUEUE_LIMIT` (100), `DB_IDLE_TIMEOUT_MS` (60000), `DB_SSL` (off).
`.env.example` was intentionally **not** edited yet.

## Behaviour
- **Pool:** created on first query (never at import); one per process via `globalThis`; `utf8mb4`; `timezone: "Z"`;
  `dateStrings: true`; DECIMAL/BIGINT returned as **strings** (no silent float money); `multipleStatements: false`;
  keep-alive; session `time_zone = '+00:00'` on every new connection.
- **Queries:** `db.query / queryOne / execute` use `?` placeholders only (client-side escaped by mysql2; arrays expand in
  `IN (?)`). Per-query timeout from config.
- **Transactions:** one dedicated connection; COMMIT on success, ROLLBACK on any throw; connection always released, or
  **destroyed** if BEGIN/ROLLBACK/COMMIT fails; deadlock (1213) and lock-wait (1205) retried (default 2×, jittered);
  `BusinessError` and all other errors never retried. The callback must be safe to re-run (DB work only).
- **Errors:** 1062→`duplicate_entry` (replaces Postgres `23505`), 1451/1452→`foreign_key`, 1213→`deadlock`,
  1205→`lock_timeout`, connection/too-many-connections→`connection`, 1048/1406/1264/1292→`data_invalid`.
  `DatabaseError.message` is e.g. `DB_DUPLICATE_ENTRY_1062` — no SQL, values, host or credentials; original error kept in `.cause` for server logs.
  A MySQL `SIGNAL` (errno 1644) whose message is `UPPER_SNAKE` becomes a `BusinessError`, so triggers/procedures can keep the old ids.

## Test status (honest)
- `tests/db-layer.test.ts`: **35 unit tests pass** (in-memory fakes; layer logic only).
- `tests/db-integration.test.ts`: **13/13 pass against a real MariaDB 11.8.9** (local Docker container `forher-mariadb-test`,
  `127.0.0.1:3307`, database `forher_test`, throwaway root password; image `mariadb:11.8.9`; separate from any production DB —
  the test file refuses any database whose name lacks "test"). Verified on the real server:
  Arabic + emoji round-trip (utf8mb4) · DECIMAL exact string (`"0.10"`) · dates as UTC strings, session `time_zone = +00:00` ·
  duplicate key → `duplicate_entry` · rollback on `BusinessError` · concurrent `SELECT … FOR UPDATE` (12 buyers / 5 stock → exactly 5 succeed, stock 0) ·
  JSON round-trip + `JSON_CONTAINS` · **JSON arrives auto-parsed (`object`) on MariaDB 11.8.9 + mysql2** (earlier assumption that MariaDB returns text was wrong; repositories still use one tolerant parse helper) ·
  recursive CTE + window function · `GET_LOCK` · **`SKIP LOCKED` genuinely skips** (second claimer gets only rows the first didn't lock) ·
  **real deadlock (1213) detected and retried to success** by `withTransaction`.
- Local container defaults seen: `sql_mode=STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_AUTO_CREATE_USER,NO_ENGINE_SUBSTITUTION`, `max_connections=151`, utf8mb4.
  These are the *image's* defaults, **not** Hostinger's — Hostinger's `sql_mode`, `max_user_connections`, and process model are still unverified.
- Run again: `docker start forher-mariadb-test`, then
  `TEST_MYSQL_URL=mysql://root:testpw_local_only@127.0.0.1:3307/forher_test npm test`. Stop: `docker stop forher-mariadb-test`; remove: `docker rm -f forher-mariadb-test`.

## Still depends on Hostinger compatibility (Phase 0) — not assumed anywhere
Version is reported by the owner as MariaDB 11.8.9 (not independently verified on the host), `SKIP LOCKED`/CTE/window/JSON all pass on that version locally,
`max_user_connections` (sets the right `DB_POOL_SIZE`), Remote MySQL for local→Hostinger access, whether the Node app is one process,
`sql_mode`/server timezone (layer forces session UTC but `sql_mode` is left to the server — confirm strictness), SSL requirement.

## Still depends on the actual PostgreSQL schema (Phase 2/3) — not created
Final MySQL DDL, column types/lengths, FK/ON DELETE rules, indexes, `order_number` generation, which triggers become DB triggers.

## Not done on purpose
No integration into the app, no changes to Supabase code, APIs, business logic or auth, no schema, no data migration, Supabase deps untouched
(`package.json` only gained `mysql2 ^3.24.6`).

## Awaiting approval before integration
Next step once approved: Phase 5/6 begins by porting one low-risk read module (categories) behind the layer, keeping Supabase code in place until each module is verified.
