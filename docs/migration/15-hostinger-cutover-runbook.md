> **SUPERSEDED (2026-11-20) by `docs/deployment/01-08`**, which use the confirmed hosting facts (GitHub deploy, no SSH, uploads path) and add the trigger/binary-logging finding. Kept for history.

# 15 — Cut-over runbook: existing forher-272.com on Hostinger (Supabase → MariaDB)

Status: **PLAN ONLY. Nothing has been executed, deployed or changed.** Every step marked 🔒 needs explicit owner approval before it is run.
Scope: the only infrastructure change is the database. Domain, DNS, hosting account, `UPLOAD_DIR`, image URLs and `/uploads/*` stay as they are.

## 0. Missing information (blocks the plan; answer these first)
| # | Question | Why it matters | How to find out |
|---|---|---|---|
| 1 | **How does the live site run today?** Hostinger Node.js Web App (hPanel), VPS (README mentions nginx and `/var/www/for-her-uploads`), or something else? | Decides the whole deploy/rollback mechanism. The repo has no PM2/Passenger/Dockerfile/server script, so I cannot infer it. | hPanel → Websites → this site → Node.js / Advanced. Which plan exactly? |
| 2 | Plan name and whether it supports Node.js 22 (earlier docs say "Unlimited Web Hosting"; Hostinger's Node.js apps are normally Business/Cloud/VPS) | If the current plan cannot run Node, this is a blocker for the *existing* site too, so the answer to #1 likely resolves it | hPanel |
| 3 | How is the current build deployed? (Git integration, zip upload, SSH `git pull` + `npm run build`, local build uploaded) | Defines "minimum files to update" and the rollback copy | hPanel / SSH |
| 4 | Is SSH access available? | Needed for a fast file-level backup and rollback | hPanel → SSH |
| 5 | Current production env vars (names only, not values) and where they are set | Must add `DATABASE_URL`, `DB_POOL_SIZE`; keep `NEXT_PUBLIC_SITE_URL`, `UPLOAD_DIR`, `META_*` | hPanel |
| 6 | **Actual path of `UPLOAD_DIR` and its size**; is it outside the deploy dir? | Backup and "survives redeploy" | SSH `du -sh`, hPanel file manager |
| 7 | MariaDB host and port the app must use (usually `localhost` when app and DB are on the same account), plus DB user privileges | `.env` value; user needs SELECT/INSERT/UPDATE/DELETE/CREATE/ALTER/INDEX/REFERENCES/TRIGGER (and LOCK TABLES for dumps) | hPanel → Databases; `SHOW GRANTS` |
| 8 | InnoDB, `sql_mode`, `max_connections`, `innodb_lock_wait_timeout`, and whether `SET SESSION transaction_isolation='READ-COMMITTED'` is allowed | The pool sets it on every connection; if refused, every request fails | Section 3 probes (read-only) |
| 9 | Process model: single Node process or several? | total connections = processes × `DB_POOL_SIZE` ≤ 75; in-memory cache and login throttle are per process | log `process.pid` on two requests |
| 10 | Remote MySQL: is it needed? | Only if the data load runs from the dev machine rather than on the host | hPanel → Remote MySQL |
| 11 | Is the Hostinger MariaDB database `u893466605_for_her` empty and dedicated to this app? | Schema load must not collide with anything | phpMyAdmin |
| 12 | Maintenance window you accept (writes frozen for the final sync) | Orders placed on Supabase after the final export would be lost | owner decision |
| 13 | Does the whole app (all pages, not only `/uploads`) go through Next, i.e. does the current site already serve `/uploads/*` via `app/uploads/[...path]/route.ts`? | Image URLs must keep resolving | `curl -I` a live image URL (read-only) |

## 1. What stays unchanged
Domain and DNS, hosting account, SSL, `UPLOAD_DIR` contents and location, all image/video URLs (stored absolute as `https://forher-272.com/uploads/...` — **do not rewrite**), `/uploads/*` route, UI, features, business logic, `META_*` settings, cron call to `/api/cron/meta-events`, the Supabase project (kept untouched and live as rollback until Section 9).

## 2. What must be backed up (before anything 🔒)
1. **Supabase**: fresh full `pg_dump` + the JSON-lines export (`scripts/migration/export-supabase.sh`, read-only) — kept outside git and off the web root (contains PII). A copy of 2026-11-20 already exists in `C:\forher-backup\export_20261120\`, but it will be stale at cut-over.
2. **Production site files**: the current deploy directory (archive it) and a copy of the current env var list (names + values stored securely, not in git).
3. **`UPLOAD_DIR`**: an archive/copy, plus a file count and size (`find "$UPLOAD_DIR" -type f | wc -l`; DB references 13,235 URLs). Never delete or move files.
4. **Hostinger MariaDB**: dump of the target database even if empty (phpMyAdmin export), so its prior state is restorable.
5. Git: tag the exact commit being deployed; the pre-migration code is `bcd40e5`.

## 3. Read-only verification on Hostinger (no changes)
Run in phpMyAdmin → SQL:
```sql
SELECT VERSION(), @@sql_mode, @@max_connections, @@max_user_connections, @@innodb_lock_wait_timeout, @@character_set_server;
SHOW ENGINES;            -- InnoDB DEFAULT/YES
SHOW GRANTS;
SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE();   -- expect 0 before schema load
```
Then on the host: `node -v` (22.x), memory/CPU available for `next build`, can the app process write `UPLOAD_DIR`, and confirm the process model (#9).
Isolation probe (this is the one the app depends on): `SET SESSION transaction_isolation='READ-COMMITTED'; SET SESSION sql_mode='STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION,ERROR_FOR_DIVISION_BY_ZERO';` must both succeed.
**Stop and report if** InnoDB is missing, either SET is refused, or Node 22 is unavailable.

## 4. Database changes needed (🔒 each)
1. Apply `db/mariadb/001_schema.sql` to the **staging** database first (a second DB on the same account if the plan allows, otherwise the empty production-target DB before any traffic): 21 tables, 26 FK, 35 CHECK, 4 triggers, collation `utf8mb4_unicode_nopad_ci` (needed because categories `Accessories` / `Accessories ` both exist).
2. Data load: `scripts/migration/import-mariadb.mjs` **refuses non-loopback hosts on purpose**. Production load therefore needs a deliberately approved variant: either (a) run it on the host/SSH against `localhost`, after relaxing that guard behind an explicit flag, or (b) generate a SQL file from the verified local `forher_dev` copy and import via phpMyAdmin/CLI (size permitting). Which one depends on answers #4/#10. I will prepare this change only after you approve the approach.
3. Preserve quirks, do not normalise: `Accessories`/`Accessories ` categories, `suppliers.phone` 255, coupon `used_count` mismatch, empty purchases tables, stock values; set `orders` AUTO_INCREMENT ≥ 324.
4. Compare after load: row counts per table, `SUM` of order totals, products/colour counts, against `docs/migration/08-data-audit.md`, then `scripts/migration/smoke-read-paths.ts`.

## 5. Application files that must be updated
Not "the whole site rebuilt": a new build of the same app with these source changes (all in the working tree, uncommitted) — `lib/db/*`, `lib/services/*`, `lib/admin/*`, `lib/auth/*`, `lib/storefront-data-server.ts`, `lib/meta-outbox-store.ts`, `app/**` routes/pages that call them, `middleware.ts`, `package.json`/`package-lock.json` (adds `mysql2`, removes `@supabase/supabase-js`), `.env.example`. Deployment artefact = the same kind the site uses today (#3): `.next` build + `node_modules` + `package.json` + `public`. **Not touched:** `UPLOAD_DIR`, `.env*` values other than the DB ones.
Env changes: add `DATABASE_URL` (or `DB_*`), `DB_POOL_SIZE` (default 4; keep processes × pool ≤ ~60). The old `SUPABASE_*` vars become unused and may stay set until Section 9. `NEXT_PUBLIC_SITE_URL` must remain `https://forher-272.com`.
`next.config.ts` still allow-lists only unsplash + the site host, so images are unaffected.

## 6. Test the new database safely (before any traffic moves) 🔒
1. Deploy the new build **side by side**, not over the live one: a second app instance/subdomain-free path is only possible if the plan allows (#1/#2). If it does not, test locally against a staging load of the Hostinger DB (loopback tunnel or Remote MySQL allow-list of your IP) and accept that Hostinger runtime behaviour is verified only at cut-over, with rollback ready.
2. Against the staging DB: `smoke-read-paths.ts`, then HTTP/API suite, then a manual run: register, login, browse, cart, checkout (test order), admin login, create/edit product, upload an image (confirms writes to the real `UPLOAD_DIR` and URL), then **delete the test data**.
3. Verify 20 random existing image URLs return 200 and a sample of DB-referenced files exists on disk (read-only reconciliation).
4. Check `SHOW PROCESSLIST` / connection count under 60 concurrent requests stays well below 75.
Gate: do not proceed unless every check passes.

## 7. Cut-over procedure 🔒 (needs go-ahead and a window)
1. Announce window; put the live site in maintenance or stop order creation (write freeze). Supabase stays running.
2. Final export from Supabase (read-only), reload MariaDB from scratch (`--reset` equivalent on the *new* DB only), re-run count/sum comparison and smoke tests.
3. Archive current site files (Section 2). Set the new env vars. Deploy the new build over the same site, same domain.
4. Restart the app. Verify: home, a product page, an old image URL, login as customer and admin, a test order (then remove it), cron endpoint with bearer secret, error log clean.
5. Lift the freeze. Monitor logs and `SHOW PROCESSLIST` for 24–48 h.

## 8. Rollback
- **Trigger:** any failed verification in step 7.4, or errors/deadlocks/connection exhaustion afterwards.
- **Before real MariaDB orders exist:** restore the archived site files and the previous env vars (Supabase), restart. Supabase is untouched, so this is complete and takes minutes. `UPLOAD_DIR` is never modified by the rollback.
- **After MariaDB orders exist:** there is no reverse sync. Export those orders from MariaDB and re-enter them on Supabase manually (or fix forward). This is why the freeze window is short and monitored.
- The empty/loaded MariaDB DB can be dropped or reloaded; it never affects Supabase.

## 9. After success (not before) 🔒
Keep Supabase for an agreed period (suggest ≥ 14 days); take a final Supabase backup; only then pause (not delete) the project; delete nothing without a separate approval.

## Next step
Answer Section 0 (#1–#3 first). With those I can finalise the exact deployment steps and prepare the production data-load script variant for your approval.
