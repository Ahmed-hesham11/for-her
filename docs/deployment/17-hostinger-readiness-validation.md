# 17 — Hostinger Deployment Readiness Validation

Date: 2026-11-21

Status: **SOURCE-COMPLETE / HOSTINGER-RUNTIME UNVERIFIED / PRODUCTION NO-GO**.

This report is limited to the remaining Hostinger-specific deployment requirements. It does not rerun or repeat the completed migration, export, authentication, API, browser or E2E audits.

No Hostinger hPanel, Hostinger database, Supabase database or live Node.js runtime was accessed. No settings, DNS records, environment values, branches or deployments were changed.

## 1. Scope and source documents reviewed

- `docs/deployment/13-hostinger-environment-variables.md`
- `docs/deployment/15-production-cutover-preparation.md`
- `docs/deployment/16-export-reliability-validation.md`
- `docs/deployment/17-hostinger-final-configuration.md`
- `docs/deployment/19-production-cutover-runbook.md`
- Existing deployment documents `01-hostinger-compatibility.md` through `11-final-production-blockers.md`
- `package.json`, `next.config.ts`, database, upload, Meta/Cron and deployment scripts

## 2. Node.js runtime readiness

### Verified from source

- The application is a Next.js 15 App Router/React 19 application.
- `package.json` provides:
  - `npm run build`
  - `npm start`
  - `npm run dev`
- Upload routes declare `runtime = "nodejs"` and use Node filesystem and stream APIs.
- There are no application-native database or password modules requiring a Hostinger-specific `.node` build; the database client is `mysql2`.
- `README.md` requires Node.js 20+ and lists Node 22 as the Hostinger target.
- The repository does not declare a package-level `engines` field pinning an exact Node version.

### Verified locally, not Hostinger

- The local validation environment is Node `v24.14.1` / npm `11.11.0`.
- Local production build and local test suites have passed.
- Local Node 22 compatibility was not executed.

### Hostinger checks still required

- Confirm that the hPanel Node app is configured for **Node.js 22.x**.
- Confirm the selected framework preset is Next.js/App Router or the equivalent Next.js start workflow.
- Confirm hPanel supplies `PORT` to `next start`.
- Confirm the build command is `npm install && npm run build` and the start command is `npm start`.
- Confirm which deployment root hPanel uses.
- Confirm that a first build under Node 22 completes successfully.

**No claim is made that Hostinger Node 22 connectivity or runtime behavior is confirmed.**

## 3. MariaDB runtime configuration

### Verified from source

- Preferred server-only connection: `DATABASE_URL=mysql://<user>:<url-encoded-password>@<host>:3306/<database>`.
- Supported alternative: `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`.
- `DATABASE_URL` takes precedence over individual `DB_*` values.
- The pool uses `mysql2` with:
  - `utf8mb4`
  - placeholder statements
  - `multipleStatements=false`
  - string-preserving decimal and bigint handling
  - lazy pool creation
  - one pool per Node process
- New connections set:
  - `time_zone='+00:00'`
  - strict SQL mode
  - `transaction_isolation='READ-COMMITTED'`
- Pool defaults:
  - `DB_POOL_SIZE=4`
  - connect timeout `10,000 ms`
  - query timeout `30,000 ms`
  - queue limit `100`
  - idle timeout `60,000 ms`
  - TLS disabled
- `scripts/deployment/pool-check.ts` verifies database, version, UTC, strict mode and READ-COMMITTED and performs only a read-only query.

### Hostinger checks still required

- Confirm the Hostinger Node app can reach the MariaDB host. It may require `localhost` or `srv991.hstgr.io`; this is unverified.
- Confirm whether remote/MySQL TLS is required and whether `DB_SSL=true` verifies successfully.
- Confirm `SET SESSION transaction_isolation` and strict SQL mode are accepted for the application user.
- Confirm `InnoDB`, `utf8mb4`, native UUID support and required privileges.
- Confirm optional trigger privilege and behavior; triggers are not required by the application.
- Confirm whether the production database is already empty and ready for the import.

### Connection-budget result

- Limit: 75 connections for the Hostinger database user.
- Prepared target: no more than 60 application connections, leaving 15 for administration/import tools.
- Formula: `process_count × DB_POOL_SIZE ≤ 60`.
- Conservative source default: `DB_POOL_SIZE=4`.
- One process with more load can use 8 after host process count and load are verified.

The actual Node process count and live connection usage remain unverified.

## 4. Environment variable readiness

### Build-time variables

These must be present during `npm run build`:

- `NEXT_PUBLIC_SITE_URL=https://forher-272.com`
- `NEXT_PUBLIC_META_PIXEL_ID=<unchanged current public Pixel ID>`
- `NEXT_PUBLIC_APP_ENV` must be absent or not `staging`

Changing a `NEXT_PUBLIC_*` value requires a rebuild and restart.

`NEXT_PUBLIC_SITE_URL` is read by `next.config.ts` and must contain a valid absolute URL with scheme. A missing or invalid value can break Next image configuration and public image rendering.

### Runtime-only variables

