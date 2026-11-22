# 17 — Hostinger final configuration (verified against the source)

Date: 2026-11-21 · Branch `migration/mariadb-final-validation`. Placeholders only: no real secret appears here.
Status: **documentation. Nothing was changed in Hostinger, Supabase, `.env.local` or any environment.**

Legend: **[SOURCE]** verified in the code by reading it · **[TESTED]** exercised by a test · **[UNVERIFIED]** depends on Hostinger and must be checked by hand.

## 1. Verification result for doc 13
I compared `13-hostinger-environment-variables.md` with the code (`lib/db/config.ts`, `lib/db/pool.ts`, `lib/uploads.ts`, `lib/site.ts`, `lib/meta-*.ts`, `lib/cron-auth.ts`, `app/**`, `next.config.ts`, `middleware.ts`).
- **The variable list is complete and correct: the runtime code reads exactly 22 names**, all of them in doc 13: `DATABASE_URL`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_POOL_SIZE`, `DB_CONNECT_TIMEOUT_MS`, `DB_QUERY_TIMEOUT_MS`, `DB_QUEUE_LIMIT`, `DB_IDLE_TIMEOUT_MS`, `DB_SSL`, `NEXT_PUBLIC_SITE_URL`, `UPLOAD_DIR`, `NEXT_PUBLIC_META_PIXEL_ID`, `NEXT_PUBLIC_APP_ENV`, `META_CAPI_ACCESS_TOKEN`, `META_CAPI_TEST_EVENT_CODE`, `META_GRAPH_VERSION`, `META_CRON_SECRET`, `UPLOADS_READ_ONLY`, `NODE_ENV`. No Supabase variable is read (enforced by `tests/no-supabase.test.ts`). No session/JWT secret exists.
- **Details doc 13 leaves out (added below):**
  1. `META_CRON_SECRET` must be **at least 16 characters**, otherwise every cron request is rejected (`lib/cron-auth.ts:5`).
  2. `DB_SSL=true` turns on TLS with **strict certificate verification** (`rejectUnauthorized: true`, `lib/db/pool.ts:114`); a self-signed certificate would make every query fail.
  3. `DATABASE_URL` must start with `mysql://` or `mariadb://`; **it wins** over `DB_*` when both are set; numeric ranges are enforced and an out-of-range value stops the app with an error that names the variable, never its value (`lib/db/config.ts`).
  4. `NEXT_PUBLIC_SITE_URL` is read by `next.config.ts` **during `next build`** to allow-list the image host. It must be a full URL with scheme; a bare domain makes the build fail. **If it is missing at build time, every page that shows a product image fails with a 500** ("hostname is not configured under images"; reproduced locally). This is the highest-impact build-time setting — see §3 and the hPanel check in §6.
  5. Doc 13 §9 line "Supabase rollback variables — No for old build?" is unclear: the old pre-migration build needs its Supabase variables **at runtime and build time**; the new build needs none.
- **Corrected recommendation for `DB_POOL_SIZE`:** doc 13 suggests 4 (the code default). A pool of 8 is a better start for one Node process (a 25-concurrent-request local load peaked at 9 connections, 0 failures). Both are safe; the rule that matters is in §4.

