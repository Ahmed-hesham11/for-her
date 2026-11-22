# 09 — Production cutover plan (PREPARED, NOT EXECUTED)

Nothing here has been run. Every step marked **[APPROVAL]** needs your explicit go-ahead at that moment.
Labels: **[LOCAL]** tested locally · **[HOSTINGER-PROBE]** owner-run probe · **[UNVERIFIED]** assumption.

## 1. Deployment safety (read first)
- Hostinger's GitHub integration is connected to `main`, and a push to `main` may deploy automatically [reported; not re-confirmed].
- The migration is **uncommitted** on `main`. Do not commit there. Whether another branch can be deployed is **[UNVERIFIED]** and I will not assume it.
- **Decision for you, before cutover:** how the migrated code reaches Hostinger. Options:
  - **(a)** In hPanel, change the connected branch to a `mariadb-migration` branch for the cutover. Pushing that branch deploys nothing while Hostinger watches `main`. Rollback is switching the branch back. **Recommended**, but you must first confirm in hPanel that the branch can be changed without redeploying immediately.
  - **(b)** Merge to `main` at the cutover moment only. The push is the deploy; rollback is a revert commit plus redeploy.
- No staging app or subdomain will be created.

## 2. Environment variables (Hostinger → the Node.js app's environment settings; names only, no values)
| Variable | Purpose | Required | Secret |
|---|---|---|---|
| `DATABASE_URL` (`mysql://USER:PASS@srv991.hstgr.io:3306/u893466605_for_her`, password URL-encoded) **or** `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | MariaDB connection. The app runs on the same Hostinger account, so `localhost` may work as the host. **[UNVERIFIED]**: test with the hostname that worked in the probe if `localhost` fails. | Yes | Yes |
| `DB_POOL_SIZE` | Connections per Node process (default 4) | No | No |
| `NEXT_PUBLIC_SITE_URL` | `https://forher-272.com` (build-time inlined) | Yes | No |
| `UPLOAD_DIR` | `/home/u893466605/for-her-uploads`, **keep the existing value** | Yes | No |
| `NEXT_PUBLIC_META_PIXEL_ID` | Existing pixel (build-time). Keep current. | Keep as is | No |
| `META_CAPI_ACCESS_TOKEN` | CAPI token. Keep current. | Keep as is | Yes |
| `META_CAPI_TEST_EVENT_CODE` | Only while testing; **remove** in production | No | No |
| `META_GRAPH_VERSION` | Default v24.0 | No | No |
| `META_CRON_SECRET` | Bearer secret for `/api/cron/meta-events` (16+ chars) | Keep as is | Yes |
| `NODE_ENV=production` | Normally set by `next start` | Auto | No |

- **Do not set** `NEXT_PUBLIC_APP_ENV=staging` or `UPLOADS_READ_ONLY=true` in production.
- **No session secret exists.** Sessions are opaque tokens stored in the `sessions` table, so no app secret needs creating.
- Supabase variables are not read by the new code. **Keep them in the environment (and a private copy) until rollback is no longer needed**: the old build needs them.
- Build/start: `npm install && npm run build`, then `npm start`. Node 22.x. **[UNVERIFIED]** how Hostinger injects `PORT`; `next start` honours `PORT`.

## 3. Connection pool sizing (max_user_connections = 75)
Total connections = processes × `DB_POOL_SIZE`. Keep total ≤ **60**, which leaves 15 for phpMyAdmin, the import and other tools.
- 1 process (expected on shared Node hosting): `DB_POOL_SIZE=8` → 8 of 75. Local load test used 8 with 60 concurrent requests, 0 failures [LOCAL].
- If Hostinger runs N processes: `floor(60 / N)`. For N=4, use 15. N=8 → 7.
- Never exceed `floor(60/N)`. If you see `ER_USER_LIMIT_REACHED` or `Too many connections`, lower it. **[UNVERIFIED]** the number of processes: ask hPanel/Hostinger support.

