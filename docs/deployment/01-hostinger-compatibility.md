# 01 — Hostinger compatibility

Date: 2026-11-20. **Nothing in this folder has been executed against Hostinger, Supabase production or the live site.**

Legend — **[OWNER]** stated by the owner · **[DOCS]** from Hostinger's published documentation (vendor claims, checked 2026-11-20; confirm in hPanel) · **[LOCAL]** executed on this PC in Docker, not evidence about Hostinger · **[UNVERIFIED]** account-specific, nobody has checked · **[APPROVAL]** needs the owner's explicit go-ahead.

## 1. Facts about the live setup
| Fact | Source |
|---|---|
| Domain `forher-272.com`, hosting plan shown in hPanel as "Unlimited", deployed through **GitHub integration**, **no SSH** | [OWNER] |
| Uploads on disk at `/home/u893466605/for-her-uploads`, public at `https://forher-272.com/uploads/...`, ~13,235 DB references | [OWNER] |
| Database `u893466605_for_her`, user `u893466605_ahmed_hesham`, MariaDB `11.8.9-MariaDB-log`, utf8mb4 / utf8mb4_unicode_ci, `max_user_connections` 75 | [OWNER] |
| The live site already runs this Next.js app from GitHub on that account | [OWNER] — so some Node-capable runtime exists; **which one and its settings are [UNVERIFIED]** |

## 2. What Hostinger documents (Node.js / Next.js) — [DOCS]
- Managed Node.js web apps are offered on the **Business and Cloud** web-hosting plans (VPS/dedicated: manual). Supported Node versions: 18, 20, **22** (default), 24. Next.js can be deployed from GitHub; Hostinger handles build/runtime/routing.
- A connected GitHub branch **redeploys automatically on every commit**. A manual *Redeploy* pulls the latest commit of the connected branch. Only one deployment runs at a time per site.
- Deployment settings hold framework preset, branch, Node version, build command and **environment variables** (stored encrypted, not in the repo). Saving applies on the next push; *Save and redeploy* applies immediately. `NEXT_PUBLIC_*` variables are inlined at **build** time (restart is not enough); other variables are read at runtime (restart is enough).
- Files under `hbuilds/` and `public_html/` are managed by the deployment and **overwritten on every deployment**. Anything you need to keep must live outside them (the uploads folder is outside: good).
- **There is no per-commit rollback in hPanel**; rolling back means resetting/reverting Git and pushing.
- The plan name "Unlimited" could not be matched to Business/Cloud from public pages. **[UNVERIFIED]** — the practical test is whether hPanel shows a Node.js web app for this site today (Websites → Manage → Node.js / deployments).

## 3. Consequences for this migration
1. **Never push or merge migration work to the production branch** before the approved cutover. The code is uncommitted in the working tree on `main`; when you approve committing, it must go to a **separate branch** (suggested `mariadb-migration`). A push to the connected branch = a production deployment.
2. Rollback = redeploy the last Supabase commit **`bcd40e5`** (git revert/reset + push) **and** keep the old Supabase env vars in place until the end. See 07.
3. Runtime env var changes (`DATABASE_URL`, `DB_*`) need only a restart; but because a code deploy is happening anyway, set them **before** the deploy so the first build/start already has them.

## 4. Application requirements vs. what is known
| Requirement | Status |
|---|---|
| Next.js 15.5.27, React 19, Node 22 | App runs on Node 24 locally [LOCAL]; Node 22 not run locally (docs target it) — **[UNVERIFIED] on Hostinger**; select 22 in deployment settings (documented option [DOCS]) |
| Native add-ons | None: `mysql2`, `bcryptjs` are pure JS, `hash-wasm` is WASM; no `.node` files in `node_modules` outside Next/SWC/sharp [LOCAL] |
| Long-running process + DB pool | Pool is per Node process (default 4). Process count **[UNVERIFIED]**; keep processes × `DB_POOL_SIZE` ≤ ~60 (limit 75) |
| Writable persistent uploads folder | `UPLOAD_DIR=/home/u893466605/for-her-uploads` [OWNER]; write/delete permission from the Node process **[UNVERIFIED]** — procedure in 03 |
| Middleware | Cookie-presence gate only (Edge runtime); every admin page/action/route re-verifies session + role in the DB [LOCAL] |
| Cron for Meta events | `/api/cron/meta-events` with `Authorization: Bearer $META_CRON_SECRET` — existing setup, unchanged |