## 2. Variables to set on Hostinger (names, classification, defaults)
`R` = required · `C` = conditional · `O` = optional · build = needs `next build` again when changed · restart = runtime only.
| Variable | Class | Secret | Default if unset | Changing it needs | Value / placeholder |
|---|---|---|---|---|---|
| `DATABASE_URL` | **R** (or the `DB_*` set) | **Yes** | none → app cannot reach the database | restart | `mysql://<DB_USER>:<URL_ENCODED_PASSWORD>@<DB_HOST>:3306/<DB_NAME>` |
| `DB_HOST` / `DB_USER` / `DB_NAME` | C (when no `DATABASE_URL`) | user: yes in practice | empty → error | restart | `<host>` / `<db-user>` / `<db-name>` |
| `DB_PASSWORD` | C | **Yes** | empty | restart | `<db-password>` |
| `DB_PORT` | O | No | `3306` | restart | `3306` |
| `DB_POOL_SIZE` | **recommended** | No | `4` (range 1–100) | restart | `<floor(60 / processes)>`, e.g. `8` for one process |
| `DB_CONNECT_TIMEOUT_MS` | O | No | `10000` | restart | leave unset |
| `DB_QUERY_TIMEOUT_MS` | O | No | `30000` (`0` = none) | restart | leave unset |
| `DB_QUEUE_LIMIT` | O | No | `100` (`0` = unlimited) | restart | leave unset |
| `DB_IDLE_TIMEOUT_MS` | O | No | `60000` | restart | leave unset |
| `DB_SSL` | C | No | off | restart | `true` **only** if Hostinger requires TLS and its certificate verifies (§6 item 2) |
| `NEXT_PUBLIC_SITE_URL` | **R** | No | `http://localhost:3000` (and **images break**, see §1.4) | **build + restart** | `https://forher-272.com` |
| `UPLOAD_DIR` | **R** | No | `<deploy dir>/uploads` (a redeploy can wipe it) | restart | `/home/u893466605/for-her-uploads` (**keep the existing value**) |
| `NEXT_PUBLIC_META_PIXEL_ID` | **keep as is** | No (public) | code falls back to the current production Pixel ID | **build + restart** | the value already in production, unchanged |
| `META_CAPI_ACCESS_TOKEN` | **keep as is** | **Yes** | CAPI off, events wait in the outbox | restart | `<existing token>` |
| `META_CAPI_TEST_EVENT_CODE` | must be **absent** in production | No | none | restart | (unset) |
| `META_GRAPH_VERSION` | O | No | `v24.0` | restart | leave unset |
| `META_CRON_SECRET` | **keep as is** (needed only if the cron job is scheduled) | **Yes** | endpoint rejects everything | restart | `<existing secret, ≥ 16 chars>` |
| `NEXT_PUBLIC_APP_ENV` | must be **absent** in production | No | normal behaviour | **build + restart** | (unset) — `staging` blanks Pixel and CAPI |
| `UPLOADS_READ_ONLY` | must be **absent or `false`** in production | No | `false` | restart | (unset) |
| `NODE_ENV` | set by `next start` | No | — | — | `production` (makes the session cookie `Secure`) |
| `PORT` (Next.js itself) | **[UNVERIFIED]** whether Hostinger sets it | No | 3000 | restart | provided by the Node app panel |

