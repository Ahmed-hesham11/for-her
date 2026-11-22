# 16 — Production readiness assessment (2026-11-21)

**Production cutover: NO-GO until you approve. Continue with review and the manual verification steps below.**

## Verified
- **[LOCAL]** The app runs entirely on MariaDB: 231/231 tests, 9/9 E2E, tsc/eslint/build clean. The local import matches the 2026-11-20 export exactly (doc 15).
- **[HOSTINGER, owner-run probe]** Connection, MariaDB 11.8.9, InnoDB, all CRUD/DDL **privileges**, TRIGGER privilege, READ-COMMITTED, strict sql_mode, UTC session, SKIP LOCKED, JSON/UUID, native UUID type, Arabic and emoji round-trip: no failures. Binary logging was reported OFF.

## Remaining risks and the safest way to retire each
| # | Risk | Why it is open | Safe verification |
|---|---|---|---|
| 1 | **Real DDL never executed on Hostinger** (privilege is not proof) | The probe skipped `--ddl-probe`. `001_schema.sql` uses 26 FKs, CHECKs, native UUID and JSON columns. | Ask Hostinger for a *second, empty scratch database* (hPanel → Databases; needs your approval, no site or DNS impact). Run `001_schema.sql` and `import-production.mjs --rehearse` there, never against `u893466605_for_her`. If a second DB is not available, the schema load happens at cutover. The real DB is empty today, so a failed load can be undone by dropping the tables. |
| 2 | `002_triggers.sql` never run on Hostinger | Binlog reported OFF, so it should work; unverified. | Same scratch DB. The app works without triggers. |
| 3 | App never run on Hostinger's Node 22 hosting | No staging, by your decision. | The first real run is the cutover itself, so keep the rollback ready (deployment/10) and smoke-test before announcing. |
| 4 | Connection limit of 75 | Pool size is per process. | deployment/09 §3. |
| 5 | Remote latency and shared-hosting limits | Local perf does not predict Hostinger. | Measure after cutover; watch the first 24 h. |
| 6 | `/uploads` files on Hostinger | Cannot be checked from here. | Manual File Manager checks (deployment/09 §6) or read-only HTTP fetches of sample image URLs from the live site. |
| 7 | **Hostinger deploys `main`, and the migration is uncommitted on `main`** | Any commit plus push to `main` deploys to production at once. | Never commit to `main` without the approved procedure (deployment/09 §1). |
| 8 | Final data is newer than the export | The live site keeps taking orders. | Fresh export after write freeze (deployment/09 §4). |
| 9 | The 805 sessions | Not decided. | **Recommendation: do not import; customers log in again.** Needs your decision. |
| 10 | No confirmed maintenance mode | Unknown in hPanel. | deployment/09 §3. |
| 11 | Meta CAPI | The real pixel ID is a code fallback. | Production keeps its current values. Local or test builds should set `NEXT_PUBLIC_APP_ENV=staging`. |

## Manual actions (yours)
1. Review docs 15, 16, deployment/09 and 10.
2. Decide on sessions (skip recommended), the maintenance window, and whether to request a scratch DB (risk 1).
3. In hPanel, look only and change nothing: confirm the Node app type, whether env vars are editable per app, whether a stop or maintenance option exists, and the File Manager state of `/home/u893466605/for-her-uploads` (file count, permissions).
4. Keep Supabase untouched. Before cutover, store a private copy of the current production env values (Supabase keys, current `UPLOAD_DIR`, Meta values). Rollback needs them.

## Requires explicit approval (none of this was done)
Commit; any push or branch deploy; creating a scratch DB; loading schema or data into Hostinger; env var changes; write freeze; cutover.
