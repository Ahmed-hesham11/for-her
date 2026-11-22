# Phase 0 — Hostinger compatibility checklist

Status: **host NOT directly verified.** Owner reports MariaDB 11.8.9; feature support was proven on a local mariadb:11.8.9 container (see 02-db-layer.md), not on Hostinger itself. No access to hPanel / the Hostinger MySQL server from the dev machine, so
nothing below is claimed as passing. Each item has the exact way to obtain the answer.

## Local tooling found (dev machine)
| Tool | Status | Impact |
|---|---|---|
| Node | v24.14.1 (production target: 22.x) | Test on 22 before deploy |
| pg_dump / psql | NOT installed | Needed for Phase 2 backup — install PostgreSQL client tools (v15+ to match Supabase) |
| mysql / mysqldump | NOT installed | Needed for Phase 3/9 — install MySQL client or use Docker |
| Docker | installed, daemon NOT running | Start Docker Desktop to run a local MySQL 8 for tests (Phase 12) |
| DB connection string for Supabase | NOT present in `.env.local` (only API URL/anon/service-role keys) | pg_dump / the migration script cannot connect — see "Missing" |

## Questions to answer (run in phpMyAdmin → SQL tab, or hPanel)
```sql
SELECT VERSION();                                   -- MySQL 8.0+ or MariaDB 10.6+ required (SKIP LOCKED)
SELECT @@version_comment, @@sql_mode;
SHOW VARIABLES LIKE 'max_connections';
SHOW VARIABLES LIKE 'max_user_connections';         -- the real cap on shared hosting
SHOW VARIABLES LIKE 'innodb_lock_wait_timeout';
SHOW VARIABLES LIKE 'character_set_server';
SHOW VARIABLES LIKE 'time_zone';
SHOW ENGINES;                                       -- InnoDB must be DEFAULT/YES
-- feature probes
SELECT JSON_EXTRACT('{"a":[1,2]}', '$.a[1]');                          -- JSON
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<3) SELECT * FROM n;  -- recursive CTE
SELECT GET_LOCK('probe', 1), RELEASE_LOCK('probe');                    -- named locks
SELECT 1 FROM (SELECT 1) t FOR UPDATE SKIP LOCKED;                     -- SKIP LOCKED (errors on old versions)
```
Also record: database size limit and inode limit (hPanel → Databases), whether **Remote MySQL** is allowed
(needed only for the one-off data migration from the dev machine; add the dev IP in hPanel → Remote MySQL),
and whether the DB host is `localhost` for the Node app.

## Hosting questions (hPanel)
1. **Does "Unlimited Web Hosting" run Node.js apps?** Hostinger's Node.js Web App feature exists on
   Business/Cloud plans; confirm it is available on this plan and Node 22 can be selected.
   If not, the plan must be upgraded (Business/Cloud/VPS) — this is a blocker, not a detail.
2. **Process model:** check whether the Node app is run through Passenger/LiteSpeed (often single process,
   may be recycled/idle-killed) or PM2/cluster. This decides whether `memo-cache` (in-process) stays
   consistent and whether the pool must be rebuilt after a restart. Log `process.pid` on two requests to confirm.
3. **Persistent disk:** confirm `UPLOAD_DIR` is outside the deploy directory and survives redeploys.
4. **Middleware runtime:** Next 15.5 supports `export const config = { runtime: "nodejs" }` in middleware
   (stable in 15.5). Must be tested on Hostinger. Fallback: rely on `requireAdmin()` (already a full
   DB-verified fallback) and keep middleware only as a cheap cookie-presence gate.
5. **Build limits:** RAM/CPU limits during `next build` (may need to build locally and upload `.next`).
6. **Cron:** hPanel cron calling `/api/cron/meta-events` with `Authorization: Bearer $META_CRON_SECRET` (already designed that way).

## Feature → MySQL requirement map
| Postgres feature in use | MySQL replacement | Needs |
|---|---|---|
| `FOR UPDATE SKIP LOCKED` (claim_meta_events) | same syntax | MySQL 8.0.1+ / MariaDB 10.6+ |
| `pg_advisory_xact_lock(user)` | `GET_LOCK()` or `SELECT … FROM profiles WHERE id=? FOR UPDATE` | InnoDB |
| `jsonb_array_elements`, `jsonb_build_object` | parse/build in TypeScript | — |
| `generate_series` (revenue by day) | recursive CTE or JS day list | CTE: MySQL 8 / MariaDB 10.2+ |
| `DISTINCT ON`, `row_number` | window functions | MySQL 8 / MariaDB 10.2+ |
| `ILIKE` | utf8mb4_unicode_ci (case-insensitive) | collation |
| `text[]`, `jsonb` columns | `JSON` | MySQL 5.7+ / MariaDB 10.2+ (MariaDB JSON = LONGTEXT alias, behaves differently from MySQL JSON → test) |

If the server is **MariaDB**: `JSON` is an alias of LONGTEXT (with a JSON validity CHECK). Observed on 11.8.9 + mysql2: values are returned auto-parsed; keep a tolerant parse helper anyway.

## Decision gates
- Version < MySQL 8.0.1 / MariaDB 10.6 → propose outbox claim via `UPDATE … SET lease_token=? WHERE … LIMIT n` + select-by-token (no SKIP LOCKED) before proceeding.
- `max_user_connections` ≤ 10 → pool `connectionLimit` = 3–5, no per-request connections.
- Node app not supported on the plan → stop and upgrade plan before Phase 3.

## Verified by the owner on the real Hostinger DB (2026-11-20)
| Item | Value | Source |
|---|---|---|
| Database / user | `u893466605_for_her` / `u893466605_ahmed_hesham` | owner |
| Server | `11.8.9-MariaDB-log` | owner (`SELECT VERSION()`) |
| Charset / collation | `utf8mb4` / `utf8mb4_unicode_ci` | owner |
| `max_user_connections` | **75** | owner |
Consequences: `DB_POOL_SIZE` default 4 is far below the cap (no change needed; revisit only if several Node processes run — total = processes × pool size).
Still UNVERIFIED on Hostinger: DB hostname + port, InnoDB availability, `sql_mode`, `max_connections`, `innodb_lock_wait_timeout`, Remote MySQL access,
Node.js 22 / Next.js 15.5 deployment method on *Unlimited Web Hosting*, process model (single vs multiple), persistent `UPLOAD_DIR`, middleware Node runtime.
Local Docker results (mariadb:11.8.9) are NOT evidence about any of these.