## 4. Data freeze, export and data-loss avoidance
The risk is orders or registrations arriving between the first backup and the cutover. The method is "freeze, then export once, then import": the final export is taken only after writes stop. Nothing written before the freeze is lost, because the final export includes it.
1. **Fresh Supabase backup [APPROVAL: read-only access to Supabase]:** `pg_dump` custom format, SHA256, `pg_restore --list`, and a restore check as on 2026-11-20 (`C:\forher-backup\`). The old dump stays unmodified.
2. **Freeze writes.** No maintenance mode is confirmed, so in order of preference:
   - **(i)** An hPanel option that stops the Node app or shows a maintenance page **[UNVERIFIED]**. The site is down for the window, which is the cleanest and the safest against lost orders.
   - **(ii)** Deploy a tiny maintenance build. Needs a separate decision and approval; not prepared.
   - **(iii)** No freeze, at the lowest-traffic hour, with a delta re-check. Not recommended: orders made in the gap can be missed. If used, compare order counts and max `created_at` between Supabase and the export immediately before and after the export.
3. **Final export** with `scripts/migration/export-supabase.sh` after the freeze. The import tool rejects exports older than the max age (default window; see `--max-export-age-hours`).
4. **Verify the export:** the file list, the row counts against Supabase `COUNT(*)`, `sum(total_amount)`, `max(created_at)`, `max(order_number)`.
5. **Sessions [your decision]:** recommended to skip all 805, so customers re-login (passwords are bcrypt and are imported). Otherwise they are imported as-is.

## 5. Import into Hostinger MariaDB [APPROVAL for each step]
1. Take a Hostinger DB backup (hPanel → Backups / phpMyAdmin export). The DB has 0 tables today, so this is a baseline.
2. Load `db/mariadb/001_schema.sql` into `u893466605_for_her`. **First real DDL on Hostinger.** If it fails, drop whatever was created; the DB started empty.
3. `import-production.mjs` in **PLAN** mode, then (optionally, on a scratch DB if approved) `--rehearse`.
4. `--execute` with `--confirm`, `--writes-frozen`, `--hostinger-backup-confirmed` and `--supabase-backup`. Single transaction: any failed verification rolls back.
5. Optionally load `002_triggers.sql` afterwards (not required).
6. Re-run the same checks as doc 15 against Hostinger: all 21 counts, the money sums listed there, 26 FKs, image URL set (12,903 + any new), category trailing-space names, emoji count. Any unexplained difference **aborts the cutover**.

## 6. Image verification
- URLs stay byte-identical (checked in doc 15). Files are on disk and are never touched by the import.
- **Manual [UNVERIFIED from here]:** in hPanel File Manager confirm `/home/u893466605/for-her-uploads` exists and is outside the deploy directory, that `products/` has the expected files, and permissions are 755 (dirs) / 644 (files) with the web user able to write.
- **Check the directory survives deploys:** a GitHub deploy replaces the app directory only; `/home/u893466605/for-her-uploads` is a sibling of it. Verify by checking the folder's modified time and file count before and after the first deploy.
- Sample 20 random image URLs over HTTP after cutover; compare the HTTP 200 count to the sample size. A full check of 12,903 URLs is possible with `scripts/deployment/image-audit.mjs` (read-only; run after approval).
- Admin image deletion removes files only when unreferenced; do not exercise delete on real images during smoke tests.

## 7. Cutover sequence [APPROVAL]
1. Confirm backups (Supabase dump + checksum, Hostinger DB, a private copy of all production env values, a note of the currently deployed commit `bcd40e5`).
2. Freeze (§4). 3. Final export + verification. 4. Schema + import + comparisons (§5).
5. Set env vars (§2) while the old site is still frozen/stopped.
6. Deploy the approved code (§1 option a or b); wait for build and start.
7. Smoke test (below) **before announcing or unfreezing**.
8. Unfreeze. Stay watching the first orders.
- No DNS change is needed: the domain, hosting account and `UPLOAD_DIR` stay the same.

## 8. Post-deployment smoke tests
Home page (images load); category and search; product with colours; register a new test account and log out and in again; old customer login (phone + existing password); cart → coupon → checkout with a clearly marked test order (cancel it and record it, so stock/coupon counters are reconciled by hand); order history; admin login; dashboard; products list; a super-admin-only page as a plain admin (must be refused). Review app logs for errors and for credentials (must be none). Confirm the new order row appears in MariaDB.

## 9. 24 h / 7 d monitoring
First 24 h: hourly look at the logs, order count vs expected, login failures, 5xx, slow pages, `SHOW STATUS LIKE 'Threads_connected'`, image 404s, Meta outbox backlog (`meta_event_outbox` pending rows). Days 2–7: daily the same; check `used_count` and stock for the orders created. Supabase stays untouched throughout.

## 10. Go/no-go gates before step 1
Doc 15 re-run is green; you reviewed docs 15/16/09/10; the `UPLOAD_DIR` check is done; the freeze method is chosen; the sessions decision is made; the deploy route (§1) is chosen. **Rollback (doc 10) read and understood.**