- `DATABASE_URL` or the complete `DB_*` alternative
- `DB_POOL_SIZE` and optional DB timeout/queue/idle variables
- `DB_SSL`
- `UPLOAD_DIR`
- `UPLOADS_READ_ONLY`
- `META_CAPI_ACCESS_TOKEN`
- `META_CAPI_TEST_EVENT_CODE`
- `META_GRAPH_VERSION`
- `META_CRON_SECRET`

Runtime-only changes require restart; they do not require a source rebuild, except when changing values for a new runtime process in combination with a deployment.

### Required and preserved Meta configuration

- Preserve the existing public Pixel ID behavior.
- Preserve the existing Meta CAPI access token.
- Preserve the existing Meta Cron secret only if cron is enabled.
- Remove `META_CAPI_TEST_EVENT_CODE` before/after production smoke testing.
- Keep `META_GRAPH_VERSION=v24.0` only if preserving the current default is desired; it otherwise defaults safely in code.

Meta CAPI is disabled/fails closed when its token or Pixel ID is unavailable. The outbox remains available for later delivery.

## 5. Cron and scheduled task readiness

### Verified from source

- Endpoint: `/api/cron/meta-events`.
- Supports `GET` and `POST`.
- Requires `Authorization: Bearer <META_CRON_SECRET>`.
- The secret must be at least 16 characters.
- The route is Node.js-compatible and dynamically executed.
- It returns row counts, not PII, on success.

### Hostinger checks still required

- Confirm whether an hPanel cron is currently scheduled.
- Confirm the scheduled URL and method.
- Confirm the bearer secret is configured exactly as the application environment variable.
- Confirm cron frequency and timeout do not overlap inappropriately.
- Confirm the first real cron run appears as expected and does not expose secrets in logs.

If no cron is enabled, `META_CRON_SECRET` is not required for traffic handling, but the Meta event outbox will not drain automatically.

## 6. Persistent uploads readiness

### Verified from source

- Production upload directory must be:
  - `/home/u893466605/for-her-uploads`
- Public URL prefix must remain:
  - `https://forher-272.com/uploads/`
- `UPLOAD_DIR` is read at runtime.
- The current default is `<process.cwd()>/uploads`, which is deploy-managed and unsafe for persistent files.
- Runtime upload and delete operations use Node filesystem APIs.
- The upload route:
  - streams files to disk
  - rejects read-only mode
  - validates folders, declared size and actual media content
  - supports only configured image/video types
- The serving route supports range requests and returns 404 for missing or escaped paths.
- Database image URLs may remain absolute and unchanged; the migration must not rewrite the origin or URL prefix.

### Hostinger checks still required

- Confirm `/home/u893466605/for-her-uploads` exists and is outside deploy-managed directories.
- Confirm it survives redeploy/restart.
- Confirm the Node process can create directories and files.
- Confirm the Node process can delete unreferenced test files.
- Verify practical permissions, usually 755 for directories and 644 for files, with the Node user as owner or appropriately writable.
- Confirm existing files remain untouched during deployment.
- Confirm existing public URLs return `200`/appropriate range responses.
- Create a test product and test upload/delete only in the test product; never delete real production images.
- If the full 12,903-reference audit is performed, it must remain read-only.

`UPLOAD_DIR` is a deployment blocker until this folder is confirmed persistent and writable.

## 7. GitHub and hPanel deployment workflow

### Verified from source/documentation

- Build command: `npm install && npm run build` or the equivalent hPanel build command.
- Start command: `npm start`.
- The repository deploy integration is reported to use GitHub.
- Hostinger hPanel has no per-commit rollback; rollback is Git-based.
- Environment variables must be set before deploying a build that consumes them.
- Runtime variables require restart; build-time variables require rebuild.
- Migration work must not be committed or pushed to `main` before the owner-approved cutover.
- Rollback should redeploy the old Supabase-compatible commit and restore the old environment values.

### Hostinger checks still required

- Confirm the actual connected branch.
- Confirm whether hPanel permits changing the branch without redeploying immediately.
- Confirm the repository/deployment root.
- Confirm Node 22 is available and selected.
- Confirm build/start command and framework preset.
- Confirm environment variables are supplied to the build step.
- Confirm restart and redeploy behavior.
- Confirm the deployment log and runtime log locations.
- Confirm health/startup checks and whether a stop/maintenance action is available.
- Confirm whether the app has one process or multiple processes.
- Confirm that no per-commit hPanel rollback button is assumed to exist.

## 8. Health, logging and rollback

### Source-verifiable health checks

- Database: `/api/shipping-rates` requires a working MariaDB connection.
- Pool: `scripts/deployment/pool-check.ts` reports `POOL OK` when UTC, strict mode and READ-COMMITTED are applied.
- Application: home, category and product routes exercise database and image configuration.
- Logs must contain no URL credentials or secret values.

### Manual Hostinger readiness checks

