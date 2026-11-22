# 11 — Final Production Blockers

Date: 2026-11-21. Status: **PRODUCTION NO-GO**.

## Completed and verified locally
- Git branch protection: `migration/mariadb-final-validation` created at `bcd40e5`; existing working tree preserved.
- Five extra JSON validity CHECK constraints audited; none reject existing source data.
- 21 MariaDB tables and 32,262 source rows compared with all exported source columns; 0 missing, extra or changed rows.
- Normal npm suite: 133 tests, 133 pass, 0 fail, 0 skipped.
- No-trigger npm suite: 133 tests, 133 pass, 0 fail, 0 skipped.
- TypeScript: clean.
- ESLint: 0 errors; 5 existing warnings in two migration/test scripts.
- Production build: clean after a stale `.next` artifact was removed.
- Playwright: 9/9 pass against the isolated loopback E2E MariaDB database.
- Staging Meta guard and upload guard source checks present; current tests pass.
- MariaDB pool/transaction implementation reviewed: lazy singleton pool, `DB_POOL_SIZE`, queue limits, rollback and connection destroy/release behavior, UTC and READ-COMMITTED setup.

## Completed but not Hostinger-tested
- MariaDB schema compatibility probe result is only Hostinger-owner evidence, not a live DDL execution.
- Optional trigger availability and runtime.
- Pool process count and total connection headroom.
- Upload disk location and permissions.
- Browser, Meta and cron behavior on Hostinger.
- Rollback deployment route.

## Not completed
- Full PostgreSQL isolated restore was not made clean; the local dump is intact but restore stubs/policy objects require additional separate validation.
- Realistic reverse-reconciliation scenario test MariaDB → PostgreSQL.
- Reverse reconciliation implementation.
- Fresh cutover export after a write freeze.
- Hostinger staging import and host smoke tests.
- Session migration decision execution.
- Production Meta CAPI traffic.

## Requires owner decision
1. Skip the 805 old sessions and force re-login (recommended) or import them (requires a reviewed exception process).
2. Choose the freeze/maintenance method.
3. Choose deploy route: migrate branch or merge to `main` at cutover.
4. Set `DB_POOL_SIZE` based on actual Node process count; target total ≤60.
5. Decide whether a scratch Hostinger database is available for DDL/rehearsal.

## Requires manual Hostinger action
- Confirm Node runtime and app process count.
- Run read-only or scratch-DH schema and trigger probes only as approved.
- Confirm `/home/u893466605/for-her-uploads`, write permissions and surviving deploy state.
- Confirm MariaDB backup and write-freeze capability.
- Confirm hPanel environment variables and maintenance mode.
- Run staged/production smoke tests.

## Requires explicit production approval
- Any commit or push.
- Any merge.
- Any DNS/hosting change.
- Any Supabase or Hostinger migration write.
- Setting production environment variables.
- Deployment or cutover.

## Exact next steps
1. Owner reviews and approves the local branch and migration reports.
2. Owner chooses session policy: skip old sessions.
3. Owner chooses maintenance/freeze and deployment route.
4. Owner performs Hostinger scratch DB/runtime/upload inspection.
5. Run a fresh local isolated PostgreSQL restore and reconciliation design review if rollback after writes is required.
6. Rehearse import on Hostinger scratch DB, without production.
7. If staging passes, obtain explicit cutover approval and perform the documented freeze/export/import sequence outside this local session.
