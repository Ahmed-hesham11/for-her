# 02 — Environment variables

Names only — **never put values in this repo or in chat.** Derived from the code (`lib/db/config.ts`, `lib/uploads.ts`, `lib/site.ts`, `lib/meta-*.ts`, `next.config.ts`, `middleware.ts`).
Nothing here has been changed in production. Legend as in 01.

## 1. Variables the application reads
| Variable | Needed | Read at | Notes |
|---|---|---|---|
| `DATABASE_URL` | **yes (new)** | runtime | `mysql://USER:PASSWORD@HOST:PORT/DATABASE`; URL-encode special characters in the password (`@ : / # ? %`). Alternative: `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` |
| `DB_POOL_SIZE` | optional (default 4) | runtime | Connections **per Node process**; total = processes × this; must stay below `max_user_connections` (75) with headroom. Keep 4 unless load proves otherwise |
| `DB_SSL` | optional | runtime | `true` only if the host requires TLS (remote use). Same-account `localhost` normally needs none **[UNVERIFIED]** |
| `NEXT_PUBLIC_SITE_URL` | **yes, keep** `https://forher-272.com` | **build** (inlined; also `next.config.ts` image allow-list) | Changing it needs a redeploy. It builds the absolute upload URLs stored in the DB — do not change |
| `UPLOAD_DIR` | **yes, keep** `/home/u893466605/for-her-uploads` | runtime | If unset the app silently falls back to `<deploy dir>/uploads`, which a deployment overwrites — **must be set in production** |
| `NEXT_PUBLIC_META_PIXEL_ID` | keep as today | **build** | If the variable is *unset*, the code falls back to the production pixel ID `1584150296802427`; an *empty string* disables the pixel |
| `META_CAPI_ACCESS_TOKEN` | keep as today | runtime | Server-only |
| `META_CAPI_TEST_EVENT_CODE`, `META_GRAPH_VERSION` | optional | runtime | as today |
| `META_CRON_SECRET` | keep as today | runtime | Bearer secret for the cron endpoint; without it the endpoint rejects everything |
| `NODE_ENV` | set by the platform | — | |

## 2. Obsolete after cutover (do **not** remove yet)
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (and any `PG*` / Supabase DB URL you may have added). The new code reads none of them (guarded by `tests/no-supabase.test.ts`). **Keep them set** during the transition: the rollback build (`bcd40e5`) needs them. Remove only after the agreed observation period and your approval.

## 3. Production change set (when approved — 🔒 [APPROVAL])
Add only: `DATABASE_URL` (or the `DB_*` set), optionally `DB_POOL_SIZE`. Everything else stays untouched.
**hPanel steps** (labels may differ slightly; confirm on screen): Websites → *Manage* on forher-272.com → *Node.js* / *Deployments* (the app's settings) → **Environment variables** → add the variable → *Save* (applies at next push) or *Save and redeploy*. Values are stored encrypted; do not screenshot them.
Order at cutover: set variables **first**, then trigger the deployment of the migration branch (otherwise the first start has no database configuration and fails).

## 4. Staging values (different from production — important)
| Variable | Staging value | Why |
|---|---|---|
| `DATABASE_URL` | a **staging/empty-target** database, never the Supabase DB | no production orders or writes |
| `UPLOAD_DIR` | an **isolated empty folder** (local temp folder when staging runs on your PC) — **never** `/home/u893466605/for-her-uploads` | the admin removes files from `UPLOAD_DIR` when an image stops being referenced (`lib/admin/actions.ts`), and uploads write there; staging must not be able to touch production images |
| `NEXT_PUBLIC_SITE_URL` | the staging origin (e.g. `http://localhost:3000`) | existing images keep their absolute production URLs and are fetched read-only over HTTPS; new staging uploads get staging URLs |
| `NEXT_PUBLIC_META_PIXEL_ID` | **empty string** (set at build time) | otherwise staging browsers fire real pixel events |
| `META_CAPI_ACCESS_TOKEN`, `META_CRON_SECRET` | empty / unset; **no cron** for staging | no production Conversions API events; the outbox simply stays pending |
| `DB_POOL_SIZE` | 4 | |
Staging data can contain real customer PII (it is a copy of production): keep it on your PC / private DB, never on a public URL, and drop it afterwards.

## 5. Where credentials may live
hPanel environment settings (encrypted), a local untracked `.env.local` / shell variable for the tools. The tools read `PROBE_DATABASE_URL` (probe) and `PROD_IMPORT_URL` (import) **from the environment only** and never print them. `.env*` is git-ignored (`.env.example` excepted, and it holds placeholders only).