**Supabase variables (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`): do not remove, do not touch.** The live site still runs on Supabase; they are needed until the observation period ends and you approve (rollback needs them too). The MariaDB build ignores them. They must never be copied into a `NEXT_PUBLIC_*` name other than the existing ones.

**Preserve the current Meta integration:** do not change, add or remove the three Meta values (`NEXT_PUBLIC_META_PIXEL_ID`, `META_CAPI_ACCESS_TOKEN`, `META_CRON_SECRET`) during the migration. Whatever is in hPanel today stays. If `NEXT_PUBLIC_META_PIXEL_ID` is not set there today, the code's built-in fallback keeps the same Pixel.

## 3. Build-time vs runtime on Hostinger
- **Build-time** (baked into the bundle or into `next.config.ts` when `next build` runs): `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_META_PIXEL_ID`, `NEXT_PUBLIC_APP_ENV`. The build must run **with these variables already set**; changing one later needs a rebuild + restart.
- **Runtime** (read when the server starts or on each use): everything else. Changing one needs a restart only.
- **[UNVERIFIED] Do the panel's variables reach the build step on Hostinger's GitHub deployment?** If the build runs without them, `NEXT_PUBLIC_SITE_URL` would be missing and product images would 500. Check this on the first deploy (§6 item 9). **Option needing your approval** to make this impossible: commit a `.env.production` containing only `NEXT_PUBLIC_SITE_URL=https://forher-272.com` (not a secret). I have not added it.
- **Never** put a value in a file that is committed unless it is public configuration. `.env*` is git-ignored except `.env.example`.

## 4. Connection pool and the 75-connection limit
Total connections = (number of Node processes) × `DB_POOL_SIZE`. Keep the total **≤ 60**, leaving 15 for phpMyAdmin, the import tool and the probe.
| Node processes | `DB_POOL_SIZE` |
|---|---|
| 1 (expected) | 8 (default 4 also works) |
| 2 | 15 |
| 4 | 15 |
| 8 | 7 |
The process count on Hostinger is **[UNVERIFIED]** (§6 item 3). If unknown, use `DB_POOL_SIZE=4` (even 15 processes stay at 60). Symptoms of too many: `ER_USER_LIMIT_REACHED` / "Too many connections" → lower the value and restart. The login throttle is per process, so more processes also multiply its limit (10 failures × processes).

## 5. Where and how to set them (Hostinger hPanel)
**[UNVERIFIED] exact menu names; follow what hPanel shows.** Expected path: hPanel → Websites → *forher-272.com* → **Node.js** (or **Deployments / Git**) → the application's **Environment variables** section.
1. Set the variables of §2 exactly as named (names are case-sensitive; no quotes; no spaces around `=`).
2. Put the password in `DATABASE_URL` URL-encoded (`@ : / # ? %` become `%40 %3A %2F %23 %3F %25`).
3. Use **placeholders from a private password-manager entry**; never paste values into chat, tickets or Git.
4. Save, then rebuild/redeploy (build-time names) or restart (runtime names).
5. After each change record in the cutover log: who, when, which names (not values).
**Do not change anything in hPanel until the cutover is approved** (doc 19). Until then this document is a plan.

## 6. Hostinger readiness checks (manual, hPanel/File Manager only)
Do not use the production database as a staging database and do not create a staging database or app without approval. Each item: *what to check · how · pass criteria*.
1. **MariaDB from the Node app.** After the approved deploy, call `/api/shipping-rates` (needs the database) and run `scripts/deployment/pool-check.ts` from your PC against the same database with the same URL. *Pass:* a governorate list; `POOL OK`, isolation `READ-COMMITTED`, `+00:00`, strict mode.
2. **Host name and TLS.** From inside Hostinger the host may be `localhost` instead of `srv991.hstgr.io` [UNVERIFIED]. Try `DB_SSL` unset first; if the connection is refused for lack of TLS, set `DB_SSL=true` and check the certificate verifies. *Pass:* app connects with the chosen host/TLS setting; record which.
3. **Node process count.** Ask Hostinger support or read the Node app panel. *Pass:* a number; then set `DB_POOL_SIZE` from §4.
4. **Pool within 75.** During the smoke test run `SHOW STATUS LIKE 'Threads_connected'` in phpMyAdmin. *Pass:* far below 75 (expected ≈ pool size).
5. **Persistent upload directory.** File Manager: `/home/u893466605/for-her-uploads` exists, is **outside** the app/deploy folder, and survives a redeploy (note its modified time and file count before and after the first deploy). *Pass:* unchanged.
6. **Upload permissions.** The folder and its sub-folders `products`, `categories`, `orders` are writable by the Node user (typical 755 for folders, 644 for files). *Pass:* an admin test upload works **on a test product only**, the file appears, and nothing existing changes.
7. **Existing image URLs.** Open 20 random product image URLs on https://forher-272.com/uploads/... in a browser (read-only), and compare the number of files in `products/` with the audit (12,903 distinct URLs). *Pass:* 20/20 load; counts agree. A full check: `scripts/deployment/image-audit.mjs` (read-only).
8. **Node.js version.** Node app panel shows **22.x**. *Pass:* 22.x (the local tests ran on 24.14; no 22-specific difference is known, run the first smoke test on 22).
9. **Environment variables.** Names and spelling as in §2; and the build received `NEXT_PUBLIC_SITE_URL` (home page loads with product images, not a 500). *Pass:* home page + one product page + one category page render.
10. **Deployment and rollback.** Know exactly how to redeploy commit `bcd40e5` and where the old environment values are stored (doc 19 §3, doc 10). *Pass:* the rollback owner has done a dry read-through; the old values are in a private copy.