- Confirm HTTP start failure/success logs.
- Confirm the app restarts after a redeploy.
- Confirm the MariaDB connection appears in hPanel/phpMyAdmin as normal.
- Confirm `Threads_connected` remains below the 75-user budget.
- Confirm 5xx, database, cron and upload failures are visible in hPanel logs.
- Confirm the rollback commit `bcd40e5` is identifiable and reachable.
- Confirm private copies of current environment values and Supabase/MariaDB backups exist.

Rollback is lossless only before any real write reaches MariaDB. After live MariaDB orders exist, rollback requires freeze, export/reconciliation or manual re-entry and is not automatically lossless.

## 9. Missing configuration or blockers

The following remain blockers or unresolved dependencies:

1. Node 22 runtime not confirmed on Hostinger.
2. Hostinger Node process count not confirmed.
3. MariaDB host inside the Node app not confirmed (`localhost` versus `srv991.hstgr.io`).
4. MariaDB TLS requirement not confirmed.
5. MariaDB session settings not confirmed on the production account.
6. The deployment root and branch are unverified.
7. hPanel environment variable availability during build is unverified.
8. `PORT` injection by hPanel is unverified.
9. Upload folder existence, ownership, permissions and redeploy survival are unverified.
10. Existing upload URLs and disk contents remain manually unverified.
11. Cron schedule and current bearer secret setup are unverified.
12. No approved Hostinger stop/maintenance freeze method is confirmed.
13. No Hostinger staging runtime test was performed.
14. The migration code remains uncommitted and must remain off production until explicit approval.
15. The PostgreSQL write-frozen export and Hostinger import have not been run.

## 10. Source-verified versus manual verification matrix

| Requirement | Source verification | Hostinger manual verification |
|---|---|---|
| Node 22 target | Package requirements/documented target | Node 22 selected and starts app |
| Build/start commands | `package.json` scripts | hPanel command/root/PORT behavior |
| MariaDB URL format | Code and config tests | Real host/user/database/TLS behavior |
| Pool and totals | Code and pool tests | Real process count and live connection usage |
| Build-time variables | Source and `next.config.ts` | hPanel build receives `NEXT_PUBLIC_*` |
| Runtime variables | Source and `.env.example` | hPanel runtime values and restart |
| Meta Pixel/CAPI | Source and tests | Existing live values and CAPI behavior |
| Cron | Route and authorization code | hPanel schedule and live delivery |
| Upload storage | Route and filesystem code | Folder, permissions and redeploy survival |
| Deployment branch | Git and documentation | Connected branch/deployment root |
| Restart/logs/health | Scripts and routes | hPanel restart, logs and HTTP behavior |
| Rollback | Git and rollback docs | Redeploy route, timing and live smoke test |

## 11. Outdated documentation corrected

- `docs/deployment/15-production-cutover-preparation.md` now names `17-hostinger-readiness-validation.md` instead of the nonexistent `18-final-migration-readiness.md` reference.
- `docs/deployment/19-production-cutover-runbook.md` now names the new readiness report in its related-documents line.
- `docs/deployment/17-hostinger-final-configuration.md` remains the detailed environment-variable configuration reference.
- `docs/deployment/19-production-cutover-runbook.md` remains the operational runbook.
- `docs/deployment/16-export-reliability-validation.md` remains the export-reliability evidence.
- No application behavior or environment file was changed.

## 12. GO / NO-GO

### GO conditions for a later manual staging/rehearsal phase

- hPanel exposes the Node app and MariaDB settings to an authorized reviewer.
- Node 22, process count and deployment root are known.
- Database host/TLS/session behavior are tested safely.
- The persistent uploads directory is confirmed writable and outside deploy-managed folders.
- Existing environment values are privately preserved.
- Local export and import rehearsals are rerun with the latest verified export tooling.

### Production GO

**NO-GO.** Hostinger runtime connectivity and account-specific deployment behavior remain untested.

Recommended next step:

1. Obtain explicit owner approval for read-only hPanel inspection and a single scoped Hostinger compatibility check.
2. Confirm Node 22, process count, database host/TLS/session settings, deployment root/branch and uploads folder/permissions.
3. Do not change production settings or create DNS/staging resources in this step.
4. If the results pass, use the approved staging/rehearsal path in `19-production-cutover-runbook.md` before any cutover.

## 13. Final summary

Verified from source and local evidence:

- Node/deployment scripts and framework requirements
- MariaDB URL and pool implementation
- UTC, strict mode and READ-COMMITTED application setup
- Build-time versus runtime variables
- Required Meta/Cron/Pixel variables
- Persistent uploads route and runtime assumptions
- GitHub branch and Git-based rollback model

Unverified and requiring manual hPanel or live-runtime access:

- Node 22 and process count
- MariaDB host/TLS/session behavior
- Build environment injection
- Upload permissions and redeploy survival
- Cron, deployment root, restart/log behavior and live rollback

## 14. Exact files changed

Created:

- `docs/deployment/17-hostinger-readiness-validation.md`

Outdated references updated only if the report was created after reading:

- `docs/deployment/15-production-cutover-preparation.md`
- `docs/deployment/19-production-cutover-runbook.md`

No application source, environment file, deployment setting or DNS configuration was modified.