## 5. Database compatibility
### 5.1 Findings reproduced locally — [LOCAL]
Test bed: `mariadb:11.8.9` started with `--log-bin` and an app user holding only `ALL PRIVILEGES ON db.*` (no SUPER) — the closest local imitation of a shared host whose version string ends in `-log`.
| Check | Result |
|---|---|
| `SET SESSION transaction_isolation='READ-COMMITTED'`, strict `sql_mode`, `time_zone='+00:00'` without SUPER | **accepted** |
| `CREATE TABLE ... ENGINE=InnoDB`, full `db/mariadb/001_schema.sql` (21 tables, 26 FKs) | **loads cleanly** |
| `CREATE TRIGGER` | **rejected: error 1419 "You do not have the SUPER privilege and binary logging is enabled"** |
| App pool (`scripts/deployment/pool-check.ts`) against that server | `READ-COMMITTED`, strict mode, UTC applied; 21 tables seen |

**Why this matters:** Hostinger's `-log` suffix means binary logging is probably on, and a shared-hosting user normally has no SUPER. If so, the four triggers of the earlier schema could not be created and the schema load would have failed halfway.
**What was changed (code):** the triggers were made optional, and the application now does their work itself so behaviour is identical with or without them:
| Trigger | Now done by |
|---|---|
| `products_clamp_stock_ins/upd` (stock never below 0) | `GREATEST(stock_quantity - ?, 0)` in the two order paths (`lib/services/orders.ts`, `lib/admin/orders.ts`); other stock writes are `+ qty`, a validated non-negative set, or a literal 0 |
| `orders_enqueue_meta_purchase` | `INSERT IGNORE INTO meta_event_outbox ... SELECT ... FROM orders` inside the order transaction (`enqueuePurchaseEvent`, customer orders only, same as the trigger); a no-op if the optional trigger also exists (UNIQUE `order_id,event_name`) |
| `supplier_products_touch_updated_at` | `updated_at ... ON UPDATE CURRENT_TIMESTAMP(3)` column attribute |
`db/mariadb/001_schema.sql` now has **no triggers**; `db/mariadb/002_triggers.sql` holds them as an optional extra.
Both variants were run through the full automated suite: with triggers **229/229 pass**; without triggers (`TEST_NO_TRIGGERS=1`) **228 pass, 1 intentionally skipped** (the test that writes a negative stock by raw SQL and expects the trigger to floor it), 0 fail. The real-server HTTP test confirms a customer order creates exactly one outbox row without the trigger.

### 5.2 Still unknown on the real server — [UNVERIFIED]
Run `scripts/deployment/hostinger-probe.mjs` (read-only; see 04) to obtain: DB host/port, InnoDB availability, `sql_mode`, `max_user_connections`, `max_connections`, `innodb_lock_wait_timeout`, privileges, whether the three `SET SESSION` statements are accepted, `SKIP LOCKED`, native `UUID` type, binary logging, and (optionally, on a scratch DB) trigger creation.
**Critical gate:** if either `SET SESSION transaction_isolation` or `sql_mode` is refused, **stop**: the pool applies both on every connection. The safe alternative to investigate then is a code path that skips the statement and relies on server defaults — it must be designed and tested locally first (MariaDB 11.6+ default REPEATABLE READ with snapshot isolation aborts concurrent updates with error 1020, which is why READ COMMITTED is forced). Not needed unless the probe fails.
The native `UUID` column type needs MariaDB ≥ 10.7: satisfied by the reported 11.8.9.

## 6. Login throttle and multiple processes
`lib/auth/login-throttle.ts` is per-process memory: 10 failed logins per phone per 15 minutes. With **N** Node processes an attacker gets up to 10×N attempts per window (requests are spread over processes); with the usual single process the limit is exact. It also resets on restart/redeploy. A throttle shared across processes would need a table (schema change) — **not introduced**; reconsider if the probe/hPanel shows several processes. Passwords are bcrypt-hashed, throttling is defence in depth.

## 7. Verdict (compatibility only)
Locally verified, Hostinger-specific items open. **Not claimed:** that the plan runs Node 22, that the DB accepts the session settings, or that the uploads folder is writable by the app. These are covered by the staging gates in 04.
